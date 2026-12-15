import { All, Controller, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ProxyService } from './proxy.service';

@Controller('auth')
export class AuthProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'auth');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'auth');
  }
}

@Controller('users')
export class UsersProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('employees')
export class EmployeesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('departments')
export class DepartmentsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('roles')
export class RolesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('permissions')
export class PermissionsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('leave-requests')
export class LeaveRequestsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }
}

@Controller('leave-balances')
export class LeaveBalancesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }
}

@Controller('leave-types')
export class LeaveTypesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }
}

@Controller('holidays')
export class HolidaysProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }
}

@Controller('work-schedules')
export class WorkSchedulesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('attendance-records')
export class AttendanceRecordsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('attendance-alerts')
export class AttendanceAlertsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('attendance-justifications')
export class AttendanceJustificationsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('employee-schedules')
export class EmployeeSchedulesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('evaluation-periods')
export class EvaluationPeriodsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('evaluation-criteria')
export class EvaluationCriteriaProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('evaluation-forms')
export class EvaluationFormsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('peer-evaluations')
export class PeerEvaluationsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('employee-goals')
export class EmployeeGoalsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

// تقييم الأداء 360 درجة — خدمة evaluation
@Controller('appraisal')
export class AppraisalProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('job-titles')
export class JobTitlesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('job-grades')
export class JobGradesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('requests')
export class RequestsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'requests');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'requests');
  }
}

@Controller('attendance-reports')
export class AttendanceReportsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('custodies')
export class CustodiesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('biometric-devices')
export class BiometricDevicesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'zkteco');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'zkteco');
  }
}

@Controller('employee-fingerprints')
export class EmployeeFingerprintsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'zkteco');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'zkteco');
  }
}

@Controller('employee-attendance-config')
export class EmployeeAttendanceConfigProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('iclock')
export class IclockProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'zkteco');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'zkteco');
  }
}

@Controller('interview-positions')
export class InterviewPositionsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }
}

@Controller('interview-criteria')
export class InterviewCriteriaProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }
}

@Controller('interview-evaluations')
export class InterviewEvaluationsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }
}

@Controller('probation')
export class ProbationProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('probation-evaluations')
export class ProbationEvaluationsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('probation-criteria')
export class ProbationCriteriaProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('job-applications')
export class JobApplicationsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }
}

@Controller('candidates')
export class CandidatesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'jobs');
  }
}

@Controller('deduction-policies')
export class DeductionPoliciesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('payroll')
export class PayrollProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('onboarding')
export class OnboardingProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('notifications')
export class NotificationsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('documents')
export class DocumentsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('reports/evaluation')
export class EvaluationReportsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'evaluation');
  }
}

@Controller('reports/attendance')
export class AttendanceReportsNewProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('reports/leave')
export class LeaveReportsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'leave');
  }
}

@Controller('reports/hr')
export class HrReportsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('attendance-admin')
export class AttendanceAdminProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller("audit-logs")
export class AuditLogsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All("*path")
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, "users");
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, "users");
  }
}

@Controller('attendance-breaks')
export class AttendanceBreaksProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'attendance');
  }
}

@Controller('mail')
export class MailProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'mail');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'mail');
  }
}

@Controller('salary-advances')
export class SalaryAdvancesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

@Controller('sales-commissions')
export class SalesCommissionsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'users');
  }
}

// ── Clinic ────────────────────────────────────────────────────────────────────

@Controller('patients')
export class PatientsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'patients');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'patients');
  }
}

@Controller('cities')
export class CitiesProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'patients');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'patients');
  }
}

@Controller('prosthetics')
export class ProstheticsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'clinical-prosthetics');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'clinical-prosthetics');
  }
}

@Controller('physio')
export class PhysioProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'clinical-physio');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'clinical-physio');
  }
}

@Controller('appointments')
export class AppointmentsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'appointments');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'appointments');
  }
}

@Controller('inventory')
export class InventoryProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'clinic-inventory');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'clinic-inventory');
  }
}

@Controller('podiatry')
export class PodiatryProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'podiatry');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'podiatry');
  }
}

@Controller('referrals')
export class ReferralsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'referrals');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'referrals');
  }
}

@Controller('patient-app')
export class PatientAppProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'patient-app');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'patient-app');
  }
}

@Controller('warehouse')
export class WarehouseProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'warehouse');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'warehouse');
  }
}

@Controller('orthotics')
export class OrthoticsProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'orthotics');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'orthotics');
  }
}

@Controller('cashbox')
export class CashboxProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'cashbox');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'cashbox');
  }
}

@Controller('star-of-month')
export class StarOfMonthProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'star-of-month');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'star-of-month');
  }
}

@Controller('whatsapp')
export class WhatsappProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'whatsapp');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'whatsapp');
  }
}

@Controller('quality')
export class QualityProxyController {
  constructor(private readonly proxy: ProxyService) {}

  @All('*path')
  async forwardWithPath(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'quality');
  }

  @All()
  async forward(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.forward(req, res, 'quality');
  }
}
