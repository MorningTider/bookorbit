import { InternalServerErrorException } from '@nestjs/common';
import { registerAs } from '@nestjs/config';

export function absBasePath(value?: string) {
  const path = (value ?? '').trim().replace(/\/+$/, '');
  if (!path) return '';
  if (!/^(?:\/[A-Za-z0-9_.~-]+)+$/.test(path) || path.split('/').some((part) => part === '.' || part === '..')) {
    throw new InternalServerErrorException('ABS_PUBLIC_BASE_PATH must be a local URL path');
  }
  return path;
}

export const absMediaConfig = registerAs('absMedia', () => ({
  basePath: absBasePath(process.env.ABS_PUBLIC_BASE_PATH),
  transcodeEnabled: /^(?:true|1|yes|on)$/i.test(process.env.ABS_TRANSCODE_ENABLED?.trim() ?? ''),
}));
