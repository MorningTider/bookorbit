import { expect, test, vi } from 'vitest';
import { Permission } from '@bookorbit/types';
import { FanqieFollowCatalog } from '../src/modules/book-source/fanqie-follow-catalog';
import { DownloadSourcePolicy } from '../src/modules/book-source/download-source-policy.service';
import { catalog } from './e2e/follow-fixture';
import {
  authHeader,
  closeReaderStateIsolationE2EContext,
  createReaderStateIsolationE2EContext,
  createUserAndLogin,
} from './e2e/reader-state-isolation/reader-state-isolation-harness';
test('accepts the public catalog contract and rejects users with only one acquisition permission', { timeout: 90000 }, async ({ onTestFinished }) => {
  const ctx = await createReaderStateIsolationE2EContext();
  onTestFinished(async () => {
    await closeReaderStateIsolationE2EContext(ctx);
    vi.restoreAllMocks();
  });
  const source = catalog(41);
  const fetch = vi.spyOn(ctx.app.get(FanqieFollowCatalog), 'fetch').mockResolvedValue(source);
  vi.spyOn(ctx.app.get(DownloadSourcePolicy), 'assertEnabled').mockResolvedValue(undefined);
  const get = (path: string, token = ctx.adminToken) =>
    ctx.app.inject({ method: 'GET', url: '/api/v1/book-sources/' + path, headers: authHeader(token) });
  const reader = await createUserAndLogin(ctx, { permissions: [Permission.LibraryUpload] });
  const url = 'fanqie/' + source.sourceBookId + '/catalog';
  expect((await get(url, reader.accessToken)).statusCode).toBe(403);
  expect((await get(url + '?offset=-1')).statusCode).toBe(400);
  expect((await get('fanqie/more?query=test&offset=50')).statusCode).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
  const response = await get(url + '?offset=40');
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({
    total: 41,
    offset: 40,
    nextOffset: null,
    chapters: [{ id: '141', sampleUrl: 'https://fanqienovel.com/reader/141' }],
  });
});
