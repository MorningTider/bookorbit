import { describe, expect, it } from 'vitest';
import { parseFanqieFollowCatalog, parseFanqiePreview, parseFanqieChapterWordCount } from './fanqie-follow-catalog';

const bookId = '6985039308499454990';
const chapter = { itemId: '7667155509568343064', title: '第一章', needPay: 0, isChapterLock: false, isPaidPublication: false, isPaidStory: false };
const page = { bookId, bookName: '作品', hasFetchDirectory: true, chapterTotal: 1, creationStatus: 0, chapterListWithVolume: [[chapter]] };
function html(data: unknown = page, label = '连载中', extra = '') {
  return `<div class="info-label"><span class="info-label-yellow">${label}</span></div>${extra}<script>(function(){ window.__INITIAL_STATE__=${JSON.stringify({ page: data })}; })()</script>`;
}

describe('Fanqie follow catalogue contract', () => {
  it('extracts only public preview fields for the requested ID and omits invalid metrics', () => {
    const input = {
      ...page,
      author: '作者',
      wordNumber: 6313370,
      readCount: 185617,
      lastChapterTitle: '终章',
      categoryV2: JSON.stringify([{ Name: '悬疑' }, { Name: '灵异' }, { Name: '灵异' }]),
      thumbUrl: 'https://localhost/x',
    };
    const result = parseFanqiePreview(html(input, '已完结'), bookId);
    expect(result).toMatchObject({
      provider: 'fanqie',
      providerId: bookId,
      title: '作品',
      authors: ['作者'],
      genres: ['悬疑', '灵异'],
      fanqie: { words: 6313370, readers: 185617, status: 'completed', latestChapter: '终章', chapterCount: 1 },
    });
    expect(result.coverUrl).toBeUndefined();
    expect(result).not.toHaveProperty('chapterListWithVolume');
    expect(() => parseFanqiePreview(html(input), '1234567890123')).toThrow('不匹配');
    const invalid = parseFanqiePreview(html({ ...input, readCount: -1, categoryV2: 'bad' }, '不详'), bookId);
    expect(invalid.fanqie?.readers).toBeUndefined();
    expect(invalid.fanqie?.status).toBeUndefined();
    expect(invalid.genres).toEqual([]);
  });
  it('uses the explicit source status label rather than tags or numeric guesses', () => {
    expect(parseFanqieFollowCatalog(html(), bookId)).toMatchObject({ status: 'ongoing', statusEvidence: '连载中' });
    expect(parseFanqieFollowCatalog(html(page, '已完结'), bookId).status).toBe('completed');
    expect(parseFanqieFollowCatalog(html(page, '悬疑'), bookId).status).toBe('unknown');
    expect(parseFanqieFollowCatalog(html(page, '', '<div>已完结，阅读最后一章</div>'), bookId).status).toBe('unknown');
    expect(parseFanqieFollowCatalog(html(page, '连载中', '<span class="info-label-yellow">已完结</span>'), bookId).status).toBe('unknown');
  });
  it('does not accept a completed catalog that disagrees with the reported final chapter', () => {
    const stale = { ...page, lastChapterTitle: '第二章' };
    expect(() => parseFanqieFollowCatalog(html(stale, '已完结'), bookId)).toThrow('末章不一致');
    expect(() => parseFanqieFollowCatalog(html({ ...page, lastChapterItemId: '123' }, '已完结'), bookId)).toThrow('末章不一致');
    expect(parseFanqieFollowCatalog(html({ ...stale, lastChapterItemId: chapter.itemId }, '已完结'), bookId).status).toBe('completed');
    expect(parseFanqieFollowCatalog(html({ ...page, lastChapterTitle: ' 第一章 ' }, '已完结'), bookId).status).toBe('completed');
    expect(parseFanqieFollowCatalog(html(stale), bookId).status).toBe('ongoing');
  });
  it('retains exact stable IDs and safely parses braces inside JSON strings', () => {
    const parsed = parseFanqieFollowCatalog(html({ ...page, bookName: '作品 } \\" 名称' }), bookId);
    expect(parsed.chapters).toEqual([{ id: chapter.itemId, title: chapter.title }]);
  });
  it('rejects mismatched identity, truncated counts, duplicate IDs and absent directory', () => {
    expect(() => parseFanqieFollowCatalog(html({ ...page, bookId: '1234567890123' }), bookId)).toThrow('不匹配');
    expect(() => parseFanqieFollowCatalog(html({ ...page, chapterTotal: 2 }), bookId)).toThrow('数量');
    expect(() => parseFanqieFollowCatalog(html({ ...page, chapterTotal: 2, chapterListWithVolume: [[chapter, chapter]] }), bookId)).toThrow('重复');
    expect(() => parseFanqieFollowCatalog(html({ ...page, hasFetchDirectory: false }), bookId)).toThrow('不完整');
    expect(() => parseFanqieFollowCatalog('<title>验证</title>', bookId)).toThrow('缺失');
  });
  it('treats unknown or restricted chapter access as restricted, without silently dropping chapters', () => {
    for (const value of [
      { ...chapter, needPay: 1 },
      { ...chapter, isChapterLock: undefined },
      { ...chapter, isPaidStory: undefined },
    ]) {
      expect(parseFanqieFollowCatalog(html({ ...page, chapterListWithVolume: [[value]] }), bookId)).toMatchObject({
        restrictedChapters: 1,
        chapters: [{ id: chapter.itemId }],
      });
    }
  });
  it('distinguishes a free web preview lock from paid or unknown source access', () => {
    const value = parseFanqieFollowCatalog(html({ ...page, chapterListWithVolume: [[{ ...chapter, isChapterLock: true }]] }), bookId);
    expect(value.restrictedChapters).toBe(0);
    expect(value.chapters[0]).toMatchObject({ webReaderLocked: true });
    expect(value.chapters[0]?.restricted).toBeUndefined();
  });
  it('validates chapter identity, free access and a usable source word count', () => {
    const data = { ...chapter, bookId, chapterWordNumber: '2382' };
    const reader = (value: object) => `<script>window.__INITIAL_STATE__=${JSON.stringify({ reader: { chapterData: value } })}</script>`;
    expect(parseFanqieChapterWordCount(reader({ ...data, isChapterLock: true }), bookId, { id: chapter.itemId, title: chapter.title })).toBe(2382);
    expect(parseFanqieChapterWordCount(reader({ ...data, title: ' 第一章 ' }), bookId, { id: chapter.itemId, title: chapter.title })).toBe(2382);
    for (const patch of [
      { title: '第一章 续' },
      { title: null },
      { bookId: '9999999999999999999' },
      { needPay: 1 },
      { isPaidStory: true },
      { isPaidPublication: undefined },
      { chapterWordNumber: 0 },
      { chapterWordNumber: 'invalid' },
    ])
      expect(() => parseFanqieChapterWordCount(reader({ ...data, ...patch }), bookId, { id: chapter.itemId, title: chapter.title })).toThrow();
  });
  it('never executes remote JavaScript', () => {
    const input = '<script>window.__INITIAL_STATE__=(()=>{throw new Error("executed")})()</script>';
    expect(() => parseFanqieFollowCatalog(input, bookId)).toThrow('不完整');
  });
});
