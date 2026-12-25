import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AudiobookService } from '../audiobook/audiobook.service';
import { ReadingSessionService } from '../reading-session/reading-session.service';
import { AbsListeningRepository } from './abs-listening.repository';
import { AbsMediaService } from './abs-media.service';
import { checkAudioTracks } from './abs-audio-check';
import type { AbsCatalogQuery } from './abs-catalog.dto';
import { AbsCatalogRepository } from './abs-catalog.repository';
import { AbsCatalogService } from './abs-catalog.service';
import type { AbsPlayDto, AbsProgressDto, AbsSyncDto } from './abs-playback.dto';
import { assetPosition, audioDetails, mediaProgress, playbackProgress, playbackTimeline, type PlaybackTimeline } from './abs-playback.utils';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_LIMIT = 512;
const USER_SESSION_LIMIT = 8;
const RECENT_LIMIT = 50;

function playbackDevice(info: AbsPlayDto['deviceInfo']) {
  const device: Record<string, string | number> = {};
  for (const key of ['deviceId', 'clientName', 'clientVersion', 'deviceName', 'manufacturer', 'model', 'sdkVersion', 'osName', 'osVersion']) {
    const value = info?.[key];
    if (typeof value === 'string') device[key] = value.slice(0, 128);
    if (typeof value === 'number') device[key] = value;
  }
  return device;
}

interface OpenPlayback {
  id: string;
  userId: number;
  bookId: number;
  mediaPlayer: string;
  deviceInfo: ReturnType<typeof playbackDevice>;
  startTime: number;
  currentTime: number;
  startedAt: number;
  updatedAt: number;
  timeListening: number;
  firstTrackOffset?: number;
  checkpoint: number;
  fileId: number;
  transcode: boolean;
  resumeUnavailable: boolean;
  revision: number;
  manifestRevision: string;
  timeline?: PlaybackTimeline;
  pending?: Promise<void>;
}

@Injectable()
export class AbsPlaybackService {
  private readonly logger = new Logger(AbsPlaybackService.name);
  private readonly sessions = new Map<string, OpenPlayback>();

  constructor(
    private readonly audio: AudiobookService,
    private readonly catalog: AbsCatalogService,
    private readonly repository: AbsCatalogRepository,
    private readonly listening: AbsListeningRepository,
    private readonly reading: ReadingSessionService,
    private readonly media: AbsMediaService,
  ) {}

  async recent(user: RequestUser, libraryId?: number) {
    return (await this.recentWithItems(user, libraryId)).map(({ progress }) => progress);
  }

  async recentWithItems(user: RequestUser, libraryId?: number) {
    const rows = await this.repository.recentProgress(user, RECENT_LIMIT, libraryId);
    if (!rows.length) return [];
    const items = await this.catalog.itemsByIds(
      rows.map((row) => row.bookId),
      user,
    );
    const byId = new Map(items.map((item) => [Number(item.id), item]));
    return rows.flatMap((row) => {
      const item = byId.get(row.bookId);
      if (!item) return [];
      const duration = item.media.duration;
      const currentTime = duration ? Math.round(duration * row.percentage * 10) / 1000 : row.positionSeconds;
      const progress = mediaProgress(row.bookId, duration, currentTime, row.percentage >= 100, row.capturedAt.getTime());
      progress.hideFromContinueListening = row.hidden ?? false;
      progress.startedAt = row.startedAt?.getTime() ?? progress.startedAt;
      return [{ item, progress }];
    });
  }

  async asset(bookId: number, fileId: number, user: RequestUser, format?: string) {
    const file = await this.repository.asset(bookId, fileId, user);
    if (!file || (format && format !== file.format?.toLowerCase())) throw new NotFoundException('Audio track not found');
    return this.audio.getAsset(bookId, 'aud_' + file.publicId, user);
  }

  async item(bookId: number, user: RequestUser, includeProgress: boolean) {
    return (await this.expand(bookId, user, includeProgress)).libraryItem;
  }

  async check(bookId: number, user: RequestUser, query: AbsCatalogQuery) {
    const [manifest, files] = await Promise.all([this.media.manifest(bookId, user), this.repository.audioTracks(bookId, user)]);
    return checkAudioTracks(manifest, files, query);
  }

