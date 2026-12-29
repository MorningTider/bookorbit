import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JobView } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { BookJobSubjects } from '../book/book-job-subjects.service';
import { JobChangesService } from '../jobs/job-changes.service';
import { JobSourceRegistry } from '../jobs/job-source.registry';
import { JobsController } from '../jobs/jobs.controller';
import { JobsService } from '../jobs/jobs.service';
import { BookFollowJobSource } from './book-follow-job-source';
import { BookFollowRepository } from './book-follow.repository';

const createdAt = new Date('2026-12-01T01:00:00Z');
const startedAt = new Date('2026-12-01T01:00:10Z');
const endedAt = new Date('2026-12-01T01:00:30Z');
const updatedAt = new Date('2026-12-02T01:00:00Z');
const viewer = { id: 1, active: true, isSuperuser: true } as RequestUser;
type FollowPageRow = Awaited<ReturnType<BookFollowRepository['pageForJobs']>>[number];

describe('book follow job API', () => {
  const pageForJobs = vi.fn();
  let module: TestingModule;
  beforeAll(async () => {
    module = await Test.createTestingModule({
      controllers: [JobsController],
      providers: [
        JobsService,
        JobSourceRegistry,
        BookFollowJobSource,
        { provide: BookFollowRepository, useValue: { pageForJobs } },
        { provide: BookJobSubjects, useValue: { describe: vi.fn().mockResolvedValue(new Map()) } },
        { provide: JobChangesService, useValue: {} },
      ],
    }).compile();
    await module.init();
  });
  afterAll(async () => {
    await module.close();
  });

  async function read(
    view: JobView,
    error: string | null,
    change: Partial<FollowPageRow['job']> = {},
    context: Partial<Pick<FollowPageRow, 'followRecovered' | 'nextFollowCheckAt'>> = {},
  ) {
    pageForJobs.mockResolvedValueOnce([
      {
        job: {
          id: 7,
          userId: 2,
          bookId: 10,
          operation: 'automatic',
          status: 'failed',
          phase: 'checking',
          done: 0,
          total: null,
          createdAt,
          startedAt,
          endedAt,
          updatedAt,
          error,
          ...change,
        },
        key: { prefix: [updatedAt.getTime() * 1000], suffix: [], id: 7 },
        name: 'reader',
        ...context,
      },
    ]);
    const page = await module.get(JobsController).list({ type: 'book-follow', view, scope: 'everyone' }, viewer);
    return page.items[0]!;
  }

  it.each(['failed', 'history'] as const)('keeps the HTTP status and original run times in %s', async (view) => {
    const row = await read(view, '番茄目录访问失败 (HTTP 445)');
    expect(row).toMatchObject({
      status: 'failed',
      reason: 'fanqie-catalog-http',
      extra: { httpStatus: 445 },
      startedAt: startedAt.toISOString(),
      finishedAt: endedAt.toISOString(),
    });
    expect(JSON.stringify(row)).not.toContain('番茄目录访问失败');
  });

  it('only marks failed history items with a confirmed recovery', async () => {
    const error = '番茄目录访问失败 (HTTP 445)';
    const recovered = { followRecovered: true, nextFollowCheckAt: new Date(Date.now() + 3600000) };
    expect((await read('history', error, {}, recovered)).extra).toEqual({ httpStatus: 445, followRecovered: true });
    expect((await read('history', error, {}, { ...recovered, followRecovered: false })).extra).toEqual({ httpStatus: 445 });
    expect((await read('history', null, { status: 'completed' }, recovered)).extra).toBeNull();
    expect((await read('failed', error, {}, { followRecovered: true })).extra).toEqual({ httpStatus: 445 });
  });

  it('returns only a live future schedule with the failure, without passing raw error text', async () => {
    const error = '番茄目录访问失败 (HTTP 445)';
    const nextFollowCheckAt = new Date(Date.now() + 3600000);
    const iso = nextFollowCheckAt.toISOString();
    expect((await read('failed', error, {}, { nextFollowCheckAt })).extra).toEqual({ httpStatus: 445, nextFollowCheckAt: iso });
    expect((await read('failed', 'unexpected', {}, { nextFollowCheckAt })).extra).toEqual({ nextFollowCheckAt: iso });
    for (const value of [null, new Date(0), new Date(Number.NaN)]) {
      expect((await read('failed', error, {}, { nextFollowCheckAt: value })).extra).toEqual({ httpStatus: 445 });
    }
  });

  it.each([
    ['章节访问检查失败 (HTTP 403)', 'fanqie-chapter-http', { httpStatus: 403 }],
    ['番茄下载器请求失败 (HTTP 502)', 'fanqie-download-http', { httpStatus: 502 }],
    ['追更任务在写入原书前中断，未修改原书', 'interrupted', null],
    ['番茄目录数量不完整', 'catalog-incomplete', null],
    ['番茄完结信息与末章不一致，稍后重新检查', 'catalog-final-mismatch', null],
  ] as const)('maps the known failure %s', async (message, reason, extra) => {
    expect(await read('failed', message)).toMatchObject({ reason, extra });
  });

  it.each([
    '番茄目录访问失败 (HTTP 445) /private/path',
    'some other source (HTTP 445)',
    '番茄目录访问失败 (HTTP 200)',
    '番茄目录访问失败 (HTTP 600)',
    '番茄目录访问失败 (HTTP 4450)',
    'unrecognized detail',
  ])('does not expose unrecognized error text to job viewers: %s', async (message) => {
    const row = await read('history', message);
    expect(row).toMatchObject({ reason: 'failed', extra: null });
    expect(JSON.stringify(row)).not.toContain(message);
  });

  it('preserves review details and uses updatedAt only for legacy terminal jobs', async () => {
    expect(await read('needs-you', 'chapter-duplicate:2:6', { status: 'needs-you' })).toMatchObject({
      reason: 'chapter-duplicate',
      extra: { chapterPosition: 2, duplicateChapterPosition: 6 },
    });
    expect(await read('needs-you', 'chapter-length:3:21:12', { status: 'needs-you', startedAt: null, endedAt: null })).toMatchObject({
      reason: 'chapter-length',
      extra: { chapterPosition: 3, expectedLength: 21, actualLength: 12 },
      startedAt: null,
      finishedAt: updatedAt.toISOString(),
    });
    expect(await read('history', null, { status: 'cancelled' })).toMatchObject({ finishedAt: endedAt.toISOString(), reason: null, extra: null });
    expect(await read('queue', null, { status: 'running', endedAt: null })).toMatchObject({ finishedAt: null, phase: 'checking' });
  });
});
