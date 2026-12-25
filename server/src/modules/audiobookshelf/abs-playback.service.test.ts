import { BadRequestException, ConflictException, NotFoundException, UnsupportedMediaTypeException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AUDIOBOOK_MANIFEST_SCHEMA,
  AUDIOBOOK_MANIFEST_VERSION,
  type AudiobookManifest,
  type AudiobookPlaybackState,
  type PutAudiobookPlaybackState,
} from '@bookorbit/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import { AbsCatalogRepository } from './abs-catalog.repository';
import { AudiobookService } from '../audiobook/audiobook.service';
import { ReadingSessionService } from '../reading-session/reading-session.service';
import { AbsMediaService } from './abs-media.service';
import { absBasePath } from './abs-media.config';
import { checkAudioTracks } from './abs-audio-check';
import { AbsListeningRepository } from './abs-listening.repository';
import { AbsCatalogService } from './abs-catalog.service';
import { AbsPlayDto, AbsProgressDto, AbsSyncDto } from './abs-playback.dto';
import { AbsPlaybackService } from './abs-playback.service';
import { absoluteSeconds, assetPosition, playbackTimeline } from './abs-playback.utils';

const listener = { id: 7 } as RequestUser;
const other = { id: 8 } as RequestUser;
const bookId = 91;

function book(): AudiobookManifest {
  return {
    schema: AUDIOBOOK_MANIFEST_SCHEMA,
    schemaVersion: AUDIOBOOK_MANIFEST_VERSION,
    revision: 'a'.repeat(64),
    book: { id: bookId, title: 'Moon', authors: ['River'], narrators: [], hasCover: true },
    totalDurationMs: 30000,
    assets: [
      { assetId: 'one', fileId: 103, sequence: 0, format: 'mp3', durationMs: 10125, sizeBytes: 512, etag: 'a' },
      { assetId: 'two', fileId: 105, sequence: 1, format: 'm4b', durationMs: 19875, sizeBytes: 4096, etag: 'b' },
    ],
    chapters: [
      { id: 'c1', sequence: 0, title: 'Opening', startMs: 0, endMs: 10125, assetId: 'one', assetOffsetMs: 0 },
      { id: 'c2', sequence: 1, title: 'Sail', startMs: 10125, endMs: 16000, assetId: 'two', assetOffsetMs: 0 },
      { id: 'c3', sequence: 2, title: 'Port', startMs: 16000, endMs: 30000, assetId: 'two', assetOffsetMs: 5875 },
    ],
  };
}

