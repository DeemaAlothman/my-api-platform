-- إعادةُ تسمية حالات استقبال المقومات إلى رموز الأطراف الصناعية، بطلبِ فريق
-- الواجهة: عرضُ الحالة عندهم جاهزٌ للرموز الجديدة وحدَها، فالقيمُ القديمة
-- المحفوظة لا تَظهر لها شارةٌ ما لم تُحوَّل مع النشر نفسِه.
--
-- والعمودُ نصٌّ لا `enum`، فلا بنيةَ تُمَسّ — تحويلُ قيمٍ لا غير.
--
-- `IN_EXAMINATION` تَنقسم: طابَقها الفريقُ بـ`ASSESSMENT` كلَّها، لكنَّ القاعدةَ
-- التي كتبوها هم تقول إن «معاينة» تَبدأ بتعيين فريق المعالجين. فاستقبالٌ بلا
-- مُعالِجٍ معيَّنٍ حالُه «استقبال». والحسابُ من البيانات هو ما طلبوه في فقرةِ
-- الترحيل نفسِها، وهو أصدقُ من مطابقةٍ ثابتة.
--
-- ولا تَنزل حالة: كلُّ تحويلٍ إلى الرتبة المقابلة، و`DELIVERED` لا تُمَسّ —
-- التسليمُ بالزرِّ القديم يبقى تسليماً و`deliveredAt` كافٍ، كما أقرَّ الفريق.
--
-- والملفُّ قابلٌ لإعادة التشغيل: الشرطُ على الرموز القديمة وحدَها، فلا صفَّ
-- يُمَسّ مرّتين ولا سطرَ تدقيقٍ يُكرَّر بلا سبب.

-- (1) الأثرُ أولاً: «من» و«إلى» لكلِّ صفٍّ سيَتغيَّر، في الجدول نفسِه الذي
--     تُسجَّل فيه تغييراتُ الحالة، فيبقى تاريخُ الاستقبال متّصلاً. ولو تعذَّر
--     هذا السطرُ فشل الترحيلُ كلُّه ولم تُحوَّل قيمة — لا يُغيَّر ما لا أثرَ له.
INSERT INTO public.audit_logs
  ("userId", username, action, resource, "resourceId", method, path, ip, metadata, "createdAt")
SELECT NULL, NULL, 'ORTHOTICS_RECEPTION_STATUS_CHANGED', 'orthotics_receptions', r.id,
       'SYSTEM', '/api/v1/orthotics/receptions/' || r.id, NULL,
       jsonb_build_object(
         'from', r.status,
         'to', CASE
                 WHEN r.status = 'IN_EXAMINATION'
                      AND COALESCE(array_length(r."practitionerIds", 1), 0) > 0 THEN 'ASSESSMENT'
                 WHEN r.status = 'IN_EXAMINATION' THEN 'INTAKE'
                 WHEN r.status = 'EXAMINED'       THEN 'COMMITTEE_REVIEW'
                 WHEN r.status = 'MEASURED'       THEN 'FITTING'
               END,
         'trigger', 'STATUS_RENAME_MIGRATION_20261129'),
       NOW()
FROM "clinic_orthotics"."orthotics_receptions" r
WHERE r.status IN ('IN_EXAMINATION', 'EXAMINED', 'MEASURED');

-- (2) ثم التحويل
UPDATE "clinic_orthotics"."orthotics_receptions"
SET status = CASE
      WHEN status = 'IN_EXAMINATION'
           AND COALESCE(array_length("practitionerIds", 1), 0) > 0 THEN 'ASSESSMENT'
      WHEN status = 'IN_EXAMINATION' THEN 'INTAKE'
      WHEN status = 'EXAMINED'       THEN 'COMMITTEE_REVIEW'
      WHEN status = 'MEASURED'       THEN 'FITTING'
      ELSE status
    END
WHERE status IN ('IN_EXAMINATION', 'EXAMINED', 'MEASURED');
