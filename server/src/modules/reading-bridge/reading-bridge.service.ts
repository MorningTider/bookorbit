import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { isContentBookFile, Permission, STORY_GUIDE_FEATURE, type ReadingBridgeChapters, type ReadingBridgeRecap } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { AiClient } from '../ai/ai-client.service';
import { AiSettingsService } from '../ai/ai-settings.service';
import { AudiobookService } from '../audiobook/audiobook.service';
import { BookService } from '../book/book.service';
import { StoryGuidesService } from '../story-guides/story-guides.service';
import { chapterPage, epubChapters, spineIndex } from './chapter-match';
import { completedText, emptyRecap, recapInstruction, recapSchema, validatedRecap } from './reading-recap';
import type { ReadingBridgeParams, ReadingBridgeQuery } from './dto/reading-bridge.dto';

@Injectable()
export class ReadingBridgeService {
  private readonly logger = new Logger(ReadingBridgeService.name);
  private readonly inFlight = new Set<number>();
  private extracting = false;
  private readonly outlines = new Map<string, ReturnType<typeof epubChapters>>();

  constructor(
    private readonly books: BookService,
    private readonly guides: StoryGuidesService,
    private readonly audio: AudiobookService,
    private readonly settings: AiSettingsService,
    private readonly ai: AiClient,
  ) {}

  private async check({ bookId, fileId }: ReadingBridgeParams, user: RequestUser) {
    const file = await this.books.verifyFileAccess(fileId, user);
    if (file.bookId !== bookId || !isContentBookFile(file) || !['epub', 'kepub'].includes(file.format ?? ''))
      throw new NotFoundException('EPUB not found');
    return file;
  }

  async chapters(params: ReadingBridgeParams, query: ReadingBridgeQuery, user: RequestUser): Promise<ReadingBridgeChapters> {
    const { bookId, fileId } = params;
    const file = await this.check(params, user);
    if (query.audioBookId !== bookId) {
      const linked = await this.books.findLinkedBooks(bookId, user);
      if (!linked.books.some((book) => book.bookId === query.audioBookId)) throw new NotFoundException('Linked audiobook not found');
    }
    const [{ manifest, playback }, progress] = await Promise.all([
      this.audio.getChapterNavigation(query.audioBookId, user, query.direction === 'read'),
      query.direction === 'listen' ? this.books.getProgress(user.id, fileId, user) : null,
    ]);
    const key = [bookId, fileId, file.fileHash, file.updatedAt?.getTime()].join(':');
    let outline = this.outlines.get(key);
    if (!outline) {
      const { sections, format } = await this.read(params, user);
      outline = epubChapters(bookId, fileId, format, sections);
      if (this.outlines.size >= 8) this.outlines.delete(this.outlines.keys().next().value!);
      this.outlines.set(key, outline);
    }
    return chapterPage(query, outline, spineIndex(progress?.cfi), manifest, playback);
  }

  private async read({ bookId, fileId }: ReadingBridgeParams, user: RequestUser) {
    if (this.extracting) throw new HttpException('Chapter extraction in progress', 429);
    this.extracting = true;
    try {
      return await this.guides.readingSections(bookId, fileId, user);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new UnprocessableEntityException('Cannot read EPUB sections');
    } finally {
      this.extracting = false;
    }
  }

  async recap(params: ReadingBridgeParams, user: RequestUser, consent: boolean): Promise<ReadingBridgeRecap> {
    if (!consent || (!user.isSuperuser && !user.permissions.includes(Permission.LibraryGenerateStoryGuide))) throw new ForbiddenException();
    await this.check(params, user);
    if (this.inFlight.has(user.id)) throw new HttpException('Recap already in progress', 429);
    this.inFlight.add(user.id);
    const started = Date.now();
    const ids = `bookId=${params.bookId} fileId=${params.fileId} userId=${user.id}`;
    this.logger.log(`[reading.recap] [start] ${ids} - reading recap requested`);
    try {
      const result = await this.generate(params, user);
      this.logger.log(
        `[reading.recap] [end] ${ids} durationMs=${Date.now() - started} outcome=${result.outcome} sections=${result.sectionCount} - reading recap finished`,
      );
      return result;
    } catch (error) {
      this.logger.warn(
        `[reading.recap] [fail] ${ids} durationMs=${Date.now() - started} errorClass=${error instanceof Error ? error.name : 'Unknown'} error="Recap unavailable" - reading recap failed`,
      );
      if (error instanceof ConflictException) return emptyRecap('no-progress');
      if (error instanceof HttpException) throw error;
      return emptyRecap('unavailable');
    } finally {
      this.inFlight.delete(user.id);
    }
  }

  private async generate(params: ReadingBridgeParams, user: RequestUser): Promise<ReadingBridgeRecap> {
    const { fileId } = params;
    const progress = await this.books.getProgress(user.id, fileId, user);
    const before = spineIndex(progress?.cfi);
    if (!progress || before === null || !progress.percentage) return emptyRecap('no-progress');
    if (before === 0) return emptyRecap('no-completed-section');
    const settings = await this.settings.snapshot();
    const slot = settings.slots.fast;
    if (!settings.features[STORY_GUIDE_FEATURE].enabled || !settings.privacy[STORY_GUIDE_FEATURE] || !slot.connectionId || !slot.model)
      return emptyRecap('not-configured');
    const sections = await this.read(params, user);
    if (!sections.version || !sections.mtime || sections.mtime > (progress.textUpdatedAt ?? progress.updatedAt)) return emptyRecap('no-progress');
    const { text, sectionCount } = completedText(sections, before);
    if (!text) return emptyRecap('no-completed-section');
    const unchanged = async () => {
      const latest = await this.books.getProgress(user.id, fileId, user);
      const position = spineIndex(latest?.cfi);
      if (!latest?.percentage || position === null || position < before || sections.mtime > (latest.textUpdatedAt ?? latest.updatedAt)) return false;
      return (await this.guides.readingVersion(params.bookId, fileId, user)) === sections.version;
    };
    if (!(await unchanged())) return emptyRecap('no-progress');
    const result = await this.ai.complete({
      feature: STORY_GUIDE_FEATURE,
      slot: 'fast',
      userId: user.id,
      system: recapInstruction,
      user: text,
      schema: recapSchema,
      maxOutputTokens: 1500,
      signal: AbortSignal.timeout(60000),
    });
    if (!(await unchanged())) return emptyRecap('no-progress');
    return validatedRecap(result.json, text, sectionCount);
  }
}
