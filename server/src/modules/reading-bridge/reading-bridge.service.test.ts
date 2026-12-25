import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Permission, type AudiobookManifest, type AudiobookPlaybackState } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { AiClient } from '../ai/ai-client.service';
import { AiSettingsService } from '../ai/ai-settings.service';
import { AudiobookService } from '../audiobook/audiobook.service';
import { BookService } from '../book/book.service';
import { StoryGuidesService } from '../story-guides/story-guides.service';
import { chapterPage, epubChapters, spineIndex } from './chapter-match';
import { ReadingBridgeService } from './reading-bridge.service';

const user = { id: 9, permissions: [Permission.LibraryGenerateStoryGuide] } as RequestUser;
const params = { bookId: 3, fileId: 4 };
const progress = { percentage: 45, cfi: 'epubcfi(/6/4[ch1]!/4/2:1)', updatedAt: new Date(3000) };
function section(index: number, title: string, text: string) {
  return { index, titles: [title], text, linear: true, error: null };
}
function book(sections = [section(0, '甲', '起航'), section(1, '乙', '未读')]) {
  return {
    format: 'epub',
    version: 'v1',
    mtime: new Date(2000),
    sections,
    story: sections.map((s) => ({ s: s.index, start: 0, end: s.text.length })),
  };
}
async function harness() {
  const getProgress = vi.fn().mockResolvedValue(progress);
  const readingSections = vi.fn().mockResolvedValue(book());
  const readingVersion = vi.fn().mockResolvedValue('v1');
  const snapshot = vi.fn().mockResolvedValue({
    features: { 'story-guides': { enabled: true } },
    privacy: { 'story-guides': {} },
    slots: { fast: { connectionId: 1, model: 'model' } },
  });
  const complete = vi.fn().mockResolvedValue({ json: { summary: '已读', characters: [], relations: [] } });
  const module = await Test.createTestingModule({
    providers: [
      ReadingBridgeService,
      {
        provide: BookService,
        useValue: { verifyFileAccess: vi.fn().mockResolvedValue({ bookId: 3, id: 4, format: 'epub', role: 'content' }), getProgress },
      },
      { provide: StoryGuidesService, useValue: { readingSections, readingVersion } },
      { provide: AudiobookService, useValue: {} },
      { provide: AiSettingsService, useValue: { snapshot } },
      { provide: AiClient, useValue: { complete } },
    ],
  }).compile();
  const service = module.get(ReadingBridgeService);
  return { service, recap: () => service.recap(params, user, true), getProgress, readingSections, readingVersion, snapshot, complete };
}

