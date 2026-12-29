import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fullFileSha256 } from '../../common/utils/full-file-sha256.utils';
import { stageFollowBackup } from './book-follow-backup';

describe('EPUB follow rollback copy', () => {
  let directory: string;
  let book: string;
  let backups: string;
  let previous: string;
  let hash: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'follow-backup-'));
    backups = join(directory, 'backups');
    book = join(directory, 'book.epub');
    previous = join(backups, 'previous.epub');
    await mkdir(backups);
    await writeFile(book, 'B');
    await writeFile(previous, 'A');
    hash = await fullFileSha256(book);
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('discards only this attempt on cancellation, including a retry of the same job', async () => {
    const interrupted = await stageFollowBackup(backups, book, hash, 10);
    const next = await stageFollowBackup(backups, book, hash, 10);
    expect(next.path).not.toBe(interrupted.path);
    expect((await stat(next.path)).mode & 0o777).toBe(0o600);
    await next.discard();
    await expect(stat(next.path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(previous, 'utf8')).toBe('A');
    expect(await readFile(book, 'utf8')).toBe('B');
    expect(await readFile(interrupted.path, 'utf8')).toBe('B');
  });

  it('leaves the last known good backup intact on copy verification failure', async () => {
    await writeFile(book, 'external edit');
    await expect(stageFollowBackup(backups, book, hash, 11)).rejects.toThrow('备份期间文件发生变化');
    expect(await readdir(backups)).toEqual(['previous.epub']);
    expect(await readFile(previous, 'utf8')).toBe('A');
  });

  it('keeps both restore points until a successful replace is confirmed', async () => {
    const staged = await stageFollowBackup(backups, book, hash, 12);
    await writeFile(book, 'C');
    expect(await readFile(previous, 'utf8')).toBe('A');
    expect(await readFile(staged.path, 'utf8')).toBe('B');
    await staged.promote();
    expect(await readdir(backups)).toEqual(['previous.epub']);
    expect(await readFile(previous, 'utf8')).toBe('B');
    expect(await readFile(book, 'utf8')).toBe('C');
  });

  it('keeps the staged file available when promotion fails', async () => {
    const staged = await stageFollowBackup(backups, book, hash, 13);
    await rename(previous, previous + '.older');
    await mkdir(previous);
    await expect(staged.promote()).rejects.toThrow();
    expect(await readFile(staged.path, 'utf8')).toBe('B');
    expect(await readFile(previous + '.older', 'utf8')).toBe('A');
  });
});
