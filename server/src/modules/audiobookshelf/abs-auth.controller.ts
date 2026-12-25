import { Body, Controller, Get, Headers, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { AbsAccountService } from './abs-account.service';
import { AbsAuthService } from './abs-auth.service';
import { AbsGuard, type AbsRequest } from './abs.guard';
import { AbsLoginDto } from './abs-login.dto';

@Controller('abs')
@Public()
export class AbsAuthController {
  constructor(
    private readonly auth: AbsAuthService,
    private readonly account: AbsAccountService,
  ) {}

  @Get('ping')
  ping() {
    return { success: true };
  }

  @Get('status')
  status() {
    return this.account.status();
  }

  @Get('healthcheck')
  healthcheck() {
    return 'OK';
  }

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async login(@Body() dto: AbsLoginDto, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.account.authorized(await this.auth.login(dto, req, reply));
  }

  @Post('auth/refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  async refresh(@Headers('x-refresh-token') token: string | undefined, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return this.account.authorized(await this.auth.refresh(token, req, reply));
  }
}

@Controller('abs')
@Public()
@UseGuards(AbsGuard)
export class AbsUserController {
  constructor(
    private readonly auth: AbsAuthService,
    private readonly account: AbsAccountService,
  ) {}

  @Post('logout')
  @HttpCode(200)
  logout(@CurrentUser() user: RequestUser) {
    return this.auth.logout(user);
  }

  @Post('api/authorize')
  @HttpCode(200)
  authorize(@CurrentUser() user: RequestUser, @Req() req: AbsRequest) {
    return this.account.authorized({ user, tokens: { token: req.absToken, accessToken: req.absToken } });
  }

  @Get('api/me')
  me(@CurrentUser() user: RequestUser, @Req() req: AbsRequest) {
    return this.account.account(user, { token: req.absToken });
  }
}
