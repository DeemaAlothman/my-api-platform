import type { StorageEngine } from 'multer';
import {
  ArgumentsHost, BadRequestException, Catch, ExceptionFilter, HttpException, PayloadTooLargeException,
} from '@nestjs/common';
import { createWriteStream, mkdirSync, readdirSync, statSync, unlinkSync } from 'fs';
import { statfs, unlink } from 'fs/promises';
import { pipeline } from 'stream/promises';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { extname, join } from 'path';

// FILE_STORAGE_ROOT يبقى فقط لخدمة الملفات القديمة المرفوعة قبل الانتقال لـBackblaze B2
// (توافق للخلف — انظر ExercisesService.getMediaFilePath).
export const FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/app/uploads';

// الرفع يُكتب مؤقتاً على القرص ثم يُرسل لـB2 على أجزاء ويُحذف، فلا يُحمَّل الملف كاملاً بالذاكرة.
// المجلد داخل /tmp عمداً: منفصل تماماً عن /app/uploads حيث الملفات الحقيقية القديمة.
export const UPLOAD_TMP_DIR = join(tmpdir(), 'exercise-media-uploads');
export const MAX_FILE_MB = 500;
// يطابق مهلة المسار نفسه بالـgateway وnginx
export const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_FILE_SIZE = MAX_FILE_MB * 1024 * 1024;
const MIN_FREE_BYTES = 3 * 1024 * 1024 * 1024; // لا يُقبل رفع إن كان سيُقرّب القرص من الامتلاء
const STALE_TMP_MS = 2 * 60 * 60 * 1000;

const VIDEO_MIME = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-msvideo'];
// صيغ الصور المسموحة بالامتداد — يُستخدم فقط لما نوع الملف (mimetype) يصل فاضي أو
// application/octet-stream (بيصير مع بعض متصفحات الموبايل عند الرفع من الكاميرا/المعرض)
const ALLOWED_IMAGE_EXT = /\.(jpe?g|png|heic|heif|webp|gif|bmp|tiff?|avif)$/i;

// بقايا رفع انقطع بإيقاف الخدمة — لا يلمس إلا المجلد المؤقت
function removeStaleTmpFiles() {
  for (const name of readdirSync(UPLOAD_TMP_DIR)) {
    const path = join(UPLOAD_TMP_DIR, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > STALE_TMP_MS) unlinkSync(path);
    } catch { /* حُذف بالتوازي */ }
  }
}

async function prepareTmpDir() {
  mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
  removeStaleTmpFiles();
  const fsInfo = await statfs(UPLOAD_TMP_DIR);
  if (fsInfo.bavail * fsInfo.bsize < MIN_FREE_BYTES) {
    throw new HttpException(
      { code: 'STORAGE_FULL', message: 'المساحة الفاضية على الخادم لا تكفي لرفع الملف — راجع مسؤول النظام' },
      507,
    );
  }
}

// بديل diskStorage: ذاك لا ينتبه لانقطاع المتصفح في منتصف الرفع، فيبقى الملف الناقص مفتوحاً على القرص
const tmpFileStorage: StorageEngine = {
  _handleFile(req, file, cb) {
    const path = join(UPLOAD_TMP_DIR, randomUUID());
    const write = async () => {
      await prepareTmpDir();
      const out = createWriteStream(path);
      const onClose = () => { if (!req.complete) out.destroy(new Error('انقطع الرفع قبل اكتماله')); };
      req.once('close', onClose);
      if (req.destroyed) onClose();
      try {
        await pipeline(file.stream, out);
      } catch (e) {
        await unlink(path).catch(() => {});
        throw e;
      } finally {
        req.off('close', onClose);
      }
      return out.bytesWritten;
    };
    write().then((size) => cb(null, { path, size }), (e) => cb(e));
  },
  _removeFile(_req, file, cb) {
    unlink(file.path).then(() => cb(null), () => cb(null));
  },
};

export const exerciseMediaMulterOptions = {
  storage: tmpFileStorage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (_req: any, file: any, cb: any) => {
    const mimetype = file.mimetype || '';
    const isImageMime = mimetype.startsWith('image/');
    const isVideoMime = VIDEO_MIME.includes(mimetype);
    const mimeUnknown = !mimetype || mimetype === 'application/octet-stream';
    const ext = extname(file.originalname).toLowerCase();
    const allowedByExt = mimeUnknown && ALLOWED_IMAGE_EXT.test(ext);

    if (!isImageMime && !isVideoMime && !allowedByExt) {
      return cb(new BadRequestException('نوع الملف غير مدعوم — يُسمح فقط بصور (بكل صيغها) أو فيديو (mp4/mov/webm/avi)'), false);
    }
    cb(null, true);
  },
};

// رسالة multer الافتراضية «File too large» لا تذكر الحد
@Catch(PayloadTooLargeException)
export class FileTooLargeFilter implements ExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost) {
    const http = host.switchToHttp();
    http.getResponse().status(413).json({
      success: false,
      code: 'FILE_TOO_LARGE',
      message: `حجم الملف أكبر من الحد المسموح (${MAX_FILE_MB} ميغابايت)`,
      details: { maxMb: MAX_FILE_MB },
      timestamp: new Date().toISOString(),
      path: http.getRequest().url,
    });
  }
}