async function fixture() {
  const manifest = book();
  const progress = new Map<number, AudiobookPlaybackState>();
  const audio = {
    getManifest: vi.fn().mockResolvedValue(manifest),
    getPlaybackState: vi.fn((_id: number, user: RequestUser) => Promise.resolve(progress.get(user.id) ?? null)),
    putPlaybackState: vi.fn((_id: number, dto: PutAudiobookPlaybackState, user: RequestUser) => {
      const previous = progress.get(user.id);
      if (dto.baseRevision !== (previous?.revision ?? 0)) throw new ConflictException();
      const position = dto.positionMs + (dto.assetId === 'two' ? 10125 : 0);
      const saved = {
        assetId: dto.assetId,
        positionMs: dto.positionMs,
        percentage: position / 300,
        completed: position === 30000,
        capturedAt: dto.capturedAt,
        revision: dto.baseRevision + 1,
        manifestRevision: dto.manifestRevision,
      };
      progress.set(user.id, saved);
      return Promise.resolve(saved);
    }),
    deletePlaybackState: vi.fn((_id: number, user: RequestUser) => {
      progress.delete(user.id);
      return Promise.resolve();
    }),
  };
  const catalog = {
    item: vi.fn().mockResolvedValue({ id: String(bookId), libraryId: '4', media: { metadata: { title: 'Moon' }, coverPath: '/api/items/91/cover' } }),
  };
  const reading = { save: vi.fn().mockResolvedValue(undefined) };
  const listening = { preference: vi.fn().mockResolvedValue(undefined), remember: vi.fn().mockResolvedValue(undefined) };
  const media = { manifest: audio.getManifest, options: { basePath: '', transcodeEnabled: false } };
  const module = await Test.createTestingModule({
    providers: [
      AbsPlaybackService,
      { provide: AudiobookService, useValue: audio },
      { provide: AbsCatalogService, useValue: catalog },
      { provide: AbsCatalogRepository, useValue: {} },
      { provide: ReadingSessionService, useValue: reading },
      { provide: AbsListeningRepository, useValue: listening },
      { provide: AbsMediaService, useValue: media },
    ],
  }).compile();
  return { service: module.get(AbsPlaybackService), audio, manifest, progress, reading, listening, media };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ABS direct playback', () => {
  it('exposes synthetic stream paths, distinct chapters and audio files without leaking device secrets', async () => {
    const { service } = await fixture();
    const item = await service.item(bookId, listener, false);
    expect(item).not.toHaveProperty('userMediaProgress');
    expect(item.media.tracks).toMatchObject([
      { index: 1, startOffset: 0, duration: 10.125, title: 'Opening', mimeType: 'audio/mpeg', contentUrl: '/api/items/91/file/103' },
      { index: 2, startOffset: 10.125, duration: 19.875, title: 'Sail', mimeType: 'audio/mp4', contentUrl: '/api/items/91/file/105' },
    ]);
    expect(item.media.audioFiles[1]).toMatchObject({ ino: '105', metadata: { filename: '105.m4b' } });
    expect(item.media.chapters[2]).toEqual({ id: 2, title: 'Port', start: 16, end: 30 });
    const session = await service.play(bookId, listener, { deviceInfo: { clientName: 'Player', token: 'private' }, forceDirectPlay: true });
    expect(session).toMatchObject({
      userId: '7',
      libraryItemId: '91',
      playMethod: 0,
      startTime: 0,
      currentTime: 0,
      deviceInfo: { clientName: 'Player' },
    });
    expect(session.audioTracks).toEqual(item.media.tracks);
    expect(session.deviceInfo).not.toHaveProperty('token');
    await expect(service.play(bookId, listener, { forceTranscode: true })).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
  });

  it('falls back to direct play for a Musiver transcode request only when all source MIME types are supported', async () => {
    const { service } = await fixture();
    const request = { forceTranscode: true, forceDirectPlay: false, supportedMimeTypes: ['audio/mpeg', 'audio/mp4', 'audio/m4b'] };
    const session = await service.play(bookId, listener, request);
    expect(session.transcoded).toBe(false);
    expect(session.audioTracks[1].contentUrl).toBe('/api/items/91/file/105');
    await expect(service.play(bookId, listener, { ...request, supportedMimeTypes: ['audio/mpeg'] })).rejects.toBeInstanceOf(
      UnsupportedMediaTypeException,
    );
    await expect(service.play(bookId, listener, { ...request, supportedMimeTypes: [] })).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
  });

  it('uses per-track chapters when the source has no chapter table', async () => {
    const { service, manifest } = await fixture();
    manifest.chapters = [];
    expect((await service.item(bookId, listener, true)).media.chapters).toMatchObject([
      { start: 0, end: 10.125 },
      { start: 10.125, end: 30 },
    ]);
  });

  it('preserves millisecond boundaries and reopens at an absolute whole-book position', async () => {
    const { service, audio, progress } = await fixture();
    const { id } = await service.play(bookId, listener, {});
    await service.sync(id, listener, { currentTime: 10.125, timeListened: 1.5 }, false);
    expect(progress.get(listener.id)).toMatchObject({ assetId: 'two', positionMs: 0 });
    await service.sync(id, listener, { currentTime: 16.25, timeListened: 4.5 }, false);
    expect(progress.get(listener.id)).toMatchObject({ assetId: 'two', positionMs: 6125, revision: 2 });
    expect(await service.session(id, listener)).toMatchObject({ currentTime: 16.25, timeListening: 6, startTime: 0 });
    await service.sync(id, listener, {}, true);
    expect(audio.putPlaybackState).toHaveBeenCalledTimes(2);
    await expect(service.session(id, listener)).rejects.toBeInstanceOf(NotFoundException);
    expect(await service.play(bookId, listener, {})).toMatchObject({ startTime: 16.25, currentTime: 16.25 });
    expect((await service.item(bookId, listener, true)).userMediaProgress).toMatchObject({ currentTime: 16.25 });
  });

  it('serializes a final sync and close, including an explicit seek to zero', async () => {
    const { service, progress } = await fixture();
    const { id } = await service.play(bookId, listener, {});
    await Promise.all([service.sync(id, listener, { currentTime: 24 }, false), service.sync(id, listener, { currentTime: 0 }, true)]);
    expect(progress.get(listener.id)).toMatchObject({ assetId: 'one', positionMs: 0, revision: 2 });
    await expect(service.sync(id, listener, { currentTime: 15 }, false)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('isolates simultaneous accounts, including delete, resume and close', async () => {
    const { service } = await fixture();
    const { id } = await service.play(bookId, listener, {});
    const second = await service.play(bookId, other, {});
    await expect(service.session(id, other)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.sync(id, other, { currentTime: 28 }, true)).rejects.toBeInstanceOf(NotFoundException);
    await service.sync(id, listener, { currentTime: 13 }, false);
    await service.sync(second.id, other, { currentTime: 5 }, false);
    await service.deleteProgress(bookId, listener);
    await expect(service.session(id, listener)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.progress(bookId, listener)).rejects.toBeInstanceOf(NotFoundException);
    expect(await service.progress(bookId, other)).toMatchObject({ currentTime: 5 });
    await service.sync(second.id, other, { currentTime: 15 }, true);
    expect(await service.progress(bookId, other)).toMatchObject({ currentTime: 15 });
  });

  it('reads native progress and rejects a late session write after another device updates it', async () => {
    const { service, progress } = await fixture();
    const { id } = await service.play(bookId, listener, {});
    progress.set(listener.id, {
      assetId: 'two',
      positionMs: 9875,
      percentage: 66.6667,
      completed: false,
      capturedAt: new Date().toISOString(),
      revision: 1,
      manifestRevision: 'a'.repeat(64),
    });
    await expect(service.sync(id, listener, { currentTime: 1 }, false)).rejects.toBeInstanceOf(ConflictException);
    expect(await service.play(bookId, listener, {})).toMatchObject({ currentTime: 20 });
    expect(await service.updateProgress(bookId, listener, { progress: 0.5 })).toMatchObject({ currentTime: 15 });
    expect(await service.updateProgress(bookId, listener, { isFinished: true })).toMatchObject({ currentTime: 30, isFinished: true, progress: 1 });
    expect(await service.updateProgress(bookId, listener, { isFinished: false })).toMatchObject({ currentTime: 0, isFinished: false, progress: 0 });
  });

  it('expires inactive and excess sessions without evicting another account', async () => {
    const { service } = await fixture();
    vi.useFakeTimers();
    const second = await service.play(bookId, other, {});
    const first = await service.play(bookId, listener, {});
    for (let count = 0; count < 8; count++) await service.play(bookId, listener, {});
    await expect(service.session(first.id, listener)).rejects.toBeInstanceOf(NotFoundException);
    expect((await service.session(second.id, other)).id).toBe(second.id);
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    await expect(service.sync(second.id, other, { currentTime: 1 }, false)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ABS position validation', () => {
  it('allows opaque subpaths and chooses progressive MP3 only for opted-in sessions', async () => {
    const { service, media } = await fixture();
    media.options.basePath = absBasePath('/books/api/v1/abs/');
    expect(() => absBasePath('//external.invalid')).toThrow();
    expect(() => absBasePath('/books/../admin')).toThrow();
    const direct = await service.play(bookId, listener, { forceDirectPlay: true });
    expect(direct.audioTracks[0]!.contentUrl).toBe('/books/api/v1/abs/api/items/91/file/103');
    media.options.transcodeEnabled = true;
    const mixed = await service.play(bookId, listener, { supportedMimeTypes: ['audio/mpeg'] });
    expect(mixed.audioTracks[1]!.contentUrl).toBe(`/books/api/v1/abs/api/session/${mixed.id}/track/2`);
    expect((await service.play(bookId, listener, { forceDirectPlay: true, supportedMimeTypes: ['audio/mpeg'] })).transcoded).toBe(false);
  });

  it('does not discard native progress when earlier durations cannot be read', async () => {
    const { service, manifest, audio } = await fixture();
    await service.updateProgress(bookId, listener, { currentTime: 15 });
    manifest.assets[0]!.durationMs = null;
    expect(await service.item(bookId, listener, true)).toMatchObject({ resumeUnavailable: true, userMediaProgress: null });
    const session = await service.play(bookId, listener, {});
    expect(session.resumeUnavailable).toBe(true);
    await service.sync(session.id, listener, { currentTime: 1 }, true);
    expect(audio.putPlaybackState).toHaveBeenCalledTimes(1);
    await expect(service.updateProgress(bookId, listener, { currentTime: 0 })).rejects.toBeInstanceOf(ConflictException);
    expect(await service.progress(bookId, listener)).toMatchObject({ resumeUnavailable: true });
    manifest.assets[0]!.durationMs = 10125;
    expect(await service.progress(bookId, listener)).toMatchObject({ currentTime: 15 });
  });

  it('finds missing episodes and duplicate numbers within each disc without changing playback order', () => {
    const manifest = book();
    const names = ['CD1/第10集.m4b', 'CD1/第2集.m4b', 'CD1/第2集 副本.m4b', 'CD2/第4集.m4b'];
    const files = names.map((path, id) => ({ path, id }));
    manifest.assets = files.map((row) => ({ ...manifest.assets[0]!, fileId: row.id }));
    const report = checkAudioTracks(manifest, files, { sort: 'natural', limit: 1 });
    expect(report).toMatchObject({
      orderMatchesNatural: false,
      missingRanges: [{ from: 3, to: 9 }],
      duplicateCount: 1,
      tracks: [{ episode: 2, naturalIndex: 1 }],
    });
    expect(checkAudioTracks(manifest, files, { sort: 'playback', limit: 1 }).tracks[0]?.episode).toBe(10);
  });
  it('round trips seeks near all asset boundaries, clamping only within native rounding tolerance', () => {
    const timeline = playbackTimeline(book());
    for (const time of [0, 0.001, 10.124, 10.125, 10.126, 29.999, 30]) {
      const position = assetPosition(timeline, time);
      expect(absoluteSeconds(timeline, position as AudiobookPlaybackState)).toBe(time);
    }
    expect(assetPosition(timeline, 30.5)).toEqual({ assetId: 'two', positionMs: 19875 });
    expect(() => assetPosition(timeline, 32)).toThrow(BadRequestException);
  });

  it('does not direct unknown offsets to the wrong file', () => {
    const manifest = book();
    manifest.assets[0]!.durationMs = null;
    const timeline = playbackTimeline(manifest);
    expect(() => assetPosition(timeline, 16)).toThrow(ConflictException);
    expect(() => absoluteSeconds(timeline, { assetId: 'two', positionMs: 20 } as AudiobookPlaybackState)).toThrow(ConflictException);
  });

  it('validates Android play metadata and rejects invalid progress or foreign IDs', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const body = {
      deviceInfo: { deviceId: 'id', clientName: 'Player', sdkVersion: 34 },
      supportedMimeTypes: ['audio/mp4'],
      mediaPlayer: 'ExoPlayer',
      forceDirectPlay: true,
    };
    await expect(pipe.transform(body, { type: 'body', metatype: AbsPlayDto })).resolves.toEqual(body);
    await expect(pipe.transform({ currentTime: -1 }, { type: 'body', metatype: AbsSyncDto })).rejects.toBeInstanceOf(BadRequestException);
    await expect(pipe.transform({ progress: 2 }, { type: 'body', metatype: AbsProgressDto })).rejects.toBeInstanceOf(BadRequestException);
    await expect(pipe.transform({ currentTime: 2, userId: 5 }, { type: 'body', metatype: AbsProgressDto })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
