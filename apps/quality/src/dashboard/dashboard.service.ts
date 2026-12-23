import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PERMISSIONS } from '@shared';
import { PrismaService } from '../core/prisma.service';
import { FileAuditsService } from '../file-audits/file-audits.service';
import { CLINIC_DEPARTMENTS, DashboardQueryDto } from './dashboard.dto';

const P = PERMISSIONS.QUALITY;
const SURVEYS_VIEW = PERMISSIONS.CLINIC_PATIENTS.SURVEYS_VIEW;

interface AuthUser { userId: string; permissions: string[] }

const DEPT_NAMES: Record<string, string> = {
  PROSTHETICS: 'الأطراف الصناعية',
  PODIATRY: 'طب الأقدام',
  PHYSIO: 'العلاج الفيزيائي',
  ORTHOTICS: 'المقومات',
};

// الأسئلة كما في /patients/surveys/stats (byQuestion)، بأسماء عربية مختصرة
const QUESTIONS: Record<string, string> = {
  overallCompanyRating: 'التقييم العام للشركة',
  staffExplanationRating: 'شرح الكادر',
  specialistCareRating: 'اهتمام الأخصائي',
  waitingAreaRating: 'صالة الانتظار',
  waitingDurationRating: 'مدة الانتظار',
  measurementAccuracyRating: 'دقة القياس',
  movementEaseRating: 'سهولة الحركة',
  medicalRecommendationRating: 'التوصية الطبية',
  insoleComfortRating: 'ملاءمة الضبان لراحة القدم',
  exerciseQualityRating: 'جودة التمارين',
  mobilityImprovementRating: 'تحسّن الحركة',
};

