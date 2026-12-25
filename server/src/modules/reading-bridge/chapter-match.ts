import type { AudiobookManifest, AudiobookPlaybackState, ReadingBridgeChapter, ReadingBridgeChapters } from '@bookorbit/types';
import type { ReadingBridgeQuery } from './dto/reading-bridge.dto';

export function spineIndex(cfi: string | null | undefined): number | null {
  const step = /^epubcfi\(\/6\/(\d+)(?:\[(?:\^.|[^\]^])*\])?(?:!\/[^)]*)?\)$/.exec(cfi ?? '')?.[1];
  if (!step) return null;
  const n = Number(step);
  return Number.isSafeInteger(n) && n >= 2 && n % 2 === 0 ? n / 2 - 1 : null;
}

interface Chapter {
  key: string;
  entry: ReadingBridgeChapter;
}

function chapterKey(title: string) {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\s]/gu, '');
}

export function epubChapters(
  bookId: number,
  fileId: number,
  format: string,
  sections: { index: number; linear: boolean; titles: string[]; error: string | null }[],
): Chapter[] {
  return sections
    .filter((section) => section.linear && !section.error)
    .map((section) => {
      const title = section.titles[0]?.trim().slice(0, 240);
      return {
        key: title && section.titles.length === 1 ? chapterKey(title) : '',
        entry: {
          bookId,
          fileId,
          format,
          title: title || 'EPUB · ' + (section.index + 1),
          location: { cfi: 'epubcfi(/6/' + (section.index + 1) * 2 + '!/4)' },
        },
      };
    });
}

function audioChapters(audio: AudiobookManifest): Chapter[] {
  const assets = new Map(audio.assets.map((file) => [file.assetId, file]));
  return audio.chapters.flatMap((chapter) => {
    const asset = assets.get(chapter.assetId);
    if (!asset || chapter.startMs < 0 || chapter.endMs <= chapter.startMs) return [];
    const title = chapter.title.trim().slice(0, 240);
    return [
      {
        key: chapterKey(title),
        entry: {
          title: title || 'Audio · ' + chapter.sequence,
          bookId: audio.book.id,
          fileId: asset.fileId,
          format: asset.format,
          location: { at: chapter.startMs },
        },
      },
    ];
  });
}

function audioPosition(manifest: AudiobookManifest, state: AudiobookPlaybackState | null): number | null {
  if (!state || state.manifestRevision !== manifest.revision) return null;
  let time = state.positionMs;
  for (const asset of manifest.assets) {
    if (asset.assetId === state.assetId) {
      return manifest.chapters.find((c) => c.startMs <= time && time < c.endMs)?.startMs ?? null;
    }
    if (!asset.durationMs) return null;
    time += asset.durationMs;
  }
  return null;
}

export function chapterPage(
  query: ReadingBridgeQuery,
  ebook: Chapter[],
  currentSection: number | null,
  audio: AudiobookManifest,
  playback: AudiobookPlaybackState | null,
): ReadingBridgeChapters {
  const listening = query.direction === 'listen';
  const tracks = audioChapters(audio);
  const source = listening ? ebook : tracks;
  const destination = listening ? tracks : ebook;
  const at = audioPosition(audio, playback);
  const current = source.find(({ entry: { location } }) =>
    'at' in location ? location.at === at : currentSection !== null && spineIndex(location.cfi) === currentSection,
  );
  const unique = current?.key && source.filter((c) => c.key === current.key).length === 1;
  const matches = unique ? destination.filter((c) => c.key === current.key) : [];
  const search = chapterKey(query.search ?? '');
  const filtered = search ? destination.filter((c) => chapterKey(c.entry.title).includes(search)) : destination;
  const start = (query.page ?? 0) * 40;
  return {
    sourceTitle: current?.entry.title ?? null,
    match: matches.length === 1 ? matches[0].entry : null,
    chapters: filtered.slice(start, start + 40).map((c) => c.entry),
    total: filtered.length,
  };
}
