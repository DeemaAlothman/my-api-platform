import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Complaint, ComplaintEventKind, ComplaintStatus, Prisma } from '@prisma/client';
import { PERMISSIONS } from '@shared';
import { dateRange, paged } from '../core/dto';
import { DirectoryService } from '../core/directory.service';
import { PrismaService } from '../core/prisma.service';
import { lockUser, nextNumber, oneMinuteAgo } from '../core/tx.util';
import { ComplaintsDirectory, Target } from './complaints.directory';
import { AppointmentDto, ComplaintsQueryDto, CreateComplaintDto, ReferDto, RespondDto } from './complaints.dto';

const P = PERMISSIONS.QUALITY;

interface AuthUser { userId: string; username?: string; permissions: string[] }
interface Viewer {
  userId: string;
  manage: boolean;
  review: boolean;
  close: boolean;
  employeeId: string | null;
  departmentIds: string[];
}
interface Step {
  from: ComplaintStatus[];
  kind: ComplaintEventKind;
  note?: string;
  target?: string;
  unchanged?: Prisma.ComplaintWhereInput;
  data: (actorName: string | null) => Prisma.ComplaintUncheckedUpdateManyInput;
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Damascus' }).format(new Date());
const targetLabel = (t: Target) => [t.departmentName, t.employeeName].filter(Boolean).join(' — ') || undefined;

@Injectable()
export class ComplaintsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly directory: DirectoryService,
    private readonly people: ComplaintsDirectory,
  ) {}

  async list(q: ComplaintsQueryDto, user: AuthUser) {
    const viewer = await this.viewer(user);
    const contains = { contains: q.search, mode: 'insensitive' as const };
    const where: Prisma.ComplaintWhereInput = {
      status: q.status,
      departmentId: q.departmentId,
      employeeId: q.employeeId,
      createdAt: dateRange(q.from, q.to),
      AND: [
        this.visibleTo(viewer),
        q.search
          ? { OR: [{ number: contains }, { patientName: contains }, { description: contains }, { employeeName: contains }] }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.complaint.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      this.prisma.complaint.count({ where }),
    ]);
    return paged(rows.map((r) => this.present(r, viewer)), total, q);
  }

  async findOne(id: string, user: AuthUser) {
    const viewer = await this.viewer(user);
    const row = await this.prisma.complaint.findUnique({
      where: { id }, include: { events: { orderBy: { createdAt: 'asc' } } },
    });
    if (!row || !this.canSee(row, viewer)) throw this.notFound();
    return this.present(row, viewer);
  }

  async create(dto: CreateComplaintDto, user: AuthUser) {
    const complaintDate = dto.complaintDate ?? today();
    if (complaintDate > today()) {
      throw new BadRequestException({ code: 'FUTURE_DATE', message: 'تاريخ الشكوى لا يمكن أن يكون بالمستقبل' });
    }
    const target = await this.people.resolveTarget(dto.departmentId, dto.employeeId);
    const patient = dto.patientId ? await this.people.patient(dto.patientId) : null;
    const patientName = patient?.name ?? dto.patientName!.replace(/\s+/g, ' ');
    const name = await this.directory.nameOfUser(user);

    const created = await this.prisma.$transaction(async (tx) => {
      await lockUser(tx, user.userId);
      const duplicate = await tx.complaint.findFirst({
        where: { createdBy: user.userId, description: dto.description ?? null, patientName, createdAt: { gte: oneMinuteAgo() } },
      });
      if (duplicate) {
        throw new ConflictException({
          code: 'COMPLAINT_JUST_CREATED', message: 'سُجّلت هذه الشكوى قبل لحظات',
          details: { id: duplicate.id, number: duplicate.number },
        });
      }
      const row = await tx.complaint.create({
        data: {
          number: await nextNumber(tx, 'CM'),
          complaintDate: new Date(`${complaintDate}T00:00:00Z`),
          source: dto.source ?? null,
          description: dto.description ?? null,
          patientId: dto.patientId ?? null,
          patientNumber: patient?.patientNumber ?? null,
          patientName,
          patientPhone: patient?.phone ?? dto.patientPhone!,
          ...target,
          createdBy: user.userId,
          createdByName: name,
        },
      });
      await this.log(tx, row.id, 'CREATED', user.userId, name, { target: targetLabel(target) });
      return row;
    });
    await this.people.notify(
      { permissions: [P.COMPLAINTS_MANAGE] }, created, 'شكوى مريض جديدة',
      `الشكوى ${created.number} من ${patientName} بانتظار خدمة العملاء`, user.userId,
    );
    return this.findOne(created.id, user);
  }

  contact(id: string, note: string, user: AuthUser) {
    return this.move(id, user, {
      from: ['NEW'], kind: 'CONTACTED', note,
      data: (name) => ({ status: 'RESOLVED', closedAt: new Date(), closedBy: user.userId, closedByName: name }),
    });
  }

  /** من «جديدة»، أو من «محوّلة» لتصحيح جهة اختيرت بالغلط قبل أن ترد. */
  async refer(id: string, dto: ReferDto, user: AuthUser) {
    const row = await this.byId(id);
    const { departmentId, departmentName, employeeId, employeeName } = row;
    const target: Target = dto.departmentId || dto.employeeId
      ? await this.people.resolveTarget(dto.departmentId, dto.employeeId)
      : { departmentId, departmentName, employeeId, employeeName };
    // الشكوى قد تُسجَّل بلا جهة، لكن التحويل يحتاج جهة
    if (!target.departmentId && !target.employeeId) {
      throw new BadRequestException({ code: 'TARGET_REQUIRED', message: 'حدّد القسم المعني أو الشخص المعني قبل التحويل' });
    }
    const responders = await this.respondersOf(target);
    const result = await this.move(id, user, {
      from: ['NEW', 'REFERRED'], kind: 'REFERRED', note: dto.note, target: targetLabel(target),
      data: () => ({ ...target, status: 'REFERRED', referredAt: new Date() }),
    });
    await this.people.notify(
      { userIds: responders, permissions: [P.COMPLAINTS_REVIEW] }, row, 'شكوى مريض محوّلة',
      `الشكوى ${row.number} من ${row.patientName} حُوّلت إلى ${targetLabel(target) ?? ''}`, user.userId,
    );
    return result;
  }

  async returnToDepartment(id: string, note: string, user: AuthUser) {
    const row = await this.byId(id);
    const responders = await this.respondersOf(row);
    const result = await this.move(id, user, {
      from: ['JUSTIFIED'], kind: 'RETURNED', note, data: () => ({ status: 'REFERRED' }),
    });
    await this.people.notify(
      { userIds: responders }, row, 'شكوى مريض أُعيدت للقسم',
      `خدمة العملاء أعادت الشكوى ${row.number} وتطلب توضيحاً إضافياً`, user.userId,
    );
    return result;
  }

  /** تسجيل الموعد لا يغلق الشكوى، ويمكن تكراره لتغيير الموعد. */
  appointment(id: string, dto: AppointmentDto, user: AuthUser) {
    return this.move(id, user, {
      from: ['SUMMONED'], kind: 'APPOINTMENT', note: dto.note,
      data: () => ({ appointmentAt: new Date(dto.appointmentAt) }),
    });
  }

  async respond(id: string, dto: RespondDto, user: AuthUser) {
    const [row, viewer] = await Promise.all([this.byId(id), this.viewer(user)]);
    if (!this.canSee(row, viewer)) throw this.notFound();
    if (!this.isResponder(row, viewer)) {
      throw new ForbiddenException({ code: 'NOT_RESPONDER', message: 'الرد لمدير القسم المعني أو الشخص المعني فقط' });
    }
    const summons = dto.type === 'SUMMONS';
    const result = await this.move(id, user, {
      from: ['REFERRED'], kind: summons ? 'SUMMONED' : 'JUSTIFIED', note: dto.note,
      // لو تغيّرت الجهة بنفس اللحظة فالرد لم يعد من حق هذا الشخص
      unchanged: { departmentId: row.departmentId, employeeId: row.employeeId },
      data: () => (summons ? { status: 'SUMMONED', summonedAt: new Date() } : { status: 'JUSTIFIED' }),
    });
    // لو رد الشخص المعني بنفسه يعرف مديره
    const managers = (await this.people.responders(row)).filter((r) => r.isManager).map((r) => r.userId);
    await this.people.notify(
      { permissions: [P.COMPLAINTS_MANAGE], userIds: managers }, row,
      summons ? 'شكوى مريض: مطلوب موعد' : 'شكوى مريض: وصل التبرير',
      summons
        ? `الشكوى ${row.number}: مطلوب تحديد موعد لاستدعاء ${row.patientName}`
        : `الشكوى ${row.number}: وصل التبرير من ${targetLabel(row) ?? 'الجهة المعنية'}`,
      user.userId,
    );
    return result;
  }

  async qualityNote(id: string, note: string, user: AuthUser) {
    const row = await this.findOne(id, user);
    if (!row.referredAt) {
      throw new BadRequestException({ code: 'NOT_REFERRED', message: 'ملاحظات الجودة على الشكاوى المحوّلة فقط' });
    }
    await this.log(this.prisma, id, 'QUALITY_NOTE', user.userId, await this.directory.nameOfUser(user), { note });
    return this.findOne(id, user);
  }

  /** التبرير تغلقه خدمة العملاء، والاستدعاء لا يغلقه إلا صاحب الصلاحية الخاصة. */
  async close(id: string, note: string, user: AuthUser) {
    const [row, viewer] = await Promise.all([this.byId(id), this.viewer(user)]);
    if (!this.canSee(row, viewer)) throw this.notFound();
    const summoned = row.status === 'SUMMONED';
    if (!(summoned ? viewer.close : viewer.manage)) {
      throw new ForbiddenException({
        code: 'CLOSE_NOT_ALLOWED',
        message: summoned ? 'إغلاق شكوى فيها استدعاء للشخص المخوّل فقط' : 'الإغلاق لخدمة العملاء فقط',
      });
    }
    return this.move(id, user, {
      from: [summoned ? 'SUMMONED' : 'JUSTIFIED'], kind: 'CLOSED', note,
      data: (name) => ({ status: 'CLOSED', closedAt: new Date(), closedBy: user.userId, closedByName: name }),
    });
  }

  // الحالة المطلوبة شرط داخل الكتابة نفسها، فلا تمرّ خطوتان متزامنتان معاً
  private async move(id: string, user: AuthUser, step: Step) {
    const name = await this.directory.nameOfUser(user);
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.complaint.updateMany({
        where: { id, status: { in: step.from }, ...step.unchanged }, data: step.data(name),
      });
      if (!count) {
        const now = await tx.complaint.findUnique({ where: { id }, select: { status: true } });
        if (!now) throw this.notFound();
        throw new ConflictException({
          code: 'INVALID_STATUS', message: 'الشكوى ليست بالمرحلة التي تسمح بهذه الخطوة، حدّث الصفحة',
          details: { status: now.status },
        });
      }
      await this.log(tx, id, step.kind, user.userId, name, { note: step.note, target: step.target });
    });
    return this.findOne(id, user);
  }

  private log(
    db: Prisma.TransactionClient, complaintId: string, kind: ComplaintEventKind,
    createdBy: string, createdByName: string | null, extra: { note?: string; target?: string },
  ) {
    return db.complaintEvent.create({ data: { complaintId, kind, createdBy, createdByName, ...extra } });
  }

  // بلا هذا الفحص تعلق الشكوى «محوّلة» بلا أحد يقدر يرد عليها
  private async respondersOf(target: Pick<Target, 'departmentId' | 'employeeId'>) {
    const rows = await this.people.responders(target);
    if (!rows.length) {
      throw new BadRequestException({
        code: 'NO_RESPONDER',
        message: 'لا يوجد من يرد على الشكوى: القسم بلا مدير له حساب. اختر قسماً آخر أو شخصاً له حساب',
      });
    }
    return rows.map((r) => r.userId);
  }

  private async byId(id: string): Promise<Complaint> {
    const row = await this.prisma.complaint.findUnique({ where: { id } });
    if (!row) throw this.notFound();
    return row;
  }

  private notFound() {
    return new NotFoundException({ code: 'COMPLAINT_NOT_FOUND', message: 'الشكوى غير موجودة' });
  }

  private async viewer(user: AuthUser): Promise<Viewer> {
    const has = (p: string) => user.permissions.includes(p);
    return {
      userId: user.userId,
      manage: has(P.COMPLAINTS_MANAGE),
      review: has(P.COMPLAINTS_REVIEW),
      close: has(P.COMPLAINTS_CLOSE),
      ...(await this.people.identity(user.userId)),
    };
  }

  // visibleTo للقوائم وcanSee للشكوى الواحدة: قاعدة واحدة بصيغتين، وأي تغيير يكون بالاثنتين
  private visibleTo(v: Viewer): Prisma.ComplaintWhereInput {
    if (v.manage) return {};
    return {
      OR: [
        { createdBy: v.userId },
        ...(v.review ? [{ referredAt: { not: null } }] : []),
        ...(v.close ? [{ summonedAt: { not: null } }] : []),
        ...(v.departmentIds.length ? [{ referredAt: { not: null }, departmentId: { in: v.departmentIds } }] : []),
        ...(v.employeeId ? [{ referredAt: { not: null }, employeeId: v.employeeId }] : []),
      ],
    };
  }

  private canSee(row: Complaint, v: Viewer) {
    return v.manage || row.createdBy === v.userId || (v.review && !!row.referredAt)
      || (v.close && !!row.summonedAt) || this.isResponder(row, v);
  }

  private isResponder(row: Complaint, v: Viewer) {
    if (!row.referredAt) return false;
    return (!!row.departmentId && v.departmentIds.includes(row.departmentId))
      || (!!row.employeeId && row.employeeId === v.employeeId);
  }

  private present<T extends Complaint>(row: T, v: Viewer) {
    const seesPhone = v.manage || v.close || row.createdBy === v.userId;
    return {
      ...row,
      complaintDate: row.complaintDate.toISOString().slice(0, 10),
      // من عليه الشكوى لا يحتاج هاتف صاحبها
      patientPhone: seesPhone ? row.patientPhone : null,
      allowedActions: this.allowedActions(row, v),
    };
  }

  // الأزرار التي تظهر لهذا المستخدم على هذه الشكوى الآن
  private allowedActions(row: Complaint, v: Viewer) {
    const s = row.status;
    return [
      v.manage && s === 'NEW' && 'contact',
      v.manage && (s === 'NEW' || s === 'REFERRED') && 'refer',
      s === 'REFERRED' && this.isResponder(row, v) && 'respond',
      v.manage && s === 'JUSTIFIED' && 'return',
      v.manage && s === 'SUMMONED' && 'appointment',
      ((v.manage && s === 'JUSTIFIED') || (v.close && s === 'SUMMONED')) && 'close',
      v.review && !!row.referredAt && 'quality-notes',
    ].filter((a): a is string => !!a);
  }
}