const DAY = 86_400_000;
const TZ = 3 * 3_600_000; // دمشق +03 ثابت منذ 2022، مثل dateRange
const round1 = (v: number) => Math.round(v * 10) / 10;
const zeros = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
const fill = <K extends string>(keys: readonly K[], rows: Array<{ k: string | null; n: number }>) => {
  const o = zeros(keys);
  for (const r of rows) if (r.k != null && r.k in o) o[r.k as K] = r.n;
  return o;
};
const dayOf = (d: Date) => new Date(d.getTime() + TZ).toISOString().slice(0, 10);
const startOf = (day: string) => new Date(`${day}T00:00:00+03:00`);

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService, private readonly fileAudits: FileAuditsService) {}

  async get(q: DashboardQueryDto, user: AuthUser) {
    const { from, to } = this.range(q);
    const start = startOf(from);
    const end = new Date(startOf(to).getTime() + DAY);
    const days = Math.round((end.getTime() - start.getTime()) / DAY);
    const weekly = days > 90;
    const dept = q.department;

    const has = (...p: string[]) => p.some((x) => user.permissions.includes(x));
    const can = {
      rounds: has(P.ROUNDS_READ),
      fileAudits: has(P.FILE_AUDITS_READ),
      observations: has(P.OBSERVATIONS_READ),
      complaints: has(P.COMPLAINTS_MANAGE, P.COMPLAINTS_REVIEW, P.COMPLAINTS_CLOSE),
      suggestions: has(P.SUGGESTIONS_MANAGE, P.SUGGESTIONS_READ),
      surveys: has(SURVEYS_VIEW),
    };
    const ctx = { start, end, dept };
    const applied = (v: boolean) => (dept ? { departmentApplied: v } : {});

    const [trend, rounds, fileAudits, observations, complaints, suggestions, surveys] = await Promise.all([
      this.trend(ctx, can, weekly),
      can.rounds ? this.rounds(ctx).then((r) => ({ ...r, ...applied(false) })) : null,
      can.fileAudits ? this.audits(ctx) : null,
      can.observations ? this.observations(ctx).then((r) => ({ ...r, ...applied(true) })) : null,
      can.complaints ? this.complaints(ctx).then((r) => ({ ...r, ...applied(false) })) : null,
      can.suggestions ? this.suggestions(ctx).then((r) => ({ ...r, ...applied(false) })) : null,
      can.surveys ? this.surveys(ctx, from, to).then((r) => ({ ...r, ...applied(true) })) : null,
    ]);

    return {
      range: { from, to },
      ...(weekly && { bucket: 'week' }),
      filters: { departments: CLINIC_DEPARTMENTS.map((code) => ({ code, name: DEPT_NAMES[code] })) },
      trend,
      rounds,
      fileAudits: fileAudits ? { ...fileAudits.fileAudits, ...applied(true) } : null,
      patientReviews: fileAudits ? { ...fileAudits.patientReviews, ...applied(true) } : null,
      observations,
      complaints,
      suggestions,
      surveys,
    };
  }

  private range(q: DashboardQueryDto) {
    const valid = (d?: string) => !d || (!isNaN(startOf(d).getTime()) && dayOf(startOf(d)) === d);
    if (!valid(q.from) || !valid(q.to)) {
      throw new BadRequestException({ code: 'INVALID_DATE', message: 'التاريخ غير صحيح' });
    }
    const to = q.to ?? (q.from ? dayOf(new Date(Math.max(Date.now(), startOf(q.from).getTime() + 30 * DAY))) : dayOf(new Date()));
    const from = q.from ?? dayOf(new Date(startOf(to).getTime() - 30 * DAY));
    if (from > to) throw new BadRequestException({ code: 'INVALID_RANGE', message: 'from بعد to' });
    if (startOf(to).getTime() - startOf(from).getTime() > 3 * 366 * DAY) {
      throw new BadRequestException({ code: 'RANGE_TOO_LONG', message: 'أقصى مدة ثلاث سنوات' });
    }
    return { from, to };
  }

  // ── الخط البياني: كل الأيام (أو الأسابيع) ولو كان العدد صفراً ──
  private async trend(ctx: Ctx, can: Record<string, boolean>, weekly: boolean) {
    const bucket = (col: string) =>
      weekly
        ? Prisma.raw(`to_char(date_trunc('week', ${col} + interval '3 hours'), 'YYYY-MM-DD')`)
        : Prisma.raw(`to_char(${col} + interval '3 hours', 'YYYY-MM-DD')`);
    const range = (col: string) => Prisma.sql`${Prisma.raw(col)} >= ${ctx.start} AND ${Prisma.raw(col)} < ${ctx.end}`;
    type Row = { d: string; n: number };
    const run = (sql: Prisma.Sql) => this.prisma.$queryRaw<Row[]>(sql);
    const series: Record<string, Promise<Row[]>> = {};
    if (can.rounds) {
      series.rounds = run(Prisma.sql`SELECT ${bucket('r."createdAt"')} AS d, count(*)::int AS n FROM quality.rounds r
        WHERE ${range('r."createdAt"')} GROUP BY 1`);
    }
    if (can.observations) {
      series.observations = run(Prisma.sql`SELECT ${bucket('o."createdAt"')} AS d, count(*)::int AS n FROM quality.observations o
        WHERE ${range('o."createdAt"')} ${ctx.dept ? Prisma.sql`AND o."sectionCode" = ${ctx.dept}` : Prisma.empty} GROUP BY 1`);
    }
    if (can.complaints) {
      series.complaints = run(Prisma.sql`SELECT ${bucket('c."createdAt"')} AS d, count(*)::int AS n FROM quality.complaints c
        WHERE ${range('c."createdAt"')} GROUP BY 1`);
    }
    if (can.surveys) {
      series.surveys = run(Prisma.sql`SELECT ${bucket('s."createdAt"')} AS d, count(*)::int AS n FROM clinic_patients.patient_surveys s
        WHERE ${range('s."createdAt"')} ${ctx.dept ? Prisma.sql`AND s.department::text = ${ctx.dept}` : Prisma.empty} GROUP BY 1`);
    }
    if (can.fileAudits) {
      // ما دقّقته الجودة بكل يوم، بلا مواعيد «مراجعة»
      series.fileAudits = run(Prisma.sql`SELECT ${bucket('f."createdAt"')} AS d, count(*)::int AS n FROM quality.file_audits f
        LEFT JOIN clinic_appointments.appointments a ON a.id = f."fileId"
        WHERE ${range('f."createdAt"')} AND a."appointmentType"::text IS DISTINCT FROM 'REVIEW'
        ${ctx.dept ? Prisma.sql`AND f.department::text = ${ctx.dept}` : Prisma.empty} GROUP BY 1`);
    }
    const keys = Object.keys(series);
    const results = await Promise.all(keys.map((k) => series[k]));
    const maps = results.map((rows) => new Map(rows.map((r) => [r.d, r.n])));

    const dates: string[] = [];
    let cursor = new Date(ctx.start.getTime() + TZ);
    if (weekly) cursor = new Date(cursor.getTime() - ((cursor.getUTCDay() + 6) % 7) * DAY); // الإثنين
    const last = new Date(ctx.end.getTime() + TZ - DAY);
    for (; cursor <= last; cursor = new Date(cursor.getTime() + (weekly ? 7 : 1) * DAY)) {
      dates.push(cursor.toISOString().slice(0, 10));
    }
    return dates.map((date) => ({ date, ...Object.fromEntries(keys.map((k, i) => [k, maps[i].get(date) ?? 0])) }));
  }

  // ── الجولات: الأقسام هنا أماكن الجولة لا أقسام العيادة، فلا يُطبَّق فلتر القسم ──
  private async rounds({ start, end }: Ctx) {
    const inRange = Prisma.sql`r."createdAt" >= ${start} AND r."createdAt" < ${end}`;
    const [byType, last, bySection, answers, employees, topItems] = await Promise.all([
      this.prisma.$queryRaw<Array<{ k: string; n: number }>>`
        SELECT r.type::text AS k, count(*)::int AS n FROM quality.rounds r WHERE ${inRange} GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ at: Date | null }>>`SELECT max("createdAt") AS at FROM quality.rounds`,
      this.prisma.$queryRaw<Array<{ code: string; name: string | null; count: number }>>`
        SELECT r."sectionCode" AS code, s."nameAr" AS name, count(*)::int AS count
        FROM quality.rounds r LEFT JOIN quality.sections s ON s.code = r."sectionCode"
        WHERE ${inRange} AND r."sectionCode" IS NOT NULL GROUP BY 1, 2 ORDER BY 3 DESC, 1`,
      this.prisma.$queryRaw<Array<{ k: string; n: number }>>`
        SELECT ra.answer::text AS k, count(*)::int AS n
        FROM quality.round_answers ra JOIN quality.rounds r ON r.id = ra."roundId"
        WHERE ${inRange} AND ra.answer IS NOT NULL GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(DISTINCT e->>'id')::int AS n
        FROM quality.round_answers ra JOIN quality.rounds r ON r.id = ra."roundId"
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(ra.employees) = 'array' THEN ra.employees ELSE '[]'::jsonb END) e
        WHERE ${inRange}`,
      this.prisma.$queryRaw<Array<{ itemCode: string; itemText: string; count: number }>>`
        SELECT ra."itemCode", (array_agg(ra."itemText" ORDER BY r."createdAt" DESC))[1] AS "itemText", count(*)::int AS count
        FROM quality.round_answers ra JOIN quality.rounds r ON r.id = ra."roundId"
        WHERE ${inRange} AND ra.answer = 'NON_COMPLIANT' GROUP BY 1 ORDER BY 3 DESC, 1 LIMIT 5`,
    ]);
    const types = fill(['MORNING', 'EVENING', 'SPECIALIZED'] as const, byType);
    const ans = fill(['COMPLIANT', 'NON_COMPLIANT', 'NEEDS_IMPROVEMENT'] as const, answers);
    const answered = ans.COMPLIANT + ans.NON_COMPLIANT + ans.NEEDS_IMPROVEMENT;
    return {
      total: types.MORNING + types.EVENING + types.SPECIALIZED,
      lastRoundAt: last[0]?.at ?? null,
      byType: types,
      bySection,
      answers: ans,
      complianceRate: answered ? round1((ans.COMPLIANT / answered) * 100) : null,
      nonCompliantEmployees: employees[0]?.n ?? 0,
      topNonCompliantItems: topItems,
    };
  }

  // ── تدقيق الملفات ومراجعات المرضى ──
  private async audits({ start, end, dept }: Ctx) {
    const s = await this.fileAudits.dashboardStats(start, end, dept);
    const status = { COMPLETED: 0, INCOMPLETE: 0, NOTE: 0 } as Record<string, number>;
    const perDept = new Map<string, { reviewed: number; notReviewed: number }>();
    const row = (d: string) => perDept.get(d) ?? (perDept.set(d, { reviewed: 0, notReviewed: 0 }), perDept.get(d)!);
    let total = 0;
    let reviewed = 0;
    for (const r of s.audited) {
      total += r.n;
      if (r.status) {
        reviewed += r.n;
        status[r.status] = (status[r.status] ?? 0) + r.n;
        row(r.department).reviewed += r.n;
      }
    }
    let notReviewed = 0;
    for (const r of s.pending) {
      notReviewed += r.n;
      row(r.department).notReviewed += r.n;
    }
    const order = Object.keys(s.names);
    const byDepartment = order
      .filter((d) => perDept.has(d))
      .map((d) => ({ code: d, name: s.names[d as keyof typeof s.names], ...perDept.get(d)! }));
    return {
      fileAudits: { total, reviewed, notReviewed, byStatus: status, byDepartment },
      patientReviews: {
        total: s.reviews.reduce((a, r) => a + r.n, 0),
        patients: s.reviewPatients,
        byDepartment: order
          .map((d) => ({ code: d, name: s.names[d as keyof typeof s.names], count: s.reviews.find((r) => r.department === d)?.n ?? 0 }))
          .filter((r) => r.count > 0),
      },
    };
  }

  // ── الملاحظات: «قيد المتابعة» هو الوضع الحالي بلا تاريخ، والباقي ضمن المدة ──
  private async observations({ start, end, dept }: Ctx) {
    const inRange = Prisma.sql`o."createdAt" >= ${start} AND o."createdAt" < ${end}`;
    const section = dept ? Prisma.sql`AND o."sectionCode" = ${dept}` : Prisma.empty;
    const [total, open, closed, bySource, bySection, avg] = await Promise.all([
      this.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM quality.observations o WHERE ${inRange} ${section}`,
      this.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM quality.observations o WHERE o.status = 'IN_FOLLOW_UP' ${section}`,
      this.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM quality.observations o WHERE ${inRange} AND o.status = 'CLOSED' ${section}`,
      this.prisma.$queryRaw<Array<{ k: string; n: number }>>`
        SELECT o.source::text AS k, count(*)::int AS n FROM quality.observations o WHERE ${inRange} ${section} GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ code: string; name: string | null; open: number; closed: number }>>`
        SELECT o."sectionCode" AS code, s."nameAr" AS name,
               count(*) FILTER (WHERE o.status = 'IN_FOLLOW_UP')::int AS open,
               count(*) FILTER (WHERE o.status = 'CLOSED')::int AS closed
        FROM quality.observations o LEFT JOIN quality.sections s ON s.code = o."sectionCode"
        WHERE ${inRange} ${section} GROUP BY 1, 2 ORDER BY (count(*)) DESC, 1`,
      this.prisma.$queryRaw<Array<{ days: number | null }>>`
        SELECT avg(extract(epoch FROM o."closedAt" - o."createdAt") / 86400)::float AS days
        FROM quality.observations o WHERE ${inRange} AND o.status = 'CLOSED' AND o."closedAt" IS NOT NULL ${section}`,
    ]);
    return {
      total: total[0].n,
      byStatus: { IN_FOLLOW_UP: open[0].n, CLOSED: closed[0].n },
      bySource: fill(['FIELD', 'FILE_AUDIT'] as const, bySource),
      bySection,
      avgCloseDays: avg[0]?.days == null ? null : round1(avg[0].days),
    };
  }

  // ── الشكاوى: القسم المعني فيها قسم إداري لا قسم عيادة، فلا يُطبَّق الفلتر ──
  private async complaints({ start, end }: Ctx) {
    const inRange = Prisma.sql`c."createdAt" >= ${start} AND c."createdAt" < ${end}`;
    const [byStatus, byDepartment, bySource, avg] = await Promise.all([
      this.prisma.$queryRaw<Array<{ k: string; n: number }>>`
        SELECT c.status::text AS k, count(*)::int AS n FROM quality.complaints c WHERE ${inRange} GROUP BY 1`,
      this.prisma.$queryRaw<Array<{ id: string | null; name: string | null; count: number }>>`
        SELECT c."departmentId" AS id, max(c."departmentName") AS name, count(*)::int AS count
        FROM quality.complaints c WHERE ${inRange} GROUP BY 1 ORDER BY 3 DESC, 2`,
      this.prisma.$queryRaw<Array<{ source: string | null; count: number }>>`
        SELECT NULLIF(trim(c.source), '') AS source, count(*)::int AS count
        FROM quality.complaints c WHERE ${inRange} GROUP BY 1 ORDER BY 2 DESC, 1`,
      this.prisma.$queryRaw<Array<{ days: number | null }>>`
        SELECT avg(extract(epoch FROM c."closedAt" - c."createdAt") / 86400)::float AS days
        FROM quality.complaints c WHERE ${inRange} AND c."closedAt" IS NOT NULL`,
    ]);
    const statuses = fill(['NEW', 'REFERRED', 'JUSTIFIED', 'SUMMONED', 'RESOLVED', 'CLOSED'] as const, byStatus);
    return {
      total: Object.values(statuses).reduce((a, b) => a + b, 0),
      byStatus: statuses,
      byDepartment,
      bySource,
      avgCloseDays: avg[0]?.days == null ? null : round1(avg[0].days),
    };
  }

  private async suggestions({ start, end }: Ctx) {
    const rows = await this.prisma.$queryRaw<Array<{ k: string; n: number }>>`
      SELECT status::text AS k, count(*)::int AS n FROM quality.suggestions
      WHERE "createdAt" >= ${start} AND "createdAt" < ${end} GROUP BY 1`;
    const byStatus = fill(['UNDER_STUDY', 'IMPLEMENTED'] as const, rows);
    return { total: byStatus.UNDER_STUDY + byStatus.IMPLEMENTED, byStatus };
  }

  // ── الاستبيانات: نفس حسبة /patients/surveys/stats على تاريخ الإنشاء ──
  private async surveys({ start, end, dept }: Ctx, from: string, to: string) {
    const rows = await this.prisma.$queryRaw<SurveyRow[]>`
      SELECT department::text AS department, "createdAt", sentiment, "followUpStatus",
             "overallCompanyRating", "staffExplanationRating", "specialistCareRating", "waitingAreaRating",
             "waitingDurationRating", "measurementAccuracyRating", "movementEaseRating",
             "medicalRecommendationRating", "insoleComfortRating", "exerciseQualityRating", "mobilityImprovementRating"
      FROM clinic_patients.patient_surveys
      WHERE "createdAt" >= ${start} AND "createdAt" < ${end}
        ${dept ? Prisma.sql`AND department::text = ${dept}` : Prisma.empty}`;

    const overall = satisfaction(rows);
    const bySentiment = { POSITIVE: 0, NEGATIVE: 0, NONE: 0 };
    const byFollowUp = { NONE: 0, NEEDS_CONTACT: 0, CUSTOMER_SERVICE: 0, CONTACTED: 0, REVIEWED: 0 } as Record<string, number>;
    for (const r of rows) {
      bySentiment[r.sentiment === 'POSITIVE' ? 'POSITIVE' : r.sentiment === 'NEGATIVE' ? 'NEGATIVE' : 'NONE']++;
      const f = r.followUpStatus ?? 'NONE';
      byFollowUp[f] = (byFollowUp[f] ?? 0) + 1;
    }

    const departments = (dept ? [dept] : [...CLINIC_DEPARTMENTS]).map((code) => {
      const list = rows.filter((r) => r.department === code);
      const s = satisfaction(list);
      const ratings = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 } as Record<string, number>;
      for (const r of list) if (r.overallCompanyRating >= 1 && r.overallCompanyRating <= 5) ratings[String(r.overallCompanyRating)]++;
      return {
        code,
        name: DEPT_NAMES[code],
        total: list.length,
        averageRating: s.averageRating,
        satisfactionPercent: s.satisfactionPercent,
        weightedSatisfactionPercent: code === 'PODIATRY' ? podiatryWeighted(list) : null,
        ratings,
        negative: list.filter((r) => r.sentiment === 'NEGATIVE').length,
        pendingFollowUp: list.filter((r) => r.followUpStatus === 'NEEDS_CONTACT' || r.followUpStatus === 'CUSTOMER_SERVICE').length,
        lowestQuestions: lowestQuestions(list),
      };
    });

    const months: string[] = [];
    for (let m = from.slice(0, 7); m <= to.slice(0, 7); ) {
      months.push(m);
      const [y, mo] = m.split('-').map(Number);
      m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
    }
    const byMonth = months.map((month) => {
      const list = rows.filter((r) => dayOf(r.createdAt).startsWith(month));
      return { month, total: list.length, satisfactionPercent: satisfaction(list).satisfactionPercent };
    });

    return {
      total: rows.length,
      satisfactionPercent: overall.satisfactionPercent,
      averageRating: overall.averageRating,
      bySentiment,
      byFollowUp,
      byDepartment: departments,
      byMonth,
    };
  }
}

interface Ctx { start: Date; end: Date; dept?: string }

interface SurveyRow {
  department: string;
  createdAt: Date;
  sentiment: string | null;
  followUpStatus: string | null;
  overallCompanyRating: number;
  [field: string]: any;
}

const avgOf = (vals: number[]) => (vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null);

/** مثل getStats: المتوسط مقرّب لخانة، والنسبة = المتوسط ÷ 5 × 100 بخانة. */
function satisfaction(list: SurveyRow[]) {
  const avg = avgOf(list.map((r) => r.overallCompanyRating).filter((v) => v != null)) ?? 0;
  return {
    averageRating: avg ? round1(avg) : 0,
    satisfactionPercent: round1((avg / 5) * 100),
  };
}

/** مثل computePodiatryWeightedScore ثم متوسطها في getStats. */
function podiatryWeighted(list: SurveyRow[]) {
  const percents = list
    .filter((r) => r.insoleComfortRating != null)
    .map((r) => {
      const others = [
        r.staffExplanationRating, r.specialistCareRating, r.waitingAreaRating,
        r.waitingDurationRating, r.overallCompanyRating, r.medicalRecommendationRating,
      ].filter((v) => v != null) as number[];
      if (!others.length) return null;
      const score = 0.5 * r.insoleComfortRating + 0.5 * (others.reduce((a, b) => a + b, 0) / others.length);
      return Math.round((score / 5) * 1000) / 10;
    })
    .filter((v): v is number => v != null);
  return percents.length ? Math.round((percents.reduce((a, b) => a + b, 0) / percents.length) * 10) / 10 : null;
}

/** أضعف 3 أسئلة حسب byQuestion (سؤال بلا إجابات يُترك). */
function lowestQuestions(list: SurveyRow[]) {
  return Object.keys(QUESTIONS)
    .map((key) => {
      const vals = list.map((r) => r[key]).filter((v) => v != null) as number[];
      const avg = avgOf(vals);
      return avg == null
        ? null
        : {
            key,
            label: QUESTIONS[key],
            averageRating: Math.round(avg * 100) / 100,
            satisfactionPercent: Math.round((avg / 5) * 1000) / 10,
            count: vals.length,
          };
    })
    .filter((q): q is NonNullable<typeof q> => q != null)
    .sort((a, b) => a.averageRating - b.averageRating || b.count - a.count)
    .slice(0, 3);
}
