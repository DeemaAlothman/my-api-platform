-- إعادةُ تسميةِ صلاحيةِ تصدير PDF لتتَّسق مع نمط صلاحيات العيادة، بطلبِ فريق الواجهة:
--   clinic:cases:export-pdf  ←  clinic.cases.export_pdf
-- نقاطٌ بدل النقطتين، وشرطةٌ سفليةٌ في الكلمة المركَّبة — كما في
-- `clinic.prosthetics.notify_incomplete_form` و`clinic.patients.view_documents`.
--
-- الاسمُ لا يَظهر في أيِّ كودٍ في الخادم (فُحِص المستودعُ كلُّه): لا يَحرس نقطةَ
-- وصول، إنما تقرؤه الواجهةُ لتُظهر الزرَّ. وروابطُ الأدوار في `role_permissions`
-- بالمعرِّف لا بالاسم، فلا تَنفكّ بإعادة التسمية — والصفُّ نفسُه يبقى بمعرِّفه.
--
-- والحارسُ `NOT EXISTS` يَمنع تعارضَ الاسم الفريد لو شُغِّل الترحيلُ مرّتين، أو
-- لو كان الاسمُ الجديد قد أُنشئ يدوياً.
UPDATE users.permissions
SET name = 'clinic.cases.export_pdf', "updatedAt" = NOW()
WHERE name = 'clinic:cases:export-pdf'
  AND NOT EXISTS (
    SELECT 1 FROM users.permissions p2 WHERE p2.name = 'clinic.cases.export_pdf'
  );
