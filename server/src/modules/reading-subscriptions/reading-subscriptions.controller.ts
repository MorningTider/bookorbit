import { Body, Controller, Delete, Get, Param, Put, Query } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { ReadingTargetDto, ReadingListDto, ReadingAlertDto } from './dto/reading-subscriptions.dto';
import { ReadingSubscriptionsService } from './reading-subscriptions.service';

@Controller('reading-subscriptions')
@InteractiveOnly()
@RequirePermission(Permission.NotificationAccess)
@ForbidPermission(Permission.DemoRestricted, 'Demo accounts cannot subscribe')
export class ReadingSubscriptionsController {
  constructor(private readonly service: ReadingSubscriptionsService) {}
  @Get()
  page(@CurrentUser() user: RequestUser, @Query() dto: ReadingListDto) {
    return this.service.list(user, dto.page);
  }
  @Put('alerts')
  alerts(@CurrentUser() user: RequestUser, @Body() dto: ReadingAlertDto) {
    return this.service.save(user, dto);
  }
  @Get(':kind/:targetId')
  status(@CurrentUser() user: RequestUser, @Param() dto: ReadingTargetDto) {
    return this.service.status(user, dto);
  }
  @Put(':kind/:targetId')
  subscribe(@CurrentUser() user: RequestUser, @Param() dto: ReadingTargetDto) {
    return this.service.subscribe(user, dto, true);
  }
  @Delete(':kind/:targetId')
  unsubscribe(@CurrentUser() user: RequestUser, @Param() dto: ReadingTargetDto) {
    return this.service.subscribe(user, dto, false);
  }
}
