-- قراءة فقط: أثر توحيد حسبة التأخير على حسبة كشف الراتب — كانون الأول 2026
WITH pool AS (
  SELECT COALESCE((SELECT "maxHoursPerMonth" FROM leaves.leave_types WHERE code = 'HOURLY' AND "isActive" LIMIT 1), 2) * 60 AS mins
), rec AS (
  SELECT r.id, r."employeeId", r.date, r."clockInTime", r."clockOutTime",
         COALESCE(r."lateMinutes", 0) AS screen_late,
         COALESCE(r."tardinessPendingDeductionMinutes", 0) AS screen_pending,
         s.st, s.et
  FROM attendance.attendance_records r
  CROSS JOIN LATERAL (
    SELECT ws."shiftType" AS shift, COALESCE(h."workStartTime", ws."workStartTime") AS st, COALESCE(h."workEndTime", ws."workEndTime") AS et
    FROM attendance.employee_schedules es
    JOIN attendance.work_schedules ws ON ws.id = es."scheduleId"
    LEFT JOIN LATERAL (
      SELECT h."workStartTime", h."workEndTime" FROM attendance.work_schedule_time_history h
      WHERE h."scheduleId" = ws.id AND h."effectiveFrom"::date <= r.date AND (h."effectiveTo" IS NULL OR h."effectiveTo"::date > r.date)
      ORDER BY h."effectiveFrom" DESC LIMIT 1) h ON true
    WHERE es."employeeId" = r."employeeId" AND es."effectiveFrom"::date <= r.date
      AND (es."effectiveTo" IS NULL OR es."effectiveTo"::date >= r.date)
    ORDER BY es."effectiveFrom" DESC LIMIT 1) s
  WHERE r.date >= DATE '2026-12-01' AND r.date < current_date
    AND r."clockInTime" IS NOT NULL AND r."clockOutTime" IS NOT NULL
    AND r.status::text NOT IN ('ABSENT','WEEKEND','HOLIDAY','ON_LEAVE','ON_MISSION','REMOTE_WORK')
    AND s.shift <> 'FLEXIBLE' AND s.st IS NOT NULL AND s.et IS NOT NULL
    AND COALESCE((SELECT c."salaryLinked" FROM attendance.employee_attendance_configs c WHERE c."employeeId" = r."employeeId"), true)
    AND NOT EXISTS (SELECT 1 FROM leaves.leave_requests lr WHERE lr."employeeId" = r."employeeId" AND lr.status = 'APPROVED'
                    AND lr."deletedAt" IS NULL AND COALESCE(lr."isHourlyLeave", false) = false
                    AND r.date BETWEEN lr."startDate"::date AND lr."endDate"::date)
), manual AS (
  SELECT lr."employeeId", lr."startDate"::date AS date, lr."startTime", round(lr."durationHours" * 60)::int AS mins
  FROM leaves.leave_requests lr JOIN leaves.leave_types t ON t.id = lr."leaveTypeId"
  WHERE t.code = 'HOURLY' AND t."isPaid" AND lr.status = 'APPROVED' AND lr."deletedAt" IS NULL AND lr."isHourlyLeave"
    AND COALESCE(lr.source, 'EMPLOYEE_REQUEST') = 'EMPLOYEE_REQUEST'
    AND lr."startDate" >= DATE '2026-12-01' AND lr."startDate" < current_date
), calc AS (
  SELECT rec.*,
    GREATEST(0, round(extract(epoch FROM (rec."clockInTime" - (rec.date + rec.st::time - interval '3 hours'))) / 60))::int AS raw_late,
    GREATEST(0, round(extract(epoch FROM (rec."clockOutTime" - (rec.date + rec.et::time - interval '3 hours'))) / 60))::int AS excess,
    COALESCE((SELECT sum(m.mins) FROM manual m WHERE m."employeeId" = rec."employeeId" AND m.date = rec.date AND m."startTime" <= rec.st), 0)::int AS morning_cov,
    EXISTS (SELECT 1 FROM attendance.attendance_justifications j JOIN attendance.attendance_alerts a ON a.id = j."alertId"
            WHERE j."employeeId" = rec."employeeId" AND a.date = rec.date AND a."alertType" = 'LATE'
              AND (j.status IN ('HR_APPROVED','MANAGER_APPROVED')
                   OR (j.status = 'HR_APPROVED_WITH_DEDUCTION' AND EXISTS (SELECT 1 FROM public.audit_logs l
                        WHERE l.resource = 'attendance_justification' AND l."resourceId" = j.id
                          AND l.action IN ('ANNUAL_LEAVE_DEDUCTED','SICK_LEAVE_DEDUCTED'))))) AS justified
  FROM rec
), late AS (
  SELECT c.*, CASE WHEN c.justified THEN 0 ELSE GREATEST(0, GREATEST(0, c.raw_late - c.morning_cov) - LEAST(c.excess, 15)) END AS chargeable
  FROM calc c
), ev AS (
  SELECT "employeeId", date, 0 AS prio, id AS rid, LEAST(chargeable, 15) AS eligible FROM late WHERE chargeable > 0
  UNION ALL
  SELECT "employeeId", date, 2, NULL, mins FROM manual
), cum AS (
  SELECT ev.*, sum(eligible) OVER (PARTITION BY "employeeId" ORDER BY date, prio, rid ROWS UNBOUNDED PRECEDING) AS c FROM ev
), cons AS (
  SELECT rid, LEAST(c, (SELECT mins FROM pool)) - LEAST(c - eligible, (SELECT mins FROM pool)) AS consumed FROM cum WHERE prio = 0
), day AS (
  SELECT l."employeeId", l.date, l.raw_late, LEAST(l.excess, 15) AS compensated, COALESCE(cons.consumed, 0) AS balance,
         l.chargeable - COALESCE(cons.consumed, 0) AS deductible, l.screen_late, l.screen_pending, l.justified,
         EXISTS (SELECT 1 FROM attendance.attendance_alerts a WHERE a."employeeId" = l."employeeId" AND a.date = l.date AND a."alertType" = 'LATE') AS has_alert,
         (SELECT string_agg(j.status, ',') FROM attendance.attendance_justifications j JOIN attendance.attendance_alerts a ON a.id = j."alertId"
           WHERE j."employeeId" = l."employeeId" AND a.date = l.date AND a."alertType" = 'LATE') AS just_status
  FROM late l LEFT JOIN cons ON cons.rid = l.id
  WHERE l.raw_late > 0
)
SELECT 'late_days' AS k, count(*)::bigint AS days, count(DISTINCT "employeeId")::bigint AS employees FROM day
UNION ALL SELECT 'payroll_deducts', count(*) FILTER (WHERE deductible > 0), count(DISTINCT "employeeId") FILTER (WHERE deductible > 0) FROM day
UNION ALL SELECT 'alert_sent_but_nothing_deducted', count(*) FILTER (WHERE has_alert AND deductible = 0), count(DISTINCT "employeeId") FILTER (WHERE has_alert AND deductible = 0) FROM day
UNION ALL SELECT 'deducted_without_alert', count(*) FILTER (WHERE NOT has_alert AND deductible > 0), count(DISTINCT "employeeId") FILTER (WHERE NOT has_alert AND deductible > 0) FROM day
UNION ALL SELECT 'screen_differs_from_payroll', count(*) FILTER (WHERE screen_pending <> deductible), count(DISTINCT "employeeId") FILTER (WHERE screen_pending <> deductible) FROM day
UNION ALL SELECT 'open_justification_nothing_deducted', count(*) FILTER (WHERE just_status LIKE '%PENDING%' AND deductible = 0), count(DISTINCT "employeeId") FILTER (WHERE just_status LIKE '%PENDING%' AND deductible = 0) FROM day
UNION ALL SELECT 'open_justification_with_deduction', count(*) FILTER (WHERE just_status LIKE '%PENDING%' AND deductible > 0), count(DISTINCT "employeeId") FILTER (WHERE just_status LIKE '%PENDING%' AND deductible > 0) FROM day
UNION ALL SELECT 'total_deducted_minutes', COALESCE(sum(deductible), 0)::bigint, NULL FROM day;
WITH pool AS (
  SELECT COALESCE((SELECT "maxHoursPerMonth" FROM leaves.leave_types WHERE code = 'HOURLY' AND "isActive" LIMIT 1), 2) * 60 AS mins
), rec AS (
  SELECT r.id, r."employeeId", r.date, r."clockInTime", r."clockOutTime",
         COALESCE(r."lateMinutes", 0) AS screen_late,
         COALESCE(r."tardinessPendingDeductionMinutes", 0) AS screen_pending,
         s.st, s.et
  FROM attendance.attendance_records r
  CROSS JOIN LATERAL (
    SELECT ws."shiftType" AS shift, COALESCE(h."workStartTime", ws."workStartTime") AS st, COALESCE(h."workEndTime", ws."workEndTime") AS et
    FROM attendance.employee_schedules es
    JOIN attendance.work_schedules ws ON ws.id = es."scheduleId"
    LEFT JOIN LATERAL (
      SELECT h."workStartTime", h."workEndTime" FROM attendance.work_schedule_time_history h
      WHERE h."scheduleId" = ws.id AND h."effectiveFrom"::date <= r.date AND (h."effectiveTo" IS NULL OR h."effectiveTo"::date > r.date)
      ORDER BY h."effectiveFrom" DESC LIMIT 1) h ON true
    WHERE es."employeeId" = r."employeeId" AND es."effectiveFrom"::date <= r.date
      AND (es."effectiveTo" IS NULL OR es."effectiveTo"::date >= r.date)
    ORDER BY es."effectiveFrom" DESC LIMIT 1) s
  WHERE r.date >= DATE '2026-12-01' AND r.date < current_date
    AND r."clockInTime" IS NOT NULL AND r."clockOutTime" IS NOT NULL
    AND r.status::text NOT IN ('ABSENT','WEEKEND','HOLIDAY','ON_LEAVE','ON_MISSION','REMOTE_WORK')
    AND s.shift <> 'FLEXIBLE' AND s.st IS NOT NULL AND s.et IS NOT NULL
    AND COALESCE((SELECT c."salaryLinked" FROM attendance.employee_attendance_configs c WHERE c."employeeId" = r."employeeId"), true)
    AND NOT EXISTS (SELECT 1 FROM leaves.leave_requests lr WHERE lr."employeeId" = r."employeeId" AND lr.status = 'APPROVED'
                    AND lr."deletedAt" IS NULL AND COALESCE(lr."isHourlyLeave", false) = false
                    AND r.date BETWEEN lr."startDate"::date AND lr."endDate"::date)
), manual AS (
  SELECT lr."employeeId", lr."startDate"::date AS date, lr."startTime", round(lr."durationHours" * 60)::int AS mins
  FROM leaves.leave_requests lr JOIN leaves.leave_types t ON t.id = lr."leaveTypeId"
  WHERE t.code = 'HOURLY' AND t."isPaid" AND lr.status = 'APPROVED' AND lr."deletedAt" IS NULL AND lr."isHourlyLeave"
    AND COALESCE(lr.source, 'EMPLOYEE_REQUEST') = 'EMPLOYEE_REQUEST'
    AND lr."startDate" >= DATE '2026-12-01' AND lr."startDate" < current_date
), calc AS (
  SELECT rec.*,
    GREATEST(0, round(extract(epoch FROM (rec."clockInTime" - (rec.date + rec.st::time - interval '3 hours'))) / 60))::int AS raw_late,
    GREATEST(0, round(extract(epoch FROM (rec."clockOutTime" - (rec.date + rec.et::time - interval '3 hours'))) / 60))::int AS excess,
    COALESCE((SELECT sum(m.mins) FROM manual m WHERE m."employeeId" = rec."employeeId" AND m.date = rec.date AND m."startTime" <= rec.st), 0)::int AS morning_cov,
    EXISTS (SELECT 1 FROM attendance.attendance_justifications j JOIN attendance.attendance_alerts a ON a.id = j."alertId"
            WHERE j."employeeId" = rec."employeeId" AND a.date = rec.date AND a."alertType" = 'LATE'
              AND (j.status IN ('HR_APPROVED','MANAGER_APPROVED')
                   OR (j.status = 'HR_APPROVED_WITH_DEDUCTION' AND EXISTS (SELECT 1 FROM public.audit_logs l
                        WHERE l.resource = 'attendance_justification' AND l."resourceId" = j.id
                          AND l.action IN ('ANNUAL_LEAVE_DEDUCTED','SICK_LEAVE_DEDUCTED'))))) AS justified
  FROM rec
), late AS (
  SELECT c.*, CASE WHEN c.justified THEN 0 ELSE GREATEST(0, GREATEST(0, c.raw_late - c.morning_cov) - LEAST(c.excess, 15)) END AS chargeable
  FROM calc c
), ev AS (
  SELECT "employeeId", date, 0 AS prio, id AS rid, LEAST(chargeable, 15) AS eligible FROM late WHERE chargeable > 0
  UNION ALL
  SELECT "employeeId", date, 2, NULL, mins FROM manual
), cum AS (
  SELECT ev.*, sum(eligible) OVER (PARTITION BY "employeeId" ORDER BY date, prio, rid ROWS UNBOUNDED PRECEDING) AS c FROM ev
), cons AS (
  SELECT rid, LEAST(c, (SELECT mins FROM pool)) - LEAST(c - eligible, (SELECT mins FROM pool)) AS consumed FROM cum WHERE prio = 0
), day AS (
  SELECT l."employeeId", l.date, l.raw_late, LEAST(l.excess, 15) AS compensated, COALESCE(cons.consumed, 0) AS balance,
         l.chargeable - COALESCE(cons.consumed, 0) AS deductible, l.screen_late, l.screen_pending, l.justified,
         EXISTS (SELECT 1 FROM attendance.attendance_alerts a WHERE a."employeeId" = l."employeeId" AND a.date = l.date AND a."alertType" = 'LATE') AS has_alert,
         (SELECT string_agg(j.status, ',') FROM attendance.attendance_justifications j JOIN attendance.attendance_alerts a ON a.id = j."alertId"
           WHERE j."employeeId" = l."employeeId" AND a.date = l.date AND a."alertType" = 'LATE') AS just_status
  FROM late l LEFT JOIN cons ON cons.rid = l.id
  WHERE l.raw_late > 0
)
SELECT CASE WHEN NOT has_alert AND deductible > 0 THEN 'NO_ALERT' ELSE 'OPEN_ZERO' END AS k, d.date,
       e."firstNameAr" || ' ' || e."lastNameAr" AS name, d.raw_late, d.compensated, d.balance, d.deductible, d.screen_late, d.just_status
FROM day d JOIN users.employees e ON e.id::text = d."employeeId"
WHERE (NOT has_alert AND deductible > 0) OR (just_status LIKE '%PENDING%' AND deductible = 0)
ORDER BY 1, d.date;