  private async expand(bookId: number, user: RequestUser, includeProgress: boolean) {
    const [item, manifest, state, preference] = await Promise.all([
      this.catalog.item(bookId, user),
      this.media.manifest(bookId, user),
      includeProgress ? this.audio.getPlaybackState(bookId, user) : null,
      includeProgress ? this.listening.preference(user.id, bookId) : null,
    ]);
    const timeline = playbackTimeline(manifest);
    const { libraryFiles, ...details } = audioDetails(manifest, timeline, this.media.options.basePath);
    const resumeUnavailable = !!state && timeline.tracks.find((track) => track.assetId === state.assetId)?.startMs == null;
    const progress = state && !resumeUnavailable ? playbackProgress(bookId, timeline, state, preference) : null;
    return {
      libraryItem: {
        ...item,
        libraryFiles,
        numFiles: libraryFiles.length,
        media: {
          ...item.media,
          ...details,
          duration: timeline.totalDurationMs / 1000,
          numTracks: details.tracks.length,
          numAudioFiles: details.audioFiles.length,
          numChapters: details.chapters.length,
        },
        ...(includeProgress ? { userMediaProgress: progress } : {}),
        ...(resumeUnavailable ? { resumeUnavailable: true } : {}),
      },
      timeline,
      resumeUnavailable,
      progress,
      revision: state?.revision ?? 0,
      title: manifest.book.title,
      author: manifest.book.authors.join(', '),
    };
  }

  async play(bookId: number, user: RequestUser, dto: AbsPlayDto) {
    if (dto.forceDirectPlay && dto.forceTranscode) throw new BadRequestException('Choose either direct play or transcoding');
    const expanded = await this.expand(bookId, user, true);
    const supported = new Set(dto.supportedMimeTypes?.map((value) => value.split(';')[0]!.trim().toLowerCase()).filter(Boolean));
    const needsEncoding = supported.size > 0 && expanded.libraryItem.media.tracks.some((track) => !supported.has(track.mimeType.split(';')[0]!));
    // Musiver asks for transcoding even when it explicitly lists every source MIME as playable.
    if (!this.media.options.transcodeEnabled && dto.forceTranscode && (!supported.size || needsEncoding)) {
      throw new UnsupportedMediaTypeException('Audio transcoding is disabled');
    }
    const transcode =
      this.media.options.transcodeEnabled && (!!dto.forceTranscode || (!dto.forceDirectPlay && needsEncoding && supported.has('audio/mpeg')));
    const now = Date.now();
    const startTime = expanded.progress?.currentTime ?? 0;
    const session: OpenPlayback = {
      id: randomUUID(),
      userId: user.id,
      bookId,
      mediaPlayer: dto.mediaPlayer ?? 'unknown',
      deviceInfo: playbackDevice(dto.deviceInfo),
      startTime,
      currentTime: startTime,
      startedAt: now,
      updatedAt: now,
      timeListening: 0,
      checkpoint: 0,
      fileId: expanded.timeline.tracks[0]!.fileId,
      transcode,
      resumeUnavailable: expanded.resumeUnavailable,
      revision: expanded.revision,
      manifestRevision: expanded.timeline.revision,
      timeline: expanded.timeline.tracks.length <= 2048 ? expanded.timeline : undefined,
    };
    this.trimSessions(user.id, now);
    this.sessions.set(session.id, session);
    return this.sessionResponse(session, expanded);
  }

  async session(id: string, user: RequestUser) {
    const session = this.open(id, user);
    const expanded = await this.expand(session.bookId, user, true);
    if (expanded.timeline.revision !== session.manifestRevision) throw new ConflictException('Audiobook changed. Reopen playback');
    return this.sessionResponse(session, expanded);
  }

