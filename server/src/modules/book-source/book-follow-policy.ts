import type { FollowCatalog, FollowChapter, FollowComparison, SerializationStatus } from '@bookorbit/types';

export function effectiveSerializationStatus(source: SerializationStatus, override: SerializationStatus | null): SerializationStatus {
  return override ?? source;
}

export function canAutomaticallyFollow(source: SerializationStatus, override: SerializationStatus | null, enabled: boolean): boolean {
  return enabled && effectiveSerializationStatus(source, override) === 'ongoing';
}

export function shouldScheduleFollow(
  source: SerializationStatus,
  override: SerializationStatus | null,
  enabled: boolean,
  pendingChapters: number,
): boolean {
  return canAutomaticallyFollow(source, override, enabled) || (enabled && override === null && source === 'completed' && pendingChapters > 0);
}

export function compareFollowCatalog(baseline: readonly FollowChapter[], catalog: FollowCatalog): FollowComparison {
  if (!baseline.length) return { state: 'needs-review', reason: 'missing-baseline', added: [] };
  const seen = new Set<string>();
  for (let i = 0; i < catalog.chapters.length; i++) {
    const { id } = catalog.chapters[i]!;
    // Titles and printed chapter numbers are editable. Identity and order must remain stable.
    if (!id || seen.has(id) || (i < baseline.length && baseline[i]!.id !== id))
      return { state: 'needs-review', reason: 'chapter-changed', position: i + 1, added: [] };
    seen.add(id);
  }
  if (catalog.chapters.length < baseline.length)
    return { state: 'needs-review', reason: 'catalog-shrank', position: catalog.chapters.length + 1, added: [] };
  const added = catalog.chapters.slice(baseline.length);
  return { state: added.length ? 'available' : 'current', added };
}
