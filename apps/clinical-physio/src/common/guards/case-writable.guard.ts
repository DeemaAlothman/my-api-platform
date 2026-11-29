import { CanActivate, ExecutionContext, Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * يمنع أيَّ كتابةٍ على حالةٍ خُرِّجت (DISCHARGED).
 *
 * منسوخٌ عن حارس الأطراف الصناعية: حارسٌ واحدٌ على المتحكِّم بدل تكرار الشرط في
 * عشرات الدوال — كلُّ طلبٍ غيرِ GET يَحمل معرِّفَ حالةٍ في المسار يُفحَص هنا قبل
 * أن يَبلغ الخدمة.
 *
 * و`COMPLETED` **لا تُقفَل**: لم تكن مقفولةً قطّ — خريطةُ الانتقالات وحدَها
 * تَمنعها من الانتقال، وحقولُها ظلَّت قابلةً للتعديل. وقفلُها اليومَ يُغيِّر
 * سلوكاً قائماً على حالاتٍ يعمل عليها الناس، ولم يُطلَب.
 *
 * ولا استثناءَ لإعادة الفتح هنا كما في الأطراف: لا يوجد في العلاج الفيزيائي
 * مسارُ `reopen`. فمتى خُرِّجت الحالةُ أُغلِقت، ولا يُعاد فتحُها إلا بتغيير
 * حالتها — وهو ما تَمنعه الخريطةُ كذلك.
 *
 * ما لا يُغطّيه الحارس: المساراتُ التي لا تَحمل معرِّفَ الحالة في الرابط
 * (الداخليةُ خدمةً لخدمة، وما يَبدأ من معرِّف جلسة). تبقى على سلوكها.
 */
@Injectable()
export class CaseWritableGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    if (req.method === 'GET') return true;

    const caseId: string | undefined = req.params?.id;
    if (!caseId) return true;

    const found = await this.prisma.physioCase.findFirst({
      where: { id: caseId, deletedAt: null },
      select: { status: true },
    });
    // الحالةُ غيرُ الموجودة تُترَك للخدمة لترمي 404 برسالتها المعتادة
    if (!found) return true;

    if (found.status === 'DISCHARGED') {
      throw new BadRequestException({
        code: 'CASE_DISCHARGED_LOCKED',
        message: 'تم تخريج المريض ولا يمكن التعديل على الحالة',
      });
    }
    return true;
  }
}
