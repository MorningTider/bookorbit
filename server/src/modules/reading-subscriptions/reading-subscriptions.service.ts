import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Permission, type ReadingSubscriptionPage } from '@bookorbit/types';
import { isEmail } from 'class-validator';
import { apiKeyCredentialOf, type RequestUser } from '../../common/types/request-user';
import { SystemMailService } from '../email/system-mail.service';
import type { ReadingAlertDto, ReadingTargetDto } from './dto/reading-subscriptions.dto';
import { ReadingSubscriptionsRepository } from './reading-subscriptions.repository';

export function mayReceive(user: RequestUser) {
  return (
    user.active &&
    !apiKeyCredentialOf(user) &&
    !user.permissions.includes(Permission.DemoRestricted) &&
    (user.isSuperuser || user.permissions.includes(Permission.NotificationAccess))
  );
}
export function mayEmail(user: RequestUser) {
  return mayReceive(user) && !!user.email && isEmail(user.email) && (user.isSuperuser || user.permissions.includes(Permission.EmailSend));
}
@Injectable()
export class ReadingSubscriptionsService {
  constructor(
    private readonly repo: ReadingSubscriptionsRepository,
    private readonly mail: SystemMailService,
  ) {}
  private check(user: RequestUser) {
    if (!mayReceive(user)) throw new ForbiddenException('需要使用有通知权限的账号登录');
  }
  private async validateTarget(user: RequestUser, target: ReadingTargetDto) {
    this.check(user);
    if (!(await this.repo.canSubscribe(user, target))) throw new NotFoundException('订阅目标不可用');
  }
  async list(user: RequestUser, page: number): Promise<ReadingSubscriptionPage> {
    this.check(user);
    const [data, options, emailAvailable] = await Promise.all([
      this.repo.list(user, page),
      this.repo.options(user.id),
      mayEmail(user) && this.mail.isConfigured(),
    ]);
    return { ...data, options, emailAvailable };
  }
  async save(user: RequestUser, dto: ReadingAlertDto) {
    this.check(user);
    if (dto.digestEmail && (!dto.digest || !mayEmail(user) || !(await this.mail.isConfigured())))
      throw new ForbiddenException('当前账号或系统邮件配置不允许发送日报');
    await this.repo.save(user.id, dto);
    return dto;
  }
  async status(user: RequestUser, target: ReadingTargetDto) {
    await this.validateTarget(user, target);
    return { subscribed: await this.repo.status(user.id, target) };
  }
  async subscribe(user: RequestUser, target: ReadingTargetDto, enable: boolean) {
    if (enable) await this.validateTarget(user, target);
    else this.check(user);
    await this.repo.subscribe(user.id, target, enable);
    return { subscribed: enable };
  }
}
