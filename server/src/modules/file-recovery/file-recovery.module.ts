import { CommonModule } from '../../common/common.module';
import { Module } from '@nestjs/common';
import { PathModule } from '../path/path.module';
import { UploadModule } from '../upload/upload.module';
import { RecoveryArchiveModule } from './recovery-archive.module';
import { FileRecoveryController } from './file-recovery.controller';
import { FileRecoveryService } from './file-recovery.service';
@Module({
  imports: [CommonModule, RecoveryArchiveModule, PathModule, UploadModule],
  controllers: [FileRecoveryController],
  providers: [FileRecoveryService],
})
export class FileRecoveryModule {}
