import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { diskStorage } from 'multer';
import { extname, join } from 'path';

const ROOT = join(process.env.FILE_STORAGE_ROOT || '/app/uploads', 'rounds');
const MAX_FILE_SIZE = 15 * 1024 * 1024;

// النوع يُشتق من الامتداد المسموح لا من ادعاء المتصفح (بعض الجوالات ترسله فارغاً)
const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.heic': 'image/heic', '.heif': 'image/heif', '.pdf': 'application/pdf',
};

export const mimeOf = (name: string) => TYPES[extname(name).toLowerCase()];
export const filePath = (storedName: string) => join(ROOT, storedName);

export const roundAttachmentOptions = {
  storage: diskStorage({
    destination: (_req: any, _file: any, cb: any) => {
      try {
        mkdirSync(ROOT, { recursive: true });
        cb(null, ROOT);
      } catch (err) {
        cb(err, ROOT);
      }
    },
    filename: (_req: any, file: any, cb: any) => cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (_req: any, file: any, cb: any) =>
    mimeOf(file.originalname)
      ? cb(null, true)
      : cb(new BadRequestException({ code: 'INVALID_FILE_TYPE', message: 'يُقبل صورة أو PDF فقط' }), false),
};
