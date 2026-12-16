import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, User } from '@shared/auth';
import { Permission, PERMISSIONS, PermissionsGuard } from '@shared';
import { DirectoryService } from '../core/directory.service';
import { ComplaintsDirectory } from './complaints.directory';
import {
  AppointmentDto, ComplaintsQueryDto, CreateComplaintDto, NoteDto, PatientSearchDto, ReferDto, RespondDto,
} from './complaints.dto';
import { ComplaintsService } from './complaints.service';

const Q = PERMISSIONS.QUALITY;

// المسارات بلا @Permission مقصودة: مدير القسم والشخص المعني يدخلان بعلاقتهما بالشكوى لا بصلاحية،
// والخدمة تُرجع لكل مستخدم ما يخصّه فقط
@Controller('quality/complaints')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ComplaintsController {
  constructor(
    private readonly service: ComplaintsService,
    private readonly people: ComplaintsDirectory,
    private readonly directory: DirectoryService,
  ) {}

  @Get()
  list(@Query() q: ComplaintsQueryDto, @User() user: any) {
    return this.service.list(q, user);
  }

  @Post()
  @Permission(Q.COMPLAINTS_CREATE)
  create(@Body() dto: CreateComplaintDto, @User() user: any) {
    return this.service.create(dto, user);
  }

  // options وpatients قبل :id
  @Get('options')
  @Permission(Q.COMPLAINTS_CREATE, Q.COMPLAINTS_MANAGE)
  async options() {
    const [departments, employees] = await Promise.all([this.people.departments(), this.directory.listEmployees()]);
    return { departments, employees };
  }

  @Get('patients')
  @Permission(Q.COMPLAINTS_CREATE)
  patients(@Query() q: PatientSearchDto) {
    return this.people.searchPatients(q.search);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @User() user: any) {
    return this.service.findOne(id, user);
  }

  @Post(':id/contact')
  @HttpCode(200)
  @Permission(Q.COMPLAINTS_MANAGE)
  contact(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @User() user: any) {
    return this.service.contact(id, dto.note, user);
  }

  @Post(':id/refer')
  @HttpCode(200)
  @Permission(Q.COMPLAINTS_MANAGE)
  refer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReferDto, @User() user: any) {
    return this.service.refer(id, dto, user);
  }

  @Post(':id/respond')
  @HttpCode(200)
  respond(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RespondDto, @User() user: any) {
    return this.service.respond(id, dto, user);
  }

  @Post(':id/return')
  @HttpCode(200)
  @Permission(Q.COMPLAINTS_MANAGE)
  returnToDepartment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @User() user: any) {
    return this.service.returnToDepartment(id, dto.note, user);
  }

  @Post(':id/appointment')
  @HttpCode(200)
  @Permission(Q.COMPLAINTS_MANAGE)
  appointment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AppointmentDto, @User() user: any) {
    return this.service.appointment(id, dto, user);
  }

  @Post(':id/quality-notes')
  @HttpCode(200)
  @Permission(Q.COMPLAINTS_REVIEW)
  qualityNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @User() user: any) {
    return this.service.qualityNote(id, dto.note, user);
  }

  @Post(':id/close')
  @HttpCode(200)
  @Permission(Q.COMPLAINTS_MANAGE, Q.COMPLAINTS_CLOSE)
  close(@Param('id', ParseUUIDPipe) id: string, @Body() dto: NoteDto, @User() user: any) {
    return this.service.close(id, dto.note, user);
  }
}
