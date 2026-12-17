import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { CreateExerciseDto, UpdateExerciseDto, ListExercisesQueryDto } from './dto/exercise.dto';
import { join, extname } from 'path';
import { unlink } from 'fs/promises';
import { randomUUID } from 'crypto';
import { FILE_STORAGE_ROOT } from './exercise-media.config';
import { withThumbnailFallback } from '../common/exercise-thumbnail.util';

@Injectable()
export class ExercisesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private include() {
    return {
      bodyRegion: true,
      targetRegion: true,
      subTargetRegion: true,
      goals: { include: { goal: true } },
    } as const;
  }

  async findAll(query: ListExercisesQueryDto) {
    const where: any = { deletedAt: null };
    if (query.bodyRegionId) where.bodyRegionId = query.bodyRegionId;
    if (query.targetRegionId) where.targetRegionId = query.targetRegionId;
    if (query.subTargetRegionId) where.subTargetRegionId = query.subTargetRegionId;
    if (query.goalId) where.goals = { some: { goalId: query.goalId } };
    if (query.exerciseType) where.exerciseType = query.exerciseType;
    if (query.search) {
      where.OR = [
        { nameAr: { contains: query.search, mode: 'insensitive' } },
        { nameEn: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    const exercises = await this.prisma.exercise.findMany({ where, include: this.include(), orderBy: { nameAr: 'asc' } });
    return exercises.map(withThumbnailFallback);
  }

  async findOne(id: string) {
    const exercise = await this.prisma.exercise.findFirst({ where: { id, deletedAt: null }, include: this.include() });
    if (!exercise) throw new NotFoundException('التمرين غير موجود');
    return withThumbnailFallback(exercise);
  }

  // يشمل المحذوف: التمرين المحذوف من المكتبة يبقى ببرامج المرضى، فلا ينقطع فيديوه عنهم
  async findForMedia(id: string) {
    const exercise = await this.prisma.exercise.findUnique({ where: { id } });
    if (!exercise) throw new NotFoundException('التمرين غير موجود');
    return exercise;
  }

  async create(dto: CreateExerciseDto, userId: string) {
    const { goalIds, ...data } = dto;
    const created = await this.prisma.exercise.create({
      data: {
        ...data,
        createdByUserId: userId,
        ...(goalIds?.length ? { goals: { create: goalIds.map((goalId) => ({ goalId })) } } : {}),
      },
      include: this.include(),
    });
    return withThumbnailFallback(created);
  }

  async update(id: string, dto: UpdateExerciseDto, userId: string) {
    await this.findOne(id);
    const { goalIds, ...data } = dto;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (goalIds !== undefined) {
        await tx.exerciseGoalLink.deleteMany({ where: { exerciseId: id } });
        if (goalIds.length) {
          await tx.exerciseGoalLink.createMany({ data: goalIds.map((goalId) => ({ exerciseId: id, goalId })) });
        }
      }
      return tx.exercise.update({
        where: { id },
        data: { ...data, updatedByUserId: userId },
        include: this.include(),
      });
    });
    return withThumbnailFallback(updated);
  }

  // حذف ناعم: يختفي التمرين من المكتبة والقوائم، ويبقى محفوظاً حتى لا تنكسر الإسنادات وسجلات التنفيذ السابقة
  async remove(id: string, userId: string) {
    await this.findOne(id);
    await this.prisma.exercise.update({
      where: { id },
      data: { deletedAt: new Date(), updatedByUserId: userId },
    });
    return { id, message: 'تم حذف التمرين' };
  }

  // رفع ملف الوسائط (فيديو/صورة) للتمرين — يُخزَّن على Backblaze B2 (S3-compatible) عبر StorageService.
  // ترتيب الخطوات مقصود: رفع أولاً → تحديث DB → حذف القديم فقط بعد نجاح كل شي (صفر خطر فقدان وسائط).
  async uploadMedia(id: string, file: Express.Multer.File, userId: string) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'لم يصل أي ملف — الحقل المطلوب اسمه file' });
    try {
      return await this.storeMedia(id, file, userId);
    } finally {
      await unlink(file.path).catch(() => {}); // الملف المؤقت فقط
    }
  }

  private async storeMedia(id: string, file: Express.Multer.File, userId: string) {
    const exercise = await this.findOne(id);

    if (!this.storage.isConfigured()) {
      throw new BadRequestException({ code: 'STORAGE_NOT_CONFIGURED', message: 'تخزين الوسائط غير مهيأ بعد على الخادم' });
    }

    const mediaType = file.mimetype.startsWith('video/') ? 'VIDEO' : 'IMAGE';
    const ext = extname(file.originalname) || (mediaType === 'VIDEO' ? '.mp4' : '.jpg');
    const uploaded = await this.storage.uploadFile({
      filePath: file.path,
      fileName: `${randomUUID()}${ext}`,
      contentType: file.mimetype,
      folder: `patient-app/exercises/${id}/media`,
    });

    let updated;
    try {
      updated = await this.prisma.exercise.update({
        where: { id },
        data: {
          mediaType: mediaType as any,
          mediaUrl: uploaded.url,
          mediaStorageKey: uploaded.key,
          updatedByUserId: userId,
        },
        include: this.include(),
      });
    } catch (e) {
      // فشل تحديث قاعدة البيانات بعد نجاح الرفع → احذفي الملف يلي تو رفعناه لتجنّب ملفات يتيمة (rollback)
      await this.storage.deleteFile(uploaded.key);
      throw e;
    }

    // استبدال ملف سابق مخزّن بـB2 — يُحذف فقط بعد نجاح كل شي فوق، وإن لم يكن تمرين آخر يستعمله:
    // تمارين المكتبة الجديدة تشارك فيديو سابقاتها المحذوفة الباقية ببرامج المرضى
    const oldKey = exercise.mediaStorageKey;
    if (oldKey && oldKey !== uploaded.key) {
      const stillUsed = await this.prisma.exercise.count({ where: { mediaStorageKey: oldKey } }).catch(() => 1);
      if (!stillUsed) this.storage.deleteFile(oldKey).catch(() => {});
    }

    return withThumbnailFallback(updated);
  }

  // توافق للخلف: ملفات مرفوعة قبل الانتقال لـB2 (مخزّنة محلياً، mediaStorageKey فاضي) تبقى تُخدَّم من القرص كما هي
  async getMediaFilePath(id: string): Promise<string> {
    const dir = join(FILE_STORAGE_ROOT, 'exercises', id);
    const { readdirSync } = await import('fs');
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {
      throw new NotFoundException('لا يوجد ملف وسائط لهذا التمرين');
    }
    if (files.length === 0) throw new NotFoundException('لا يوجد ملف وسائط لهذا التمرين');
    files.sort();
    return join(dir, files[files.length - 1]);
  }
}
