import { createHmac } from 'node:crypto';
import { ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { AuthenticationMethod, type NativeCredentials } from '@bookorbit/types';
import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { decryptAesGcm, encryptAesGcm } from '../../common/secrets/aes-gcm-secret';
import type { RequestUser } from '../../common/types/request-user';
import { authConfig } from '../../config/config';
import { AuthService } from '../auth/auth.service';
import { AuthenticatorService } from '../auth/authenticator.service';
import type { AbsLoginDto } from './abs-login.dto';

const audience = 'bookorbit:audiobookshelf';

@Injectable()
export class AbsAuthService {
  private readonly accessKey: Buffer;
  private readonly refreshKey: Buffer;

  constructor(
    @Inject(authConfig.KEY) private readonly config: ConfigType<typeof authConfig>,
    private readonly auth: AuthService,
    private readonly authenticator: AuthenticatorService,
  ) {
    // A token accepted in a media URL must never grant access to the native BookOrbit API.
    this.accessKey = createHmac('sha256', config.jwtSecret)
      .update(audience + ':access:v1')
      .digest();
    this.refreshKey = createHmac('sha256', config.jwtSecret)
      .update(audience + ':refresh:v1')
      .digest();
  }

  get localLoginEnabled() {
    return this.config.passwordLoginEnabled;
  }

  async login(dto: AbsLoginDto, req: FastifyRequest, reply: FastifyReply) {
    const result = await this.auth.login(
      { username: dto.username, password: dto.password, clientKind: 'native', deviceLabel: 'Audiobookshelf' },
      reply,
      req.ip,
    );
    return this.issue(result, req.headers['x-return-tokens'] === 'true');
  }

  async refresh(header: string | undefined, req: FastifyRequest, reply: FastifyReply) {
    if (!header || header.length > 512) throw new UnauthorizedException();
    let refreshToken: string;
    try {
      refreshToken = decryptAesGcm(this.refreshKey, header);
    } catch {
      throw new UnauthorizedException();
    }
    const result = await this.auth.refresh(req, reply, { refreshToken });
    return this.issue(result, true);
  }

  private async issue(credentials: Awaited<ReturnType<AuthService['refresh']>>, rotating: boolean) {
    if (!('refreshToken' in credentials)) throw new UnauthorizedException();
    const user = await this.authenticator.authenticateAccessToken(credentials.accessToken);
    if (user.isDefaultPassword) {
      await this.auth.revokeSession(user.id, credentials.sessionId);
      throw new ForbiddenException('Password change required');
    }
    const accessToken = await this.token(user, credentials, rotating);
    return {
      user,
      tokens: {
        token: accessToken,
        accessToken,
        refreshToken: rotating ? encryptAesGcm(this.refreshKey, credentials.refreshToken) : null,
      },
    };
  }

  private token(user: RequestUser, credentials: NativeCredentials, rotating: boolean) {
    // Legacy players only read user.token and have no refresh handshake.
    const expires = rotating ? credentials.accessTokenExpiresAt : credentials.refreshTokenExpiresAt;
    return new SignJWT({ id: String(user.id), sid: credentials.sessionId, ver: user.tokenVersion })
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.parse(expires) / 1000))
      .sign(this.accessKey);
  }

  async validate(token: string) {
    const { payload } = await jwtVerify<{ id: string; sid: number; ver: number }>(token, this.accessKey, {
      audience,
      algorithms: ['HS256'],
      requiredClaims: ['exp', 'id', 'sid', 'ver'],
    }).catch(() => {
      throw new UnauthorizedException();
    });
    const user = await this.auth.validateSessionUser(Number(payload.id), payload.ver, AuthenticationMethod.Password, payload.sid);
    if (user.isDefaultPassword) throw new ForbiddenException('Password change required');
    return user;
  }

  async logout(user: RequestUser) {
    if (!user.sessionId) throw new UnauthorizedException();
    await this.auth.revokeSession(user.id, user.sessionId);
    return { success: true };
  }
}
