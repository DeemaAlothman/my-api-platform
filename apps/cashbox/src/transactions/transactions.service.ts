import { Injectable, NotFoundException, BadRequestException, ForbiddenException, ConflictException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CashBoxesService } from '../cashboxes/cashboxes.service';
import { MaintenanceLinkService } from './maintenance-link.service';
import { DisbursementDto, MaintenanceDisbursementDto, ReceiptDto, HandoverDto, RefillDto, DepositDto, ListTransactionsQueryDto, ReviseDisbursementDto } from './dto/transaction.dto';
import {
  ApprovalChainService, ApprovalKind, ApproverRole,
  APPROVAL_CHAIN, LAST_STEP_ORDER, CEO_APPROVE_PERMISSION,
} from './approval-chain.service';

type TxStatus = 'COMPLETED' | 'PENDING_CEO_APPROVAL' | 'PENDING_RECEIPT' | 'REJECTED' | 'CANCELLED';

// الصلاحيةُ الإدارية القائمة تُغني عن استحداثِ قريبةٍ منها، وبها يُؤكَّد الاستلامُ
// نيابةً عن صاحب صندوقٍ غائب
const ADMIN_PERMISSION = 'cashbox.boxes.manage';

@Injectable()
export class TransactionsService {
  private readonly logger = new Logger(TransactionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cashBoxes: CashBoxesService,
    private readonly chain: ApprovalChainService,
    private readonly maintenance: MaintenanceLinkService,
  ) {}

  private async getMainBox() {
    const main = await this.prisma.cashBox.findFirst({ where: { type: 'MAIN', isActive: true } });
    if (!main) throw new BadRequestException({ code: 'NO_MAIN_CASHBOX', message: 'ما في صندوق رئيسي معرَّف بعد' });
    return main;
  }

  private async assertBoxActive(id: string) {
    const box = await this.cashBoxes.findOne(id);
    if (!box.isActive) throw new BadRequestException({ code: 'CASHBOX_INACTIVE', message: 'الصندوق غير فعّال' });
    return box;
  }

  // ── الصندوق المستلِم ومن يؤكِّد قبضَه ──────────────────────────────────────

  // يختلف بحسب النوع: التسليمُ يَصعد من الفرعي إلى الرئيسي فالمستلِمُ هو
  // relatedCashBoxId، والتعبئةُ تَنزل من الرئيسي إلى الفرعي فالمستلِمُ هو cashBoxId.
  // وخلطُ الاثنين يَجعل صاحبَ الصندوق الخطأ هو المطالَبَ بالتأكيد.
  private receivingBoxId(t: {
    transactionType: string; cashBoxId: string; relatedCashBoxId?: string | null;
  }): string | null {
    if (t.transactionType === 'HANDOVER') return t.relatedCashBoxId ?? null;
    if (t.transactionType === 'REFILL' || t.transactionType === 'RECEIPT') return t.cashBoxId;
    return null;
  }

  // من سجَّل مبلغاً داخلاً إلى صندوقه هو فقد أقرَّ بقبضه، فلا يُطالَب بتأكيدٍ ثانٍ
  private async incomingStatus(receivingBoxId: string, userId: string): Promise<TxStatus> {
    const custodian = await this.cashBoxes.custodianUserId(receivingBoxId).catch(() => null);
    return custodian && custodian === userId ? 'COMPLETED' : 'PENDING_RECEIPT';
  }

  // ── الإشعارات وسجل التدقيق ────────────────────────────────────────────────

  private async insertNotif(userId: string, data: object, titleAr: string, messageAr: string) {
    await this.prisma.$queryRawUnsafe(
      `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
      userId, titleAr, messageAr, JSON.stringify(data),
    ).catch(() => {});
  }

  // عمودُ type في جدول الإشعارات نوعٌ محصور لا يُزاد إلا بترحيلٍ يمسُّ الجدولَ كلَّه،
  // فنوعُ الحدث يُحمَل في data كما في إشعارات المواعيد، وعليه تُبنى الأيقونةُ والتسمية
  private notifData(t: { id: string; cashBoxId: string; referenceNumber?: string | null }, type: string) {
    return {
      type,
      transactionId: t.id,
      referenceNumber: t.referenceNumber ?? null,
      link: `/cashbox/transactions?search=${encodeURIComponent(t.referenceNumber ?? t.id)}`,
      // صفحةُ الأمر نفسِه، لِمن يَنقُر الإشعارَ فيَقع على ما ينتظره لا على قائمةٍ
      // مفلترةٍ يَبحث فيها. ويُزاد ولا يُبدَّل `link`: إشعاراتٌ مُرسَلةٌ قبلَه
      // تَحمل الشكلَ القديم، وواجهةٌ لم تَبنِ الصفحةَ بعد تبقى عاملةً على الأول.
      detailLink: `/cashbox/transactions/${t.id}`,
    };
  }

  // المرجعُ يُذكَر في نصِّ الإشعار لا في بياناته وحدَها: من يقرؤه على هاتفه يحتاج
  // أن يعرف عن أيِّ حركةٍ الكلام قبل أن يفتح شيئاً، وأن يَنطق به للمحاسب
  private async notify(
    userId: string,
    t: { id: string; cashBoxId: string; referenceNumber?: string | null },
    type: string,
    titleAr: string,
    messageAr: string,
  ) {
    const ref = t.referenceNumber ? ` (مرجع: ${t.referenceNumber})` : '';
    await this.insertNotif(userId, this.notifData(t, type), titleAr, messageAr + ref);
  }

  // مصدرُ الاستعلام واحدٌ في خدمة المسار، فلا تَتفرَّع نسختان منه تَتخلَّف
  // إحداهما عن الأخرى عند أيِّ تعديلٍ على شكلِ جداولِ الأدوار
  private async usersWithPermission(permission: string): Promise<string[]> {
    return this.chain.usersWithPermission(permission);
  }

  private async hasPermission(userId: string, permission: string): Promise<boolean> {
    const ids = await this.usersWithPermission(permission);
    return ids.includes(userId);
  }

  // خدمةُ الصندوق لم يكن لها سجلٌّ تدقيق، وهي تُحرِّك مالاً: كلُّ طلبٍ وقرارٍ
  // وتأكيدٍ وإلغاءٍ يُكتَب، ليُعرَف بعد شهرٍ من فعل ماذا ومتى
  private async audit(
    action: string,
    transactionId: string,
    userId: string,
    boxName: string | null,
    metadata: object,
  ) {
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO public.audit_logs
         ("userId", username, action, resource, "resourceId", method, path, metadata, "targetName", "createdAt")
       VALUES ($1, NULL, $2, 'cashbox', $3, 'PATCH', $4, $5::jsonb, $6, NOW())`,
      userId,
      action,
      transactionId,
      `/api/v1/cashbox/transactions/${transactionId}`,
      JSON.stringify(metadata),
      boxName,
    ).catch(() => {});
  }

  // ── لقطة الرصيد ───────────────────────────────────────────────────────────
  //
  // تُلتقَط لحظةَ وقوعِ الأثر لا لحظةَ القراءة، فتبقى شهادةً على ما كان الرصيدُ
  // عليه وقتَها لا تتبدَّل بما يُسجَّل بعدها. ولكل طرفٍ لقطتُه في وقته: التسليمُ
  // والتعبئةُ يَخرجان من المرسِل عند التسجيل ويَدخلان المستلِمَ عند تأكيده، فلو
  // أُخِذت لقطةُ المرسِل عند التأكيد لظهر قبلَه وبعدَه سواءً — وذلك كذبٌ عليه،
  // فمالُه كان قد خرج.

  // ── الرقم المرجعي ─────────────────────────────────────────────────────────

