import { Injectable, Logger } from '@nestjs/common';
import type { ImportClassificationRule } from '@bookorbit/types';
import { ImportClassificationRepository, type ClassificationPlan } from './import-classification.repository';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { normalizeMetadataText, normalizeMetadataTextKey } from '../../common/utils/metadata-text-normalize.utils';
import { MetadataScoreService } from '../metadata-score/metadata-score.service';

const BATCH_SIZE = 40;
const event = 'library.import_classification';

function additions(names: string[], current: string[]) {
  const seen = new Set(current.map(normalizeMetadataTextKey));
  const result: string[] = [];
  for (const value of names) {
    const name = normalizeMetadataText(value);
    const key = normalizeMetadataTextKey(name);
    if (name && key && !seen.has(key)) {
      result.push(name);
      seen.add(key);
    }
  }
  return result;
}

@Injectable()
export class ImportClassificationService {
  private readonly logger = new Logger(ImportClassificationService.name);

  constructor(
    private readonly repo: ImportClassificationRepository,
    private readonly scores: MetadataScoreService,
  ) {}

  async applyToImports(libraryId: number, ids: readonly number[]): Promise<void> {
    if (!ids.length) return;
    const startedAt = Date.now();
    let changed = 0;
    try {
      if (!(await this.repo.isEnabled(libraryId))) return;
      this.logger.log(`[${event}] [start] libraryId=${libraryId} count=${ids.length} - classifying imported books`);
      for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
        const page = ids.slice(offset, offset + BATCH_SIZE);
        const applied = await this.repo.applyBatch(libraryId, page, planClassification);
        changed += applied.length;
        if (applied.length) await this.scores.calculateAndSaveMany(applied);
      }
      this.logger.log(`[${event}] [end] libraryId=${libraryId} durationMs=${Date.now() - startedAt} changed=${changed} - classified imported books`);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      const message = sanitizeLogValue(error instanceof Error ? error.message.slice(0, 160) : 'Unknown classification error');
      this.logger.warn(
        `[${event}] [fail] libraryId=${libraryId} durationMs=${Date.now() - startedAt} changed=${changed} errorClass=${name} error="${message}" - classification failed, preserving import`,
      );
    }
  }
}
function planClassification(
  rows: Awaited<ReturnType<ImportClassificationRepository['lockBooks']>>,
  rules: ImportClassificationRule[],
): ClassificationPlan[] {
  return rows.flatMap((row) => {
    const matched = rules.filter((rule) => {
      const values = row[rule.field];
      const key = normalizeMetadataTextKey(rule.contains);
      return key && (Array.isArray(values) ? values : [values]).some((value) => normalizeMetadataTextKey(value)?.includes(key));
    });
    if (!matched.length) return [];
    const addGenres = row.locked.includes('genres')
      ? []
      : additions(
          matched.flatMap((rule) => rule.genres),
          row.genre,
        );
    const addTags = row.locked.includes('tags')
      ? []
      : additions(
          matched.flatMap((rule) => rule.tags),
          row.tags,
        );
    const series =
      row.hasSeries || row.locked.includes('seriesName') || row.locked.includes('seriesIndex')
        ? null
        : normalizeMetadataText(matched.find((rule) => rule.series)?.series);
    return series || addTags.length || addGenres.length ? [{ bookId: row.bookId, genres: addGenres, tags: addTags, series }] : [];
  });
}
