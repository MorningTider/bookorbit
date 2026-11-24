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
  if (catalog.chapters.length < baseline.length) return { state: 'needs-review', reason: 'catalog-shrank', added: [] };
  for (let i = 0; i < baseline.length; i++) {
    const old = baseline[i]!;
    const next = catalog.chapters[i]!;
    if (old.id !== next.id || old.title !== next.title) return { state: 'needs-review', reason: 'chapter-changed', added: [] };
  }
  const added = catalog.chapters.slice(baseline.length);
  return { state: added.length ? 'available' : 'current', added };
}
