import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { computeFileHashFromHandle } from '../../common/utils/file-hash.utils';
import type { StoryGuidesRepository } from './story-guides.repository';

type ReadingFile = NonNullable<Awaited<ReturnType<StoryGuidesRepository['readingFile']>>>;

function changed(): never {
  throw new ConflictException('EPUB changed. Rescan and save your reading position.');
}

async function inspect(file: ReadingFile, folder: string) {
  const [root, path, info] = await Promise.all([realpath(folder), realpath(file.absolutePath), lstat(file.absolutePath, { bigint: true })]).catch(
    changed,
  );
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !info.isFile()) changed();
  if (resolve(root, relative(folder, file.absolutePath)) !== path) changed();
  // Scanner bigint Stats truncate to milliseconds. Some importers use the rounded Date from regular Stats.
  const recorded = file.mtime?.getTime();
  const rounded = Number(info.mtimeMs) + Math.round(Number(info.mtimeNs % 1_000_000n) / 1_000_000);
  if (
    (recorded !== info.mtime.getTime() && (!file.fileHash || recorded !== rounded)) ||
    !file.sizeBytes ||
    file.ino !== info.ino ||
    BigInt(file.sizeBytes) !== info.size
  )
    changed();
  const version = JSON.stringify([
    file.bookId,
    file.id,
    file.format,
    root,
    path,
    file.fileHash,
    String(info.dev),
    String(info.ino),
    String(info.size),
    String(info.ctimeNs),
    String(info.mtimeNs),
  ]);
  return { info, path, version };
}

export async function withReadingSource<T>(file: ReadingFile, folder: string, read: (path: string) => Promise<T>) {
  const before = await inspect(file, folder);
  const handle = await open(before.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(changed);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.ino !== before.info.ino || stat.dev !== before.info.dev || stat.ctimeNs !== before.info.ctimeNs) changed();
    if (file.fileHash && (await computeFileHashFromHandle(handle)) !== file.fileHash) changed();
    // The text worker runs in this process. Keep it bound to the checked inode even if a scan replaces the path.
    const path = process.platform === 'linux' ? '/proc/self/fd/' + handle.fd : '/dev/fd/' + handle.fd;
    const result = await read(path);
    const after = await inspect(file, folder);
    if (after.version !== before.version || (await handle.stat({ bigint: true })).ctimeNs !== stat.ctimeNs) changed();
    return { result, version: before.version, mtime: new Date(Math.max(stat.mtime.getTime(), stat.ctime.getTime())) };
  } finally {
    await handle.close();
  }
}
