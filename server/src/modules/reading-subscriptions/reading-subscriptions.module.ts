import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EmailModule } from '../email/email.module';
import { NotificationModule } from '../notification/notification.module';
import { ReadingSubscriptionsController } from './reading-subscriptions.controller';
import { ReadingSubscriptionsService } from './reading-subscriptions.service';
import { ReadingSubscriptionsRepository } from './reading-subscriptions.repository';
import { ReadingAlertsWorker } from './reading-alerts.worker';

@Module({
  imports: [AuthModule, EmailModule, NotificationModule],
  controllers: [ReadingSubscriptionsController],
  providers: [ReadingSubscriptionsService, ReadingSubscriptionsRepository, ReadingAlertsWorker],
})
export class ReadingSubscriptionsModule {}
