/**
 * تقييم الزميل مجهول لكل المستخدمين. تُنتقى الحقول المسموحة انتقاءً، فلا يتسرّب حقلٌ
 * يُضاف لاحقاً، ولا يُرجَع وقت الإرسال لأنه يدلّ على صاحبه.
 */
export function toAnonymousPeer(p: {
  id: string;
  formId: string;
  score: number | null;
  strengths: string | null;
  improvements: string | null;
  comments: string | null;
}) {
  return {
    id: p.id,
    formId: p.formId,
    score: p.score,
    strengths: p.strengths,
    improvements: p.improvements,
    comments: p.comments,
  };
}
