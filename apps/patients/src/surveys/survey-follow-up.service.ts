import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PERMISSIONS } from '@shared/constants/permissions.constants';
import { PrismaService } from '../prisma/prisma.service';
import { SurveyFollowUpDto, SurveySentimentDto } from './dto/follow-up.dto';

// الخطوة الوحيدة المسموحة من كل حالة
const NEXT: Record<string, string | null> = {
  NONE: 'NEEDS_CONTACT',
  NEEDS_CONTACT: 'CUSTOMER_SERVICE',
  CUSTOMER_SERVICE: 'CONTACTED',
  CONTACTED: null,
};

@Injectable()
export class SurveyFollowUpService {
  private readonly logger = new Logger(SurveyFollowUpService.name);

  constructor(private readonly prisma: PrismaService) {}

  async advance(id: string, dto: SurveyFollowUpDto, userId: string) {
    const survey = await this.prisma.patientSurvey.findUnique({
      where: { id },
      select: { followUpStatus: true, customerName: true },
    });
    if (!survey) throw new NotFoundException({ code: 'SURVEY_NOT_FOUND', message: 'الاستبيان غير موجود' });

    const current = survey.followUpStatus;
    const allowed = NEXT[current ?? 'NONE'] ?? null;
    if (dto.status !== allowed) throw this.invalidTransition(current, dto.status, allowed);
    if (dto.status === 'CONTACTED' && !dto.note) {
      throw new BadRequestException({ code: 'FOLLOW_UP_NOTE_REQUIRED', message: 'اكتب شو صار مع المريض' });
    }

    await this.prisma.$transaction(async (tx) => {
      // الحالة السابقة داخل الشرط: ضغطتان متزامنتان تنجح واحدة منهما فقط
      const { count } = await tx.patientSurvey.updateMany({
        where: { id, followUpStatus: current },
        data: { followUpStatus: dto.status, ...(dto.note && { followUpNote: dto.note }) },
      });
      if (!count) throw this.invalidTransition(null, dto.status, null);
      await tx.surveyFollowUp.create({
        data: { surveyId: id, status: dto.status, note: dto.note, byUserId: userId },
      });
    });

    if (dto.status === 'CUSTOMER_SERVICE') await this.notifyCustomerService(id, survey.customerName, userId);
  }

  async setSentiment(id: string, dto: SurveySentimentDto) {
    const survey = await this.prisma.patientSurvey.findUnique({ where: { id }, select: { additionalNotes: true } });
    if (!survey) throw new NotFoundException({ code: 'SURVEY_NOT_FOUND', message: 'الاستبيان غير موجود' });
    if (!survey.additionalNotes?.trim()) {
      throw new BadRequestException({ code: 'SURVEY_HAS_NO_NOTE', message: 'لا ملاحظة على هذا الاستبيان لتُصنَّف' });
    }
    await this.prisma.patientSurvey.update({
      where: { id },
      data: { sentiment: dto.sentiment, sentimentSource: 'MANUAL' },
    });
  }

  private invalidTransition(current: string | null, requested: string, allowed: string | null) {
    return new ConflictException({
      code: 'INVALID_FOLLOW_UP_TRANSITION',
      message: 'هذا الانتقال غير مسموح، حدّث الصفحة لترى الحالة الحالية',
      details: { current, requested, allowed },
    });
  }

  // فشل الإشعار لا يُفشل المتابعة: الحالة حُفظت قبله
  private async notifyCustomerService(surveyId: string, customerName: string, actorUserId: string) {
    try {
      const link = `/clinic/surveys?surveyId=${surveyId}`;
      const message = `استبيان المريض ${customerName.trim().replace(/\s+/g, ' ')} تحوّل لخدمة العملاء وبانتظار التواصل`;
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO users.notifications
           (id, "userId", type, "titleAr", "titleEn", "messageAr", "messageEn", "isRead", "data", "createdAt")
         SELECT gen_random_uuid(), x.id, 'GENERAL', 'استبيان بانتظار خدمة العملاء', 'Survey needs customer service',
                $1, $1, false, $2::jsonb, NOW()
         FROM (SELECT DISTINCT u.id
               FROM users.users u
               JOIN users.user_roles ur       ON ur."userId" = u.id
               JOIN users.roles r             ON r.id = ur."roleId" AND r."deletedAt" IS NULL
               JOIN users.role_permissions rp ON rp."roleId" = ur."roleId"
               JOIN users.permissions p       ON p.id = rp."permissionId"
               WHERE p.name = $3 AND u."deletedAt" IS NULL AND u.id <> $4) x`,
        message,
        JSON.stringify({ type: 'SURVEY_CUSTOMER_SERVICE', surveyId, link, detailLink: link }),
        PERMISSIONS.CLINIC_PATIENTS.SURVEYS_FOLLOW_UP,
        actorUserId,
      );
    } catch (e: any) {
      this.logger.error(`إشعار خدمة العملاء فشل: ${e?.message}`);
    }
  }
}