  // السنةُ بتوقيت العمل لا بتوقيت الحاوية: حركةٌ تُسجَّل 00:30 من أول كانون الثاني
  // تنتمي إلى سنتها الجديدة لا إلى التي قبلها.
  private businessYear(d = new Date()): number {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Riyadh', year: 'numeric',
    }).formatToParts(d);
    return Number(parts.find((p) => p.type === 'year')?.value ?? d.getUTCFullYear());
  }

  // يُنشِئ الحركةَ ورقمَها في معاملةٍ واحدة. الحجزُ زيادةٌ ذرّيةٌ على سطر السنة،
  // لا قراءةٌ لأكبر رقمٍ ثم زيادةٌ عليه: فطلبان متزامنان لا يأخذان رقماً واحداً
  // فيُرفَض أحدُهما. وكونُهما في معاملةٍ واحدة يجعل الإنشاءَ الفاشلَ لا يَحرِق
  // رقماً، فلا تَبقى في تسلسلٍ ماليٍّ ثغرةٌ لا يُعرَف سببُها.
  // النوعُ مُرخًى لأن المُستدعين يُمرِّرون include مختلفةً، فشكلُ النتيجة يختلف
  // بينهم؛ وما يَقرؤه كلٌّ منهم مضمونٌ بما طلبه في include نفسِه.
  // و`onCreated` يُنفَّذ في المعاملة نفسِها: خطواتُ المسار تُولَد مع الأمر أو لا
  // يُولَد. وأمرٌ معلَّقٌ بلا خطواتٍ طلبٌ لا يَقدر أحدٌ على البتِّ فيه ولا على
  // إلغائه — مالٌ محجوزٌ لا مخرَجَ له إلا بتعديلٍ يدويٍّ على قاعدة البيانات.
  private async createTx(args: {
    data: any;
    include?: any;
    prepare?: (tx: Prisma.TransactionClient) => Promise<object>;
    onCreated?: (tx: Prisma.TransactionClient, created: any) => Promise<void>;
  }): Promise<any> {
    return this.prisma.$transaction(async (tx) => {
      const year = this.businessYear();
      const rows = await tx.$queryRawUnsafe<Array<{ lastValue: number }>>(
        `INSERT INTO cashbox.reference_counters ("year", "lastValue")
         VALUES ($1, 1)
         ON CONFLICT ("year") DO UPDATE
           SET "lastValue" = cashbox.reference_counters."lastValue" + 1
         RETURNING "lastValue"`,
        year,
      );
      const seq = Number(rows[0]?.lastValue ?? 1);
      // أربعُ خاناتٍ بأصفارٍ سابقة، كما طُلِب. والأصفارُ تُقيم الترتيبَ النصّيَّ على
      // العدديِّ حتى 9999 فحسب: ما بعدها يَطول الرقمُ فيَنقلب الترتيبُ نصّاً
      // (CB-2026-10000 قبل CB-2026-9999 لأن «1» قبل «9»). ولا يُفرَز بهذا الحقل
      // في النظام — الحركاتُ تُرتَّب بتاريخ إنشائها — ولو احتيج الفرزُ به يوماً
      // فليُفرَز بالتاريخ، أو تُوسَّع الخاناتُ وقتَها. والتوليدُ لا يَعتمد على
      // الترتيب أصلاً: الرقمُ يأتي من عدّادٍ لا من أكبرِ قيمةٍ مقروءة.
      const referenceNumber = `CB-${year}-${String(seq).padStart(4, '0')}`;
      const { onCreated, prepare, ...createArgs } = args;
      const prepared = prepare ? await prepare(tx) : {};
      const created = await tx.cashTransaction.create({
        ...createArgs,
        data: { ...args.data, ...prepared, referenceNumber },
      } as any);
      if (onCreated) await onCreated(tx, created);
      return created;
    });
  }

  private primaryDelta(transactionType: string, amount: number): number {
    return transactionType === 'DISBURSEMENT' || transactionType === 'HANDOVER' ? -amount : amount;
  }

  // عند اكتمال الحركة يُلتقَط الطرفُ الذي وقع أثرُه الآن: المستلِمُ في التسليم
  // والتعبئة، والصندوقُ نفسُه في الصرف والقبض. ويُحسَب قبل تغيير الحالة، فالرصيدُ
  // ما لم تكتمل الحركةُ لا يَشملها فهو عينُ «قبلها».
  private async completionSnapshot(t: {
    transactionType: string; cashBoxId: string; relatedCashBoxId: string | null;
    currencyId: string; amount: unknown;
  }) {
    const amount = Number(t.amount);
    if (t.transactionType === 'HANDOVER' && t.relatedCashBoxId) {
      const before = await this.cashBoxes.getBalance(t.relatedCashBoxId, t.currencyId);
      return { counterpartBalanceBefore: before, counterpartBalanceAfter: before + amount };
    }
    const before = await this.cashBoxes.getBalance(t.cashBoxId, t.currencyId);
    return { balanceBefore: before, balanceAfter: before + this.primaryDelta(t.transactionType, amount) };
  }

  private money(amount: unknown, code?: string) {
    return `${Number(amount).toLocaleString('en-US')}${code ? ` ${code}` : ''}`;
  }

  // ── الإنشاء ───────────────────────────────────────────────────────────────

  // إيداع/رصيد افتتاحي — رأس مال خارجي لأي صندوق (الرئيسي عادةً)، بدون مريض أو زبون.
  // صلاحية خاصة (cashbox.transactions.deposit) لأنها بتضيف مال "من العدم" بمنظور النظام.
  // ولا يَنتظر تأكيدَ استلام: لا مُرسِلَ له يُقِرُّ المستلِمُ أنه قبض منه.
  async deposit(dto: DepositDto, userId: string) {
    await this.assertBoxActive(dto.cashBoxId);
    const before = await this.cashBoxes.getBalance(dto.cashBoxId, dto.currencyId);
    return this.createTx({
      data: {
        cashBoxId: dto.cashBoxId,
        transactionType: 'DEPOSIT',
        amount: dto.amount,
        currencyId: dto.currencyId,
        reason: dto.reason,
        attachmentUrl: dto.attachmentUrl ?? null,
        createdByUserId: userId,
        status: 'COMPLETED',
        balanceBefore: before,
        balanceAfter: before + dto.amount,
      },
    });
  }

  // أمر صرف — لموظف، بسبب. بيرفض لو بيخلي رصيد الصندوق بهالعملة سالب.
  // ومع طلبِ موافقةِ المدير التنفيذي يُسجَّل طلباً بلا خصم، ويُفحَص الرصيدُ
  // هنا ومرةً أخرى عند الموافقة، فما بينهما قد يُصرَف غيرُه.
  /**
   * حدُّ موافقة المدير التنفيذي لهذه العملة، أو `null` إن لم يُحدَّد.
   *
   * ولكلِّ عملةٍ حدُّها: مئةٌ بعملةٍ ليست مئةً بأخرى، وحدٌّ واحدٌ لكلِّها يُلزِم
   * الموافقةَ على مبالغَ تافهةٍ أو يُمرِّر كبيرةً بلا نظر.
   */
  private async ceoThresholdFor(currencyId: string): Promise<number | null> {
    const cur = await this.prisma.currency.findUnique({
      where: { id: currencyId },
      select: { ceoApprovalThreshold: true },
    });
    const raw = cur?.ceoApprovalThreshold;
    return raw === null || raw === undefined ? null : Number(raw);
  }

  private employeeRecipientIds(source: { targetEmployeeId?: string | null; targetEmployeeIds?: string[] }): string[] {
    return source.targetEmployeeIds?.length ? source.targetEmployeeIds
      : source.targetEmployeeId ? [source.targetEmployeeId] : [];
  }

  private async employeeRecipients(
    source: { targetEmployeeId?: string; targetEmployeeIds?: string[] },
    requireSignature: boolean,
  ) {
    if (source.targetEmployeeId && source.targetEmployeeIds !== undefined) {
      throw new BadRequestException({ code: 'DISBURSEMENT_TARGET_AMBIGUOUS', message: 'أرسل معرّف موظف واحد أو مصفوفة الموظفين' });
    }
    const ids = this.employeeRecipientIds(source);
    if (ids.length !== new Set(ids).size) {
      throw new BadRequestException({ code: 'DUPLICATE_RECIPIENT', message: 'لا يمكن اختيار المستلم نفسه مرتين' });
    }
    const found = ids.length ? await this.chain.resolveRecipientEmployees(ids) : [];
    const byId = new Map(found.map(employee => [employee.employeeId, employee]));
    const users: string[] = [];
    for (const id of ids) {
      const employee = byId.get(id);
      if (!employee) {
        throw new BadRequestException({ code: 'RECIPIENT_NOT_FOUND', message: 'أحد الموظفين المستلمين غير موجود' });
      }
      if (!requireSignature || employee.isCeo) continue;
      if (!employee.userId) {
        throw new BadRequestException({ code: 'RECIPIENT_CANNOT_CONFIRM', message: 'أحد الموظفين المستلمين ما عنده حساب فعّال لتأكيد الاستلام' });
      }
      if (users.includes(employee.userId)) {
        throw new BadRequestException({ code: 'DUPLICATE_RECIPIENT', message: 'معرّفات المستلمين مرتبطة بالحساب نفسه' });
      }
      users.push(employee.userId);
    }
    return {
      ids, users,
      data: { targetEmployeeId: ids.length === 1 ? ids[0] : null, targetEmployeeIds: ids.length > 1 ? ids : [] },
    };
  }

  private async addRecipientSteps(
    tx: Prisma.TransactionClient, transactionId: string, attempt: number, afterOrder: number, users: string[],
  ) {
    if (!users.length) return;
    await tx.cashApprovalStep.createMany({
      data: users.map((assigneeUserId, index) => ({
        transactionId, kind: 'DISBURSEMENT', attempt, stepOrder: afterOrder + index + 1,
        approverRole: 'RECIPIENT', assigneeUserId,
      })),
    });
  }

  // This lock serializes the final balance read with cash ledger writers.
  private async lockLedger(tx: Prisma.TransactionClient) {
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '4s'");
    await tx.$executeRawUnsafe('LOCK TABLE cashbox.cash_transactions IN SHARE ROW EXCLUSIVE MODE');
  }

  private async debitSnapshot(tx: Prisma.TransactionClient, cashBoxId: string, currencyId: string, amount: Prisma.Decimal.Value) {
    const balanceBefore = await this.cashBoxes.getExactBalance(cashBoxId, currencyId, tx);
    if (balanceBefore.lessThan(amount)) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_BALANCE',
        message: `رصيد الصندوق الحالي (${balanceBefore}) أقل من مبلغ الصرف المطلوب`,
      });
    }
    return { balanceBefore, balanceAfter: balanceBefore.minus(amount) };
  }

  private async notifyCeoReview(t: { id: string; cashBoxId: string; referenceNumber?: string | null }) {
    const recipients = await this.chain.ceoUserIds().catch((error: unknown) => {
      this.logger.error(`Cashbox CEO review notification lookup failed for ${t.id}`, error);
      return [];
    });
    for (const userId of recipients) {
      await this.notify(userId, t, 'CASH_CEO_REVIEW', 'أمر صرف للاطلاع', 'تم تنفيذ أمر صرف دون الحد وبانتظار اطلاعك');
    }
  }

  async disbursement(dto: DisbursementDto, userId: string) {
    if (dto.isGeneralExpense) {
      throw new BadRequestException({ code: 'GENERAL_EXPENSE_NOT_ALLOWED', message: 'المصروف العام لم يعد متاحاً لأوامر الصرف اليدوية الجديدة' });
    }
    const amount = new Prisma.Decimal(dto.amount).toDecimalPlaces(4);
    const threshold = await this.ceoThresholdFor(dto.currencyId);
    const needsApproval = !!dto.requiresCeoApproval || (threshold !== null && amount.greaterThanOrEqualTo(threshold));
    const recipients = await this.employeeRecipients(dto, needsApproval);
    if (Number(recipients.ids.length > 0) + Number(!!dto.customerId) !== 1) {
      throw new BadRequestException({ code: recipients.ids.length ? 'DISBURSEMENT_TARGET_AMBIGUOUS' : 'DISBURSEMENT_TARGET_REQUIRED',
        message: 'حدّد موظفاً أو مجموعة موظفين أو عميلاً كوجهة للصرف' });
    }
    const box = await this.assertBoxActive(dto.cashBoxId);
    if (needsApproval && (await this.cashBoxes.getExactBalance(box.id, dto.currencyId)).lessThan(amount)) {
      throw new BadRequestException({ code: 'INSUFFICIENT_BALANCE', message: 'رصيد الصندوق أقل من مبلغ الصرف المطلوب' });
    }
    const needsCeoReview = !needsApproval && threshold !== null;
    const created = await this.createTx({
      data: {
        cashBoxId: box.id, transactionType: 'DISBURSEMENT', amount, currencyId: dto.currencyId,
        reason: dto.reason, ...recipients.data, customerId: dto.customerId ?? null,
        attachmentUrl: dto.attachmentUrl ?? null, createdByUserId: userId, needsCeoReview,
        recipientWorkflow: needsApproval,
        status: needsApproval ? 'PENDING_CEO_APPROVAL' : 'COMPLETED',
        ...(needsApproval ? { approvalKind: 'DISBURSEMENT', approvalAttempt: 1, currentStepOrder: 1 } : {}),
      },
      include: { currency: true },
      prepare: needsApproval ? undefined : async tx => {
        await this.lockLedger(tx);
        return this.debitSnapshot(tx, box.id, dto.currencyId, amount);
      },
      onCreated: needsApproval ? async (tx, row) => {
        await this.chain.createSteps(tx, row.id, 'DISBURSEMENT', 1);
        await this.addRecipientSteps(tx, row.id, 1, LAST_STEP_ORDER, recipients.users);
      } : undefined,
    });

    if (needsApproval) {
      await this.audit('CASHBOX_DISBURSEMENT_REQUESTED', created.id, userId, box.name, {
        amount: String(created.amount), currency: created.currency.code, cashBoxId: box.id,
        targetEmployeeId: dto.targetEmployeeId, targetEmployeeIds: recipients.ids, reason: dto.reason,
        chain: [...APPROVAL_CHAIN.map(step => step.approverRole), ...recipients.users.map(() => 'RECIPIENT')],
      });
      await this.notifyStepTurn(created, box.name, APPROVAL_CHAIN[0].approverRole, 'DISBURSEMENT', userId);
    } else if (needsCeoReview) {
      await this.notifyCeoReview(created);
    }
    const [enriched] = await this.withActorNames([created], userId);
    return enriched;
  }

  /** صندوقُ من يَصرف: الوحيدُ إن كان واحداً، والمختارُ إن تعدَّدت — ولا يُصرَف من صندوقِ غيره. */
  private async ownBoxForDisbursement(userId: string, cashBoxId?: string) {
    const mine = (await this.cashBoxes.listMine(userId)).filter((b) => b.isActive);
    if (!mine.length) {
      throw new ForbiddenException({
        code: 'NO_CASHBOX_ASSIGNED', message: 'لست أميناً على أي صندوق فعّال — لا يمكنك صرف مبلغ الصيانة',
      });
    }
    if (cashBoxId) {
      const box = mine.find((b) => b.id === cashBoxId);
      if (!box) throw new ForbiddenException({ code: 'CASHBOX_NOT_YOURS', message: 'الصرف من صندوقك أنت فقط' });
      return box;
    }
    if (mine.length > 1) {
      throw new BadRequestException({
        code: 'CASHBOX_REQUIRED',
        message: 'عندك أكثر من صندوق — حدّد الصندوق الذي تصرف منه',
        details: mine.map((b) => ({ id: b.id, name: b.name, type: b.type })),
      });
    }
    return mine[0];
  }

  /**
   * صرفُ مبلغ طلب صيانة: أمرُ صرفٍ عاديٌّ بقواعد الصندوق نفسِها، مربوطٌ بالطلب.
   *
   * دون حدِّ العملة يُسحَب فوراً. ومن الحدِّ فما فوق يَمشي على مسار التواقيع، وخطوةُ
   * المدير التنفيذي فيه موقَّعةٌ سلفاً إن كان وافق على الطلب. فإن بلغ المبلغُ الحدَّ ولا
   * موافقةَ له على الطلب (طلبٌ سبق الحدَّ) بقيت خطوتُه تنتظره — فلا يَمرّ مبلغٌ بلا توقيعه.
   */
  async maintenanceDisbursement(requestId: string, dto: MaintenanceDisbursementDto, userId: string) {
    const req = await this.maintenance.find(this.prisma, requestId);
    const { amount, currencyId } = this.maintenance.assertPayable(req);
    const box = await this.ownBoxForDisbursement(userId, dto.cashBoxId);
    const balance = await this.cashBoxes.getBalance(box.id, currencyId);
    if (balance < amount) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_BALANCE',
        message: `رصيد ${box.name} الحالي (${balance}) أقل من مبلغ الطلب (${amount})`,
      });
    }

    const threshold = await this.ceoThresholdFor(currencyId);
    const needsChain = threshold !== null && amount >= threshold;
    const d = req.details;
    const logistics = typeof d.logisticsBy === 'string' && d.logisticsBy.length
      ? await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM users.employees
        WHERE "userId" = ${d.logisticsBy} AND "deletedAt" IS NULL LIMIT 2
      ` : [];
    if (logistics.length !== 1) {
      throw new BadRequestException({ code: 'MAINTENANCE_LOGISTICS_REQUIRED', message: 'تعذّر تحديد الموظف المسؤول لوجستياً عن طلب الصيانة' });
    }
    const needsCeoReview = !needsChain && threshold !== null;
    const ceoApproval = d.executiveApprovedBy
      ? {
          reviewedBy: d.executiveApprovedBy as string,
          reviewedAt: d.executiveApprovedAt ? new Date(d.executiveApprovedAt) : new Date(),
          notes: `وافق ضمن طلب الصيانة ${req.requestNumber}`,
        }
      : undefined;

    const created = await this.createTx({
      data: {
        cashBoxId: box.id,
        transactionType: 'DISBURSEMENT',
        amount,
        currencyId,
        reason: `طلب صيانة ${req.requestNumber}${d.assetType ? ` — ${d.assetType}` : ''}`,
        targetEmployeeId: logistics[0].id,
        recipientWorkflow: needsChain,
        needsCeoReview,
        maintenanceRequestId: requestId,
        createdByUserId: userId,
        status: needsChain ? 'PENDING_CEO_APPROVAL' : 'COMPLETED',
        ...(needsChain
          ? { approvalKind: 'DISBURSEMENT', approvalAttempt: 1, currentStepOrder: APPROVAL_CHAIN[0].stepOrder }
          : {}),
      },
      include: { currency: true },
      prepare: needsChain ? undefined : async tx => {
        await this.lockLedger(tx);
        return this.debitSnapshot(tx, box.id, currencyId, amount);
      },
      onCreated: async (tx, row) => {
        await this.maintenance.onCreated(tx, row, box.name, userId, dto.notes);
        if (needsChain) await this.chain.createSteps(tx, row.id, 'DISBURSEMENT', 1, ceoApproval);
      },
    }).catch((e: any) => {
      // نقرتان متزامنتان: الثانيةُ يَردُّها الفهرسُ الفريد ولا تَسحب شيئاً
      if (e?.code === 'P2002') {
        throw new ConflictException({ code: 'DISBURSEMENT_ALREADY_OPEN', message: 'لهذا الطلب أمر صرف قائم' });
      }
      throw e;
    });

    await this.audit('CASHBOX_MAINTENANCE_DISBURSEMENT', created.id, userId, box.name, {
      amount: String(created.amount), currency: created.currency.code, maintenanceRequestId: requestId,
      requestNumber: req.requestNumber, status: created.status, ceoApprovedInMaintenance: !!ceoApproval,
    });
    if (needsChain) {
      await this.notifyStepTurn(created, box.name, APPROVAL_CHAIN[0].approverRole, 'DISBURSEMENT', userId);
    } else {
      await this.maintenance.notifyDisbursed(requestId);
      if (needsCeoReview) await this.notifyCeoReview(created);
    }
    return created;
  }

  // ── مسارُ الموافقة ────────────────────────────────────────────────────────

  /**
   * «صار دورك»: يُشعَر أصحابُ الخطوة الواقفِ عليها المسارُ الآن.
   *
   * ولا يُستثنى من يُشعَر لأنه هو من حرَّك الخطوةَ السابقة: من يَشغل منصبين
   * يُوقِّع عن كلٍّ منهما، فكتمُ إشعارِ دورِه الثاني يُوقِف المسارَ عند من لا
   * يَعلم أنه واقفٌ عليه.
   *
   * وخلوُّ المنصب لا يَكتُم خبرَه: يُكتَب في سجل التدقيق أن خطوةً لا أحدَ لها،
   * فيُعرَف لماذا لم يَتحرَّك أمرٌ بدل أن يُظَنَّ عُطلاً في النظام.
   */
  private async notifyStepTurn(
    t: { id: string; cashBoxId: string; referenceNumber?: string | null; amount: unknown; reason?: string | null; createdByUserId: string; currency: { code: string } },
    boxName: string,
    role: ApproverRole,
    kind: ApprovalKind,
    actorUserId: string,
    assigneeUserId?: string | null,
  ) {
    const recipients = await this.chain.eligibleUserIds(role, t.createdByUserId, assigneeUserId);
    const what = kind === 'CANCELLATION' ? 'إلغاء صرف' : 'صرف';
    const head = role === 'RECIPIENT' ? 'صرف بانتظار تأكيد استلامك'
      : role === 'REVISION' ? 'أمر صرف بحاجة لتعديلك'
      : kind === 'CANCELLATION' ? 'إلغاء صرف بانتظار موافقتك' : 'صرف بانتظار موافقتك';
    const msg = `${what} ${this.money(t.amount, t.currency.code)} من ${boxName}`
      + (t.reason ? `. السبب: ${t.reason}` : '')
      + ` — بصفتك ${this.chain.roleLabel(role)}`;

    if (!recipients.length) {
      await this.audit('CASHBOX_APPROVAL_STEP_UNASSIGNED', t.id, actorUserId, boxName, {
        kind, approverRole: role, source: this.chain.describeRoleSource(role),
        note: 'لا أحد يَشغل هذه الخطوة — المسار واقف حتى يُسنَد',
      });
      return;
    }
    for (const r of recipients) {
      const type = role === 'RECIPIENT' ? 'CASH_DISBURSEMENT_RECEIPT_PENDING'
        : kind === 'CANCELLATION' ? 'CASH_CANCELLATION_PENDING' : 'CASH_DISBURSEMENT_PENDING';
      await this.notify(r, t, type, head, msg);
    }
  }

  // أمر قبض — من مريض أو زبون، بالضبط واحد منهم. مبلغٌ داخل، فلا يدخل الرصيدَ
  // حتى يُقِرَّ صاحبُ الصندوق أنه قبضه — إلا أن يكون هو مَن سجَّله.
  async receipt(dto: ReceiptDto, userId: string) {
    const box = await this.assertBoxActive(dto.cashBoxId);
    if (dto.patientId && dto.customerId) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'أمر القبض إما من مريض أو من زبون — مش الاثنين معاً' });
    }
    if (!dto.patientId && !dto.customerId) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'لازم تحدّدي مريض أو زبون لأمر القبض' });
    }
    const status = await this.incomingStatus(dto.cashBoxId, userId);
    // المالُ الداخلُ لا يَمَسُّ الرصيدَ حتى يُقَرَّ قبضُه، فلا لقطةَ له قبل ذلك
    const before = status === 'COMPLETED'
      ? await this.cashBoxes.getBalance(dto.cashBoxId, dto.currencyId)
      : null;
    const created = await this.createTx({
      data: {
        cashBoxId: dto.cashBoxId,
        transactionType: 'RECEIPT',
        amount: dto.amount,
        currencyId: dto.currencyId,
        reason: dto.reason,
        attachmentUrl: dto.attachmentUrl ?? null,
        patientId: dto.patientId ?? null,
        customerId: dto.customerId ?? null,
        createdByUserId: userId,
        status,
        ...(before !== null ? { balanceBefore: before, balanceAfter: before + dto.amount } : {}),
      },
      include: { currency: true },
    });
    if (status === 'PENDING_RECEIPT') await this.notifyAwaitingReceipt(created, box.name, userId);
    return created;
  }

  // تسليم من صندوق فرعي للرئيسي — الرئيسي يُحدَّد تلقائياً، ويُرفض لو بيخلي رصيد الفرعي سالب.
  // يَخرج من الفرعي فوراً، ولا يَدخل الرئيسيَّ حتى يُقِرَّ صاحبُه قبضَه.
  async handover(dto: HandoverDto, userId: string) {
    const box = await this.assertBoxActive(dto.cashBoxId);
    if (box.type !== 'SUB') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'التسليم يكون من صندوق فرعي فقط' });
    }
    const main = await this.getMainBox();
    if (main.id === box.id) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'ما يمكن تسليم الصندوق الرئيسي لنفسه' });
    }
    const balance = await this.cashBoxes.getBalance(dto.cashBoxId, dto.currencyId);
    if (balance < dto.amount) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_BALANCE',
        message: `رصيد الصندوق الفرعي الحالي (${balance}) أقل من مبلغ التسليم المطلوب`,
      });
    }
    const status = await this.incomingStatus(main.id, userId);
    // المرسِلُ هو الفرعيُّ وأثرُه واقعٌ الآن، فلقطتُه تُؤخَذ هنا دائماً.
    // والرئيسيُّ المستلِمُ لا يُلتقَط إلا إن اكتملت الحركةُ فوراً.
    const mainBefore = status === 'COMPLETED'
      ? await this.cashBoxes.getBalance(main.id, dto.currencyId)
      : null;
    const created = await this.createTx({
      data: {
        cashBoxId: dto.cashBoxId,
        relatedCashBoxId: main.id,
        transactionType: 'HANDOVER',
        amount: dto.amount,
        currencyId: dto.currencyId,
        reason: dto.reason,
        attachmentUrl: dto.attachmentUrl ?? null,
        createdByUserId: userId,
        status,
        balanceBefore: balance,
        balanceAfter: balance - dto.amount,
        ...(mainBefore !== null
          ? { counterpartBalanceBefore: mainBefore, counterpartBalanceAfter: mainBefore + dto.amount }
          : {}),
      },
      include: { currency: true },
    });
    if (status === 'PENDING_RECEIPT') await this.notifyAwaitingReceipt(created, box.name, userId);
    return created;
  }

  // تعبئة صندوق فرعي من الرئيسي — الرئيسي يُحدَّد تلقائياً، ويُرفض لو بيخلي رصيد الرئيسي سالب.
  // يَخرج من الرئيسي فوراً، ولا يَدخل الفرعيَّ حتى يُقِرَّ صاحبُه قبضَه.
  async refill(dto: RefillDto, userId: string) {
    const box = await this.assertBoxActive(dto.cashBoxId);
    if (box.type !== 'SUB') {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'التعبئة تكون لصندوق فرعي فقط' });
    }
    const main = await this.getMainBox();
    const mainBalance = await this.cashBoxes.getBalance(main.id, dto.currencyId);
    if (mainBalance < dto.amount) {
      throw new BadRequestException({
        code: 'INSUFFICIENT_BALANCE',
        message: `رصيد الصندوق الرئيسي الحالي (${mainBalance}) أقل من مبلغ التعبئة المطلوب`,
      });
    }
    const status = await this.incomingStatus(box.id, userId);
    // المرسِلُ في التعبئة هو الرئيسيُّ، وهو الطرفُ المقابلُ في هذا السطر، وأثرُه
    // واقعٌ الآن. والفرعيُّ المستلِمُ لا يُلتقَط إلا إن اكتملت الحركةُ فوراً.
    const subBefore = status === 'COMPLETED'
      ? await this.cashBoxes.getBalance(box.id, dto.currencyId)
      : null;
    const created = await this.createTx({
      data: {
        cashBoxId: box.id,
        relatedCashBoxId: main.id,
        transactionType: 'REFILL',
        amount: dto.amount,
        currencyId: dto.currencyId,
        reason: dto.reason,
        attachmentUrl: dto.attachmentUrl ?? null,
        createdByUserId: userId,
        status,
        counterpartBalanceBefore: mainBalance,
        counterpartBalanceAfter: mainBalance - dto.amount,
        ...(subBefore !== null
          ? { balanceBefore: subBefore, balanceAfter: subBefore + dto.amount }
          : {}),
      },
      include: { currency: true },
    });
    if (status === 'PENDING_RECEIPT') await this.notifyAwaitingReceipt(created, main.name, userId);
    return created;
  }

  private async notifyAwaitingReceipt(
    created: { id: string; cashBoxId: string; relatedCashBoxId: string | null; transactionType: string; amount: unknown; reason: string | null; currency: { code: string } },
    senderBoxName: string,
    userId: string,
  ) {
    const receiving = this.receivingBoxId(created);
    if (!receiving) return;
    const custodian = await this.cashBoxes.custodianUserId(receiving).catch(() => null);
    await this.audit('CASHBOX_RECEIPT_PENDING', created.id, userId, senderBoxName, {
      amount: String(created.amount), currency: created.currency.code,
      transactionType: created.transactionType, receivingCashBoxId: receiving, reason: created.reason,
    });
    if (!custodian || custodian === userId) return;
    await this.notify(
      custodian, created, 'CASH_RECEIPT_PENDING',
      'مبلغ بانتظار تأكيد استلامك',
      `${this.money(created.amount, created.currency.code)} من ${senderBoxName}`
        + (created.reason ? `. السبب: ${created.reason}` : ''),
    );
  }

  private async employeeName(employeeId?: string | null): Promise<string | null> {
    if (!employeeId) return null;
    const rows = await this.prisma.$queryRawUnsafe<Array<{ name: string | null }>>(
      `SELECT TRIM(REGEXP_REPLACE(COALESCE("firstNameAr",'') || ' ' || COALESCE("lastNameAr",''), '\\s+', ' ', 'g')) AS name
       FROM users.employees WHERE id = $1 AND "deletedAt" IS NULL LIMIT 1`,
      employeeId,
    ).catch(() => [] as Array<{ name: string | null }>);
    const name = rows[0]?.name?.trim();
    return name ? name : null;
  }

  // ── القرارات ──────────────────────────────────────────────────────────────

  private async loadPending(id: string, expected: TxStatus) {
    const t = await this.prisma.cashTransaction.findUnique({
      where: { id },
      include: { currency: true, cashBox: true, relatedCashBox: true },
    });
    if (!t) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'الحركة غير موجودة' });
    if (t.status !== expected) {
      throw new BadRequestException({
        code: 'TRANSACTION_NOT_PENDING',
        message: `الحركة حالتها ${t.status} ولا تقبل هذا الإجراء`,
      });
    }
    return t;
  }

  // الانتقالُ مشروطٌ بالحالة القائمة في جملة التحديث نفسها، فطلبان متزامنان
  // لا يَنفُذ منهما إلا الأول؛ وبغير هذا الشرط قد يُخصَم مبلغٌ مرتين.
  private async transitionGuarded(id: string, from: TxStatus, data: object): Promise<boolean> {
    const res = await this.prisma.cashTransaction.updateMany({
      where: { id, status: from },
      data: data as any,
    });
    return res.count === 1;
  }

  private assertDecided(ok: boolean) {
    if (!ok) {
      throw new BadRequestException({
        code: 'TRANSACTION_ALREADY_DECIDED',
        message: 'الحركة حُسمت للتوّ من طلب آخر — راجعي حالتها',
      });
    }
  }

  /** الخطوةُ الواقفُ عليها المسارُ الآن — بالنوعِ والمحاولةِ والرتبة، لا بالرتبة وحدَها. */
  private async currentStep(t: {
    id: string; approvalKind: string | null; approvalAttempt: number | null; currentStepOrder: number | null;
  }) {
    if (!t.approvalKind || !t.currentStepOrder) return null;
    return this.prisma.cashApprovalStep.findFirst({
      where: {
        transactionId: t.id,
        kind: t.approvalKind as any,
        attempt: t.approvalAttempt ?? 1,
        stepOrder: t.currentStepOrder,
      },
    });
  }

  /**
   * بتُّ خطوةٍ واحدةٍ من المسار: موافقةً أو رفضاً.
   *
   * ونقطةُ التسلسل هي الخطوةُ نفسُها: مُوقِّعانِ يَنقُران في اللحظة ذاتها لا
   * يَنفُذ منهما إلا من سبق إلى تبديلِ حالةِ الخطوة من PENDING، فلا يُحسَب
   * توقيعٌ مرتين ولا يُقفَز إلى خطوتين.
   *
   * والرصيدُ يُفحَص قبل استهلاكِ التوقيعِ الأخير لا بعده: فحصٌ بعدَه يَحرِق
   * موافقةً لا تُنفَّذ، فيَظهر الأمرُ مُوافَقاً عليه وهو واقف.
   */
  async markCeoSeen(id: string, user: { userId: string; permissions?: string[] }) {
    if (!user?.userId || !user.permissions?.includes(CEO_APPROVE_PERMISSION)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'صلاحية اطلاع المدير التنفيذي مطلوبة' });
    }
    await this.prisma.$transaction(async tx => {
      const row = await tx.cashTransaction.findUnique({ where: { id } });
      if (!row) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'الحركة غير موجودة' });
      if (row.transactionType !== 'DISBURSEMENT' || !row.needsCeoReview) {
        throw new BadRequestException({ code: 'CEO_REVIEW_NOT_REQUIRED', message: 'الأمر ما بيحتاج تسجيل اطلاع' });
      }
      const marked = await tx.cashTransaction.updateMany({
        where: { id, needsCeoReview: true, ceoSeenAt: null },
        data: { ceoSeenAt: new Date(), ceoSeenByUserId: user.userId },
      });
      if (marked.count === 0) return;
      const title = 'تم الاطلاع على أمر الصرف';
      const message = 'تم تسجيل اطلاع المدير التنفيذي على أمر الصرف الذي أنشأته';
      await tx.$executeRawUnsafe(
        `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
         VALUES (gen_random_uuid()::text, $1, 'GENERAL'::"users"."NotificationType", $2, $2, $3, $3, $4::jsonb, NOW())`,
        row.createdByUserId, title, message, JSON.stringify(this.notifData(row, 'CASH_CEO_SEEN')),
      );
    });
    return this.findOne(id, user.userId, user.permissions);
  }

  private modernOrder(id: string, tx: Prisma.TransactionClient = this.prisma) {
    return tx.cashTransaction.findUnique({
      where: { id }, include: { currency: true, cashBox: true, relatedCashBox: true },
    });
  }

  private async modernTurn(id: string, observed?: Awaited<ReturnType<TransactionsService['modernOrder']>>, recipientUserId?: string) {
    const row = observed ?? await this.modernOrder(id);
    if (!row) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'الحركة غير موجودة' });
    if (!row.recipientWorkflow || row.approvalKind !== 'DISBURSEMENT' || row.transactionType !== 'DISBURSEMENT') {
      throw new BadRequestException({ code: 'NO_OPEN_DISBURSEMENT_WORKFLOW', message: 'ما في مسار صرف جديد مفتوح على هالحركة' });
    }
    const pointer = await this.currentStep(row);
    this.assertDecided(pointer?.status === 'PENDING');
    if (row.status === 'PENDING_RECEIPT' && pointer?.approverRole === 'RECIPIENT' && recipientUserId) {
      const owned = await this.prisma.cashApprovalStep.findFirst({
        where: { transactionId: id, kind: 'DISBURSEMENT', attempt: pointer.attempt,
          approverRole: 'RECIPIENT', status: 'PENDING', assigneeUserId: recipientUserId },
      });
      if (!owned) throw new ForbiddenException({ code: 'NOT_YOUR_APPROVAL_TURN', message: 'هذه الحركة ليست بانتظار تأكيد استلامك' });
      return { row, step: owned };
    }
    return { row, step: pointer! };
  }

  private async lockModernTurn(
    tx: Prisma.TransactionClient, expected: Awaited<ReturnType<TransactionsService['modernTurn']>>,
  ) {
    await tx.$queryRaw`SELECT id FROM cashbox.cash_transactions WHERE id = ${expected.row.id} FOR UPDATE`;
    const current = await this.modernOrder(expected.row.id, tx);
    this.assertDecided(!!current && current.approvalKind === 'DISBURSEMENT'
      && current.approvalAttempt === expected.row.approvalAttempt
      && (expected.step.approverRole === 'RECIPIENT' || current.currentStepOrder === expected.row.currentStepOrder)
      && current.status === expected.row.status);
    return current!;
  }

  private async signModernStep(
    tx: Prisma.TransactionClient, id: string, userId: string, status: 'APPROVED' | 'REJECTED', notes?: string,
  ) {
    const result = await tx.cashApprovalStep.updateMany({
      where: { id, status: 'PENDING' },
      data: { status, reviewedBy: userId, reviewedAt: new Date(), notes: notes ?? null },
    });
    this.assertDecided(result.count === 1);
  }

  async approveWithChanges(id: string, notes: string, userId: string) {
    const { row, step } = await this.modernTurn(id);
    if (row.status !== 'PENDING_CEO_APPROVAL' || step.approverRole !== 'CEO'
      || !(await this.chain.isEligible('CEO', userId, row.createdByUserId))) {
      throw new ForbiddenException({ code: 'CEO_APPROVAL_REQUIRED', message: 'موافقة مع تعديل متاحة للمدير التنفيذي في خطوته فقط' });
    }
    await this.prisma.$transaction(async tx => {
      await this.lockModernTurn(tx, { row, step });
      await this.signModernStep(tx, step.id, userId, 'APPROVED', notes);
      const attempt = step.attempt + 1;
      await tx.cashApprovalStep.createMany({
        data: (['REVISION', 'FINANCE_OFFICER', 'ACCOUNTANT'] as const).map((approverRole, index) => ({
          transactionId: id, kind: 'DISBURSEMENT', attempt, stepOrder: index + 1, approverRole,
        })),
      });
      await tx.cashTransaction.update({
        where: { id }, data: { revisionNote: notes, approvalAttempt: attempt, currentStepOrder: 1 },
      });
    });
    await this.audit('CASHBOX_DISBURSEMENT_APPROVED_WITH_CHANGES', id, userId, row.cashBox.name, { notes, attempt: step.attempt });
    await this.notifyStepTurn(row, row.cashBox.name, 'REVISION', 'DISBURSEMENT', userId);
    return this.findOne(id, userId);
  }

  async reviseDisbursement(id: string, dto: ReviseDisbursementDto, userId: string) {
    const { row, step } = await this.modernTurn(id);
    if (row.createdByUserId !== userId || step.approverRole !== 'REVISION' || row.status !== 'PENDING_CEO_APPROVAL') {
      throw new ForbiddenException({ code: 'NOT_YOUR_REVISION_TURN', message: 'التعديل لمنشئ أمر الصرف بخطوة التعديل فقط' });
    }
    const hasRecipients = dto.targetEmployeeId !== undefined || dto.targetEmployeeIds !== undefined;
    if (hasRecipients && !this.employeeRecipientIds(dto).length) {
      throw new BadRequestException({ code: 'DISBURSEMENT_TARGET_REQUIRED', message: 'حدّد المستلم الجديد أو اترك حقول المستلمين كما هي' });
    }
    if (row.maintenanceRequestId && (hasRecipients || !row.amount.equals(dto.amount))) {
      throw new BadRequestException({
        code: 'MAINTENANCE_REVISION_AMOUNT_LINKED',
        message: 'مبلغ الصيانة ومستلمها مربوطان بالطلب المعتمد، ويمكن تعديل سبب الصرف فقط من الصندوق',
      });
    }
    const oldIds = this.employeeRecipientIds(row);
    const recipients = await this.employeeRecipients(
      hasRecipients ? dto : { targetEmployeeIds: oldIds },
      !row.maintenanceRequestId,
    );
    const customerId = hasRecipients ? null : row.customerId;
    await this.prisma.$transaction(async tx => {
      const current = await this.lockModernTurn(tx, { row, step });
      await tx.cashDisbursementRevision.create({
        data: {
          transactionId: id, oldAmount: current.amount, newAmount: dto.amount,
          oldReason: current.reason, newReason: dto.reason,
          oldTargetEmployeeIds: this.employeeRecipientIds(current), newTargetEmployeeIds: recipients.ids,
          oldCustomerId: current.customerId, newCustomerId: customerId, revisedByUserId: userId,
        },
      });
      await this.signModernStep(tx, step.id, userId, 'APPROVED');
      await this.addRecipientSteps(tx, id, step.attempt, 3, recipients.users);
      await tx.cashTransaction.update({
        where: { id },
        data: { amount: dto.amount, reason: dto.reason, ...recipients.data, customerId, currentStepOrder: 2 },
      });
    });
    await this.audit('CASHBOX_DISBURSEMENT_REVISED', id, userId, row.cashBox.name, { attempt: step.attempt });
    await this.notifyStepTurn({ ...row, amount: new Prisma.Decimal(dto.amount), reason: dto.reason }, row.cashBox.name,
      'FINANCE_OFFICER', 'DISBURSEMENT', userId);
    return this.findOne(id, userId);
  }

  private async decideModern(
    observed: NonNullable<Awaited<ReturnType<TransactionsService['modernOrder']>>>,
    userId: string, approved: boolean, reason?: string,
  ) {
    const id = observed.id;
    const { row, step } = await this.modernTurn(id, observed, userId);
    const role = step.approverRole;
    if (!(await this.chain.isEligible(role, userId, row.createdByUserId, step.assigneeUserId))) {
      throw new ForbiddenException({ code: 'NOT_YOUR_APPROVAL_TURN', message: 'هذه الخطوة لمستخدم آخر' });
    }
    if (role === 'REVISION' || (role === 'RECIPIENT' && !approved)) {
      throw new BadRequestException({ code: 'INVALID_DISBURSEMENT_ACTION', message: 'خطوة التعديل تُنجز بالحفظ، والاستلام بالتأكيد' });
    }
    const debit = approved && role === 'ACCOUNTANT';
    const closed = { approvalKind: null, approvalAttempt: null, currentStepOrder: null };
    const outcome = await this.prisma.$transaction(async tx => {
      if (debit) await this.lockLedger(tx);
      const current = await this.lockModernTurn(tx, { row, step });
      if (current.status !== (role === 'RECIPIENT' ? 'PENDING_RECEIPT' : 'PENDING_CEO_APPROVAL')) {
        throw new BadRequestException({ code: 'INVALID_DISBURSEMENT_STATE', message: 'حالة الصرف لا تسمح بتنفيذ الخطوة' });
      }
      if (debit && !current.cashBox.isActive) {
        throw new BadRequestException({ code: 'CASHBOX_INACTIVE', message: 'الصندوق غير فعّال' });
      }
      await this.signModernStep(tx, step.id, userId, approved ? 'APPROVED' : 'REJECTED', reason);
      const pending = { transactionId: id, kind: 'DISBURSEMENT' as const, attempt: step.attempt, status: 'PENDING' as const };
      const following = approved ? await tx.cashApprovalStep.findFirst({
        where: { ...pending, ...(role === 'RECIPIENT' ? { approverRole: 'RECIPIENT' } : { stepOrder: { gt: step.stepOrder } }) },
        orderBy: { stepOrder: 'asc' },
      }) : null;
      const recipients = debit && following ? await tx.cashApprovalStep.findMany({
        where: { ...pending, approverRole: 'RECIPIENT' }, orderBy: { stepOrder: 'asc' },
      }) : [];
      if (approved && !following && role !== 'ACCOUNTANT' && role !== 'RECIPIENT') this.assertDecided(false);
      if (debit && following && following.approverRole !== 'RECIPIENT') this.assertDecided(false);
      const money = debit ? await this.debitSnapshot(tx, current.cashBoxId, current.currencyId, current.amount) : {};
      const pointer = following ? { currentStepOrder: following.stepOrder } : closed;
      await tx.cashTransaction.update({
        where: { id },
        data: approved
          ? {
              ...pointer,
              ...(debit ? { ...money, status: following ? 'PENDING_RECEIPT' : 'COMPLETED',
                decidedByUserId: userId, decidedAt: new Date(), rejectReason: null }
                : role === 'RECIPIENT' && !following ? { status: 'COMPLETED' } : {}),
            }
          : { ...closed, status: 'REJECTED', decidedByUserId: userId, decidedAt: new Date(), rejectReason: reason ?? null },
      });
      if (current.maintenanceRequestId && (debit || !approved)) {
        await this.maintenance.onDecision(tx, current, debit ? 'COMPLETED' : 'REJECTED', userId, reason);
      }
      return { following, recipients };
    });

    await this.audit(approved ? 'CASHBOX_APPROVAL_STEP_APPROVED' : 'CASHBOX_APPROVAL_STEP_REJECTED', id, userId, row.cashBox.name, {
      kind: 'DISBURSEMENT', attempt: step.attempt, stepOrder: step.stepOrder, approverRole: role, reason: reason ?? null,
    });
    if (debit) {
      for (const recipient of outcome.recipients) {
        await this.notifyStepTurn(row, row.cashBox.name, 'RECIPIENT', 'DISBURSEMENT', userId, recipient.assigneeUserId);
      }
    } else if (role !== 'RECIPIENT' && outcome.following) {
      const next = outcome.following;
      await this.notifyStepTurn(row, row.cashBox.name, next.approverRole, 'DISBURSEMENT', userId, next.assigneeUserId);
    }
    if (debit || !approved) await this.notifyAfterDecision(row, 'DISBURSEMENT', step, null, approved, reason, userId);
    if (debit && row.maintenanceRequestId) await this.maintenance.notifyDisbursed(row.maintenanceRequestId);
    return this.findOne(id, userId);
  }

  private async decide(id: string, userId: string, approved: boolean, reason?: string) {
    const t = await this.prisma.cashTransaction.findUnique({
      where: { id },
      include: { currency: true, cashBox: true, relatedCashBox: true },
    });
    if (!t) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'الحركة غير موجودة' });

    const kind = (t as any).approvalKind as ApprovalKind | null;
    if (t.recipientWorkflow && kind === 'DISBURSEMENT') return this.decideModern(t, userId, approved, reason);
    if (!kind || !(t as any).currentStepOrder) {
      throw new BadRequestException({
        code: 'NO_OPEN_APPROVAL',
        message: 'ما في مسار موافقة مفتوح على هذا الأمر',
        details: { status: t.status },
      });
    }

    const step = await this.currentStep(t as any);
    if (!step || step.status !== 'PENDING') {
      throw new BadRequestException({
        code: 'APPROVAL_STEP_NOT_PENDING',
        message: 'الخطوة الحالية حُسمت للتوّ — راجعي حالة الأمر',
      });
    }

    const role = step.approverRole as ApproverRole;
    if (!(await this.chain.isEligible(role, userId, t.createdByUserId))) {
      throw new ForbiddenException({
        code: 'NOT_YOUR_APPROVAL_TURN',
        message: `هذه الخطوة لـ${this.chain.roleLabel(role)} (${this.chain.describeRoleSource(role)})`,
        details: { approverRole: role, stepOrder: step.stepOrder, kind },
      });
    }

    const amount = Number(t.amount);
    const isLast = step.stepOrder === LAST_STEP_ORDER;

    let balance: number | null = null;
    if (approved && isLast && kind === 'DISBURSEMENT') {
      balance = await this.cashBoxes.getBalance(t.cashBoxId, t.currencyId);
      if (balance < amount) {
        throw new BadRequestException({
          code: 'INSUFFICIENT_BALANCE',
          message: `رصيد الصندوق الحالي (${balance}) أقل من مبلغ الصرف المطلوب (${amount}) — تعذّرت الموافقة`,
        });
      }
    }

    const marked = await this.prisma.cashApprovalStep.updateMany({
      where: { id: step.id, status: 'PENDING' },
      data: {
        status: approved ? 'APPROVED' : 'REJECTED',
        reviewedBy: userId, reviewedAt: new Date(), notes: reason ?? null,
      },
    });
    this.assertDecided(marked.count === 1);

    // التاليةُ أولُ خطوةٍ لم تُوقَّع: خطوةُ المدير التنفيذي تكون موقَّعةً سلفاً في أوامر الصيانة
    const next = approved && !isLast
      ? (await this.prisma.cashApprovalStep.findFirst({
          where: {
            transactionId: id, kind: step.kind, attempt: step.attempt,
            stepOrder: { gt: step.stepOrder }, status: 'PENDING',
          },
          orderBy: { stepOrder: 'asc' },
        }))
      : null;

    const data: any = next
      ? { currentStepOrder: next.stepOrder }
      : approved && kind === 'DISBURSEMENT'
        ? {
            status: 'COMPLETED', approvalKind: null, approvalAttempt: null, currentStepOrder: null,
            decidedByUserId: userId, decidedAt: new Date(), rejectReason: null,
            // الرصيدُ المقروءُ للتوِّ هو عينُ «قبلها»: الأمرُ لم يُنفَّذ بعد فلا يَشمله
            balanceBefore: balance, balanceAfter: (balance as number) - amount,
          }
        : approved && kind === 'CANCELLATION'
          // الحالةُ CANCELLED وحدَها تُرجِع المبلغ: الرصيدُ يُحسَب من المنفَّذ، ولا
          // تُسجَّل حركةٌ معاكسةٌ فلا يَنتفخ السجلُّ بما لم يَحدث. ولقطةُ الرصيد
          // القديمةُ تبقى: هي شهادةٌ على ما جرى يومَ خرج المال، لا حالةٌ راهنة.
          ? {
              status: 'CANCELLED', approvalKind: null, approvalAttempt: null, currentStepOrder: null,
              decidedByUserId: userId, decidedAt: new Date(),
            }
          : kind === 'DISBURSEMENT'
            ? {
                status: 'REJECTED', approvalKind: null, approvalAttempt: null, currentStepOrder: null,
                decidedByUserId: userId, decidedAt: new Date(), rejectReason: reason ?? null,
              }
            // رفضُ الإلغاء يُبقي الأمرَ منفَّذاً كما كان: لا حالتُه تتبدَّل ولا
            // قرارُه الأول يُمحى. ويبقى `cancelReason` مكتوباً أنه طُلِب ورُفِض.
            : { approvalKind: null, approvalAttempt: null, currentStepOrder: null };

    // تُرَدُّ الخطوةُ كما كانت، فلا يَبقى توقيعٌ مُحتسَبٌ على مسارٍ لم يَتحرَّك
    const undoStep = () => this.prisma.cashApprovalStep.updateMany({
      where: { id: step.id },
      data: { status: 'PENDING', reviewedBy: null, reviewedAt: null, notes: null },
    }).catch(() => {});
    const advance = (db: any): Promise<{ count: number }> => db.cashTransaction.updateMany({
      where: { id, approvalKind: kind as any, currentStepOrder: step.stepOrder },
      data,
    });

    let advanced: { count: number };
    if (t.maintenanceRequestId && !next) {
      // القرارُ الأخيرُ على أمرِ صيانةٍ يُحرِّك الطلبَ معه في معاملةٍ واحدة
      const outcome = kind === 'DISBURSEMENT'
        ? (approved ? 'COMPLETED' : 'REJECTED')
        : (approved ? 'CANCELLED' : 'COMPLETED');
      try {
        advanced = await this.prisma.$transaction(async (tx) => {
          const res = await advance(tx);
          if (res.count === 1) await this.maintenance.onDecision(tx, t, outcome, userId, reason);
          return res;
        });
      } catch (e) {
        await undoStep();
        throw e;
      }
    } else {
      advanced = await advance(this.prisma);
    }
    if (advanced.count !== 1) {
      // تبدَّل حالُ الأمر بين قراءتنا وكتابتنا
      await undoStep();
      this.assertDecided(false);
    }

    await this.audit(
      approved ? 'CASHBOX_APPROVAL_STEP_APPROVED' : 'CASHBOX_APPROVAL_STEP_REJECTED',
      id, userId, t.cashBox.name,
      {
        kind, attempt: (t as any).approvalAttempt ?? 1,
        stepOrder: step.stepOrder, approverRole: role,
        amount: String(t.amount), currency: t.currency.code,
        reason: reason ?? null,
        outcome: next ? `انتقل إلى الخطوة ${next.stepOrder}` : (data.status ?? 'بقي كما هو'),
        ...(balance !== null ? { balanceAtApproval: balance } : {}),
      },
    );

    await this.notifyAfterDecision(
      t as any, kind, step, (next?.approverRole as ApproverRole) ?? null, approved, reason, userId,
    );
    if (t.maintenanceRequestId && approved && !next && kind === 'DISBURSEMENT') {
      await this.maintenance.notifyDisbursed(t.maintenanceRequestId);
    }
    // بمنظور الفاعل: من جَمَع منصبين يَعرف من الردِّ أن الدورَ صار إليه مرةً
    // أخرى، فلا يَنتظر إشعاراً ليُكمِل ما هو واقفٌ عليه
    return this.findOne(id, userId);
  }

  /**
   * الإشعارُ بعد كل قرار: إمّا «صار دورك» لمن بعده، وإمّا خبرُ النهاية لمن يَعنيه.
   *
   * ومن وقَّع قبلَ الرفضِ يُخبَر به: وقَّع على مالٍ لم يَخرج، فسكوتُنا يَجعله
   * يَحسَب أنه خرج.
   */
  private async notifyAfterDecision(
    t: any, kind: ApprovalKind,
    step: { id: string; stepOrder: number; attempt: number; approverRole: string },
    nextRole: ApproverRole | null, approved: boolean, reason: string | undefined, actorUserId: string,
  ) {
    const boxName = t.cashBox?.name ?? '';
    const money = this.money(t.amount, t.currency.code);
    const rejectedByRole = this.chain.roleLabel(step.approverRole);

    if (nextRole) {
      await this.notifyStepTurn(t, boxName, nextRole, kind, actorUserId);
      return;
    }

    // من سبق فوقَّع على هذه المحاولة — ليُخبَر بما انتهت إليه
    const prior = await this.prisma.cashApprovalStep.findMany({
      where: {
        transactionId: t.id, kind: kind as any, attempt: step.attempt,
        stepOrder: { lt: step.stepOrder }, reviewedBy: { not: null },
      },
      select: { reviewedBy: true },
    }).catch(() => [] as Array<{ reviewedBy: string | null }>);

    const audience = new Set<string>(
      [t.createdByUserId, t.cancelRequestedByUserId, ...prior.map((p) => p.reviewedBy)]
        .filter(Boolean) as string[],
    );
    audience.delete(actorUserId);

    const [type, title, body] = approved && kind === 'DISBURSEMENT'
      ? ['CASH_DISBURSEMENT_APPROVED', 'اكتملت موافقات الصرف ونُفِّذ',
         `نُفِّذ صرف ${money} من ${boxName} بعد توقيع المحاسب`]
      : approved
        ? ['CASH_CANCELLATION_APPROVED', 'أُلغي أمر الصرف',
           `أُلغي أمر صرف ${money} من ${boxName} ورجع المبلغ للصندوق`]
        : kind === 'DISBURSEMENT'
          ? ['CASH_DISBURSEMENT_REJECTED', 'رُفض طلب الصرف',
             `رُفض صرف ${money} من ${boxName} عند خطوة ${rejectedByRole}. السبب: ${reason ?? '—'}`]
          : ['CASH_CANCELLATION_REJECTED', 'رُفض إلغاء أمر الصرف',
             `رُفض إلغاء صرف ${money} من ${boxName} عند خطوة ${rejectedByRole} — الأمر باقٍ منفَّذاً. السبب: ${reason ?? '—'}`];

    for (const u of audience) await this.notify(u, t, type, title, body);
  }

  /** موافقةٌ على الخطوة الواقفِ عليها المسار — أيُّ خطوةٍ كانت. */
  approveStep(id: string, userId: string) {
    return this.decide(id, userId, true);
  }

  /** رفضٌ للخطوة الواقفِ عليها المسار، بسببٍ مكتوب. */
  rejectStep(id: string, reason: string, userId: string) {
    return this.decide(id, userId, false, reason);
  }

  // الاسمانِ القديمان يَبقيان عاملين: الواجهةُ تُناديهما، وتغييرُ المسار لا
  // يَقتضي كسرَ ما يَعمل. وهما الآن بتُّ الخطوةِ الحالية أيَّةً كانت — ومن ليس
  // دورُه يُرَدّ برسالةٍ تُسمِّي صاحبَ الدور.
  ceoApprove(id: string, userId: string) {
    return this.decide(id, userId, true);
  }

  ceoReject(id: string, reason: string, userId: string) {
    return this.decide(id, userId, false, reason);
  }

  /**
   * طلبُ إلغاءِ أمرِ صرفٍ نُفِّذ — يَمشي على المسار نفسِه بسببٍ مكتوب.
   *
   * والحالةُ تبقى `COMPLETED` طولَ المسار: المالُ خرج فعلاً، فعدُّه عائداً قبل
   * أن يُقَرَّ الإلغاءُ يُظهِر في الصندوق رصيداً ليس فيه فيُصرَف مرتين.
   */
  async requestCancellation(id: string, reason: string, userId: string) {
    const t = await this.prisma.cashTransaction.findUnique({
      where: { id }, include: { currency: true, cashBox: true },
    });
    if (!t) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'الحركة غير موجودة' });
    if (t.transactionType !== 'DISBURSEMENT') {
      throw new BadRequestException({
        code: 'NOT_A_DISBURSEMENT', message: 'مسار الإلغاء لأوامر الصرف فقط',
      });
    }
    if ((t as any).approvalKind) {
      throw new BadRequestException({
        code: 'APPROVAL_ALREADY_OPEN',
        message: 'في مسار موافقة مفتوح على هذا الأمر — يُحسَم قبل طلب الإلغاء',
        details: { approvalKind: (t as any).approvalKind, currentStepOrder: (t as any).currentStepOrder },
      });
    }
    if (t.status !== 'COMPLETED') {
      throw new BadRequestException({
        code: 'TRANSACTION_NOT_COMPLETED',
        message: `أمرٌ حالتُه ${t.status} لا يُلغى بالمسار — المعلَّقُ يُسحَب، والمرفوضُ والملغيُّ انتهى`,
      });
    }
    // صاحبُ الطلب يَرجع عن أمره، ومن يَملك إدارةَ الصناديق يَرجع عن أمرِ غيره:
    // من انتقل أو غاب لا يَبقى أمرُه الخاطئُ قائماً لأنه وحدَه من يَلغيه
    const isRequester = t.createdByUserId === userId;
    if (!isRequester && !(await this.hasPermission(userId, ADMIN_PERMISSION))) {
      throw new ForbiddenException({
        code: 'NOT_REQUESTER',
        message: 'طلب الإلغاء لصاحب الأمر، أو لمن يملك إدارة الصناديق',
      });
    }

    const attempt = await this.chain.nextAttempt(id, 'CANCELLATION');
    const first = APPROVAL_CHAIN[0];

    await this.prisma.$transaction(async (tx) => {
      const opened = await tx.cashTransaction.updateMany({
        where: { id, status: 'COMPLETED', approvalKind: null },
        data: {
          approvalKind: 'CANCELLATION', approvalAttempt: attempt, currentStepOrder: first.stepOrder,
          cancelReason: reason, cancelRequestedByUserId: userId, cancelRequestedAt: new Date(),
        },
      });
      if (opened.count !== 1) {
        throw new BadRequestException({
          code: 'APPROVAL_ALREADY_OPEN',
          message: 'تبدّلت حالة الأمر للتوّ — راجعيها قبل طلب الإلغاء',
        });
      }
      await this.chain.createSteps(tx, id, 'CANCELLATION', attempt);
      if (t.maintenanceRequestId) {
        await this.maintenance.onDecision(tx, t, 'CANCELLATION_PENDING', userId, reason);
      }
    });

    await this.audit('CASHBOX_CANCELLATION_REQUESTED', id, userId, t.cashBox.name, {
      amount: String(t.amount), currency: t.currency.code, reason, attempt,
      chain: APPROVAL_CHAIN.map((s) => s.approverRole),
    });
    await this.notifyStepTurn(
      { ...(t as any), reason }, t.cashBox.name, first.approverRole, 'CANCELLATION', userId,
    );
    // بمنظور الفاعل: من جَمَع منصبين يَعرف من الردِّ أن الدورَ صار إليه مرةً
    // أخرى، فلا يَنتظر إشعاراً ليُكمِل ما هو واقفٌ عليه
    return this.findOne(id, userId);
  }

  // سحبُ الطلب قبل البتّ فيه، ولصاحبه وحدَه: من طَلَب هو من يَرجع عن طلبه،
  // وما بعد القرار ليس سحباً بل نقضٌ له
  async cancel(id: string, userId: string) {
    const t = await this.prisma.cashTransaction.findUnique({
      where: { id }, include: { currency: true, cashBox: true },
    });
    if (!t) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'الحركة غير موجودة' });
    if (t.createdByUserId !== userId) {
      throw new ForbiddenException({ code: 'NOT_REQUESTER', message: 'الإلغاء لصاحب الطلب فقط' });
    }
    if (t.transactionType === 'DISBURSEMENT' && t.recipientWorkflow && t.status === 'PENDING_RECEIPT') {
      throw new BadRequestException({ code: 'DISBURSEMENT_ALREADY_PAID', message: 'المبلغ انخصم وهو بانتظار إثبات الاستلام' });
    }
    if (t.status !== 'PENDING_CEO_APPROVAL' && t.status !== 'PENDING_RECEIPT') {
      throw new BadRequestException({
        code: 'TRANSACTION_NOT_PENDING',
        // أمرٌ نُفِّذ وخرج مالُه لا يُسحَب بل يُلغى بمسارٍ وسبب
        message: t.status === 'COMPLETED'
          ? 'الأمر نُفِّذ وخرج مبلغُه — إلغاؤه يكون بطلب إلغاء على مسار الموافقات (cancel-request) بسببٍ مكتوب'
          : 'ما يمكن إلغاء حركة حُسمت أو نُفّذت',
      });
    }
    // سحبُ طلبٍ لم يُنفَّذ يُقفِل مسارَه. وخطواتُه الباقيةُ تبقى PENDING كما هي:
    // سجلٌّ لأنها لم تُبلَغ أصلاً، و`approvalKind = null` هو الدليلُ أن المسارَ
    // أُقفِل — فلا يُمحى شيءٌ ولا يُكتَب قرارٌ لم يَتَّخذه أحد.
    const withdrawal = {
      status: 'CANCELLED' as const, decidedByUserId: userId, decidedAt: new Date(),
      approvalKind: null, approvalAttempt: null, currentStepOrder: null,
    };
    const ok = t.maintenanceRequestId
      ? await this.prisma.$transaction(async (tx) => {
          const res = await tx.cashTransaction.updateMany({ where: { id, status: t.status }, data: withdrawal });
          if (res.count === 1) await this.maintenance.onDecision(tx, t, 'WITHDRAWN', userId);
          return res.count === 1;
        })
      : await this.transitionGuarded(id, t.status as TxStatus, withdrawal);
    this.assertDecided(ok);
    await this.audit('CASHBOX_TRANSACTION_CANCELLED', id, userId, t.cashBox.name, {
      amount: String(t.amount), currency: t.currency.code, fromStatus: t.status,
      withdrawnAtStep: (t as any).currentStepOrder ?? null,
    });
    // بمنظور الفاعل: من جَمَع منصبين يَعرف من الردِّ أن الدورَ صار إليه مرةً
    // أخرى، فلا يَنتظر إشعاراً ليُكمِل ما هو واقفٌ عليه
    return this.findOne(id, userId);
  }

  // ── تأكيد الاستلام ────────────────────────────────────────────────────────

  private async assertMayConfirm(t: { transactionType: string; cashBoxId: string; relatedCashBoxId: string | null }, userId: string) {
    const receiving = this.receivingBoxId(t);
    if (!receiving) {
      throw new BadRequestException({
        code: 'NOT_AN_INCOMING_TRANSACTION', message: 'هذه الحركة ما إلها صندوق مستلِم',
      });
    }
    const custodian = await this.cashBoxes.custodianUserId(receiving).catch(() => null);
    if (custodian && custodian === userId) return receiving;
    // غيابُ صاحب الصندوق لا يَحبس المالَ: الصلاحيةُ الإدارية تُقِرُّ نيابةً عنه
    if (await this.hasPermission(userId, ADMIN_PERMISSION)) return receiving;
    throw new ForbiddenException({
      code: 'NOT_CUSTODIAN', message: 'تأكيد الاستلام لصاحب الصندوق المستلِم فقط',
    });
  }

  async confirmReceipt(id: string, userId: string) {
    const t = await this.loadPending(id, 'PENDING_RECEIPT');
    await this.assertMayConfirm(t, userId);
    // يُحسَب قبل تغيير الحالة: الطرفُ المستلِمُ لا يَشمل الحركةَ ما لم تكتمل
    const snapshot = await this.completionSnapshot(t);
    const ok = await this.transitionGuarded(id, 'PENDING_RECEIPT', {
      status: 'COMPLETED', decidedByUserId: userId, decidedAt: new Date(), rejectReason: null,
      ...snapshot,
    });
    this.assertDecided(ok);

    await this.audit('CASHBOX_RECEIPT_CONFIRMED', id, userId, t.cashBox.name, {
      amount: String(t.amount), currency: t.currency.code, transactionType: t.transactionType,
    });
    if (t.createdByUserId !== userId) {
      await this.notify(
        t.createdByUserId, t, 'CASH_RECEIPT_CONFIRMED',
        'تم تأكيد الاستلام',
        `أُكِّد استلام ${this.money(t.amount, t.currency.code)}`,
      );
    }
    // بمنظور الفاعل: من جَمَع منصبين يَعرف من الردِّ أن الدورَ صار إليه مرةً
    // أخرى، فلا يَنتظر إشعاراً ليُكمِل ما هو واقفٌ عليه
    return this.findOne(id, userId);
  }

  // «لم يصل». وأثرُه يَقع من تلقائه: التسليمُ والتعبئةُ كان المبلغُ خارجاً من
  // المرسِل فيَعود إليه بمجرَّد أن تصير الحالةُ رفضاً، والقبضُ لم يَدخل أصلاً
  // فتَسقط حركتُه. لا حركةَ معاكسةَ تُسجَّل، فلا يَنتفخ السجلُّ بما لم يَحدث.
  async rejectReceipt(id: string, reason: string, userId: string) {
    const t = await this.loadPending(id, 'PENDING_RECEIPT');
    await this.assertMayConfirm(t, userId);
    const ok = await this.transitionGuarded(id, 'PENDING_RECEIPT', {
      status: 'REJECTED', decidedByUserId: userId, decidedAt: new Date(), rejectReason: reason,
    });
    this.assertDecided(ok);

    await this.audit('CASHBOX_RECEIPT_REJECTED', id, userId, t.cashBox.name, {
      amount: String(t.amount), currency: t.currency.code, transactionType: t.transactionType, reason,
    });
    if (t.createdByUserId !== userId) {
      const returned = t.transactionType === 'RECEIPT'
        ? 'وأُلغيت الحركة'
        : 'ورجع المبلغ للصندوق المرسِل';
      await this.notify(
        t.createdByUserId, t, 'CASH_RECEIPT_REJECTED',
        'رُفض تأكيد الاستلام',
        `لم يُستلَم ${this.money(t.amount, t.currency.code)} — ${returned}. السبب: ${reason}`,
      );
    }
    // بمنظور الفاعل: من جَمَع منصبين يَعرف من الردِّ أن الدورَ صار إليه مرةً
    // أخرى، فلا يَنتظر إشعاراً ليُكمِل ما هو واقفٌ عليه
    return this.findOne(id, userId);
  }

  // ── العرض ─────────────────────────────────────────────────────────────────

  async findOne(id: string, viewerUserId?: string, viewerPermissions?: string[]) {
    const t = await this.prisma.cashTransaction.findUnique({
      where: { id },
      include: { currency: true, cashBox: true, relatedCashBox: true, revisions: { orderBy: { createdAt: 'asc' } } },
    });
    if (!t) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'الحركة غير موجودة' });
    const [enriched] = await this.withActorNames([t], viewerUserId, viewerPermissions);
    return enriched;
  }

  /**
   * صفحةُ أمرٍ واحد، لمن يَحقُّ له فتحُها.
   *
   * ولا تُحجَب بصلاحيةِ قراءةِ الحركات وحدَها: المسؤولُ المالي والمحاسبُ يُشعَران
   * بأمرٍ ويُطلَب منهما قرارٌ فيه، ومن لا يَقدر على فتحِ ما يُشعَر به لا يُقرِّر.
   * فالإذنُ هنا صفةٌ في العلاقة بالأمر لا صلاحيةٌ عامّة: طالبُه، أو طرفٌ في
   * مساره، أو من وقَّع فيه، أو أمينُ صندوقه، أو صاحبُ الصلاحية العامة.
   */
  async findOneForViewer(id: string, user: { userId: string; permissions?: string[] }) {
    const permissions = user?.permissions ?? [];
    const t: any = await this.findOne(id, user?.userId, permissions);
    if (permissions.includes('cashbox.transactions.read')) return t;
    if (!user?.userId) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'لا تملك إذن قراءة هذا الأمر' });
    }
    if (t.createdByUserId === user.userId) return t;
    if (t.cancelRequestedByUserId === user.userId) return t;
    if (t.needsCeoReview && t.transactionType === 'DISBURSEMENT' && permissions.includes(CEO_APPROVE_PERMISSION)) return t;
    if (t.recipientWorkflow && t.transactionType === 'DISBURSEMENT' && !t.maintenanceRequestId) {
      const recipients = await this.chain.resolveRecipientEmployees(this.employeeRecipientIds(t));
      if (recipients.some(recipient => recipient.userId === user.userId)) return t;
    }
    if ((t.approvalSteps ?? []).some((s: any) => s.reviewedBy === user.userId)) return t;
    if (t.approvalKind && await this.chain.isAnyChainRole(user.userId, t.createdByUserId)) return t;
    const custodian = await this.cashBoxes.custodianUserId(t.cashBoxId).catch(() => null);
    if (custodian && custodian === user.userId) return t;

    throw new ForbiddenException({
      code: 'TRANSACTION_NOT_YOURS',
      message: 'لا تملك إذن قراءة هذا الأمر — لست طالبَه ولا طرفاً في مساره ولا أمينَ صندوقه',
    });
  }

  /**
   * الأوامرُ الواقفةُ على هذا المستخدم الآن — صندوقُه هو.
   *
   * ولا يَكفي الإشعارُ عنها: من أغلق إشعارَه أو قرأه على عجلٍ لا يبقى له طريقٌ
   * إلى ما ينتظره، فيَقف أمرٌ لا لأن أحداً رفضه بل لأن أحداً لم يَجده.
   */
  async pendingMyApproval(userId: string) {
    const eligibleRoles = (await Promise.all(
      (['FINANCE_OFFICER', 'CEO', 'ACCOUNTANT'] as const).map(async role =>
        await this.chain.isEligible(role, userId, '') ? role : null),
    )).filter((role): role is NonNullable<typeof role> => role !== null);
    const current = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT t.id FROM cashbox.cash_transactions t
       JOIN cashbox.cash_approval_steps s ON s."transactionId" = t.id
          AND s.kind = t."approvalKind" AND s.attempt = COALESCE(t."approvalAttempt", 1)
          AND (s."stepOrder" = t."currentStepOrder" OR (t.status = 'PENDING_RECEIPT' AND s."approverRole"::text = 'RECIPIENT'))
          AND s.status = 'PENDING'
       WHERE s."approverRole"::text = ANY($2::text[])
          OR (s."approverRole"::text IN ('REQUESTER','REVISION') AND t."createdByUserId" = $1)
          OR (s."approverRole"::text = 'RECIPIENT' AND s."assigneeUserId" = $1)
       ORDER BY t."createdAt" ASC, t.id ASC LIMIT 200`,
      userId, eligibleRoles,
    );
    const open = await this.prisma.cashTransaction.findMany({
      where: { id: { in: current.map(row => row.id) } },
      include: { currency: true, cashBox: true, relatedCashBox: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (!open.length) return { items: [], total: 0 };

    const enriched = await this.withActorNames(open, userId);
    const items = enriched.filter(t => t.isMyTurn || t.canRevise);
    return { items, total: items.length };
  }

  // أسماءُ الطالب والحاسم تُحَلُّ دفعةً واحدة للصفحة كلِّها، لا استعلاماً لكل سطر
  private async withActorNames<T extends { id: string; createdByUserId: string; decidedByUserId: string | null }>(
    rows: T[],
    viewerUserId?: string,
    viewerPermissions?: string[],
  ) {
    // خطواتُ الصفحة كلِّها باستعلامٍ واحد، ومعها من وقَّعها ليُحَلَّ اسمُه مع الباقين
    const stepsByTx = await this.chain.stepsByTransaction(rows.map((r) => r.id));
    const stepReviewers = [...stepsByTx.values()].flat().map((s: any) => s.reviewedBy);

    const userIds = [...new Set([
      ...rows.flatMap((r) => [r.createdByUserId, r.decidedByUserId, (r as any).cancelRequestedByUserId, (r as any).ceoSeenByUserId]),
      ...stepReviewers,
    ].filter(Boolean))] as string[];
    let nameByUserId = new Map<string, string>();
    if (userIds.length > 0) {
      const found = await this.prisma.$queryRawUnsafe<Array<{ userId: string; name: string | null }>>(
        `SELECT e."userId",
                TRIM(REGEXP_REPLACE(COALESCE(e."firstNameAr",'') || ' ' || COALESCE(e."lastNameAr",''), '\\s+', ' ', 'g')) AS name
         FROM users.employees e
         WHERE e."userId" = ANY($1::text[]) AND e."deletedAt" IS NULL`,
        userIds,
      ).catch(() => [] as Array<{ userId: string; name: string | null }>);
      nameByUserId = new Map(found.filter((f) => f.name?.trim()).map((f) => [f.userId, f.name!.trim()]));
    }
    // اسمُ العميل مع الحركة: `customerId` وحدَه معرِّفٌ لا يُقرَأ، فتَضطرّ الواجهةُ
    // إلى نداءٍ لكلِّ سطر. ويُحلّ للصرف والقبض جميعاً — المعرِّفُ هو هو فيهما.
    const customerIds = [...new Set(rows.map((r: any) => r.customerId).filter(Boolean))] as string[];
    let nameByCustomerId = new Map<string, string>();
    if (customerIds.length) {
      const found = await this.prisma.$queryRawUnsafe<Array<{ id: string; name: string | null }>>(
        `SELECT id, name FROM referrals.customers
         WHERE id = ANY($1::text[]) AND "deletedAt" IS NULL`,
        customerIds,
      ).catch(() => [] as Array<{ id: string; name: string | null }>);
      nameByCustomerId = new Map(found.filter((f) => f.name?.trim()).map((f) => [f.id, f.name!.trim()]));
    }

    // «هل الدورُ دوري» — يُحسَب للصفحة كلِّها بفحصٍ واحدٍ لكل دورٍ قائم، لا
    // بفحصٍ لكل سطر. وبغيره تَعرض الواجهةُ زرَّ موافقةٍ يُرَدُّ عند النقر، أو
    // تَحجبه عن صاحبه فيَقف الأمرُ وهو ينتظره.
    const employeeIds = [...new Set(rows.flatMap(r => this.employeeRecipientIds(r as any)))];
    const employees = employeeIds.length ? await this.prisma.$queryRaw<Array<{ id: string; firstNameAr: string; lastNameAr: string }>>`
      SELECT id, "firstNameAr", "lastNameAr" FROM users.employees
      WHERE id = ANY(${employeeIds}::text[])
    ` : [];
    const employeeById = new Map(employees.map(employee => [employee.id, employee]));
    const canReview = !!viewerUserId && rows.some((r: any) => r.needsCeoReview) &&
      (viewerPermissions ? viewerPermissions.includes(CEO_APPROVE_PERMISSION) : await this.hasPermission(viewerUserId, CEO_APPROVE_PERMISSION));
    const myRoles = new Set<string>();
    if (viewerUserId) {
      const openRoles = new Map<string, string>(); // role → requesterUserId (أيُّ واحدٍ يكفي لغير REQUESTER)
      for (const r of rows as any[]) {
        if (!r.approvalKind || !r.currentStepOrder) continue;
        const step = (stepsByTx.get(r.id) ?? []).find((s: any) =>
          s.kind === r.approvalKind && s.attempt === (r.approvalAttempt ?? 1)
          && s.stepOrder === r.currentStepOrder && s.status === 'PENDING');
        if (step) openRoles.set(step.approverRole, r.createdByUserId);
      }
      for (const [role, requester] of openRoles) {
        // REQUESTER يُفحَص بالمطابقة المباشرة، فلا يُخلَط بين طالبٍ وطالب
        if (role === 'REQUESTER' || role === 'REVISION' || role === 'RECIPIENT') continue;
        if (await this.chain.isEligible(role as ApproverRole, viewerUserId, requester)) myRoles.add(role);
      }
    }

    return rows.map((r) => {
      const steps = (stepsByTx.get(r.id) ?? []).map((s: any) => ({
        ...s,
        approverRoleLabel: this.chain.roleLabel(s.approverRole),
        reviewedByName: s.reviewedBy ? nameByUserId.get(s.reviewedBy) ?? null : null,
      }));
      const row = r as any;
      const current = row.approvalKind && row.currentStepOrder
        ? steps.find((s: any) =>
            s.kind === row.approvalKind && s.attempt === (row.approvalAttempt ?? 1)
            && s.stepOrder === row.currentStepOrder) ?? null
        : null;
      const pending = current?.status === 'PENDING';
      const role = current?.approverRole;
      const isMyTurn = !!(viewerUserId && pending && role !== 'REVISION'
        && (role === 'RECIPIENT' ? steps.some((s: any) => s.kind === 'DISBURSEMENT'
          && s.attempt === row.approvalAttempt && s.approverRole === 'RECIPIENT'
          && s.status === 'PENDING' && s.assigneeUserId === viewerUserId)
          : role === 'REQUESTER' ? row.createdByUserId === viewerUserId : myRoles.has(role)));
      const canRevise = !!(viewerUserId && row.recipientWorkflow && pending && role === 'REVISION'
        && row.createdByUserId === viewerUserId);
      const targetEmployees = this.employeeRecipientIds(row)
        .map(id => employeeById.get(id)).filter((employee): employee is NonNullable<typeof employee> => !!employee);

      return {
        ...r,
        requestedByName: nameByUserId.get(r.createdByUserId) ?? null,
        decidedByName: r.decidedByUserId ? nameByUserId.get(r.decidedByUserId) ?? null : null,
        cancelRequestedByName: row.cancelRequestedByUserId
          ? nameByUserId.get(row.cancelRequestedByUserId) ?? null
          : null,
        customer: row.customerId
          ? { id: row.customerId, name: nameByCustomerId.get(row.customerId) ?? null }
          : null,
        approvalSteps: steps,
        currentStep: current,
        isMyTurn,
        canMarkSeen: !!(canReview && row.needsCeoReview && !row.ceoSeenAt),
        ceoSeenAt: row.ceoSeenAt ?? null,
        ceoSeenByName: nameByUserId.get(row.ceoSeenByUserId) ?? null,
        canApproveWithChanges: !!(row.recipientWorkflow && row.approvalKind === 'DISBURSEMENT' && role === 'CEO' && isMyTurn),
        canRevise,
        revisionNote: row.revisionNote ?? null,
        targetEmployees,
        recipientConfirmationPending: !!(role === 'RECIPIENT' && pending),
      };
    });
  }

  // الحاويةُ تعمل بالتوقيت العالمي والعملُ على ساعةٍ تَسبقه بثلاث، فيومٌ يُطلَب
  // بغير تثبيتٍ على توقيت العمل يُسقِط ثلاثاً من ساعاته الأولى ويَضُمُّ ثلاثاً من
  // اليوم الذي قبله — فحركةٌ سُجِّلت 00:30 تُحسَب على اليوم السابق.
  //
  // والطرفان داخلان: dateTo يمتدُّ إلى آخر لحظةٍ في يومه، وإلا سقط ذلك اليومُ كلُّه
  // لأن التاريخَ وحدَه يعني منتصفَ ليله. ويومٌ واحد يُطلَب بإرسال التاريخ نفسِه فيهما.
  private assertRealDay(raw?: string, d?: Date) {
    if (!raw || !d) return;
    const parts = isNaN(d.getTime()) ? [] : new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(d);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    if (`${part('year')}-${part('month')}-${part('day')}` !== raw) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: `تاريخ غير موجود: ${raw} — تأكّدي من اليوم والشهر`,
      });
    }
  }

  private buildCreatedAtRange(dateFrom?: string, dateTo?: string) {
    if (!dateFrom && !dateTo) return undefined;
    const BUSINESS_UTC_OFFSET = '+03:00';
    const range: { gte?: Date; lte?: Date } = {};
    if (dateFrom) range.gte = new Date(`${dateFrom}T00:00:00.000${BUSINESS_UTC_OFFSET}`);
    if (dateTo) range.lte = new Date(`${dateTo}T23:59:59.999${BUSINESS_UTC_OFFSET}`);
    // يومٌ لا وجودَ له (2026-02-31) لا يُنتِج تاريخاً غيرَ صالح: يُدوَّر إلى الثالث
    // من آذار بلا إشارة، فيُرَدُّ للسائل مدىً لم يَطلبه ويَحسَبه جوابَ سؤاله.
    // فيُصاغ التاريخُ رجوعاً إلى يومه بتوقيت العمل ويُقارَن بما أُرسِل.
    this.assertRealDay(dateFrom, range.gte);
    this.assertRealDay(dateTo, range.lte);
    if (range.gte && range.lte && range.gte > range.lte) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'dateFrom بعد dateTo — ما في مدى بينهما',
      });
    }
    return range;
  }

  async list(query: ListTransactionsQueryDto, viewer?: { userId?: string; permissions?: string[] }) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const where: any = {};
    if (query.cashBoxId) where.OR = [{ cashBoxId: query.cashBoxId }, { relatedCashBoxId: query.cashBoxId }];
    // جزءٌ من السبب لا مطابقةٌ تامّة: السببُ جملةٌ يَكتبها الناسُ بصيغٍ شتّى،
    // فالمطابقةُ التامّة لا تُخرِج شيئاً. وبلا تمييزِ حالةِ الأحرف.
    if (query.reason && query.reason.trim()) {
      where.reason = { contains: query.reason.trim(), mode: 'insensitive' };
    }
    if (query.transactionType) where.transactionType = query.transactionType;
    if (query.status) where.status = query.status;
    // المرجعُ يُنقَل بالكلام فيُكتَب بحالةِ أحرفٍ مختلفة، ويُذكَر جزؤه الأخير وحدَه
    if (query.search && query.search.trim()) {
      where.referenceNumber = { contains: query.search.trim(), mode: 'insensitive' };
    }
    const createdAtRange = this.buildCreatedAtRange(query.dateFrom, query.dateTo);
    if (createdAtRange) where.createdAt = createdAtRange;

    const [items, total] = await Promise.all([
      this.prisma.cashTransaction.findMany({
        where,
        include: { currency: true, cashBox: true, relatedCashBox: true },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.cashTransaction.count({ where }),
    ]);
    // رصيدُ الطرف المقابل رصيدُ صندوقٍ آخر. فأمينُ الفرعيِّ يرى حركتَه ولا يرى
    // ما في الرئيسي قبلها وبعدها — وذلك ما تحجبه صلاحيةُ قراءة الصناديق.
    const named = await this.withActorNames(items, viewer?.userId, viewer?.permissions);
    const maySeeOtherBoxes = (viewer?.permissions ?? []).includes('cashbox.boxes.read');
    const visible = maySeeOtherBoxes
      ? named
      : named.map((t: any) => ({ ...t, counterpartBalanceBefore: null, counterpartBalanceAfter: null }));

    return {
      items: visible,
      page, limit, total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }
}
