import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Suggestion } from '@prisma/client';
import { PERMISSIONS } from '@shared';
import { dateRange, paged } from '../core/dto';
import { DirectoryService } from '../core/directory.service';
import { PrismaService } from '../core/prisma.service';
import { lockUser, nextNumber, oneMinuteAgo } from '../core/tx.util';
import { CreateSuggestionDto, SuggestionsQueryDto, UpdateSuggestionDto } from './suggestions.dto';

const P = PERMISSIONS.QUALITY;

interface AuthUser { userId: string; username?: string; permissions: string[] }

export const STATUS_NAMES = { UNDER_STUDY: 'قيد الدراسة', IMPLEMENTED: 'تم التنفيذ' } as const;

const present = (s: Suggestion) => ({ ...s, statusName: STATUS_NAMES[s.status] });

@Injectable()
export class SuggestionsService {
  constructor(private readonly prisma: PrismaService, private readonly directory: DirectoryService) {}

  async create(dto: CreateSuggestionDto, user: AuthUser) {
    if (dto.qualityNote && !this.canManage(user)) {
      throw new ForbiddenException({ code: 'QUALITY_NOTE_FORBIDDEN', message: 'ملاحظة الجودة يكتبها قسم الجودة فقط' });
    }
    // اسم الموظف من حسابه، لا مما يُرسَل
    const employee = await this.directory.employeeOfUser(user.userId);
    const employeeName = employee?.name ?? (await this.directory.nameOfUser(user));
    const manager = this.canManage(user);
    const name = manager ? await this.directory.nameOfUser(user) : null;

    const row = await this.prisma.$transaction(async (tx) => {
      await lockUser(tx, user.userId);
      const duplicate = await tx.suggestion.findFirst({
        where: { createdBy: user.userId, problem: dto.problem, proposal: dto.proposal, createdAt: { gte: oneMinuteAgo() } },
      });
      if (duplicate) {
        throw new ConflictException({
          code: 'SUGGESTION_JUST_CREATED', message: 'سُجّل هذا المقترح قبل لحظات',
          details: { id: duplicate.id, number: duplicate.number },
        });
      }
      return tx.suggestion.create({
        data: {
          number: await nextNumber(tx, 'QS'),
          employeeId: employee?.id ?? null,
          employeeName,
          createdBy: user.userId,
          problem: dto.problem,
          proposal: dto.proposal,
          qualityNote: dto.qualityNote ?? null,
          ...(dto.qualityNote && { reviewedBy: user.userId, reviewedByName: name, reviewedAt: new Date() }),
        },
      });
    });
    return present(row);
  }

  async list(q: SuggestionsQueryDto, user: AuthUser) {
    const where: Prisma.SuggestionWhereInput = {
      ...this.visibleTo(user),
      status: q.status,
      createdAt: dateRange(q.from, q.to),
      ...(q.search && {
        OR: ['number', 'employeeName', 'problem', 'proposal', 'qualityNote'].map((f) => ({
          [f]: { contains: q.search, mode: 'insensitive' },
        })),
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.suggestion.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit,
      }),
      this.prisma.suggestion.count({ where }),
    ]);
    return paged(rows.map(present), total, q);
  }

  async findOne(id: string, user: AuthUser) {
    const row = await this.prisma.suggestion.findFirst({ where: { id, ...this.visibleTo(user) } });
    if (!row) throw new NotFoundException({ code: 'SUGGESTION_NOT_FOUND', message: 'المقترح غير موجود' });
    return present(row);
  }

  async update(id: string, dto: UpdateSuggestionDto, user: AuthUser) {
    if (dto.qualityNote === undefined && dto.status === undefined) {
      throw new BadRequestException({ code: 'NOTHING_TO_UPDATE', message: 'أرسل ملاحظة الجودة أو الحالة' });
    }
    const reviewedByName = await this.directory.nameOfUser(user);
    const result = await this.prisma.suggestion.updateMany({
      where: { id },
      data: {
        ...(dto.qualityNote !== undefined && { qualityNote: dto.qualityNote }),
        ...(dto.status && { status: dto.status }),
        reviewedBy: user.userId,
        reviewedByName,
        reviewedAt: new Date(),
      },
    });
    if (!result.count) throw new NotFoundException({ code: 'SUGGESTION_NOT_FOUND', message: 'المقترح غير موجود' });
    return this.findOne(id, user);
  }

  private canManage(user: AuthUser) {
    return user.permissions.includes(P.SUGGESTIONS_MANAGE);
  }

  // صاحب create وحده يرى ما قدّمه، والقراءة والإدارة ترى الكل
  private visibleTo(user: AuthUser): Prisma.SuggestionWhereInput {
    const all = user.permissions.includes(P.SUGGESTIONS_READ) || this.canManage(user);
    return all ? {} : { createdBy: user.userId };
  }
}
