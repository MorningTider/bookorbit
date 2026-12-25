import { Module } from '@nestjs/common';
import { PathModule } from '../path/path.module';
import { RecoveryArchiveService } from './recovery-archive.service';
import { FileRecoveryRepository } from './file-recovery.repository';
@Module({
  imports: [PathModule],
  providers: [RecoveryArchiveService, FileRecoveryRepository],
  exports: [RecoveryArchiveService, FileRecoveryRepository],
})
export class RecoveryArchiveModule {}
