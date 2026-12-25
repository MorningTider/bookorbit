import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ReadingSessionModule } from '../reading-session/reading-session.module';
import { absMediaConfig } from './abs-media.config';
import { AbsMediaService } from './abs-media.service';
import { AbsListeningRepository } from './abs-listening.repository';
import { AbsListeningService } from './abs-listening.service';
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
  imports: [BookModule, AudiobookModule, ReadingSessionModule, ConfigModule.forFeature(absMediaConfig)],
  controllers: [AbsAuthController, AbsUserController, AbsCatalogController, AbsPlaybackController, AbsPlaybackLegacyController],
  providers: [
    AbsAuthService,
    AbsAccountService,
    AbsGuard,
    AbsCatalogService,
    AbsCatalogRepository,
    AbsPlaybackService,
    AbsListeningRepository,
    AbsListeningService,
    AbsMediaService,
  ],
})
export class AudiobookshelfModule {}
