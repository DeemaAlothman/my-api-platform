// حساب علامات التقييم. دوال صافية بلا قاعدة بيانات، والتقريب للعرض فقط لا هنا.

export const SCORED_CATEGORIES = ['PERFORMANCE', 'SKILLS', 'BEHAVIOR'] as const;
export type ScoredCategory = (typeof SCORED_CATEGORIES)[number];
export type CategoryWeights = Record<ScoredCategory, number>;

// الأهداف معلّقة: معاييرها تبقى محفوظة ولا تدخل في الحساب
export const SUSPENDED_CATEGORY = 'GOALS';

export interface SnapshotCriterion {
  id: string;
  category: ScoredCategory;
  weight: number;
  maxScore: number;
}

export interface FinalWeights {
  self: number;
  manager: number;
  peer: number;
  hr: number;
}

export type PeriodType = 'FULL_360' | 'MANAGER_ONLY';

export const FINAL_WEIGHTS: Record<PeriodType, FinalWeights> = {
  FULL_360: { self: 20, manager: 40, peer: 30, hr: 10 },
  MANAGER_ONLY: { self: 0, manager: 100, peer: 0, hr: 0 },
};

export interface ScoringSnapshot {
  categoryWeights: CategoryWeights;
  criteria: SnapshotCriterion[];
  finalWeights: FinalWeights;
}

export const CATEGORY_LABELS: Record<ScoredCategory, string> = {
  PERFORMANCE: 'الأداء',
  SKILLS: 'المهارات',
  BEHAVIOR: 'السلوك',
};

/** يُرجع الأوزان موحَّدة، أو نص الخطأ. فئةٌ لم تُذكر وزنها صفر. */
export function parseCategoryWeights(input: unknown): CategoryWeights | string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return 'categoryWeights يجب أن تحتوي أوزان الفئات: PERFORMANCE وSKILLS وBEHAVIOR';
  }
  const raw = input as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((k) => !(SCORED_CATEGORIES as readonly string[]).includes(k));
  if (unknown.length > 0) {
    return `فئات غير مقبولة في الأوزان: ${unknown.join('، ')}. المقبول: ${SCORED_CATEGORIES.join('، ')}`;
  }
  const result = {} as CategoryWeights;
  for (const c of SCORED_CATEGORIES) {
    const v = raw[c] ?? 0;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
      return `وزن فئة ${CATEGORY_LABELS[c]} يجب أن يكون رقماً من 0 إلى 100`;
    }
    result[c] = v;
  }
  const sum = SCORED_CATEGORIES.reduce((s, c) => s + result[c], 0);
  if (Math.abs(sum - 100) > 1e-9) {
    return `مجموع أوزان الفئات يجب أن يكون 100 بالضبط، والمجموع الحالي ${Number(sum.toFixed(4))}`;
  }
  return result;
}

/** فئة لها وزن وليس فيها ما يُقاس عليه تجعل الوصول إلى 100 مستحيلاً. */
export function findEmptyWeightedCategories(
  weights: CategoryWeights,
  criteria: Array<{ category: string; weight: number }>,
): ScoredCategory[] {
  return SCORED_CATEGORIES.filter(
    (c) => weights[c] > 0 && !criteria.some((k) => k.category === c && k.weight > 0),
  );
}

export interface CategoryScore {
  category: ScoredCategory;
  weight: number;
  score: number | null;
}

/** نتيجة كل فئة، وتكون null إن بقي فيها معيار بلا علامة. */
export function computeCategoryScores(
  snapshot: ScoringSnapshot,
  scores: Map<string, number | null | undefined>,
): CategoryScore[] {
  return SCORED_CATEGORIES.map((category) => {
    const weight = snapshot.categoryWeights[category];
    const criteria = snapshot.criteria.filter((c) => c.category === category);
    const totalWeight = criteria.reduce((s, c) => s + c.weight, 0);
    if (criteria.some((c) => scores.get(c.id) == null)) return { category, weight, score: null };
    if (totalWeight === 0) return { category, weight, score: 0 };
    const earned = criteria.reduce((s, c) => s + (c.weight * scores.get(c.id)!) / c.maxScore, 0);
    return { category, weight, score: (weight * earned) / totalWeight };
  });
}

/** العلامة الكلية من 100، أو null إن لم تكتمل. */
export function computeTotal(categories: CategoryScore[]): number | null {
  if (categories.some((c) => c.score === null)) return null;
  return categories.reduce((s, c) => s + c.score!, 0);
}

export function computePeerTotal(scores: number[]): number {
  return (scores.reduce((s, x) => s + x, 0) / scores.length) * 10;
}

export function computeFinal(
  w: FinalWeights,
  parts: { self: number; manager: number; peer: number; hrScore: number },
): number {
  return (w.self * parts.self + w.manager * parts.manager + w.peer * parts.peer + w.hr * parts.hrScore * 10) / 100;
}

export type FinalRatingValue = 'EXCELLENT' | 'VERY_GOOD' | 'GOOD' | 'SATISFACTORY' | 'NEEDS_IMPROVEMENT';

export function ratingOf(finalScore: number): FinalRatingValue {
  // كي لا تنزل 90 المحسوبة 89.99999999 إلى التقدير الأدنى
  const s = finalScore + 1e-9;
  if (s >= 90) return 'EXCELLENT';
  if (s >= 80) return 'VERY_GOOD';
  if (s >= 70) return 'GOOD';
  if (s >= 60) return 'SATISFACTORY';
  return 'NEEDS_IMPROVEMENT';
}
