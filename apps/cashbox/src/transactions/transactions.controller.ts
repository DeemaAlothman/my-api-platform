import { Controller, Get, Post, Patch, Body, Param, Query, UseGuards } from '@nestjs/common';
import { TransactionsService } from './transactions.service';
import { CashBoxesService } from '../cashboxes/cashboxes.service';
import { DisbursementDto, ReceiptDto, HandoverDto, RefillDto, DepositDto, RejectDto, ListTransactionsQueryDto, MaintenanceDisbursementDto, ApproveWithChangesDto, ReviseDisbursementDto } from './dto/transaction.dto';
import { JwtAuthGuard } from '@shared/auth';
import { PermissionsGuard } from '@shared';
import { Permission } from '@shared';
import { User } from '@shared/auth/decorators/current-user.decorator';
import { PERMISSIONS } from '@shared/constants/permissions.constants';

@Controller('cashbox/transactions')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class TransactionsController {
  constructor(
    private readonly service: TransactionsService,
    private readonly cashBoxes: CashBoxesService,
  ) {}

  // من لا يملك إلا «صندوقي» لا يَقرأ الحركاتِ إلا مفلترةً على صندوقه هو، فطلبُها
  // بلا `cashBoxId` يُرَدّ — وإلا لعرضت القائمةُ حركاتِ الصناديق كلِّها.
  @Get()
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_READ, PERMISSIONS.CASHBOX.MY_BOX_READ)
  async list(@Query() query: ListTransactionsQueryDto, @User() user: any) {
    await this.cashBoxes.assertCanReadBox(user, query.cashBoxId, PERMISSIONS.CASHBOX.TRANSACTIONS_READ);
    return this.service.list(query, user);
  }

  @Post('deposit')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_DEPOSIT)
  deposit(@Body() dto: DepositDto, @User() user: any) {
    return this.service.deposit(dto, user.userId);
  }

  @Post('disbursement')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE)
  disbursement(@Body() dto: DisbursementDto, @User() user: any) {
    return this.service.disbursement(dto, user.userId);
  }

  // تُناديه خدمةُ الطلبات بتوكن أمين الصندوق نفسِه حين يَصرف مبلغَ طلب صيانة
  @Post('maintenance/:requestId/disburse')
  @Permission('requests:cashbox-disburse')
  maintenanceDisbursement(
    @Param('requestId') requestId: string, @Body() dto: MaintenanceDisbursementDto, @User() user: any,
  ) {
    return this.service.maintenanceDisbursement(requestId, dto, user.userId);
  }

  @Post('receipt')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE)
  receipt(@Body() dto: ReceiptDto, @User() user: any) {
    return this.service.receipt(dto, user.userId);
  }

  @Post('handover')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE)
  handover(@Body() dto: HandoverDto, @User() user: any) {
    return this.service.handover(dto, user.userId);
  }

  @Post('refill')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE)
  refill(@Body() dto: RefillDto, @User() user: any) {
    return this.service.refill(dto, user.userId);
  }

  // ── مسارُ الموافقة على أمر الصرف ───────────────────────────────────────────
  //
  // أربعُ خطواتٍ على التوالي: المسؤولُ المالي، ثم المديرُ التنفيذي، ثم طالبُ
  // الأمر، ثم المحاسب. ولا `@Permission` على البتِّ: الشرطُ أضيقُ من أيِّ
  // صلاحية — أن تكون الخطوةُ الواقفةُ الآن خطوتَك أنت، وهو ما تَفحصه الخدمة.
  //
  // ولو عُلِّقت صلاحيةٌ هنا لَوقف المسارُ عند أولِ منصبٍ لم تُسنَد إليه — بلا
  // خطأٍ ظاهرٍ ولا سببٍ يُفهَم، إلا أن يُفتَح سجلُّ الخدمة.

  // «بانتظار موافقتي» — يُعلَن قبل `:id` وإلا قرأه المسارُ معرِّفَ أمر
  @Get('pending-my-approval')
  pendingMyApproval(@User() user: any) {
    return this.service.pendingMyApproval(user.userId);
  }

  // صفحةُ الأمر، وإليها يَصل من يَنقُر الإشعار. والإذنُ يُفحَص في الخدمة: صفةٌ
  // في العلاقة بالأمر لا صلاحيةٌ عامّة.
  @Get(':id')
  findOne(@Param('id') id: string, @User() user: any) {
    return this.service.findOneForViewer(id, user);
  }

  @Patch(':id/ceo-seen')
  @Permission(PERMISSIONS.CASHBOX.CEO_APPROVE)
  ceoSeen(@Param('id') id: string, @User() user: any) {
    return this.service.markCeoSeen(id, user);
  }

  @Patch(':id/approve-with-changes')
  approveWithChanges(@Param('id') id: string, @Body() dto: ApproveWithChangesDto, @User() user: any) {
    return this.service.approveWithChanges(id, dto.notes, user.userId);
  }

  @Patch(':id/revise')
  revise(@Param('id') id: string, @Body() dto: ReviseDisbursementDto, @User() user: any) {
    return this.service.reviseDisbursement(id, dto, user.userId);
  }

  @Patch(':id/approve')
  approve(@Param('id') id: string, @User() user: any) {
    return this.service.approveStep(id, user.userId);
  }

  @Patch(':id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectDto, @User() user: any) {
    return this.service.rejectStep(id, dto.reason, user.userId);
  }

  // الاسمانِ القديمان — تُناديهما الواجهةُ القائمة، وهما الآن بتُّ الخطوة الحالية
  @Patch(':id/ceo-approve')
  ceoApprove(@Param('id') id: string, @User() user: any) {
    return this.service.ceoApprove(id, user.userId);
  }

  @Patch(':id/ceo-reject')
  ceoReject(@Param('id') id: string, @Body() dto: RejectDto, @User() user: any) {
    return this.service.ceoReject(id, dto.reason, user.userId);
  }

  // سحبُ الطلب قبل تنفيذه. الصلاحيةُ هي صلاحيةُ إنشائه، والقَصرُ على صاحبه
  // يُفحَص في الخدمة لأنه شرطُ مِلكيةٍ لا شرطُ صلاحية.
  @Patch(':id/cancel')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE)
  cancel(@Param('id') id: string, @User() user: any) {
    return this.service.cancel(id, user.userId);
  }

  // إلغاءُ أمرٍ نُفِّذ وخرج مالُه — يَمشي على المسار نفسِه بسببٍ مكتوب، ولا يَرجع
  // المبلغُ حتى تَكتمل موافقاتُه الأربع
  @Patch(':id/cancel-request')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE, PERMISSIONS.CASHBOX.BOXES_MANAGE)
  cancelRequest(@Param('id') id: string, @Body() dto: RejectDto, @User() user: any) {
    return this.service.requestCancellation(id, dto.reason, user.userId);
  }

  // ── تأكيد صاحب الصندوق المستلِم ───────────────────────────────────────────
  // الصلاحيةُ هي صلاحيةُ الحركات، ومَن يحقُّ له التأكيدُ يُفحَص في الخدمة:
  // صاحبُ الصندوق المستلِم، أو مَن له الصلاحيةُ الإدارية نيابةً عنه.

  @Patch(':id/confirm-receipt')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE)
  confirmReceipt(@Param('id') id: string, @User() user: any) {
    return this.service.confirmReceipt(id, user.userId);
  }

  @Patch(':id/reject-receipt')
  @Permission(PERMISSIONS.CASHBOX.TRANSACTIONS_CREATE)
  rejectReceipt(@Param('id') id: string, @Body() dto: RejectDto, @User() user: any) {
    return this.service.rejectReceipt(id, dto.reason, user.userId);
  }
}
