import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fullFileSha256 } from '../../common/utils/full-file-sha256.utils';

export async function stageFollowBackup(root: string, original: string, expectedSha256: string, jobId: number) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const path = join(root, `pending-${jobId}-${randomUUID()}.epub`);
  const discard = () => rm(path, { force: true });
  await copyFile(original, path, constants.COPYFILE_EXCL);
  try {
    await chmod(path, 0o600);
    if ((await fullFileSha256(path)) !== expectedSha256) throw new ConflictException('备份期间文件发生变化，未更新原书');
    return { path, discard, promote: () => rename(path, join(root, 'previous.epub')) };
  } catch (error) {
    await discard();
    throw error;
  }
}
