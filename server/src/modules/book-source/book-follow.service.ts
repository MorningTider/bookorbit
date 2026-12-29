import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Permission, type BookFollowResponse, type BookFollowState } from '@bookorbit/types';
import { apiKeyCredentialOf, type RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { BookFollowRepository } from './book-follow.repository';
import type { BookFollowSettingsDto } from './dto/book-follow.dto';
import { effectiveSerializationStatus, shouldScheduleFollow } from './book-follow-policy';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { JobChangesService } from '../jobs/job-changes.service';
import { MetadataService } from '../metadata/metadata.service';
import { libraryFilePolicy } from '../../common/services/library-file-policy';

export function requireFollowPermission(user: RequestUser) {
  if (apiKeyCredentialOf(user)) throw new ForbiddenException('请使用登录会话配置追更');
  if (
    !user.active ||
    (!user.isSuperuser &&
      ![Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata].every((permission) =>
        user.permissions.includes(permission),
      ))
  )
    throw new ForbiddenException('需要图书上传、下载和元数据编辑权限');
}

function state(row: Awaited<ReturnType<BookFollowRepository['target']>>): BookFollowState {
  return {
    id: row.id,
    bookId: row.bookId,
    fileId: row.fileId,
    provider: row.provider,
    sourceBookId: row.sourceBookId,
    sourceStatus: row.sourceStatus,
    statusOverride: row.statusOverride,
    effectiveStatus: effectiveSerializationStatus(row.sourceStatus, row.statusOverride),
    statusEvidence: row.statusEvidence,
    autoEnabled: row.autoEnabled,
    activateAfterCheck: row.activateAfterCheck,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    nextCheckAt: row.nextCheckAt?.toISOString() ?? null,
    chapterCount: row.chapters.length,
    availableChapters: row.availableChapters,
    reviewReason: row.reviewReason,
  };
}

@Injectable()
export class BookFollowService {
  private readonly logger = new Logger(BookFollowService.name);
  constructor(
    private readonly repository: BookFollowRepository,
    private readonly books: BookService,
    private readonly policy: DownloadSourcePolicy,
    private readonly changes: JobChangesService,
    private readonly metadata: MetadataService,
  ) {}

  async afterImport(bookId: number, sourceBookId: string, user: RequestUser, autoEnabled = false) {
    requireFollowPermission(user);
    if (await this.repository.get(user.id, bookId)) return;
    const files = await this.repository.files(bookId);
    if (files.length !== 1) return;
    await this.save(bookId, { fileId: files[0]!.id, sourceBookId, autoEnabled: false }, user, autoEnabled);
    await this.enqueue(bookId, 'check', user);
  }

  async get(bookId: number, user: RequestUser): Promise<BookFollowResponse> {
    await this.books.verifyBookAccess(bookId, user);
    const [follow, candidates, files, job, downloadEnabled] = await Promise.all([
      this.repository.get(user.id, bookId),
      this.repository.candidates(bookId),
      this.repository.files(bookId),
      this.repository.latest(user.id, bookId),
      this.policy.enabled('fanqie'),
    ]);
    const fileId = follow?.fileId ?? files[0]?.id;
    const file = fileId ? await this.books.verifyFileAccess(fileId, user) : null;
    return {
      readOnly: file ? libraryFilePolicy.isReadOnly(file.libraryId, file.readOnly) : false,
      downloadEnabled,
      follow: follow ? state(follow) : null,
      candidates,
      files: files.map((file) => ({ id: file.id, name: file.name ?? `EPUB ${file.id}` })),
      job: job ? { id: job.id, status: job.status, phase: job.phase, done: job.done, total: job.total, error: job.error } : null,
    };
  }

  async save(bookId: number, dto: BookFollowSettingsDto, user: RequestUser, activateAfterCheck?: boolean) {
    requireFollowPermission(user);
    const startedAt = Date.now();
    this.logger.log(
      `[book_follow.settings] [start] bookId=${bookId} userId=${user.id} fileId=${dto.fileId} override=${dto.statusOverride ?? 'source'} autoEnabled=${dto.autoEnabled ?? false} - saving follow settings`,
    );
    try {
      await this.books.verifyBookAccess(bookId, user, 'editor');
      const file = await this.books.verifyFileAccess(dto.fileId, user);
      if (file.bookId !== bookId || file.format !== 'epub') throw new BadRequestException('请选择此书的 EPUB 文件');
      if (dto.autoEnabled || activateAfterCheck) libraryFilePolicy.assertWritable(file.libraryId, file.readOnly);
      const existing = await this.repository.get(user.id, bookId);
      const candidates = await this.repository.candidates(bookId);
      if (!candidates.some((candidate) => candidate.sourceBookId === dto.sourceBookId))
        throw new BadRequestException('只能关联原下载来源，不能按名称推测');
      const target = existing?.sourceBookId === dto.sourceBookId && existing.fileId === dto.fileId ? existing : null;
      const override = dto.statusOverride === undefined ? (existing?.statusOverride ?? null) : dto.statusOverride;
      const pending = target?.autoEnabled && target.statusOverride === null && !dto.resetBaseline ? target.availableChapters : 0;
      const canAuto = shouldScheduleFollow(target?.sourceStatus ?? 'unknown', override, true, pending);
      if (dto.autoEnabled && !canAuto) throw new BadRequestException('仅明确连载中的书籍可开启自动追更');
      if (dto.autoEnabled || activateAfterCheck) await this.policy.assertEnabled('fanqie');
      const writable = !libraryFilePolicy.isReadOnly(file.libraryId, file.readOnly);
      const keepPending = target?.activateAfterCheck && dto.autoEnabled === undefined && writable && !dto.resetBaseline && !override;
      const saved = await this.repository.save(
        user.id,
        bookId,
        {
          fileId: dto.fileId,
          sourceBookId: dto.sourceBookId,
          ...(activateAfterCheck === undefined ? {} : { activateAfterCheck }),
          statusOverride: override,
          autoEnabled: keepPending ? undefined : writable && !dto.resetBaseline && canAuto && (dto.autoEnabled ?? target?.autoEnabled ?? false),
        },
        dto.resetBaseline,
      );
      await this.metadata.synchronizeSerializationTags(bookId, effectiveSerializationStatus(saved.sourceStatus, saved.statusOverride));
      this.changes.notify({ type: 'book-follow', ownerId: user.id, state: true });
      const response = await this.get(bookId, user);
      this.logger.log(
        `[book_follow.settings] [end] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAt} effectiveStatus=${response.follow?.effectiveStatus ?? 'unknown'} - follow settings saved`,
      );
      return response;
    } catch (error) {
      this.logger.warn(
        `[book_follow.settings] [fail] bookId=${bookId} userId=${user.id} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : String(error))}" - follow settings failed`,
      );
      throw error;
    }
  }

  async enqueue(bookId: number, operation: 'check' | 'update', user: RequestUser) {
    requireFollowPermission(user);
    await this.books.verifyBookAccess(bookId, user, 'editor');
    await this.policy.assertEnabled('fanqie');
    const follow = await this.repository.get(user.id, bookId);
    if (!follow) throw new NotFoundException('请先配置原下载来源');
    if (operation === 'update') {
      const file = await this.books.verifyFileAccess(follow.fileId, user);
      libraryFilePolicy.assertWritable(file.libraryId, file.readOnly);
    }
    if (operation === 'update' && (!follow.chapters.length || follow.reviewReason)) throw new ConflictException('请先检查并核对章节目录');
    const job = await this.repository.enqueue(follow, operation);
    this.changes.notify({ type: 'book-follow', ownerId: user.id, state: true });
    return { id: job.id, status: job.status };
  }
}
