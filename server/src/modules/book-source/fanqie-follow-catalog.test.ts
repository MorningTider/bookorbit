import { describe, expect, it } from 'vitest';
import { parseFanqieFollowCatalog } from './fanqie-follow-catalog';

const bookId = '6985039308499454990';
const chapter = { itemId: '7667155509568343064', title: '第一章', needPay: 0, isChapterLock: false, isPaidPublication: false, isPaidStory: false };
const page = { bookId, bookName: '作品', hasFetchDirectory: true, chapterTotal: 1, creationStatus: 0, chapterListWithVolume: [[chapter]] };
function html(data: unknown = page, label = '连载中', extra = '') {
  return `<div class="info-label"><span class="info-label-yellow">${label}</span></div>${extra}<script>(function(){ window.__INITIAL_STATE__=${JSON.stringify({ page: data })}; })()</script>`;
}

describe('Fanqie follow catalogue contract', () => {
  it('uses the explicit source status label rather than tags or numeric guesses', () => {
    expect(parseFanqieFollowCatalog(html(), bookId)).toMatchObject({ status: 'ongoing', statusEvidence: '连载中' });
    expect(parseFanqieFollowCatalog(html(page, '已完结'), bookId).status).toBe('completed');
    expect(parseFanqieFollowCatalog(html(page, '悬疑'), bookId).status).toBe('unknown');
    expect(parseFanqieFollowCatalog(html(page, '', '<div>已完结，阅读最后一章</div>'), bookId).status).toBe('unknown');
    expect(parseFanqieFollowCatalog(html(page, '连载中', '<span class="info-label-yellow">已完结</span>'), bookId).status).toBe('unknown');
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
      { ...chapter, isChapterLock: true },
      { ...chapter, isPaidStory: undefined },
    ]) {
      expect(parseFanqieFollowCatalog(html({ ...page, chapterListWithVolume: [[value]] }), bookId)).toMatchObject({
        restrictedChapters: 1,
        chapters: [{ id: chapter.itemId }],
      });
    }
  });
  it('never executes remote JavaScript', () => {
    const input = '<script>window.__INITIAL_STATE__=(()=>{throw new Error("executed")})()</script>';
    expect(() => parseFanqieFollowCatalog(input, bookId)).toThrow('不完整');
  });
});
