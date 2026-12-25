import { basename, dirname, extname } from 'node:path';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AudiobookManifest } from '@bookorbit/types';
import { compareBookFilePaths } from '../../common/utils/audio-track-order.utils';
import { catalogPage, type AbsCatalogQuery } from './abs-catalog.dto';
import type { AbsCatalogRepository } from './abs-catalog.repository';

type Tracks = Awaited<ReturnType<AbsCatalogRepository['audioTracks']>>;

function numberFromFilename(filename: string) {
  const name = basename(filename, extname(filename));
  const match = /(?:第\s*|(?:episode|track|ep)\s*0*)(\d{1,6})(?!\d)/i.exec(name) ?? /(?:^|[ _.-])(\d{1,6})(?:$|[ _.-])/.exec(name);
  return match ? Number(match[1]) : null;
}

export function checkAudioTracks(manifest: AudiobookManifest, files: Tracks, query: AbsCatalogQuery) {
  if (query.sort && !['natural', 'playback'].includes(query.sort)) throw new BadRequestException('Unsupported audio sort order');
  if (files.length > 20_000) throw new BadRequestException('Too many audio tracks for a single check');
  const byId = new Map(files.map((row) => [row.id, row.path]));
  const ordered = manifest.assets.map((asset, index) => {
    const path = byId.get(asset.fileId);
    if (!path) throw new ConflictException('Audio tracks changed during inspection');
    const filename = basename(path);
    return {
      path,
      filename,
      fileId: String(asset.fileId),
      index: index + 1,
      duration: asset.durationMs ? asset.durationMs / 1000 : null,
      episode: numberFromFilename(filename),
    };
  });
  const natural = [...ordered].sort((a, b) => compareBookFilePaths(a.path, b.path));
  const episodes = new Map<string, Map<number, string>>();
  const positions = new Map<string, number>();
  const gaps: { afterFileId: string; from: number; to: number }[] = [];
  const duplicates: string[] = [];
  for (const [i, row] of natural.entries()) {
    positions.set(row.fileId, i + 1);
    if (row.episode === null) continue;
    const key = dirname(row.path);
    const group = episodes.get(key) ?? new Map<number, string>();
    if (group.has(row.episode)) duplicates.push(row.fileId);
    else group.set(row.episode, row.fileId);
    episodes.set(key, group);
  }
  for (const group of episodes.values()) {
    let previous: number | undefined;
    for (const number of [...group.keys()].sort((a, b) => a - b)) {
      if (previous !== undefined && number > previous + 1) gaps.push({ afterFileId: group.get(previous)!, from: previous + 1, to: number - 1 });
      previous = number;
    }
  }
  const { limit, page } = catalogPage(query);
  const source = query.sort === 'natural' ? natural : ordered;
  const tracks = source.slice(page * limit, (page + 1) * limit).map(({ filename, fileId, index, duration, episode }) => ({
    filename,
    fileId,
    index,
    duration,
    episode,
    naturalIndex: positions.get(fileId),
  }));
  return {
    total: ordered.length,
    page,
    limit,
    tracks,
    orderMatchesNatural: natural.every((row, index) => row.index === index + 1),
    missingDurationCount: ordered.filter((row) => row.duration === null).length,
    missingRanges: gaps.slice(0, 100),
    missingRangeCount: gaps.length,
    duplicateFileIds: duplicates.slice(0, 100),
    duplicateCount: duplicates.length,
  };
}
