import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { bookFiles } from '../src/db/schema';
import { readFile } from 'node:fs/promises';
import type { AudiobookManifest, AudiobookPlaybackState } from '@bookorbit/types';

import { seedAbsLibrary } from './e2e/abs-fixture';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createBookCoverArtifacts,
  createUserAndLogin,
  type AuthorizationMatrixE2EContext,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const base = '/api/v1/abs';
const device = {
  deviceInfo: { deviceId: 'musiver-e2e', clientName: 'Musiver', clientVersion: '1.0', sdkVersion: 35 },
  forceDirectPlay: true,
  supportedMimeTypes: ['audio/mp4', 'audio/mpeg'],
  mediaPlayer: 'ExoPlayer',
};
const position = (currentTime: number) => ({ duration: 30, currentTime, timeListened: 1.25 });

describe('Audiobookshelf client compatibility (e2e)', { timeout: 60_000 }, () => {
  let ctx: AuthorizationMatrixE2EContext;
  let fixture: Awaited<ReturnType<typeof seedAbsLibrary>>;
  let library: string;
  let item: string;
  let progress: string;
  let native: string;
  let readerToken: string;

  beforeAll(async () => {
    const fromTest = createRequire(__filename);
    vi.stubEnv('FFMPEG_PATH', (fromTest('@ffmpeg-installer/ffmpeg') as { path: string }).path);
    vi.stubEnv('FFPROBE_PATH', (fromTest('@ffprobe-installer/ffprobe') as { path: string }).path);
    vi.stubEnv('ABS_TRANSCODE_ENABLED', '1');
    vi.stubEnv('ABS_PUBLIC_BASE_PATH', '');
    ctx = await createAuthorizationMatrixE2EContext();
    fixture = await seedAbsLibrary(ctx);
    await createBookCoverArtifacts(ctx, fixture.bookId, { medium: 'audio', coverContent: Buffer.from('audio-cover') });
    library = `/api/libraries/${fixture.libraryId}`;
    item = `/api/items/${fixture.bookId}`;
    progress = `/api/me/progress/${fixture.bookId}`;
    native = `/api/v1/audiobooks/${fixture.bookId}`;
    readerToken = await login(fixture.reader);
  });

  afterAll(async () => {
    if (ctx) await closeAuthorizationMatrixE2EContext(ctx);
    vi.unstubAllEnvs();
  });

  function get(path: string, token?: string, headers: Record<string, string> = {}) {
    return ctx.app.inject({ method: 'GET', url: base + path, headers: { ...(token && authHeader(token)), ...headers } });
  }

  function post(path: string, token?: string, payload?: object) {
    return ctx.app.inject({ method: 'POST', url: base + path, headers: token ? authHeader(token) : {}, payload });
  }

  async function login({ username, password, userId }: TestUserSession) {
    const response = await post('/login', undefined, { username, password });
    expect(response.statusCode).toBe(200);
    const { user } = response.json<{ user: { id: string; token: string } }>();
    expect(user.id).toBe(String(userId));
    expect(user.token).toEqual(expect.any(String));
    expect(user.token.length).toBeGreaterThan(0);
    return user.token;
  }

  async function play(token: string) {
    const response = await post(item + '/play', token, device);
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(fixture.folderPath);
    const session = response.json<{ id: string; currentTime: number; audioTracks: { contentUrl: string }[] }>();
    expect(session).toMatchObject({
      id: expect.any(String),
      libraryItemId: String(fixture.bookId),
      playMethod: 0,
      duration: 30,
      audioTracks: [
        { startOffset: 0, duration: 12, mimeType: 'audio/mp4' },
        { startOffset: 12, duration: 18, mimeType: 'audio/mp4' },
      ],
    });
    return session;
  }

  async function readNativeState(user: TestUserSession) {
    const state = await ctx.app.inject({ method: 'GET', url: native + '/playback-state', headers: authHeader(user.accessToken) });
    expect(state.statusCode).toBe(200);
    return state.json<AudiobookPlaybackState>();
  }

  it('rejects anonymous requests on every protected compatibility endpoint', async () => {
    const inventory = await readFile(join(__dirname, 'e2e/authorization-matrix/route-inventory/routes-custom.json'), 'utf8');
    const routes: { httpMethod: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; useGuards: string[] }[] = JSON.parse(inventory);
    const protectedRoutes = routes.filter(
      (route) =>
        route.path.startsWith('/abs/') && !['/abs/healthcheck', '/abs/login', '/abs/status', '/abs/ping', '/abs/auth/refresh'].includes(route.path),
    );
    expect(protectedRoutes.length).toBeGreaterThan(20);
    for (const { httpMethod, path, useGuards } of protectedRoutes) {
      expect(useGuards).toContain('AbsGuard');
      const url = '/api/v1' + path.replace(/:\w+/g, '1');
      const response = await ctx.app.inject({ method: httpMethod, url });
      expect(response.statusCode, httpMethod + ' ' + url).toBe(401);
    }
  });

  it('supports status, native sign-in policy, refresh rotation and session revocation', async () => {
    const { username, password } = fixture.reader;
    expect((await get('/status')).json()).toMatchObject({ isInit: true, authMethods: ['local'] });
    expect((await get('/ping')).json()).toMatchObject({ success: true });
    expect((await get('/api/playlists')).statusCode).toBe(401);
    expect((await post('/login', undefined, { username, password: 'invalid' })).statusCode).toBe(401);
    const needsPassword = await createUserAndLogin(ctx, { isDefaultPassword: true });
    expect((await post('/login', undefined, { username: needsPassword.username, password: needsPassword.password })).statusCode).toBe(403);
    const response = await ctx.app.inject({
      method: 'POST',
      url: base + '/login',
      payload: { username, password },
      headers: { 'x-return-tokens': 'true' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    const { user } = response.json<{ user: { accessToken: string; refreshToken: string } }>();
    expect((await get('/api/playlists', user.accessToken)).json()).toEqual({ playlists: [] });
    expect(user.refreshToken).toBeTruthy();
    expect((await post('/api/authorize', user.accessToken)).json()).toMatchObject({
      user: { username },
      userDefaultLibraryId: String(fixture.libraryId),
    });
    const refresh = (token: string) => ctx.app.inject({ method: 'POST', url: base + '/auth/refresh', headers: { 'x-refresh-token': token } });
    expect((await refresh('invalid')).statusCode).toBe(401);
    const refreshed = await refresh(user.refreshToken);
    expect(refreshed.statusCode).toBe(200);
    const next = refreshed.json<{ user: { accessToken: string; refreshToken: string } }>().user;
    expect(next.refreshToken).not.toEqual(user.refreshToken);
    expect((await get('/api/me', next.accessToken)).json()).toMatchObject({ username });
    expect((await post('/logout', next.accessToken)).statusCode).toBe(200);
    expect((await refresh(next.refreshToken)).statusCode).toBe(401);
  });

  it('opens the audio cover and follows author and series links to playable books', async () => {
    const token = readerToken;
    const cover = await get(item + '/cover?token=' + encodeURIComponent(token));
    expect(cover.statusCode).toBe(200);
    expect(cover.rawPayload.toString()).toBe('audio-cover');
    expect((await get(item + '/cover?token=other', token)).statusCode).toBe(401);
    const authors = (await get(library + '/authors', token)).json<{ authors: { id: string; name: string }[] }>();
    expect(authors.authors).toMatchObject([{ name: fixture.author }]);
    const series = (await get(library + '/series', token)).json<{ results: { id: string; name: string }[] }>();
    expect(series.results).toMatchObject([{ name: fixture.series }]);
    const expected = [{ id: String(fixture.bookId) }];
    const authorId = authors.authors[0]!.id;
    const seriesId = series.results[0]!.id;
    expect((await get('/api/authors/' + authorId + '?include=items,series', token)).json()).toMatchObject({ libraryItems: expected });
    expect((await get('/api/series/' + seriesId, token)).json()).toMatchObject({ books: expected });
    const filter = encodeURIComponent(Buffer.from(authorId).toString('base64'));
    expect((await get(library + '/items?filter=authors.' + filter, token)).json()).toMatchObject({ results: expected });
  });

  it('isolates credentials from native tokens, forbids query writes and invalidates the session on logout', async () => {
    const { reader } = fixture;
    const token = await login(reader);
    expect((await get('/api/libraries')).statusCode).toBe(401);
    expect((await get('/api/libraries', reader.accessToken)).statusCode).toBe(401);
    const nativeMe = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: authHeader(token) });
    expect(nativeMe.statusCode).toBe(401);
    expect((await post(item + '/play?token=' + encodeURIComponent(token), undefined, device)).statusCode).toBe(401);
    expect((await post('/logout', token)).statusCode).toBe(200);
    expect((await get('/api/libraries', token)).statusCode).toBe(401);
  });

  it('lists only playable books, finds them by title, author and series and opens their chapters', async () => {
    const { title, author, series, bookId, libraryId, ebookId } = fixture;
    const token = readerToken;
    const libraries = await get('/api/libraries', token);
    expect(libraries.statusCode).toBe(200);
    expect(libraries.json()).toMatchObject({ libraries: [{ id: String(libraryId), mediaType: 'book' }] });
    const page = await get(library + '/items?limit=1&page=0&minified=1', token);
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({
      total: 1,
      page: 0,
      limit: 1,
      results: [{ id: String(bookId), mediaType: 'book', media: { metadata: { title } } }],
    });
    expect((await get(library + '/items?limit=1&page=1', token)).json()).toMatchObject({ results: [], total: 1 });
    for (const query of [title, author, series]) {
      const result = await get(library + '/search?q=' + encodeURIComponent(query), token);
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({ book: [{ libraryItem: { id: String(bookId), media: { metadata: { title } } } }] });
    }
    expect((await get(`/api/items/${ebookId}?expanded=1`, token)).statusCode).toBe(404);
    const detail = await get(item + '?expanded=1&include=progress', token);
    expect(detail.statusCode).toBe(200);
    expect(detail.body).not.toContain(fixture.folderPath);
    expect(detail.json()).toMatchObject({
      id: String(bookId),
      libraryId: String(libraryId),
      media: {
        duration: 30,
        chapters: [
          { title: '起航', start: 0, end: 12 },
          { title: '归来', start: 12, end: 30 },
        ],
        tracks: [
          { startOffset: 0, duration: 12 },
          { startOffset: 12, duration: 18 },
        ],
      },
    });
  });

  it('serves the exact range from each advertised track using bearer and media query authentication', async () => {
    const token = readerToken;
    const { id, audioTracks } = await play(token);
    for (const [index, track] of audioTracks.entries()) {
      const file = fixture.tracks[index]!;
      expect(track.contentUrl).toBe(`${item}/file/${file.id}`);
      const url = index === 0 ? track.contentUrl : track.contentUrl + '?token=' + encodeURIComponent(token);
      const chunk = await get(url, index === 0 ? token : undefined, { range: 'bytes=8-71' });
      expect(chunk.statusCode).toBe(206);
      expect(chunk.headers['content-range']).toBe(`bytes 8-71/${file.sizeBytes}`);
      expect(chunk.rawPayload).toEqual((await readFile(file.absolutePath)).subarray(8, 72));
      const beyond = await get(track.contentUrl, token, { range: `bytes=${file.sizeBytes}-` });
      expect(beyond.statusCode).toBe(416);
    }
    expect((await post(`/api/session/${id}/close`, token)).statusCode).toBe(200);
  });

  it('keeps second-track offsets through sync, close, re-login and a native seek without accepting stale session writes', async () => {
    const { reader, bookId } = fixture;
    const token = readerToken;
    const headers = authHeader(reader.accessToken);
    const manifest = (await ctx.app.inject({ method: 'GET', url: native + '/manifest', headers })).json<AudiobookManifest>();
    const second = manifest.assets[1]!.assetId;
    const { id } = await play(token);
    const session = `/api/session/${id}`;
    expect((await post(session + '/sync', token, position(12))).statusCode).toBe(200);
    expect(await readNativeState(reader)).toMatchObject({ assetId: second, positionMs: 0 });
    expect((await post(session + '/close', token, position(16.25))).statusCode).toBe(200);
    expect((await post(session + '/sync', token, position(10))).statusCode).toBe(404);
    const saved = await readNativeState(reader);
    expect(saved).toMatchObject({ assetId: second, positionMs: 4250 });
    const fresh = await login(reader);
    const detail = await get(item + '?expanded=1&include=progress', fresh);
    expect(detail.json()).toMatchObject({ userMediaProgress: { currentTime: 16.25, isFinished: false } });
    const shelves = await get(library + '/personalized', fresh);
    expect(shelves.statusCode).toBe(200);
    expect(shelves.json()).toContainEqual(
      expect.objectContaining({
        id: 'continue-listening',
        entities: expect.arrayContaining([expect.objectContaining({ id: String(bookId) })]),
      }),
    );
    const resumed = await play(fresh);
    expect(resumed.currentTime).toBe(16.25);
    const seek = await ctx.app.inject({
      method: 'PUT',
      url: native + '/playback-state',
      headers,
      payload: {
        assetId: second,
        positionMs: 7500,
        capturedAt: new Date().toISOString(),
        operationId: randomUUID(),
        baseRevision: saved.revision,
        manifestRevision: manifest.revision,
      },
    });
    expect(seek.statusCode).toBe(200);
    expect((await post(`/api/session/${resumed.id}/sync`, fresh, position(17))).statusCode).toBe(409);
    expect((await get(progress, fresh)).json()).toMatchObject({ currentTime: 19.5, progress: 0.65 });
    const reopened = await play(fresh);
    expect(reopened.currentTime).toBe(19.5);
    expect((await post(`/api/session/${reopened.id}/close`, fresh)).statusCode).toBe(200);
  });

  it('rejects cross-library reads and isolates playback sessions and progress even for two readers in one library', async () => {
    const { peer, outsider } = fixture;
    const denied = await login(outsider);
    const first = readerToken;
    const other = await login(peer);
    expect((await get('/api/libraries', denied)).json()).toMatchObject({ libraries: [] });
    const { id, audioTracks } = await play(first);
    for (const path of [library + '/items', library + '/search?q=abc', item, item + '/cover', audioTracks[0]!.contentUrl, progress]) {
      expect([403, 404]).toContain((await get(path, denied)).statusCode);
    }
    expect([403, 404]).toContain((await post(item + '/play', denied, device)).statusCode);
    expect((await post(`/api/session/${id}/sync`, other, position(4))).statusCode).toBe(404);
    expect((await post(`/api/session/${id}/close`, other, position(5))).statusCode).toBe(404);
    expect((await post(`/api/session/${id}/close`, first, position(13))).statusCode).toBe(200);
    expect((await get(progress, other)).statusCode).toBe(404);
    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: base + progress,
      headers: authHeader(other),
      payload: { duration: 30, currentTime: 6, progress: 0.2, isFinished: false },
    });
    expect(patch.statusCode).toBe(200);
    expect(await readNativeState(peer)).toMatchObject({ positionMs: 6000, percentage: 20 });
    expect((await get(progress, first)).json()).toMatchObject({ currentTime: 13 });
    expect((await get(progress, other)).json()).toMatchObject({ currentTime: 6 });
  });

  it('preserves the pause position when a player echoes its track offset while switching titles', async () => {
    const { id } = await play(readerToken);
    const session = '/api/session/' + id;
    const send = (event: string, currentTime: number, timeListened: number) =>
      post(session + '/' + event, readerToken, { currentTime, duration: 30, timeListened });
    expect((await send('sync', 12, 0)).statusCode).toBe(200);
    expect((await send('sync', 22.238, 2.874)).statusCode).toBe(200);
    expect((await send('close', 12, 0)).statusCode).toBe(200);
    expect((await get(progress, readerToken)).json()).toMatchObject({ currentTime: 22.238 });
    expect(await readNativeState(fixture.reader)).toMatchObject({ positionMs: 10238 });
  });

  it('protects later progress, permits intentional rewinds, and hides only the requested shelf entry', async () => {
    const patch = (payload: object) => ctx.app.inject({ method: 'PATCH', url: base + progress, headers: authHeader(readerToken), payload });
    const saved = await patch({ currentTime: 20 });
    expect(saved.statusCode).toBe(200);
    const lastUpdate = saved.json<{ lastUpdate: number }>().lastUpdate;
    expect((await patch({ lastUpdate: lastUpdate - 1, currentTime: 2 })).statusCode).toBe(409);
    expect((await get(progress, readerToken)).json()).toMatchObject({ currentTime: 20 });
    expect((await patch({ lastUpdate, currentTime: 4 })).json()).toMatchObject({ currentTime: 4 });
    const hidden = await patch({ hideFromContinueListening: true });
    expect(hidden.json()).toMatchObject({ currentTime: 4, hideFromContinueListening: true });
    const fresh = await login(fixture.reader);
    expect((await get('/api/me', fresh)).json()).toMatchObject({ mediaProgress: [{ hideFromContinueListening: true, currentTime: 4 }] });
    expect((await get(library + '/personalized', fresh)).json()).toMatchObject([{ entities: [] }]);
    expect((await patch({ hideFromContinueListening: false })).statusCode).toBe(200);
    expect((await get(library + '/personalized', fresh)).json()).toMatchObject([{ entities: [{ id: String(fixture.bookId) }] }]);
  });

  it('shares personal bookmarks with the native reader and prevents cross-account writes', async () => {
    const bookmarkPath = `/api/me/item/${fixture.bookId}/bookmark`;
    const peer = await login(fixture.peer);
    const mark = { time: 15.125, title: '转折' };
    const created = await post(bookmarkPath, readerToken, mark);
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject(mark);
    expect((await get('/api/me', readerToken)).json()).toMatchObject({ bookmarks: [mark], permissions: { createBookmark: true } });
    expect((await get('/api/me', peer)).json()).toMatchObject({ bookmarks: [] });
    const update = (token: string) =>
      ctx.app.inject({ method: 'PATCH', url: base + bookmarkPath, headers: authHeader(token), payload: { time: mark.time, title: '归来' } });
    expect((await update(peer)).statusCode).toBe(404);
    expect((await update(readerToken)).statusCode).toBe(200);
    const nativeMarks = () => ctx.app.inject({ method: 'GET', url: native + '/bookmarks', headers: authHeader(fixture.reader.accessToken) });
    expect((await nativeMarks()).json()).toMatchObject([{ title: '归来', positionMs: 15125 }]);
    const remove = (token: string) => ctx.app.inject({ method: 'DELETE', url: base + bookmarkPath + '/' + mark.time, headers: authHeader(token) });
    expect((await remove(peer)).statusCode).toBe(404);
    expect((await remove(readerToken)).statusCode).toBe(200);
    expect((await nativeMarks()).json()).toEqual([]);
  });

  it('accounts for active listening time once, across checkpoints and close', async () => {
    const { id } = await play(readerToken);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 40000);
    try {
      expect((await post(`/api/session/${id}/sync`, readerToken, { currentTime: 6, timeListened: 30 })).statusCode).toBe(200);
      clock.mockReturnValue(now + 60000);
      expect((await post(`/api/session/${id}/close`, readerToken, { currentTime: 14, timeListened: 12 })).statusCode).toBe(200);
    } finally {
      clock.mockRestore();
    }
    const result = await get('/api/me/listening-stats', readerToken);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      totalTime: 42,
      items: { [fixture.bookId]: { timeListening: 42 } },
      recentSessions: [{ timeListening: 42 }],
    });
    expect((await get('/api/me/listening-stats', await login(fixture.peer))).json()).toMatchObject({ totalTime: 0 });
    const sessions = '/api/sessions?itemsPerPage=50&user=' + fixture.reader.userId;
    expect((await get(sessions, readerToken)).json()).toMatchObject({
      total: 1,
      numPages: 1,
      itemsPerPage: 50,
      sessions: [{ timeListening: 42, libraryItemId: String(fixture.bookId) }],
    });
    expect((await get(sessions + '&page=1', readerToken)).json()).toMatchObject({ total: 1, sessions: [] });
    expect((await get(sessions, await login(fixture.peer))).statusCode).toBe(404);
  });

  it('transcodes only on demand and serves authorized ranges without changing the original', async () => {
    const file = fixture.tracks[0]!;
    const original = await readFile(file.absolutePath);
    const response = await post(item + '/play', readerToken, { forceTranscode: true, supportedMimeTypes: ['audio/mpeg'] });
    expect(response.statusCode).toBe(200);
    const session = response.json<{ id: string; audioTracks: { contentUrl: string }[] }>();
    const url = session.audioTracks[0]!.contentUrl;
    expect(url).toBe(`/api/session/${session.id}/track/1`);
    expect((await get(url, await login(fixture.peer))).statusCode).toBe(404);
    const chunk = await get(url, readerToken, { range: 'bytes=0-31' });
    expect(chunk.statusCode).toBe(206);
    expect(chunk.headers['content-type']).toContain('audio/mpeg');
    expect(chunk.rawPayload.subarray(0, 3).toString()).toBe('ID3');
    expect((await get(url, readerToken, { range: 'bytes=0-31' })).rawPayload).toEqual(chunk.rawPayload);
    expect(await readFile(file.absolutePath)).toEqual(original);
    expect((await post(`/api/session/${session.id}/close`, readerToken)).statusCode).toBe(200);
    expect((await get(url, readerToken)).statusCode).toBe(404);
  });

  it('probes missing durations before resuming and reports natural order without exposing parent paths', async () => {
    const file = fixture.tracks[0]!;
    await ctx.db.update(bookFiles).set({ durationSeconds: null }).where(eq(bookFiles.id, file.id));
    try {
      const report = await get(item + '/audio-check?sort=natural&limit=1', readerToken);
      expect(report.statusCode).toBe(200);
      expect(report.body).not.toContain(fixture.folderPath);
      expect(report.json()).toMatchObject({ total: 2, missingDurationCount: 0, tracks: [{ filename: '1.m4b', episode: 1, index: 1 }] });
      const detail = await get(item + '?include=progress', readerToken);
      expect(detail.statusCode).toBe(200);
      const start = detail.json<{ media: { tracks: { startOffset: number }[] } }>().media.tracks[1]!.startOffset;
      expect(start).toBeCloseTo(12, 0);
    } finally {
      await ctx.db.update(bookFiles).set({ durationSeconds: 12 }).where(eq(bookFiles.id, file.id));
    }
  });
});
