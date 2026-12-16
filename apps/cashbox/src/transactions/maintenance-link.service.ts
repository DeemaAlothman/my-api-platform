import { Injectable, BadRequestException, ConflictException, NotFoundException, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** حالُ أمر الصرف كما يُكتَب على طلب الصيانة في `details.cashDisbursement.status` */
export type MaintenanceCashStatus =
  | 'PENDING_APPROVAL'      // أُنشئ الأمرُ وينتظر التواقيع — لم يُسحَب شيء
  | 'COMPLETED'             // سُحب المبلغ
  | 'REJECTED'              // رُفض — يُعاد الصرفُ بأمرٍ جديد
  | 'WITHDRAWN'             // سحبه أمينُ الصندوق قبل التنفيذ
  | 'CANCELLATION_PENDING'  // سُحب المبلغ، وطُلب إلغاءُ الأمر
  | 'CANCELLED';            // أُلغي ورجع المبلغُ للصندوق

export interface MaintenanceRow {
  id: string;
  requestNumber: string;
  status: string;
  details: any;
}

/**
 * طرفُ الصندوق من طلب الصيانة.
 *
 * المساران منفصلان ولا يلتقيان إلا هنا: صرفُ أمينِ الصندوق. وكلُّ كتابةٍ على الطلب
 * تقع في معاملةِ حركة الصندوق نفسِها (`tx`)، فلا يوجد مالٌ خرج والطلبُ لا يعلم، ولا
 * طلبٌ انتقل والمالُ في مكانه. وسطرُ الطلب يُقفَل (`FOR UPDATE`) قبل أيِّ قرارٍ عليه.
 */
@Injectable()
export class MaintenanceLinkService {
  private readonly logger = new Logger(MaintenanceLinkService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** الطلبُ كما هو الآن. ومع `lock` يُقفَل سطرُه حتى نهاية المعاملة. */
  async find(db: any, requestId: string, lock = false): Promise<MaintenanceRow> {
    const rows: MaintenanceRow[] = await db.$queryRawUnsafe(
      `SELECT id, "requestNumber", status::text AS status, details
       FROM requests.requests
       WHERE id = $1 AND type::text = 'MAINTENANCE' AND "deletedAt" IS NULL
       ${lock ? 'FOR UPDATE' : ''}`,
      requestId,
    );
    if (!rows[0]) throw new NotFoundException({ code: 'MAINTENANCE_NOT_FOUND', message: 'طلب الصيانة غير موجود' });
    return { ...rows[0], details: rows[0].details ?? {} };
  }

  /** هل الطلبُ جاهزٌ للصرف، وبكم وبأيِّ عملة. يُستدعى مرتين: قبل المعاملة، وداخلها على سطرٍ مقفل. */
  assertPayable(r: MaintenanceRow): { amount: number; currencyId: string } {
    if (r.status !== 'PENDING_CASHBOX') {
      throw new BadRequestException({ code: 'MAINTENANCE_NOT_PENDING_CASHBOX', message: 'الطلب ليس بانتظار الصرف' });
    }
    if (r.details.cashDisbursement?.status === 'PENDING_APPROVAL') {
      throw new ConflictException({
        code: 'DISBURSEMENT_ALREADY_OPEN',
        message: `أمر الصرف ${r.details.cashDisbursement.referenceNumber ?? ''} مُنشأ لهذا الطلب وينتظر التواقيع`,
      });
    }
    const amount = Number(r.details.amount);
    if (!(amount > 0)) {
      throw new BadRequestException({ code: 'MAINTENANCE_HAS_NO_AMOUNT', message: 'الطلب بلا مبلغ يُصرف' });
    }
    if (!r.details.currencyId) {
      throw new BadRequestException({
        code: 'CURRENCY_REQUIRED',
        message: 'مبلغ الطلب بلا عملة — صحّحوا المبلغ والعملة قبل الصرف',
      });
    }
    return { amount, currencyId: r.details.currencyId };
  }

  /** المبلغُ والعملةُ على الطلب هما ما في أمر الصرف — وإلا وُقِّع على مبلغٍ وصُرف غيرُه. */
  assertSameMoney(r: MaintenanceRow, t: { amount: unknown; currencyId: string }) {
    if (Number(r.details.amount) !== Number(t.amount) || r.details.currencyId !== t.currencyId) {
      throw new ConflictException({
        code: 'MAINTENANCE_AMOUNT_CHANGED',
        message: 'مبلغ طلب الصيانة تبدّل بعد إنشاء أمر الصرف — ارفضوا هذا الأمر وأعيدوا الصرف',
      });
    }
  }

  private async write(
    tx: any, r: MaintenanceRow, userId: string, action: string, toStatus: string, details: any, notes: string,
  ) {
    await tx.$executeRawUnsafe(
      `UPDATE requests.requests
       SET status = $2::"requests"."RequestStatus", details = $3::jsonb,
           "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE id = $1`,
      r.id, toStatus, JSON.stringify(details),
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO requests.request_history (id, "requestId", action, "fromStatus", "toStatus", "performedBy", notes, "createdAt")
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, (NOW() AT TIME ZONE 'UTC'))`,
      r.id, action, r.status, toStatus, userId, notes,
    );
  }

  /** أُنشئ أمرُ الصرف مع الطلب: نُفِّذ فوراً فينتقل الطلب، أو ينتظر التواقيع فيبقى مكانه. */
  async onCreated(tx: any, t: any, boxName: string, userId: string, notes?: string) {
    const r = await this.find(tx, t.maintenanceRequestId, true);
    this.assertPayable(r);
    this.assertSameMoney(r, t);
    const done = t.status === 'COMPLETED';
    const details = {
      ...r.details,
      ...(notes ? { disburseNotes: notes } : {}),
      ...(done ? { disbursedBy: userId, disbursedAt: new Date().toISOString() } : {}),
      cashDisbursement: {
        transactionId: t.id,
        referenceNumber: t.referenceNumber,
        cashBoxId: t.cashBoxId,
        cashBoxName: boxName,
        requestedBy: userId,
        status: (done ? 'COMPLETED' : 'PENDING_APPROVAL') as MaintenanceCashStatus,
      },
    };
    await this.write(
      tx, r, userId, done ? 'CASHBOX_DISBURSE' : 'CASHBOX_DISBURSE_REQUESTED',
      done ? 'PENDING_RECEIPT' : 'PENDING_CASHBOX', details,
      `أمر الصرف ${t.referenceNumber} من ${boxName}${done ? '' : ' — بانتظار التواقيع'}${notes ? ` — ${notes}` : ''}`,
    );
  }

  /**
   * أثرُ قرارٍ على أمر الصرف في طلب الصيانة.
   *
   * التنفيذُ والإلغاءُ يَشترطان حالَ الطلب فيَرفعان خطأً يُبطِل المعاملةَ كلَّها؛ أما الرفضُ
   * والسحبُ فلا مالَ فيهما، فلا يُمنعان مهما كان حالُ الطلب.
   */
  async onDecision(tx: any, t: any, to: MaintenanceCashStatus, userId: string, reason?: string | null) {
    const r = await this.find(tx, t.maintenanceRequestId, true);
    const linked = r.details.cashDisbursement?.transactionId === t.id;
    const ref = t.referenceNumber ?? '';
    const details: any = {
      ...r.details,
      cashDisbursement: { ...r.details.cashDisbursement, status: to, ...(reason ? { reason } : {}) },
    };

    // t هو الأمرُ قبل القرار: المعلَّقُ الذي صار COMPLETED نُفِّذ الآن، والمنفَّذُ رُفض إلغاؤه
    if (to === 'COMPLETED' && t.status === 'PENDING_CEO_APPROVAL') {
      if (!linked || r.status !== 'PENDING_CASHBOX') {
        throw new ConflictException({
          code: 'MAINTENANCE_NOT_PENDING_CASHBOX',
          message: 'طلب الصيانة لم يعد بانتظار الصرف — لم يُسحب شيء',
        });
      }
      this.assertSameMoney(r, t);
      details.disbursedBy = t.createdByUserId;
      details.disbursedAt = new Date().toISOString();
      await this.write(
        tx, r, userId, 'CASHBOX_DISBURSE', 'PENDING_RECEIPT', details,
        `اكتملت تواقيع أمر الصرف ${ref} وسُحب المبلغ`,
      );
      return;
    }

    if (to === 'CANCELLATION_PENDING' || to === 'CANCELLED') {
      // ما استلمه اللوجستيُّ وبدأ به لا يُعَدُّ راجعاً للصندوق بإلغاءِ ورقة
      if (!linked || r.status !== 'PENDING_RECEIPT') {
        throw new ConflictException({
          code: 'MAINTENANCE_MONEY_RECEIVED',
          message: 'مبلغ الصيانة أُكّد استلامه — لا يُلغى أمر الصرف بعد الاستلام',
        });
      }
      const cancelled = to === 'CANCELLED';
      if (cancelled) {
        delete details.disbursedBy;
        delete details.disbursedAt;
      }
      await this.write(
        tx, r, userId,
        cancelled ? 'CASHBOX_DISBURSE_CANCELLED' : 'CASHBOX_CANCEL_REQUESTED',
        cancelled ? 'PENDING_CASHBOX' : r.status, details,
        cancelled ? `أُلغي أمر الصرف ${ref} ورجع المبلغ للصندوق` : `طُلب إلغاء أمر الصرف ${ref}: ${reason ?? ''}`,
      );
      return;
    }

    if (!linked) return;
    const [action, text] = to === 'REJECTED'
      ? ['CASHBOX_DISBURSE_REJECTED', `رُفض أمر الصرف ${ref}: ${reason ?? '—'}`]
      : to === 'WITHDRAWN'
        ? ['CASHBOX_DISBURSE_WITHDRAWN', `سُحب أمر الصرف ${ref} قبل تنفيذه`]
        : ['CASHBOX_CANCEL_REJECTED', `رُفض إلغاء أمر الصرف ${ref} — الصرف باقٍ`];
    await this.write(tx, r, userId, action, r.status, details, text);
  }

  /** «صُرف المبلغ — أكّد استلامه» لأصحاب صلاحية اللوجستي. بعد المعاملة، وفشلُه لا يُبطِل الصرف. */
  async notifyDisbursed(requestId: string) {
    try {
      const r = await this.find(this.prisma, requestId);
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO users.notifications (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", data, "createdAt")
         SELECT gen_random_uuid()::text, x.id, 'GENERAL'::"users"."NotificationType", $1::text, $1::text, $2::text, $2::text, $3::jsonb, NOW()
         FROM (
           SELECT DISTINCT u.id
           FROM users.users u
           JOIN users.user_roles ur       ON ur."userId" = u.id
           JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
           JOIN users.permissions p       ON p.id = rp."permissionId"
           WHERE p.name = 'requests:lo-approve' AND u.status::text = 'ACTIVE'
         ) x`,
        'صُرف مبلغ طلب صيانة',
        `صُرف مبلغ طلب الصيانة ${r.requestNumber} — أكّد استلامه`,
        JSON.stringify({
          requestId, requestType: 'MAINTENANCE', type: 'MAINTENANCE_PENDING_RECEIPT', link: '/requests/pending-manager',
        }),
      );
    } catch (e: any) {
      this.logger.error(`فشل إشعار صرف الصيانة ${requestId}: ${e?.message ?? e}`);
    }
  }
}
