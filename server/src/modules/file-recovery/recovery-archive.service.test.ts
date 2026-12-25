import { Test } from '@nestjs/testing';
import { ConflictException } from '@nestjs/common';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, it, vi, expect } from 'vitest';
import { storageConfig } from '../../config/config';
import { PathPolicyService } from '../path/path-policy.service';
import { RecoveryArchiveService } from './recovery-archive.service';
import { FileRecoveryRepository } from './file-recovery.repository';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'recovery-test-'));
  const absolutePath = join(root, 'source.epub');
  await writeFile(absolutePath, 'retained');
  const repo = {
    enabled: vi.fn().mockResolvedValue(true),
    targets: vi.fn().mockResolvedValue([{ fileId: 3, bookId: 4, folderId: 1, libraryId: 1, root, absolutePath }]),
    insert: vi.fn(),
    expired: vi.fn(),
    purge: vi.fn(),
  };
  const module = await Test.createTestingModule({
    providers: [
      RecoveryArchiveService,
      PathPolicyService,
      { provide: storageConfig.KEY, useValue: { appDataPath: root, libraryBrowseRoot: root } },
      { provide: FileRecoveryRepository, useValue: repo },
    ],
  }).compile();
  return {
    service: module.get(RecoveryArchiveService),
    repo,
    root,
    absolutePath,
    async cleanup() {
      await module.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
describe('recovery archive', () => {
  it('fails closed on a changed version or failed write and discards only the provisional copy', async ({ onTestFinished }) => {
    const { service, repo, root, absolutePath, cleanup } = await setup();
    onTestFinished(cleanup);
    await expect(service.save(1, 'toc', [absolutePath], { before: '0'.repeat(64), after: '1'.repeat(64) })).rejects.toThrow(ConflictException);
    expect(repo.insert).not.toHaveBeenCalled();
    repo.insert.mockRejectedValueOnce(new ConflictException());
    await expect(service.save(1, 'delete', [absolutePath])).rejects.toThrow(ConflictException);
    expect(await readdir(join(root, 'file-recovery'))).toEqual([]);
    expect(await readFile(absolutePath, 'utf8')).toBe('retained');
  });
  it('rejects symbolic links before copying bytes', async ({ onTestFinished }) => {
    const { service, repo, root, absolutePath, cleanup } = await setup();
    onTestFinished(cleanup);
    const link = join(root, 'shortcut.epub');
    await symlink(absolutePath, link);
    repo.targets.mockResolvedValue([{ absolutePath: link, root }]);
    await expect(service.save(2, 'merge', [link])).rejects.toThrow(ConflictException);
    expect(repo.insert).not.toHaveBeenCalled();
  });
  it('advances expiry past blocked paths and retries them on the next sweep', async ({ onTestFinished }) => {
    const { service, repo, absolutePath, cleanup } = await setup();
    onTestFinished(cleanup);
    await service.save(1, 'delete', [absolutePath]);
    const id = repo.insert.mock.calls[0][0].id;
    const later = randomUUID();
    const lock = randomUUID();
    await mkdir(service.path(lock));
    repo.expired
      .mockResolvedValueOnce([{ id: lock, sequence: 2 }])
      .mockResolvedValueOnce([
        { id, sequence: 3 },
        { id: later, sequence: 4 },
      ])
      .mockResolvedValue([]);
    await service.expire();
    expect(repo.expired.mock.calls.map((call) => call[1])).toEqual([0, 2, 4]);
    expect(repo.purge).toHaveBeenLastCalledWith([id, later], expect.any(Date));
    await service.expire();
    expect(repo.expired).toHaveBeenLastCalledWith(expect.any(Date), 0);
  });
});