  private sessionResponse(session: OpenPlayback, expanded: Awaited<ReturnType<AbsPlaybackService['expand']>>) {
    const { libraryItem, title, author } = expanded;
    const started = new Date(session.startedAt);
    // Progressive MP3 remains range-seekable. ABS playMethod 1 would make clients expect HLS.
    if (session.transcode) {
      libraryItem.media.tracks = libraryItem.media.tracks.map((track) => ({
        ...track,
        mimeType: 'audio/mpeg',
        contentUrl: `${this.media.options.basePath}/api/session/${session.id}/track/${track.index}`,
        metadata: { ...track.metadata, filename: `${track.index}.mp3`, ext: '.mp3', size: 0 },
      }));
    }
    return {
      id: session.id,
      userId: String(session.userId),
      libraryId: libraryItem.libraryId,
      libraryItemId: String(session.bookId),
      episodeId: null,
      mediaType: 'book',
      mediaMetadata: libraryItem.media.metadata,
      chapters: libraryItem.media.chapters,
      displayTitle: title,
      displayAuthor: author,
      coverPath: libraryItem.media.coverPath,
      duration: libraryItem.media.duration,
      playMethod: 0,
      transcoded: session.transcode,
      resumeUnavailable: session.resumeUnavailable,
      mediaPlayer: session.mediaPlayer,
      deviceInfo: session.deviceInfo,
      date: started.toISOString().slice(0, 10),
      dayOfWeek: started.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
      timeListening: session.timeListening,
      startTime: session.startTime,
      currentTime: session.currentTime,
      startedAt: session.startedAt,
      updatedAt: session.updatedAt,
      audioTracks: libraryItem.media.tracks,
      videoTrack: null,
      libraryItem,
    };
  }

  async sessionTrack(id: string, index: number, user: RequestUser) {
    const session = this.open(id, user);
    const manifest = await this.audio.getManifest(session.bookId, user);
    if (manifest.revision !== session.manifestRevision) throw new ConflictException('Audiobook changed. Reopen playback');
    const track = manifest.assets[index - 1];
    if (!track) throw new NotFoundException('Track not found');
    const asset = await this.asset(session.bookId, track.fileId, user);
    return session.transcode ? this.media.transcode(asset, user) : asset;
  }

  private trimSessions(userId: number, now: number) {
    let owned = 0;
    for (const [id, session] of this.sessions) {
      if (now - session.updatedAt >= SESSION_TTL_MS) this.sessions.delete(id);
      else if (session.userId === userId) owned++;
    }
    for (const [id, session] of this.sessions) {
      if (owned >= USER_SESSION_LIMIT && session.userId !== userId) continue;
      if (owned < USER_SESSION_LIMIT && this.sessions.size < SESSION_LIMIT) break;
      this.sessions.delete(id);
      if (session.userId === userId) owned--;
    }
  }

  private open(id: string, user: RequestUser) {
    const session = this.sessions.get(id);
    if (!session || session.userId !== user.id || Date.now() - session.updatedAt >= SESSION_TTL_MS) {
      throw new NotFoundException('Playback session not found');
    }
    return session;
  }

  async sync(id: string, user: RequestUser, dto: AbsSyncDto, close: boolean) {
    const session = this.open(id, user);
    // A pause and a close can arrive together. Apply their positions in request order.
    const pending = (session.pending ?? Promise.resolve()).then(() => this.saveSession(id, user, dto, close));
    session.pending = pending.catch(() => undefined);
    await pending;
  }

  private async saveSession(id: string, user: RequestUser, dto: AbsSyncDto, close: boolean) {
    const session = this.open(id, user);
    // Musiver can echo the initial track offset on close just after syncing the actual pause position.
    const closingEcho =
      close &&
      session.timeListening > 0 &&
      dto.timeListened != null &&
      dto.timeListened < 0.05 &&
      dto.currentTime != null &&
      dto.currentTime === session.firstTrackOffset &&
      dto.currentTime < session.currentTime;
    if (!closingEcho && !session.resumeUnavailable && dto.currentTime != null && dto.currentTime !== session.currentTime) {
      const timeline = session.timeline ?? playbackTimeline(await this.media.manifest(session.bookId, user));
      if (timeline.revision !== session.manifestRevision) throw new ConflictException('Audiobook changed. Reopen playback');
      const { state, progress } = await this.write(session.bookId, user, timeline, session.revision, dto.currentTime);
      session.revision = state.revision;
      session.currentTime = progress.currentTime;
      session.fileId = timeline.tracks.find((track) => track.assetId === state.assetId)!.fileId;
    }
    if (!close && session.firstTrackOffset == null && session.timeListening === 0 && dto.timeListened === 0 && dto.currentTime != null) {
      const ms = dto.currentTime * 1000;
      if (session.timeline?.tracks.some((track) => track.startMs === ms)) session.firstTrackOffset = dto.currentTime;
    }
    session.timeListening += dto.timeListened ?? 0;
    session.updatedAt = Date.now();
    const seconds = Math.floor(Math.min(session.timeListening, (session.updatedAt - session.startedAt) / 1000));
    if (seconds >= 10 && (!session.checkpoint || seconds - session.checkpoint >= 30 || (close && seconds > session.checkpoint))) {
      await this.reading.save(
        session.fileId,
        {
          sessionId: session.id,
          sessionType: 'listen',
          startedAt: new Date(session.startedAt).toISOString(),
          endedAt: new Date(session.updatedAt).toISOString(),
          durationSeconds: seconds,
        },
        user,
        'android',
      );
      session.checkpoint = seconds;
    }
    if (this.sessions.get(id) !== session) return;
    this.sessions.delete(id);
    if (!close) this.sessions.set(id, session);
  }

