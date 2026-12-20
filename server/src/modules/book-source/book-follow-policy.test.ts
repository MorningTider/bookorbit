import { describe, expect, it } from 'vitest';
import type { FollowCatalog, SerializationStatus } from '@bookorbit/types';
import { canAutomaticallyFollow, compareFollowCatalog, effectiveSerializationStatus, shouldScheduleFollow } from './book-follow-policy';

const chapters = [
  { id: '1', title: '第一章' },
  { id: '2', title: '第二章' },
];
const catalog: FollowCatalog = {
  provider: 'fanqie',
  sourceBookId: '1234567890123',
  title: '作品',
  status: 'ongoing',
  statusEvidence: '连载中',
  chapters,
  restrictedChapters: 0,
};

describe('serialization tracking policy', () => {
  it('finishes pending chapters of an existing subscription before stopping, but respects manual completion', () => {
    expect(shouldScheduleFollow('completed', null, true, 2)).toBe(true);
    expect(shouldScheduleFollow('completed', null, true, 0)).toBe(false);
    expect(shouldScheduleFollow('completed', null, false, 2)).toBe(false);
    expect(shouldScheduleFollow('ongoing', 'completed', true, 2)).toBe(false);
  });
  it.each<SerializationStatus>(['unknown', 'completed'])('never automatically follows %s without an override', (status) => {
    expect(canAutomaticallyFollow(status, null, true)).toBe(false);
  });
  it('keeps manual status authoritative, including an explicit unknown value', () => {
    expect(effectiveSerializationStatus('ongoing', 'completed')).toBe('completed');
    expect(effectiveSerializationStatus('completed', 'unknown')).toBe('unknown');
    expect(canAutomaticallyFollow('ongoing', 'completed', true)).toBe(false);
    expect(canAutomaticallyFollow('completed', 'ongoing', true)).toBe(true);
    expect(canAutomaticallyFollow('ongoing', null, false)).toBe(false);
  });
  it('accepts append-only changes by stable chapter ID', () => {
    expect(compareFollowCatalog(chapters, catalog)).toEqual({ state: 'current', added: [] });
    const added = { id: '3', title: '第三章' };
    expect(compareFollowCatalog(chapters, { ...catalog, chapters: [...chapters, added] })).toEqual({ state: 'available', added: [added] });
  });
  it('accepts revised headings only when the same IDs remain in order', () => {
    const revised = [
      { id: '1', title: '第2章 修订标题' },
      { id: '2', title: '第3章 改号' },
    ];
    expect(compareFollowCatalog(chapters, { ...catalog, chapters: revised })).toEqual({ state: 'current', added: [] });
    expect(compareFollowCatalog(chapters, { ...catalog, chapters: [...revised, { id: '3', title: '第4章' }] })).toEqual({
      state: 'available',
      added: [{ id: '3', title: '第4章' }],
    });
  });
  it('requires review for deletions, replacements, duplicate IDs and missing baselines', () => {
    expect(compareFollowCatalog(chapters, { ...catalog, chapters: [chapters[0]!] })).toMatchObject({
      state: 'needs-review',
      reason: 'catalog-shrank',
    });
    expect(compareFollowCatalog(chapters, { ...catalog, chapters: [...chapters].reverse() })).toMatchObject({
      state: 'needs-review',
      reason: 'chapter-changed',
    });
    expect(compareFollowCatalog(chapters, { ...catalog, chapters: [chapters[0]!, { id: '3', title: '第二章' }] })).toMatchObject({
      state: 'needs-review',
      position: 2,
    });
    expect(compareFollowCatalog(chapters, { ...catalog, chapters: [...chapters, chapters[0]!] })).toMatchObject({
      state: 'needs-review',
      position: 3,
    });
    expect(compareFollowCatalog([], catalog)).toMatchObject({ state: 'needs-review', reason: 'missing-baseline' });
  });
  it('does not mutate the persisted chapter baseline', () => {
    const before = structuredClone(chapters);
    compareFollowCatalog(chapters, { ...catalog, chapters: [...chapters, { id: '3', title: '新章' }] });
    expect(chapters).toEqual(before);
  });
});
