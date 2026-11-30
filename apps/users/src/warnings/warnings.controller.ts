import { Body, Controller, Get, Headers, Param, Patch, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { WarningsService } from './warnings.service';
import { JwtAuthGuard, User } from '@shared/auth';
import { PermissionsGuard, Permission, PERMISSIONS } from '@shared';
import { IssueWarningDto, CancelWarningDto } from './dto/warning.dto';

// الحارسُ على كلِّ مسارٍ على حدة لا على الصفِّ: المسارُ الداخلي يَحرسه التوكن
@Controller('employee-warnings')
export class WarningsController {
  constructor(private readonly service: WarningsService) {}

  // إنذارات موظف + العدد الفعّال + كم يفصله عن الحدث التالي بالإضبارة
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Get(':employeeId')
  @Permission(PERMISSIONS.HR_WARNINGS.ISSUE)
  listForEmployee(@Param('employeeId') employeeId: string) {
    return this.service.listForEmployee(employeeId);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Post()
  @Permission(PERMISSIONS.HR_WARNINGS.ISSUE)
  issue(@Body() dto: IssueWarningDto, @User() user: any) {
    return this.service.issue(dto, user?.userId);
  }

  // الإلغاء لا يحذف — الصفّ يبقى ويخرج من العدّ
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Patch(':id/cancel')
  @Permission(PERMISSIONS.HR_WARNINGS.ISSUE)
  cancel(@Param('id') id: string, @Body() dto: CancelWarningDto, @User() user: any) {
    return this.service.cancel(id, dto.reason, user?.userId);
  }

  /**
   * تسجيلُ إنذارٍ من خدمةٍ أخرى — قرارُ الموارد البشرية على تبريرِ حضور، أو
   * الغيابُ بلا تبرير. خارجَ حارسِ الصلاحيات لأن المُنادي خدمةٌ لا مستخدم،
   * ويَحرسه التوكنُ الداخلي كما في سائر المسارات الداخلية.
   *
   * ولا يُكرَّر منطقُ «كلِّ ثلاثة» في الخدمة المُنادية: يبقى هنا وحدَه، فلا
   * تَفترق قاعدةٌ عن قاعدة إن غُيِّرت يوماً.
   */
  @Post('internal/issue')
  issueInternal(
    @Headers('x-internal-token') token: string,
    @Body() dto: IssueWarningDto & { issuedBy?: string },
  ) {
    const expected = process.env.INTERNAL_SERVICE_TOKEN;
    if (expected && token !== expected) {
      throw new UnauthorizedException('Invalid internal token');
    }
    return this.service.issue(dto, dto.issuedBy);
  }
}
