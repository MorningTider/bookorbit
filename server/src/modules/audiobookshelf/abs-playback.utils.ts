import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AudiobookManifest, AudiobookPlaybackState } from '@bookorbit/types';
import type { absListening } from '../../db/schema/abs-listening';

const AUDIO_MIME_TYPES: Record<string, string> = {
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

export function audioMimeType(format: string) {
  return AUDIO_MIME_TYPES[format.toLowerCase()] ?? 'application/octet-stream';
}

export function playbackTimeline(manifest: AudiobookManifest) {
  let offset: number | null = 0;
  const tracks = manifest.assets.map((asset) => {
    const startMs = offset;
    const durationMs = asset.durationMs || (manifest.assets.length === 1 && manifest.totalDurationMs) || null;
    offset = offset !== null && durationMs !== null ? offset + durationMs : null;
    return { assetId: asset.assetId, fileId: asset.fileId, startMs, durationMs };
  });
  return { tracks, totalDurationMs: manifest.totalDurationMs, revision: manifest.revision };
}

export type PlaybackTimeline = ReturnType<typeof playbackTimeline>;

// ABS addresses the whole book in seconds. BookOrbit addresses one asset in milliseconds.
export function assetPosition(timeline: PlaybackTimeline, seconds: number) {
  const requested = Math.round(seconds * 1000);
  for (const [index, track] of timeline.tracks.entries()) {
    if (track.startMs === null) break;
    const positionMs = requested - track.startMs;
    const last = index === timeline.tracks.length - 1;
    if (track.durationMs === null) {
      if (!last && positionMs > 0) break;
      return { assetId: track.assetId, positionMs };
    }
    if (positionMs < track.durationMs || last) {
      if (positionMs > track.durationMs + 1000) throw new BadRequestException('Playback position exceeds audiobook duration');
      return { assetId: track.assetId, positionMs: Math.min(track.durationMs, positionMs) };
    }
  }
  throw new ConflictException('Missing track duration for this playback position');
}

export function absoluteSeconds(timeline: PlaybackTimeline, state: AudiobookPlaybackState) {
  const track = timeline.tracks.find((candidate) => candidate.assetId === state.assetId);
  if (!track || track.startMs === null) throw new ConflictException('Cannot locate playback position in audiobook');
  const positionMs = Math.min(track.durationMs ?? state.positionMs, state.positionMs);
  return (track.startMs + positionMs) / 1000;
}

export function mediaProgress(bookId: number, duration: number, currentTime: number, isFinished: boolean, lastUpdate: number) {
  return {
    id: String(bookId),
    libraryItemId: String(bookId),
    episodeId: null,
    duration,
    currentTime,
    progress: isFinished ? 1 : duration > 0 ? Math.min(currentTime / duration, 1) : 0,
    isFinished,
    hideFromContinueListening: false,
    lastUpdate,
    startedAt: lastUpdate,
    finishedAt: isFinished ? lastUpdate : null,
  };
}

export function playbackProgress(
  bookId: number,
  timeline: PlaybackTimeline,
  state: AudiobookPlaybackState,
  preference?: typeof absListening.$inferSelect | null,
) {
  const unavailable = timeline.tracks.find((track) => track.assetId === state.assetId)?.startMs == null;
  const progress = mediaProgress(
    bookId,
    timeline.totalDurationMs / 1000,
    unavailable ? 0 : absoluteSeconds(timeline, state),
    state.completed,
    Date.parse(state.capturedAt),
  );
  progress.hideFromContinueListening = preference?.hidden ?? false;
  progress.startedAt = preference?.startedAt.getTime() ?? progress.startedAt;
  return unavailable ? { ...progress, resumeUnavailable: true, progress: state.percentage / 100 } : progress;
}

export function audioDetails(manifest: AudiobookManifest, timeline: PlaybackTimeline, basePath = '') {
  const bookId = String(manifest.book.id);
  const chapters = manifest.chapters.map(({ title, startMs, endMs }, id) => ({ id, title, start: startMs / 1000, end: endMs / 1000 }));
  const byStart = new Map(chapters.map((chapter) => [chapter.start, chapter.title]));
  const tracks = manifest.assets.map((asset, i) => {
    const timing = timeline.tracks[i]!;
    const index = i + 1;
    const startOffset = (timing.startMs ?? 0) / 1000;
    const duration = (timing.durationMs ?? 0) / 1000;
    const ext = '.' + asset.format.toLowerCase();
    const filename = String(asset.fileId) + ext;
    const metadata = {
      filename,
      ext,
      path: `/${bookId}/${filename}`,
      relPath: filename,
      size: asset.sizeBytes ?? 0,
      mtimeMs: 0,
      ctimeMs: 0,
      birthtimeMs: 0,
    };
    return {
      index,
      startOffset,
      duration,
      title: (timing.startMs !== null && byStart.get(startOffset)) || (manifest.assets.length === 1 ? manifest.book.title : filename),
      contentUrl: `${basePath}/api/items/${bookId}/file/${asset.fileId}`,
      mimeType: audioMimeType(asset.format),
      metadata,
    };
  });
  const audioFiles = tracks.map((track, i) => ({
    ino: String(manifest.assets[i]!.fileId),
    index: track.index,
    metadata: track.metadata,
    duration: track.duration,
    mimeType: track.mimeType,
    format: manifest.assets[i]!.format.toLowerCase(),
    isInvalid: false,
    exclude: false,
    chapters: [],
    embeddedCoverArt: null,
    metaTags: { tagTitle: track.title, tagAlbum: manifest.book.title, tagArtist: manifest.book.authors.join(', ') },
    addedAt: 0,
    updatedAt: 0,
  }));
  if (!chapters.length) {
    for (const [id, track] of tracks.entries()) {
      if (timeline.tracks[id]!.startMs === null || !track.duration) break;
      chapters.push({ id, title: track.title, start: track.startOffset, end: track.startOffset + track.duration });
    }
  }
  const libraryFiles = audioFiles.map(({ ino, metadata }) => ({
    ino,
    metadata,
    isSupplementary: false,
    fileType: 'audio',
    addedAt: 0,
    updatedAt: 0,
  }));
  return { tracks, audioFiles, chapters, libraryFiles };
}
