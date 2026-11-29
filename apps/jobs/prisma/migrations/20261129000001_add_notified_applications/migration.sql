-- أيُّ طلبِ توظيفٍ أُرسِل عنه إشعارٌ من قبل. جدولٌ جديد فقط، لا يَلمس جدولاً موجوداً.
--
-- ضروريٌّ لأن الطلباتِ نفسَها ليست عندنا: خدمةُ jobs تقرؤها عبر HTTP من النظام
-- الخارجي، فلا عمودَ عندنا نُعلِّم فيه «أُشعِر به». وبغير هذا الجدول يُعاد
-- الإشعارُ عن الطلب نفسِه كلَّ دورةِ سحب، وبعد كلِّ إعادةِ تشغيل.
CREATE TABLE "jobs"."notified_applications" (
    "applicationId" TEXT NOT NULL,
    "notifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notified_applications_pkey" PRIMARY KEY ("applicationId")
);
