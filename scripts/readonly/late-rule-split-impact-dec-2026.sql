-- قراءة فقط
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
  SELECT c.*, GREATEST(0, c.raw_late - c.morning_cov) AS l
  FROM calc c
), m AS (
  SELECT late.*,
    -- الطريقة الحالية (الراتب): تعويض حتى 15 من كل التأخير، ثم الرصيد حتى 15
    CASE WHEN justified THEN 0 ELSE GREATEST(0, l - LEAST(excess, 15)) END AS old_charge,
    -- الاقتراح: يُقسَم عند 15 — التعويض والرصيد لأول 15 فقط، وما بعدها يحتاج تبريراً
    LEAST(l, 15) AS within_g,
    GREATEST(0, l - 15) AS after_g,
    LEAST(LEAST(l, 15), LEAST(excess, 15)) AS new_comp
  FROM late
), ev AS (
  SELECT "employeeId", date, 0 AS prio, id AS rid,
         LEAST(old_charge, 15) AS e_old,
         CASE WHEN justified THEN 0 ELSE within_g - new_comp END AS e_new
  FROM m WHERE l > 0
  UNION ALL
  SELECT "employeeId", date, 2, NULL, mins, mins FROM manual
), cum AS (
  SELECT ev.*,
    sum(e_old) OVER w AS c_old, sum(e_new) OVER w AS c_new
  FROM ev WINDOW w AS (PARTITION BY "employeeId" ORDER BY date, prio, rid ROWS UNBOUNDED PRECEDING)
), cons AS (
  SELECT rid,
    LEAST(c_old, (SELECT mins FROM pool)) - LEAST(c_old - e_old, (SELECT mins FROM pool)) AS used_old,
    LEAST(c_new, (SELECT mins FROM pool)) - LEAST(c_new - e_new, (SELECT mins FROM pool)) AS used_new
  FROM cum WHERE prio = 0
), day AS (
  SELECT m."employeeId", m.date, m.l AS late, m.excess,
         m.old_charge - COALESCE(cons.used_old, 0) AS old_ded,
         CASE WHEN m.justified THEN 0 ELSE m.after_g + (m.within_g - m.new_comp - COALESCE(cons.used_new, 0)) END AS new_ded,
         m.new_comp, COALESCE(cons.used_new, 0) AS new_balance, m.after_g, m.justified
  FROM m LEFT JOIN cons ON cons.rid = m.id
  WHERE m.l > 0
)
, emp AS (
  SELECT "employeeId", sum(old_ded) AS old_min, sum(new_ded) AS new_min,
         count(*) FILTER (WHERE old_ded > 0) AS old_days, count(*) FILTER (WHERE new_ded > 0) AS new_days
  FROM day GROUP BY 1
)
SELECT 'summary', count(*) FILTER (WHERE new_min > old_min) AS employees_more,
       count(*) FILTER (WHERE new_min = old_min) AS employees_same,
       count(*) FILTER (WHERE new_min < old_min) AS employees_less,
       sum(old_min) AS old_total_min, sum(new_min) AS new_total_min,
       sum(old_days) AS old_days_with_deduction, sum(new_days) AS new_days_needing_justification
FROM emp;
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
  SELECT c.*, GREATEST(0, c.raw_late - c.morning_cov) AS l
  FROM calc c
), m AS (
  SELECT late.*,
    -- الطريقة الحالية (الراتب): تعويض حتى 15 من كل التأخير، ثم الرصيد حتى 15
    CASE WHEN justified THEN 0 ELSE GREATEST(0, l - LEAST(excess, 15)) END AS old_charge,
    -- الاقتراح: يُقسَم عند 15 — التعويض والرصيد لأول 15 فقط، وما بعدها يحتاج تبريراً
    LEAST(l, 15) AS within_g,
    GREATEST(0, l - 15) AS after_g,
    LEAST(LEAST(l, 15), LEAST(excess, 15)) AS new_comp
  FROM late
), ev AS (
  SELECT "employeeId", date, 0 AS prio, id AS rid,
         LEAST(old_charge, 15) AS e_old,
         CASE WHEN justified THEN 0 ELSE within_g - new_comp END AS e_new
  FROM m WHERE l > 0
  UNION ALL
  SELECT "employeeId", date, 2, NULL, mins, mins FROM manual
), cum AS (
  SELECT ev.*,
    sum(e_old) OVER w AS c_old, sum(e_new) OVER w AS c_new
  FROM ev WINDOW w AS (PARTITION BY "employeeId" ORDER BY date, prio, rid ROWS UNBOUNDED PRECEDING)
), cons AS (
  SELECT rid,
    LEAST(c_old, (SELECT mins FROM pool)) - LEAST(c_old - e_old, (SELECT mins FROM pool)) AS used_old,
    LEAST(c_new, (SELECT mins FROM pool)) - LEAST(c_new - e_new, (SELECT mins FROM pool)) AS used_new
  FROM cum WHERE prio = 0
), day AS (
  SELECT m."employeeId", m.date, m.l AS late, m.excess,
         m.old_charge - COALESCE(cons.used_old, 0) AS old_ded,
         CASE WHEN m.justified THEN 0 ELSE m.after_g + (m.within_g - m.new_comp - COALESCE(cons.used_new, 0)) END AS new_ded,
         m.new_comp, COALESCE(cons.used_new, 0) AS new_balance, m.after_g, m.justified
  FROM m LEFT JOIN cons ON cons.rid = m.id
  WHERE m.l > 0
)
, emp AS (
  SELECT "employeeId", sum(old_ded) AS old_min, sum(new_ded) AS new_min,
         count(*) FILTER (WHERE new_ded > 0) AS new_days
  FROM day GROUP BY 1
)
SELECT 'employee', e."employeeNumber", e."firstNameAr" || ' ' || e."lastNameAr" AS name,
       emp.old_min, emp.new_min, emp.new_min - emp.old_min AS extra_min, emp.new_days,
       round(((emp.new_min - emp.old_min) * COALESCE(p."minuteRate", 0))::numeric, 2) AS extra_usd
FROM emp JOIN users.employees e ON e.id::text = emp."employeeId"
LEFT JOIN attendance.monthly_payrolls p ON p."employeeId" = emp."employeeId" AND p.year = 2026 AND p.month = 12
WHERE emp.new_min <> emp.old_min
ORDER BY extra_min DESC;
