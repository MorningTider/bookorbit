import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RequestUser } from '../../common/types/request-user';
import { AbsAuthService } from './abs-auth.service';

export type AbsRequest = FastifyRequest & { user: RequestUser; absToken: string };

@Injectable()
export class AbsGuard implements CanActivate {
  constructor(private readonly auth: AbsAuthService) {}

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const req = http.getRequest<AbsRequest>();
    const query = req.query as Record<string, unknown>;
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const mediaToken = query.token;
    if (req.headers.authorization !== undefined && !bearer) throw new UnauthorizedException();
    if (mediaToken !== undefined) {
      if (typeof mediaToken !== 'string' || !['GET', 'HEAD'].includes(req.method) || (bearer && bearer !== mediaToken))
        throw new UnauthorizedException();
      delete query.token;
    }
    const token = bearer ?? mediaToken;
    if (!token || token.length > 2048) throw new UnauthorizedException();
    req.user = await this.auth.validate(token);
    req.absToken = token;
    http.getResponse<FastifyReply>().header('Cache-Control', 'private, no-store');
    return true;
  }
}
