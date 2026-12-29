import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { NotificationType, resolveNotificationLevel, isNotificationAllowed, type NotificationPreferences } from '@bookorbit/types';
import type { SQL } from 'drizzle-orm';
import { mapWithConcurrency } from '../../common/utils/batch.utils';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import type { RequestUser } from '../../common/types/request-user';
import { AuthService } from '../auth/auth.service';
import { SystemMailService } from '../email/system-mail.service';
import { NotificationService } from '../notification/notification.service';
import { ReadingSubscriptionsRepository } from './reading-subscriptions.repository';
import { mayEmail, mayReceive } from './reading-subscriptions.service';

const day = 86400000;
const titles = {
  newBooks: '订阅的新书或新卷已入库',
  updates: '追更已追加新章节',
  completions: '追更书籍已完结',
  failures: '追更失败或需要核对',
  digest: 'BookOrbit 订阅日报',
} as const;
type Topic = keyof typeof titles;
type ScanOptions = Awaited<ReturnType<ReadingSubscriptionsRepository['claim']>>[number];
interface AlertItem {
  key: string;
  bookId: number;
  title: string | null;
}
@Injectable()
export class ReadingAlertsWorker {
  private readonly logger = new Logger(ReadingAlertsWorker.name);
  private running = false;
  private lastPrune = 0;
  constructor(
    private readonly repo: ReadingSubscriptionsRepository,
    private readonly auth: AuthService,
    private readonly notifications: NotificationService,
    private readonly mail: SystemMailService,
  ) {}

  @Interval(30_000)
  async tick() {
    if (this.running) return;
    this.running = true;
    const start = Date.now();
    try {
      if (start - this.lastPrune > 3600000) {
        await this.repo.prune();
        this.lastPrune = start;
      }
      const users = await this.repo.claim();
      if (!users.length) return;
      this.logger.log(`[reading_alerts.scan] [start] users=${users.length} - scanning subscriptions`);
      const counts = await mapWithConcurrency(users, 3, async (options) => {
        try {
          return await this.scan(options);
        } catch (error) {
          this.failure(error, start, options.userId);
          return 0;
        }
      });
      this.logger.log(
        `[reading_alerts.scan] [end] users=${users.length} durationMs=${Date.now() - start} alerts=${counts.reduce((a, b) => a + b, 0)} - scan finished`,
      );
    } catch (error) {
      this.failure(error, start);
    } finally {
      this.running = false;
    }
  }
  private failure(error: unknown, start: number, userId?: number) {
    this.logger.warn(
      `[reading_alerts.scan] [fail] userId=${userId ?? 'none'} durationMs=${Date.now() - start} errorClass=${error instanceof Error ? error.name : 'Error'} error="${sanitizeLogValue(error instanceof Error ? error.message : 'dispatch error')}" - scan failed`,
    );
  }

  private async scan(options: ScanOptions) {
    const user = await this.auth.findActingUser(options.userId);
    if (!user || !mayReceive(user)) return 0;
    const level = resolveNotificationLevel((user.settings.notificationPreferences as NotificationPreferences | undefined)?.readingSubscriptions);
    const visible = await this.repo.visible(user);
    const now = new Date();
    const since = new Date(Math.max(now.getTime() - 2 * day, options.enabledAt.getTime()));
    const regular = isNotificationAllowed(level, 'success');
    let total = 0;
    if ((options.inApp || options.desktop) && isNotificationAllowed(level, 'warning')) {
      const [books, jobs] = await Promise.all([
        options.newBooks && regular ? this.repo.newBooks(user.id, since, now, visible) : [],
        this.repo.followEvents(user.id, since, now, visible, {
          ...options,
          updates: regular && options.updates,
          completions: regular && options.completions,
        }),
      ]);
      const updates = jobs.filter((job) => job.updated && options.updates && !(job.completed && options.completions));
      const completed = jobs.filter((job) => job.completed && options.completions);
      const failed = jobs.filter((job) => job.failed);
      total += await this.group(options, books, 'newBooks');
      total += await this.group(options, updates, 'updates');
      total += await this.group(options, completed, 'completions');
      total += await this.group(options, failed, 'failures');
    }
    if (options.digest && regular && now.getTime() - options.lastDigestAt.getTime() >= day) total += await this.digest(user, options, visible, now);
    return total;
  }

  private async sendOnce(options: ScanOptions, keys: string[], work: (reserved: Set<string>) => Promise<void>) {
    if (!keys.length) return 0;
    const reserved = await this.repo.reserve(options, keys);
    if (!reserved.size) return 0;
    try {
      await work(reserved);
    } catch (error) {
      await this.repo.release(options.userId, [...reserved]);
      throw error;
    }
    return reserved.size;
  }
  private async group(options: ScanOptions, items: AlertItem[], kind: Topic) {
    const unique = new Map(items.map((item) => [item.key, item]));
    return this.sendOnce(options, [...unique.keys()], async (reserved) => {
      const rows = [...reserved].map((key) => unique.get(key)!);
      const names = rows
        .slice(0, 3)
        .map((row) => row.title?.slice(0, 100) || String(row.bookId))
        .join('、');
      const message = rows.length > 3 ? `${names}等 ${rows.length} 项` : names;
      const actionUrl = rows.length === 1 ? `/book/${rows[0].bookId}` : '/my-follows';
      await this.notify(options, kind, message, rows[0].key, actionUrl);
    });
  }
  private notify(options: ScanOptions, kind: Topic, message: string, key: string, actionUrl: string, extra?: Record<string, number>) {
    return this.notifications.notify(
      {
        scope: { kind: 'user', userId: options.userId },
        type: kind === 'failures' ? NotificationType.ReadingSubscriptionFailure : NotificationType.ReadingSubscription,
        title: titles[kind],
        meta: { kind, ...extra },
        message,
        actionUrl,
      },
      { inApp: options.inApp, desktopKey: options.desktop ? key : undefined },
    );
  }
  private async digest(user: RequestUser, options: ScanOptions, visible: SQL, now: Date) {
    const since = new Date(Math.max(options.lastDigestAt.getTime(), now.getTime() - day));
    const summary = await this.repo.digest(user.id, since, now, visible);
    const key = `digest:${options.lastDigestAt.getTime()}`;
    let count = 0;
    if (summary.added || summary.updates || summary.failures || summary.completions) {
      const body = `过去 24 小时，订阅新书 ${summary.added} 本，新增章节 ${summary.updates} 本，完结 ${summary.completions} 本。${summary.failures} 本出现过追更异常，其中 ${summary.unresolved} 本仍待处理。`;
      if (options.inApp || options.desktop)
        count += await this.sendOnce(options, [key], () => this.notify(options, 'digest', body, key, '/my-follows', summary));
      if (options.digestEmail && mayEmail(user) && user.email && (await this.mail.isConfigured())) {
        const current = await this.auth.findActingUser(user.id);
        if (current && mayEmail(current) && current.email === user.email) {
          const address = current.email;
          count += await this.sendOnce(options, [`${key}:email`], () => this.mail.sendReadingDigest(address, body));
        }
      }
    }
    await this.repo.markDigest(options, options.lastDigestAt, now);
    return count;
  }
}