  async progress(bookId: number, user: RequestUser) {
    const [manifest, state, preference] = await Promise.all([
      this.media.manifest(bookId, user),
      this.audio.getPlaybackState(bookId, user),
      this.listening.preference(user.id, bookId),
    ]);
    if (!state) throw new NotFoundException('Media progress not found');
    return playbackProgress(bookId, playbackTimeline(manifest), state, preference);
  }

  async updateProgress(bookId: number, user: RequestUser, dto: AbsProgressDto) {
    const [manifest, state] = await Promise.all([this.media.manifest(bookId, user), this.audio.getPlaybackState(bookId, user)]);
    if (state && dto.lastUpdate != null && dto.lastUpdate < Date.parse(state.capturedAt))
      throw new ConflictException('Newer playback progress exists');
    const timeline = playbackTimeline(manifest);
    const duration = timeline.totalDurationMs / 1000;
    if (!duration && (dto.isFinished || (dto.currentTime == null && dto.progress))) throw new ConflictException('Missing audiobook duration');
    const seconds = dto.isFinished ? duration : (dto.currentTime ?? (dto.progress != null ? dto.progress * duration : undefined));
    let current = state;
    if (seconds != null || (dto.isFinished === false && state?.completed)) {
      if (state && timeline.tracks.find((track) => track.assetId === state.assetId)?.startMs == null)
        throw new ConflictException('Existing position is unavailable');
      current = (await this.write(bookId, user, timeline, state?.revision ?? 0, seconds ?? 0)).state;
    }
    if (!current) throw new BadRequestException('Provide a playback position or completion state');
    if (dto.hideFromContinueListening != null)
      await this.listening.remember(user.id, bookId, new Date(current.capturedAt), dto.hideFromContinueListening);
    return playbackProgress(bookId, timeline, current, await this.listening.preference(user.id, bookId));
  }

  private async write(bookId: number, user: RequestUser, timeline: PlaybackTimeline, revision: number, seconds: number) {
    const position = assetPosition(timeline, seconds);
    const state = await this.audio.putPlaybackState(
      bookId,
      {
        ...position,
        capturedAt: new Date().toISOString(),
        operationId: randomUUID(),
        baseRevision: revision,
        manifestRevision: timeline.revision,
      },
      user,
    );
    if (revision === 0) await this.listening.remember(user.id, bookId, new Date(state.capturedAt));
    return { state, progress: playbackProgress(bookId, timeline, state) };
  }

  async deleteProgress(bookId: number, user: RequestUser) {
    const started = Date.now();
    const fields = `bookId=${bookId} userId=${user.id}`;
    this.logger.log(`[abs.delete_progress] [start] ${fields} - clearing playback position`);
    try {
      await this.audio.deletePlaybackState(bookId, user);
      let closed = 0;
      for (const [id, session] of this.sessions) {
        if (session.bookId === bookId && session.userId === user.id) {
          this.sessions.delete(id);
          closed++;
        }
      }
      this.logger.log(
        `[abs.delete_progress] [end] ${fields} durationMs=${Date.now() - started} sessionsClosed=${closed} - playback position cleared`,
      );
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      this.logger.warn(
        `[abs.delete_progress] [fail] ${fields} durationMs=${Date.now() - started} errorClass=${errorClass} error="${sanitizeLogValue(error instanceof Error ? error.message : 'unknown')}" - clearing playback position failed`,
      );
      throw error;
    }
  }
}
