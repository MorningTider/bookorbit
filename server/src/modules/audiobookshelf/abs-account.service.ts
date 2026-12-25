import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { appConfig } from '../../config/config';
import type { RequestUser } from '../../common/types/request-user';
import { AbsAuthService } from './abs-auth.service';
import { AbsCatalogService } from './abs-catalog.service';
import { AbsPlaybackService } from './abs-playback.service';
import { AbsListeningService } from './abs-listening.service';

type Login = Awaited<ReturnType<AbsAuthService['login']>>;

@Injectable()
export class AbsAccountService {
  constructor(
    @Inject(appConfig.KEY) private readonly app: ConfigType<typeof appConfig>,
    private readonly catalog: AbsCatalogService,
    private readonly playback: AbsPlaybackService,
    private readonly listening: AbsListeningService,
    private readonly auth: AbsAuthService,
  ) {}

  status() {
    return {
      isInit: true,
      language: 'zh-cn',
      serverName: 'BookOrbit',
      authMethods: this.auth.localLoginEnabled ? ['local'] : [],
      authFormData: { authLoginCustomMessage: null },
    };
  }

  async account(user: RequestUser, tokens: Partial<Login['tokens']>) {
    const [libraries, mediaProgress, bookmarks] = await Promise.all([
      this.catalog.libraries(user),
      this.playback.recent(user),
      this.listening.bookmarks(user),
    ]);
    return {
      id: String(user.id),
      username: user.username,
      type: 'user',
      isActive: true,
      isLocked: false,
      ...tokens,
      mediaProgress,
      seriesHideFromContinueListening: [],
      bookmarks,
      permissions: {
        download: false,
        update: false,
        delete: false,
        upload: false,
        accessAllLibraries: false,
        accessAllTags: false,
        accessExplicitContent: false,
        showCollectionsPage: false,
        showInternetContent: false,
        showExperimentalFeatures: false,
        showSubtitle: false,
        sendToEReader: false,
        expandSeries: false,
        createEReader: false,
        createBookmark: true,
        play: true,
      },
      librariesAccessible: libraries.map((l) => l.id),
      itemTagsAccessible: [],
      selectedTags: [],
      tagsNotAllowed: false,
    };
  }

  async authorized({ user, tokens }: { user: RequestUser; tokens: Partial<Login['tokens']> }) {
    const account = await this.account(user, tokens);
    return {
      user: account,
      userDefaultLibraryId: account.librariesAccessible[0] ?? null,
      serverSettings: {
        serverName: 'BookOrbit',
        language: 'zh-cn',
        authActiveAuthMethods: this.status().authMethods,
        version: this.app.version,
        scannerDisabled: true,
        coverAspectRatio: 1,
        dateFormat: 'yyyy-MM-dd',
        timeFormat: 'HH:mm',
        disableWatchers: true,
        disableMediaProgressSync: false,
      },
      ereaderDevices: [],
      Source: 'BookOrbit',
    };
  }
}
