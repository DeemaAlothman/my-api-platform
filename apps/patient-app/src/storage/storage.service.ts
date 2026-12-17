import { Injectable, Logger } from '@nestjs/common';
import {
  S3Client, PutObjectCommand, DeleteObjectCommand, CreateMultipartUploadCommand,
  UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3';
import { createHash } from 'crypto';
import { open, readFile, stat } from 'fs/promises';

const PART_SIZE = 16 * 1024 * 1024; // أقصى ما يُحمَّل بالذاكرة لكل رفع

const CACHE_CONTROL = 'public, max-age=31536000, immutable';

export interface UploadFileParams {
  filePath: string;
  fileName: string;
  contentType: string;
  folder: string;
}

export interface UploadFileResult {
  key: string;
  url: string;
}

// Abstraction حول تخزين الكائنات (S3-compatible) — Backblaze B2 حالياً، قابلة للاستبدال
// بأي مزوّد آخر (AWS S3, Cloudflare R2, MinIO) بدون تعديل أي منطق أعمال يستدعيها.
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private client: S3Client | null = null;
  private clientChecked = false;

  private getClient(): S3Client | null {
    if (this.clientChecked) return this.client;
    this.clientChecked = true;

    const endpoint = process.env.B2_ENDPOINT;
    const region = process.env.B2_REGION;
    const keyId = process.env.B2_KEY_ID;
    const applicationKey = process.env.B2_APPLICATION_KEY;
    if (!endpoint || !region || !keyId || !applicationKey) return null;

    this.client = new S3Client({
      endpoint,
      region,
      credentials: { accessKeyId: keyId, secretAccessKey: applicationKey },
    });
    return this.client;
  }

  isConfigured(): boolean {
    return !!this.getClient() && !!process.env.B2_BUCKET;
  }

  async uploadFile(params: UploadFileParams): Promise<UploadFileResult> {
    const client = this.getClient();
    const bucket = process.env.B2_BUCKET;
    if (!client || !bucket) throw new Error('STORAGE_NOT_CONFIGURED');

    const key = `${params.folder}/${params.fileName}`;
    const { size } = await stat(params.filePath);
    if (size > PART_SIZE) {
      await this.uploadInParts(client, bucket, key, params, size);
      return { key, url: this.getPublicUrl(key) };
    }
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: await readFile(params.filePath),
        ContentType: params.contentType,
        CacheControl: CACHE_CONTROL,
      }),
    );
    return { key, url: this.getPublicUrl(key) };
  }

  // الملف الكبير يُرسل جزءاً جزءاً: ذاكرة ثابتة، والجزء الذي يفشل يُعاد وحده.
  // لا يظهر الملف بالتخزين إلا بعد اكتمال كل الأجزاء، وأي فشل يُلغي ما رُفع.
  private async uploadInParts(client: S3Client, bucket: string, key: string, params: UploadFileParams, size: number) {
    const target = { Bucket: bucket, Key: key };
    const { UploadId } = await client.send(
      new CreateMultipartUploadCommand({ ...target, ContentType: params.contentType, CacheControl: CACHE_CONTROL }),
    );
    const file = await open(params.filePath, 'r');
    try {
      const parts: { ETag?: string; PartNumber: number }[] = [];
      for (let offset = 0; offset < size; offset += PART_SIZE) {
        const body = Buffer.alloc(Math.min(PART_SIZE, size - offset));
        const { bytesRead } = await file.read(body, 0, body.length, offset);
        if (bytesRead !== body.length) throw new Error('الملف المؤقت تغيّر أثناء الرفع');
        const PartNumber = parts.length + 1;
        const { ETag } = await client.send(new UploadPartCommand({
          ...target, UploadId, PartNumber, Body: body,
          ContentMD5: createHash('md5').update(body).digest('base64'), // يرفض التخزين أي جزء وصل تالفاً
        }));
        parts.push({ ETag, PartNumber });
      }
      await client.send(new CompleteMultipartUploadCommand({ ...target, UploadId, MultipartUpload: { Parts: parts } }));
    } catch (e) {
      await client.send(new AbortMultipartUploadCommand({ ...target, UploadId })).catch((err: any) =>
        this.logger.warn(`Failed to abort multipart upload "${key}": ${err.message}`));
      throw e;
    } finally {
      await file.close();
    }
  }

  async deleteFile(key: string): Promise<void> {
    const client = this.getClient();
    const bucket = process.env.B2_BUCKET;
    if (!client || !bucket || !key) return;
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    } catch (e: any) {
      // فشل حذف الملف القديم لا يفشّل العملية — يُسجَّل فقط لتنظيفه لاحقاً
      this.logger.warn(`Failed to delete object "${key}" from storage: ${e.message}`);
    }
  }

  getPublicUrl(key: string): string {
    const base = (process.env.B2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
    return `${base}/${key}`;
  }
}
