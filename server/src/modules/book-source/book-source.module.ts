import { GithubSourceClient } from './github-source.client';
import { GithubSourceRepository } from './github-source.repository';
import { GithubSourceService } from './github-source.service';
import { GithubSourceConfigController, GithubSourceSearchController } from './github-source.controller';
import { ImportReviewModule } from '../import-review/import-review.module';
import { BookSourceProgress } from './book-source-progress.service';
import { DownloadSourcePolicy } from './download-source-policy.service';
import { MetadataPreferencesModule } from '../metadata-preferences/metadata-preferences.module';
import { ChapterRuleRegistry } from './chapter-rule-registry.service';
import { ChapterRulesController } from './chapter-rules.controller';
import { ChapterDownloadService } from './chapter-download.service';
import { QidianChapterSource } from './qidian-chapter-source';
import { AuthModule } from '../auth/auth.module';
import { BookSourceJobRepository } from './book-source-job.repository';
import { BookSourceJobService } from './book-source-job.service';
import { BookSourceBulkService } from './book-source-bulk.service';
import { BookSourceAliasController } from './book-source-alias.controller';
import { BookSourceAliasService } from './book-source-alias.service';
import { BookSerializationService } from './book-serialization.service';
import { BookSerializationController } from './book-serialization.controller';
import { BookSourceWorker } from './book-source-worker.service';
import { Module } from '@nestjs/common';
import { LibraryModule } from '../library/library.module';
import { UploadModule } from '../upload/upload.module';
import { TomatoRuntimeService } from './tomato-runtime.service';
import { BookSourceService } from './book-source.service';
import { BookSourceController } from './book-source.controller';
import { BookModule } from '../book/book.module';
import { MetadataModule } from '../metadata/metadata.module';
import { JobsModule } from '../jobs/jobs.module';
import { BookFollowController } from './book-follow.controller';
import { BookFollowRepository } from './book-follow.repository';
import { BookFollowService } from './book-follow.service';
import { BookFollowWorker } from './book-follow-worker.service';
import { BookFollowJobSource } from './book-follow-job-source';
import { FanqieFollowCatalog } from './fanqie-follow-catalog';

@Module({
  imports: [ImportReviewModule, LibraryModule, UploadModule, AuthModule, MetadataPreferencesModule, BookModule, MetadataModule, JobsModule],
  controllers: [
    BookSourceController,
    ChapterRulesController,
    GithubSourceConfigController,
    GithubSourceSearchController,
    BookFollowController,
    BookSourceAliasController,
    BookSerializationController,
  ],
  providers: [
    BookFollowRepository,
    BookFollowService,
    BookFollowWorker,
    BookFollowJobSource,
    FanqieFollowCatalog,
    GithubSourceClient,
    GithubSourceRepository,
    GithubSourceService,
    DownloadSourcePolicy,
    ChapterRuleRegistry,
    ChapterDownloadService,
    QidianChapterSource,
    TomatoRuntimeService,
    BookSourceService,
    BookSourceJobRepository,
    BookSourceJobService,
    BookSourceBulkService,
    BookSourceAliasService,
    BookSerializationService,
    BookSourceWorker,
    BookSourceProgress,
  ],
  exports: [TomatoRuntimeService],
})
export class BookSourceModule {}