describe('Reading bridge spoiler boundary', () => {
  it('requires both permission and explicit consent', async () => {
    const { service, getProgress } = await harness();
    await expect(service.recap(params, user, false)).rejects.toThrow(ForbiddenException);
    await expect(service.recap(params, { ...user, permissions: [] }, true)).rejects.toThrow(ForbiddenException);
    expect(getProgress).not.toHaveBeenCalled();
  });
  it.each([null, { percentage: 33, cfi: null }, { percentage: 90, cfi: 'epubcfi(/6/3)' }, { percentage: 0, cfi: progress.cfi }])(
    'does not guess a location from progress %o',
    async (value) => {
      const { recap, getProgress, readingSections, complete } = await harness();
      getProgress.mockResolvedValue(value);
      expect(await recap()).toMatchObject({ outcome: 'no-progress' });
      expect(getProgress).toHaveBeenCalledWith(user.id, params.fileId, user);
      expect(readingSections).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );
  it('guards against replacements and out-of-bounds progress', async () => {
    const { recap, readingSections, getProgress, complete } = await harness();
    readingSections.mockResolvedValueOnce({ ...book(), mtime: new Date(4000) });
    expect((await recap()).outcome).toBe('no-progress');
    getProgress.mockResolvedValue({ ...progress, cfi: 'epubcfi(/6/28)' });
    expect((await recap()).outcome).toBe('no-completed-section');
    expect(complete).not.toHaveBeenCalled();
  });
  it('cancels a request if progress was reset while parsing', async () => {
    const { recap, getProgress, complete } = await harness();
    getProgress.mockResolvedValueOnce(progress).mockResolvedValue(null);
    expect((await recap()).outcome).toBe('no-progress');
    expect(complete).not.toHaveBeenCalled();
  });
  it('refuses unversioned sections or a replacement before the AI call, and discards stale output', async () => {
    const { recap, readingSections, readingVersion, complete } = await harness();
    readingSections.mockResolvedValueOnce({ ...book(), version: null });
    expect((await recap()).outcome).toBe('no-progress');
    readingVersion.mockResolvedValueOnce('changed');
    expect((await recap()).outcome).toBe('no-progress');
    expect(complete).not.toHaveBeenCalled();
    readingVersion.mockResolvedValueOnce('v1').mockResolvedValueOnce('changed');
    expect((await recap()).outcome).toBe('no-progress');
    expect(complete).toHaveBeenCalledOnce();
  });
  it('discards generated content if a reader rewinds before delivery', async () => {
    const { recap, getProgress, complete } = await harness();
    getProgress
      .mockResolvedValueOnce(progress)
      .mockResolvedValueOnce(progress)
      .mockResolvedValue({ ...progress, cfi: 'epubcfi(/6/2)' });
    expect(await recap()).toMatchObject({ outcome: 'no-progress', summary: '' });
    expect(complete).toHaveBeenCalledOnce();
  });
  it('caps each request and drops nonlinear, TOC, current and later text', async () => {
    const { recap, getProgress, complete, readingSections } = await harness();
    getProgress.mockResolvedValue({ ...progress, cfi: 'epubcfi(/6/22)' });
    const sections = Array.from({ length: 12 }, (_, i) => section(i, 'chapter ' + i, String(i).repeat(2400)));
    sections[8].titles = ['目录'];
    sections[9].linear = false;
    readingSections.mockResolvedValue(book(sections));
    expect(await recap()).toMatchObject({ outcome: 'ready', sectionCount: 5 });
    const payload = complete.mock.calls[0][0];
    expect(payload.user).toBe(
      sections
        .slice(3, 8)
        .map((s) => s.text)
        .join('\n\n'),
    );
  });
  it('does not leak provider errors and releases the active request', async () => {
    const { recap, complete } = await harness();
    complete.mockRejectedValueOnce(new Error('hidden provider response'));
    expect(await recap()).toMatchObject({ outcome: 'unavailable', summary: '' });
    expect((await recap()).outcome).toBe('ready');
  });
});

describe('Chapter matching', () => {
  const audio = {
    book: { id: 2 },
    revision: 'a',
    assets: [{ assetId: 'part', fileId: 9, format: 'm4b' }],
    chapters: [{ assetId: 'part', title: '第一章 起航', startMs: 0, endMs: 1000, assetOffsetMs: 0 }],
  } as AudiobookManifest;
  const playback = { manifestRevision: 'a', assetId: 'part', positionMs: 300 } as AudiobookPlaybackState;
  const query = { audioBookId: 2, direction: 'read' as const };
  it('rejects an invalid spine step and understands assertions', () => {
    expect(spineIndex('epubcfi(/6/24[chap]!/4)')).toBe(11);
    expect(spineIndex('epubcfi(/6/0)')).toBeNull();
    expect(spineIndex('epubcfi(/6/9)')).toBeNull();
  });
  it('never auto-selects duplicate titles or positions from a stale manifest', () => {
    const chapters = epubChapters(3, 4, 'epub', [section(0, '第一章·起航', ''), section(1, '第一章 起航', '')]);
    expect(chapterPage(query, chapters, null, audio, playback)).toMatchObject({ match: null, total: 2 });
    expect(chapterPage(query, chapters.slice(0, 1), null, audio, { ...playback, manifestRevision: 'b' }).match).toBeNull();
    expect(chapterPage(query, chapters.slice(0, 1), null, audio, playback).match?.location).toEqual({ cfi: 'epubcfi(/6/2!/4)' });
  });
  it('filters and pages long chapter lists without leaking the text', () => {
    const chapters = epubChapters(
      3,
      4,
      'epub',
      Array.from({ length: 101 }, (_, i) => section(i, '章节 ' + i, 'PRIVATE')),
    );
    const page = chapterPage({ ...query, page: 2, search: '章节' }, chapters, null, audio, null);
    expect(page.total).toBe(101);
    expect(page.chapters).toHaveLength(21);
    expect(JSON.stringify(page)).not.toContain('PRIVATE');
  });
});
