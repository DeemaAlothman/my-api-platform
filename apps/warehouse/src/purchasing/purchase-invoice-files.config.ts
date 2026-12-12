import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { BadRequestException } from '@nestjs/common';

/**
 * مرفقاتُ فواتير الشراء — صورةُ الفاتورة الورقية أو ملفُّها من المورّد.
 *
 * تُحفَظ على القرص داخل volume ثابتٍ على السيرفر، لا داخل الحاوية، فلا تَضيع
 * عند إعادة بناء الصورة. ونفسُ نمطِ المقومات والمرضى حرفاً بحرف.
 *
 * والاسمُ على القرص `uuid` لا اسمُ الملفِّ الأصلي، فاسمٌ فيه `../` أو محارفُ
 * نظامٍ لا يَقدر يَخرج من المجلد. والاسمُ الأصليُّ يُحفَظ بالقاعدة للعرض وحده.
 */
export const FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/app/uploads';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

// الامتدادُ يُفحَص فقط لما نوعُ الملف يَصل فاضياً أو application/octet-stream،
// وهاد بيصير مع بعض متصفحات الموبايل عند الرفع من الكاميرا أو المعرض.
const ALLOWED_EXT = /\.(jpe?g|png|pdf)$/i;
const ALLOWED_MIME = ['image/jpeg', 'image/jpg', 'image/png', 'application/pdf'];

export const purchaseInvoiceAttachmentMulterOptions = {
  storage: diskStorage({
    destination: (req: any, _file: any, cb: any) => {
      const invoiceId = req.params.id;
      const dir = join(FILE_STORAGE_ROOT, 'purchase-invoices', invoiceId, 'attachments');
      try {
        mkdirSync(dir, { recursive: true });
        cb(null, dir);
      } catch (err) {
        cb(err, dir);
      }
    },
    filename: (_req: any, file: any, cb: any) => {
      cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`);
    },
  }),
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (req: any, file: any, cb: any) => {
    const mimetype = (file.mimetype || '').toLowerCase();
    const ext = extname(file.originalname || '').toLowerCase();
    const mimeUnknown = !mimetype || mimetype === 'application/octet-stream';
    const allowed = ALLOWED_MIME.includes(mimetype) || (mimeUnknown && ALLOWED_EXT.test(ext));

    if (!allowed) {
      return cb(new BadRequestException({
        code: 'ATTACHMENT_TYPE_NOT_ALLOWED',
        message: 'نوع الملف غير مسموح — يُقبل JPEG أو PNG أو PDF فقط',
      }), false);
    }
    const contentLength = parseInt(req.headers['content-length'] || '0', 10);
    if (contentLength > MAX_FILE_SIZE) {
      return cb(new BadRequestException({
        code: 'ATTACHMENT_TOO_LARGE',
        message: 'حجم الملف يتجاوز 10MB',
      }), false);
    }
    cb(null, true);
  },
};
