-- نقل فيديوهات المكتبة السابقة إلى التمارين المستوردة بنفس الاسم.
-- نسخ روابط فقط: التمرين القديم يحتفظ برابطه، ولا يُستبدل فيديو رُفع على الجديد. يُعاد تشغيله بلا أثر.
-- الدفعة المحذوفة تُعرَف بلحظتها: حُذفت وأُضيف الجديد بمعاملة واحدة، فالوقت نفسه.
-- يُشغَّل بعد نشر حماية الملف المشترك في uploadMedia.
WITH moved AS (
  UPDATE patient_app.exercises n
  SET "mediaType" = o."mediaType", "mediaUrl" = o."mediaUrl", "mediaStorageKey" = o."mediaStorageKey",
      "thumbnailUrl" = o."thumbnailUrl", "updatedAt" = NOW()
  FROM patient_app.exercises o
  WHERE n."deletedAt" IS NULL AND n."mediaUrl" IS NULL
    AND o."deletedAt" = n."createdAt" AND o."nameAr" = n."nameAr" AND o."mediaUrl" IS NOT NULL
  RETURNING n.id
)
SELECT count(*) AS "فيديوهات نُقلت" FROM moved;
