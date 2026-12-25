import { normalizeRemoteImageUrl } from './remote-image-headers';

export function fanqieCover(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && /(^|\.)(byteimg\.com|bytecdn\.cn)$/.test(url.hostname)) {
      return normalizeRemoteImageUrl(url).href;
    }
  } catch {
    return;
  }
}
