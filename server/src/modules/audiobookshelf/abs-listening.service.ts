import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import type { AudiobookBookmark } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { resolveTimeZone, toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import { AudiobookService } from '../audiobook/audiobook.service';
import { AbsCatalogService } from './abs-catalog.service';
import { AbsListeningRepository } from './abs-listening.repository';
import type { AbsBookmarkDto, AbsSessionsQuery } from './abs-playback.dto';

type Page = Awaited<ReturnType<AbsListeningRepository['sessions']>>['rows'];
type Item = Awaited<ReturnType<AbsCatalogService['item']>>;

function sessionItems(rows: Page, byId: Map<number, Item>, user: RequestUser, timezone: string) {
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: timezone });
  return rows.flatMap((row) => {
    const item = byId.get(row.bookId);
    if (!item) return [];
    const duration = item.media.duration;
    const currentTime = (duration * (row.endProgress ?? 0)) / 100;
    return [
      {
        id: row.id,
        userId: String(user.id),
        libraryId: item.libraryId,
        libraryItemId: item.id,
        episodeId: null,
        mediaType: 'book',
        mediaMetadata: item.media.metadata,
        displayTitle: item.media.metadata.title,
        displayAuthor: item.media.metadata.authorName,
        chapters: [],
        coverPath: item.media.coverPath,
        playMethod: 0,
        mediaPlayer: 'BookOrbit',
        deviceInfo: {},
        duration,
        timeListening: row.timeListening,
        startTime: Math.max(0, currentTime - (duration * (row.progressDelta ?? 0)) / 100),
        currentTime,
        startedAt: row.startedAt.getTime(),
        updatedAt: row.endedAt.getTime(),
        date: toDateKeyInTimeZone(row.startedAt, timezone),
        dayOfWeek: weekday.format(row.startedAt),
      },
    ];
  });
}

function bookmark(saved: AudiobookBookmark) {
  return { libraryItemId: String(saved.bookId), time: saved.positionMs / 1000, title: saved.title, createdAt: Date.parse(saved.createdAt) };
}

@Injectable()
export class AbsListeningService {
  constructor(
    private readonly repo: AbsListeningRepository,
    private readonly audio: AudiobookService,
    private readonly catalog: AbsCatalogService,
  ) {}

  async bookmarks(user: RequestUser, bookId?: number) {
    const rows = await this.repo.bookmarks(user, bookId);
    return rows.map((row) => ({
      libraryItemId: String(row.bookId),
      time: Math.round(row.position! * 1000) / 1000,
      title: row.title,
      createdAt: row.createdAt.getTime(),
    }));
  }

  async create(bookId: number, dto: AbsBookmarkDto, user: RequestUser) {
    await this.catalog.item(bookId, user);
    const saved = await this.audio.createBookmark(
      bookId,
      { clientId: randomUUID(), positionMs: Math.round(dto.time * 1000), title: dto.title },
      user,
    );
    return bookmark(saved);
  }

  private async bookmarkId(bookId: number, time: number, user: RequestUser) {
    const [row] = await this.repo.bookmarks(user, bookId, time);
    if (!row) throw new NotFoundException('Bookmark not found');
    return row.id;
  }

  async update(bookId: number, dto: AbsBookmarkDto, user: RequestUser) {
    const id = await this.bookmarkId(bookId, dto.time, user);
    return bookmark(await this.audio.updateBookmark(bookId, id, { title: dto.title }, user));
  }

  async remove(bookId: number, time: number, user: RequestUser) {
    return this.audio.deleteBookmark(bookId, await this.bookmarkId(bookId, time, user), user);
  }

  async sessions(query: AbsSessionsQuery, user: RequestUser) {
    if (query.user !== undefined && query.user !== user.id) throw new NotFoundException('User not found');
    const { page = 0, itemsPerPage = 10 } = query;
    const { rows, total } = await this.repo.sessions(user, itemsPerPage, page);
    const ids = [...new Set(rows.map((row) => row.bookId))];
    const byId = new Map((await this.catalog.itemsByIds(ids, user)).map((item) => [Number(item.id), item]));
    return {
      total,
      page,
      itemsPerPage,
      numPages: Math.ceil(total / itemsPerPage),
      userFilter: String(user.id),
      sessions: sessionItems(rows, byId, user, resolveTimeZone(user.settings?.timezone, 'UTC')),
    };
  }

  async stats(user: RequestUser) {
    const timezone = resolveTimeZone(user.settings?.timezone, 'UTC');
    const today = toDateKeyInTimeZone(new Date(), timezone);
    const { totals, days, weekdays, recent } = await this.repo.stats(user, timezone);
    const ids = [...new Set([...totals, ...recent].map((row) => row.bookId))];
    const byId = new Map((await this.catalog.itemsByIds(ids, user)).map((item) => [Number(item.id), item]));
    const items = Object.fromEntries(
      totals.flatMap((row) => {
        const item = byId.get(row.bookId);
        return item ? [[item.id, { id: item.id, timeListening: row.total, mediaMetadata: item.media.metadata }]] : [];
      }),
    );
    const recentSessions = sessionItems(recent, byId, user, timezone);
    return {
      totalTime: weekdays.reduce((sum, row) => sum + row.total, 0),
      today: days.find((row) => row.day === today)?.total ?? 0,
      items,
      days: Object.fromEntries(days.map((row) => [row.day, row.total])),
      dayOfWeek: Object.fromEntries(weekdays.map((row) => [row.weekday, row.total])),
      recentSessions,
    };
  }
}
