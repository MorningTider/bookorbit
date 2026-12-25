import { AcquireGithubDto } from './dto/github-book-source.dto';
import { RetrySourceJobDto } from './dto/retry-source-job.dto';
import { BulkSourceJobsDto } from './dto/bulk-source-jobs.dto';
import { BookSourceBulkService } from './book-source-bulk.service';
import { AcquireRuleChaptersDto } from './dto/public-chapter-rules.dto';
import { AcquireQidianDto } from './dto/acquire-qidian.dto';
import { Controller, Delete, Get, Param, ParseIntPipe, Post, Body, Query, HttpCode, BadRequestException } from '@nestjs/common';
import { Permission, AuditAction, AuditResource, type BookSourceBulkResult } from '@bookorbit/types';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookSourceService } from './book-source.service';
import { BookSourceJobService } from './book-source-job.service';
import { AcquireTomatoDto } from './dto/acquire-tomato.dto';
import { ListSourceJobsDto } from './dto/list-source-jobs.dto';

@Controller()
@RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill)
export class BookSourceController {
  constructor(
    private readonly sources: BookSourceService,
    private readonly jobs: BookSourceJobService,
    private readonly bulk: BookSourceBulkService,
  ) {}

  @Get('book-sources/status')
  status() {
    return this.sources.status();
  }

  @Post('libraries/:id/sources/fanqie')
  @HttpCode(202)
  acquire(@Param('id', ParseIntPipe) id: number, @Body() dto: AcquireTomatoDto, @CurrentUser() user: RequestUser) {
    if (dto.autoFollow) return this.jobs.enqueue(id, dto.folderId, dto.bookId, user, dto.importResolution, true);
    return dto.importResolution
      ? this.jobs.enqueue(id, dto.folderId, dto.bookId, user, dto.importResolution)
      : this.jobs.enqueue(id, dto.folderId, dto.bookId, user);
  }

  @Post('libraries/:id/sources/qidian')
  @HttpCode(202)
  acquireQidian(@Param('id', ParseIntPipe) id: number, @Body() dto: AcquireQidianDto, @CurrentUser() user: RequestUser) {
    return dto.importResolution
      ? this.jobs.enqueueQidian(id, dto.folderId, dto.bookId, user, dto.importResolution)
      : this.jobs.enqueueQidian(id, dto.folderId, dto.bookId, user);
  }

  @Post('libraries/:id/sources/github')
  @HttpCode(202)
  acquireGithub(@Param('id', ParseIntPipe) id: number, @Body() dto: AcquireGithubDto, @CurrentUser() user: RequestUser) {
    return this.jobs.enqueueGithub(id, dto.folderId, dto.entryId, dto.blobSha, user, dto.importResolution);
  }

  @Get('book-sources/chapter-sources')
  chapterSources() {
    return this.sources.chapterSources();
  }

  @Post('libraries/:id/sources/chapters')
  @HttpCode(202)
  acquireRule(@Param('id', ParseIntPipe) id: number, @Body() dto: AcquireRuleChaptersDto, @CurrentUser() user: RequestUser) {
    return this.jobs.enqueueRule(id, dto.folderId, dto.source, dto.bookId, user);
  }

  @Get('book-sources/jobs')
  list(@Query() query: ListSourceJobsDto, @CurrentUser() user: RequestUser) {
    return this.jobs.list(user, query.cursor);
  }

  @Post('book-sources/jobs/bulk')
  @HttpCode(200)
  bulkAction(@Body() dto: BulkSourceJobsDto, @CurrentUser() user: RequestUser) {
    if (dto.action === 'delete-books' || dto.action === 'delete-both') throw new BadRequestException('请使用图书删除接口');
    return this.bulk.run(dto, user);
  }

  @Post('book-sources/jobs/bulk-books')
  @HttpCode(200)
  @RequirePermission(Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryDeleteBooks)
  @Auditable({
    action: AuditAction.BookBulkDelete,
    resource: AuditResource.Book,
    getMeta: (_req, body) => ({ sourceJobs: (body as BookSourceBulkResult).results }),
    description: () => 'Deleted imported books selected through source download tasks',
  })
  bulkBookAction(@Body() dto: BulkSourceJobsDto, @CurrentUser() user: RequestUser) {
    if (dto.action !== 'delete-books' && dto.action !== 'delete-both') throw new BadRequestException('此接口仅用于删除图书');
    return this.bulk.run(dto, user);
  }

  @Get('book-sources/jobs/:id')
  get(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.jobs.get(id, user);
  }

  @Delete('book-sources/jobs/:id')
  remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.jobs.remove(id, user);
  }

  @Post('book-sources/jobs/:id/cancel')
  @HttpCode(200)
  cancel(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.jobs.cancel(id, user);
  }

  @Post('book-sources/jobs/:id/retry')
  @HttpCode(202)
  retry(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser, @Body() dto: RetrySourceJobDto = {}) {
    return dto.confirmedImportNotCompleted ? this.jobs.retry(id, user, true) : this.jobs.retry(id, user);
  }
}
