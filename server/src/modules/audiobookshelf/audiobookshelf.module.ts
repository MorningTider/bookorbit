import { Module } from '@nestjs/common';
import { AudiobookModule } from '../audiobook/audiobook.module';
import { BookModule } from '../book/book.module';
import { AbsAuthService } from './abs-auth.service';
import { AbsGuard } from './abs.guard';
import { AbsAuthController, AbsUserController } from './abs-auth.controller';
import { AbsAccountService } from './abs-account.service';
import { AbsCatalogController } from './abs-catalog.controller';
import { AbsCatalogService } from './abs-catalog.service';
import { AbsCatalogRepository } from './abs-catalog.repository';
import { AbsPlaybackService } from './abs-playback.service';
import { AbsPlaybackController, AbsPlaybackLegacyController } from './abs-playback.controller';

@Module({
  imports: [BookModule, AudiobookModule],
  controllers: [AbsAuthController, AbsUserController, AbsCatalogController, AbsPlaybackController, AbsPlaybackLegacyController],
  providers: [AbsAuthService, AbsAccountService, AbsGuard, AbsCatalogService, AbsCatalogRepository, AbsPlaybackService],
})
export class AudiobookshelfModule {}
