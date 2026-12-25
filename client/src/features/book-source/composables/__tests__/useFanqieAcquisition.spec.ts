import { defineComponent, h, watchEffect, nextTick } from 'vue'
import { setI18nLocale } from '@/i18n'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookSourceJob, MetadataCandidate, GithubSourceCandidate } from '@bookorbit/types'

vi.mock('@/features/book-requests/composables/useRequestDestinationDefault', () => ({
  useRequestDestinationDefault: () => ({
    load: vi.fn<() => Promise<void>>(),
    defaultFor: () => ({ libraryId: mocks.preferredLibrary, folderId: mocks.preferredFolder }),
  }),
}))

const mocks = vi.hoisted(() => ({
  api: vi.fn<typeof import('@/lib/api').api>(),
  hasPermission: vi.fn<(permission: string) => boolean>(),
  extraEditor: false,
  multipleFolders: false,
  preferredLibrary: null as number | null,
  preferredFolder: null as number | null,
  search: vi.fn<(...args: unknown[]) => Promise<void>>(),
  cancel: vi.fn<() => void>(),
}))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.hasPermission }) }))
vi.mock('@/features/auth/composables/useAuth', async () => {
  const { ref } = await import('vue')
  return { useAuth: () => ({ user: ref({ id: 7, isSuperuser: false }) }) }
})
vi.mock('@/features/library/composables/useLibraries', async () => {
  const { ref } = await import('vue')
  return {
    useLibraries: () => ({
      libraries: ref([
        {
          id: 3,
          type: 'books',
          name: '电子书',
          allowedFormats: ['epub'],
          accessLevel: 'editor',
          folders: mocks.multipleFolders
            ? [
                { id: 2, path: '/books/audiobook' },
                { id: 7, path: '/books/ebook' },
              ]
            : [{ id: 31, path: '/books/ebook' }],
        },
        { id: 4, type: 'books', name: '只读', allowedFormats: [], accessLevel: 'viewer' },
        ...(mocks.extraEditor
          ? [{ id: 9, type: 'books', name: '另一个可写书库', allowedFormats: [], accessLevel: 'editor', folders: [{ id: 91, path: '/other/ebook' }] }]
          : []),
      ]),
      fetchLibraries: vi.fn<() => Promise<void>>(),
    }),
  }
})
vi.mock('@/features/book/composables/useMetadataSearch', async () => {
  const { ref } = await import('vue')
  return {
    useMetadataSearch: () => ({
      providers: ref([{ key: 'fanqie' }, { key: 'qidian' }]),
      results: ref([]),
      isStreaming: ref(false),
      interruptedProviders: ref([]),
      loadProviders: vi.fn<() => Promise<void>>(),
      resetResults: vi.fn<() => void>(),
      search: mocks.search,
      cancel: mocks.cancel,
      hasSearched: ref(false),
    }),
  }
})
import { sourceJobPercent, useFanqieAcquisition } from '../useFanqieAcquisition'
const candidate: MetadataCandidate = { provider: 'fanqie', providerId: '7290175791344651298', title: '测试小说', authors: ['作者'] }
const job: BookSourceJob = {
  id: 11,
  libraryId: 3,
  sourceBookId: candidate.providerId,
  title: '',
  status: 'queued',
  attempts: 0,
  retryable: true,
  cancelRequested: false,
  resultBookId: null,
  error: null,
  createdAt: '2026-10-23T00:00:00Z',
  updatedAt: '2026-10-23T00:00:00Z',
}
function harness() {
  let model!: ReturnType<typeof useFanqieAcquisition>
  const wrapper = mount(
    defineComponent({
      setup() {
        model = useFanqieAcquisition()
        return () => h('div')
      },
    }),
  )
  return { model, wrapper }
}

describe('Fanqie background acquisition', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.multipleFolders = false
    mocks.preferredLibrary = null
    mocks.preferredFolder = null
    mocks.extraEditor = false
    mocks.hasPermission.mockReturnValue(true)
    mocks.api.mockImplementation((url) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            String(url).endsWith('/status')
              ? { fanqie: { configured: true, format: 'epub' }, qidian: { configured: true, format: 'epub', scope: 'public-free-volumes' } }
              : String(url).includes('/jobs') && !String(url).endsWith('/cancel') && !String(url).endsWith('/retry')
                ? { items: [job], nextCursor: null }
                : job,
          ),
        ),
      ),
    )
  })
  it('opts into follow only for the selected Fanqie download', async () => {
    const { model, wrapper } = harness()
    await model.load()
    model.autoFollow.value[candidate.providerId] = true
    await model.acquire(candidate)
    await model.acquire({ ...candidate, fanqie: { status: 'completed' } })
    const calls = mocks.api.mock.calls
      .filter(([url]) => String(url).includes('/sources/fanqie'))
      .map(([, request]) => JSON.parse(String(request?.body)))
    expect(calls).toEqual([
      { bookId: candidate.providerId, folderId: 31, autoFollow: true },
      { bookId: candidate.providerId, folderId: 31 },
    ])
    wrapper.unmount()
  })
  it('searches by author, stops repeated continuation pages and returns to the original query', async () => {
    const { model, wrapper } = harness()
    await model.load()
    model.title.value = '测试小说'
    await model.search()
    await model.searchAuthor('作者')
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ author: '作者', sourceBrowse: true }))
    model.moreOffset.value = 10
    mocks.api.mockResolvedValueOnce(Response.json({ items: [candidate], nextOffset: 20 }))
    await model.moreFanqie()
    expect(model.moreOffset.value).toBe(20)
    mocks.api.mockResolvedValueOnce(Response.json({ items: [candidate], nextOffset: 30 }))
    await model.moreFanqie()
    expect(model.moreOffset.value).toBeNull()
    expect(model.results.value).toHaveLength(1)
    await model.backToResults()
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ title: '测试小说' }))
    wrapper.unmount()
  })
  it('uses an exact Fanqie ID for lookup and keeps the original identity for download', async () => {
    const { model, wrapper } = harness()
    await model.load()
    const book = { provider: 'fanqie', providerId: '7166580408522378292', title: '网页书名', authors: ['作者'] }
    mocks.api.mockResolvedValueOnce(Response.json(book))
    model.title.value = book.providerId
    await model.search()
    expect(mocks.search).not.toHaveBeenCalled()
    expect(model.results.value).toEqual([book])
    expect(model.featuredId.value).toBe(book.providerId)
    await model.acquire(model.results.value[0]!)
    const [, request] = mocks.api.mock.calls.find(([url]) => String(url).includes('/sources/fanqie'))!
    expect(JSON.parse(String(request?.body))).toMatchObject({ bookId: book.providerId })
    wrapper.unmount()
  })
  it('blocks a download until an ambiguous folder is selected', async () => {
    mocks.multipleFolders = true
    const { model, wrapper } = harness()
    await model.load()
    expect(model.folderId.value).toBeNull()
    expect(model.hasDestination.value).toBe(false)
    await model.acquire(candidate)
    expect(mocks.api.mock.calls.some(([url]) => String(url).includes('/sources/fanqie'))).toBe(false)
    model.folderId.value = 7
    await model.acquire(candidate)
    const [, request] = mocks.api.mock.calls.find(([url]) => String(url).includes('/sources/fanqie'))!
    expect(JSON.parse(String(request?.body)).folderId).toBe(7)
    wrapper.unmount()
  })
  it('uses the configured ebook folder instead of the first audiobook root', async () => {
    mocks.multipleFolders = true
    mocks.preferredLibrary = 3
    mocks.preferredFolder = 7
    const { model, wrapper } = harness()
    await model.load()
    expect(model.folderId.value).toBe(7)
    expect(model.hasDestination.value).toBe(true)
    wrapper.unmount()
  })
  it('submits a job with exact DTO fields and restores persistent tasks on load', async () => {
    const { model, wrapper } = harness()
    await model.load()
    expect(model.editableLibraries.value.map((l) => l.id)).toEqual([3])
    expect(model.jobs.value[0]?.status).toBe('queued')
    await model.acquire(candidate)
    const [url, request] = mocks.api.mock.calls.find(([url]) => String(url).includes('/sources/fanqie'))!
    expect(url).toBe('/api/v1/libraries/3/sources/fanqie')
    expect(request?.method).toBe('POST')
    expect(JSON.parse(String(request?.body))).toEqual({ bookId: candidate.providerId, folderId: 31 })
    expect(request?.signal).toBeUndefined()
    expect(model.pendingId.value).toBeNull()
    wrapper.unmount()
    expect(mocks.api.mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false)
  })
  it('searches only enabled download sources and refuses results from a disabled source', async () => {
    mocks.api.mockImplementation((url) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            String(url).endsWith('/status')
              ? { fanqie: { configured: true, enabled: false }, qidian: { configured: true, enabled: true } }
              : { items: [], nextCursor: null },
          ),
        ),
      ),
    )
    const { model, wrapper } = harness()
    await model.load()
    model.title.value = '我在'
    await model.search()
    expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ providers: ['qidian'] }))
    await model.acquire(candidate)
    expect(mocks.api).not.toHaveBeenCalledWith(expect.stringContaining('/sources/fanqie'), expect.anything())
    wrapper.unmount()
  })

  it('searches GitHub by itself, pages without accumulating results, and submits a nullable catalog hash', async () => {
    const file: GithubSourceCandidate = {
      id: 1,
      repositoryId: 1,
      repository: 'owner/books',
      repositoryLabel: '测试仓库',
      branch: '',
      rootPath: '',
      path: '历史.epub',
      commitSha: 'a'.repeat(40),
      blobSha: null,
      sizeBytes: null,
      format: 'epub',
      title: '历史',
      filename: '历史.epub',
    }
    mocks.api.mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).endsWith('/status')
              ? { fanqie: { enabled: false }, qidian: { enabled: false }, github: { enabled: true, configured: true, repositoryCount: 1 } }
              : String(url).includes('/github/search')
                ? {
                    items: [{ ...file, id: String(url).includes('cursor=') ? 2 : 1 }],
                    nextCursor: String(url).includes('cursor=') ? null : 'pending:1',
                  }
                : String(url).endsWith('/chapter-sources')
                  ? []
                  : String(url).includes('/jobs')
                    ? { items: [job], nextCursor: null }
                    : job,
          ),
        ),
    )
    const { model, wrapper } = harness()
    await model.load()
    model.title.value = '历史'
    await model.search()
    expect(mocks.search).not.toHaveBeenCalled()
    expect(model.githubResults.value.map((item) => item.id)).toEqual([1])
    await model.moreGithub()
    expect(model.githubResults.value.map((item) => item.id)).toEqual([2])
    expect(model.githubPaged.value).toBe(true)
    await model.firstGithub()
    expect(model.githubResults.value[0]?.id).toBe(1)
    expect(model.canDownloadGithub({ ...file, format: 'pdf' })).toBe(false)
    await model.acquireGithub(file)
    const request = mocks.api.mock.calls.find(([url]) => String(url).endsWith('/sources/github'))![1]!
    expect(request.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(JSON.parse(String(request.body))).toEqual({ entryId: 1, blobSha: null, folderId: 31 })
    expect(model.pendingId.value).toBeNull()
    wrapper.unmount()
  })
  it('does not redownload an uncertain import before the explicit review confirmation', async () => {
    const { model, wrapper } = harness()
    await model.load()
    mocks.api.mockClear()
    model.reviewImport({ ...job, status: 'failed', retryable: false })
    expect(model.reviewingImport.value?.id).toBe(job.id)
    expect(mocks.api).not.toHaveBeenCalled()
    await model.confirmImportRetry()
    expect(mocks.api).toHaveBeenCalledWith(
      '/api/v1/book-sources/jobs/11/retry',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ confirmedImportNotCompleted: true }) }),
    )
    expect(model.reviewingImport.value).toBeNull()
    wrapper.unmount()
  })

  it('sends an explicit cancel instead of aborting the browser request', async () => {
    const { model, wrapper } = harness()
    await model.load()
    await model.cancel(job)
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/book-sources/jobs/11/cancel', { method: 'POST' })
    await model.retry({ ...job, status: 'failed' })
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/book-sources/jobs/11/retry', { method: 'POST' })
    wrapper.unmount()
  })
  it('does not submit or list private jobs without required permissions', async () => {
    mocks.hasPermission.mockReturnValue(false)
    const { model, wrapper } = harness()
    await model.load()
    await model.acquire(candidate)
    expect(mocks.api).not.toHaveBeenCalled()
    wrapper.unmount()
  })
  it('preserves server submission errors and permits another submission', async () => {
    const { model, wrapper } = harness()
    await model.load()
    mocks.api.mockResolvedValueOnce(new Response(JSON.stringify({ message: '下载队列已满' }), { status: 409 }))
    await model.acquire(candidate)
    expect(model.error.value).toBe('下载队列已满')
    expect(model.pendingId.value).toBeNull()
    wrapper.unmount()
  })
  it('posts each candidate to its own source route without a source selector', async () => {
    const { model, wrapper } = harness()
    await model.load()
    await model.acquire(candidate)
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining('/sources/fanqie'), expect.anything())
    await model.acquire({ ...candidate, provider: 'qidian', providerId: '1010868264' })
    expect(mocks.api).toHaveBeenCalledWith(
      '/api/v1/libraries/3/sources/qidian',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ bookId: '1010868264', folderId: 31 }) }),
    )
    wrapper.unmount()
  })
  it('queues a refresh after cancellation when an older poll is still in flight', async () => {
    const { model, wrapper } = harness()
    await model.load()
    let resolvePoll!: (response: Response) => void
    mocks.api.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolvePoll = resolve
        }),
    )
    const poll = model.refreshJobs()
    const cancel = model.cancel(job)
    await vi.waitFor(() => expect(mocks.api).toHaveBeenCalledWith('/api/v1/book-sources/jobs/11/cancel', { method: 'POST' }))
    await Promise.resolve()
    mocks.api.mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ ...job, status: 'cancelled' }], nextCursor: null })))
    resolvePoll(new Response(JSON.stringify({ items: [job], nextCursor: null })))
    await Promise.all([poll, cancel])
    expect(model.jobs.value[0]?.status).toBe('cancelled')
    wrapper.unmount()
  })

  it('discards the old page response and fetches the requested cursor without a reload', async () => {
    const { model, wrapper } = harness()
    await model.load()
    model.nextCursor.value = 11
    let resolvePoll!: (response: Response) => void
    mocks.api.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolvePoll = resolve
        }),
    )
    const poll = model.refreshJobs()
    const page = model.nextPage()
    mocks.api.mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ ...job, id: 5 }], nextCursor: null })))
    resolvePoll(new Response(JSON.stringify({ items: [job], nextCursor: 11 })))
    await Promise.all([poll, page])
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/book-sources/jobs?cursor=11')
    expect(model.cursor.value).toBe(11)
    expect(model.jobs.value[0]?.id).toBe(5)
    wrapper.unmount()
  })

  it('does not offer retry for removed sources or an unavailable built-in downloader', async () => {
    const { model, wrapper } = harness()
    await model.load()
    expect(model.canRetry({ ...job, source: 'removed' })).toBe(false)
    model.customSources.value = [{ key: 'sample', label: 'Sample' }]
    expect(model.canRetry({ ...job, source: 'sample' })).toBe(true)
    expect(model.canRetry({ ...job, source: 'qidian' })).toBe(true)
    const api = mocks.api.getMockImplementation()!
    mocks.api.mockImplementation((url) =>
      String(url).endsWith('/status')
        ? Promise.resolve(new Response(JSON.stringify({ fanqie: { configured: false }, qidian: { configured: false } })))
        : api(url),
    )
    await model.load()
    expect(model.canRetry({ ...job, source: 'qidian' })).toBe(false)
    expect(model.canRetry(job)).toBe(false)
    wrapper.unmount()
  })
  it('preserves a valid library selection made while initial status loading is in flight', async () => {
    mocks.extraEditor = true
    const original = mocks.api.getMockImplementation()!
    let finishStatus!: (response: Response) => void
    mocks.api.mockImplementation((url) =>
      String(url).endsWith('/status')
        ? new Promise<Response>((resolve) => {
            finishStatus = resolve
          })
        : original(url),
    )
    const { model, wrapper } = harness()
    const loading = model.load()
    await vi.waitFor(() => expect(finishStatus).toBeTypeOf('function'))
    model.libraryId.value = 9
    finishStatus(new Response(JSON.stringify({ fanqie: { configured: true }, qidian: { configured: true } })))
    await loading
    expect(model.libraryId.value).toBe(9)
    wrapper.unmount()
  })
})

describe('download task language changes', () => {
  it('updates rendered task states without reloading or changing the task', async () => {
    await setI18nLocale('en')
    const { model, wrapper } = harness()
    let label = ''
    const stop = watchEffect(() => {
      label = model.statusLabel(job)
    })
    try {
      expect(label).toBe('Queued')
      await setI18nLocale('zh')
      await nextTick()
      expect(label).toBe('排队中')
      expect(job.status).toBe('queued')
    } finally {
      stop()
      wrapper.unmount()
      await setI18nLocale('en')
    }
  })
})

describe('novel source keyword browsing', () => {
  it('requests multiple partial-title results instead of single-book matching', async () => {
    const { model, wrapper } = harness()
    mocks.hasPermission.mockReturnValue(true)
    mocks.api.mockImplementation((url) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            String(url).endsWith('/status')
              ? { fanqie: { configured: true, enabled: true }, qidian: { configured: true, enabled: true } }
              : { items: [], nextCursor: null },
          ),
        ),
      ),
    )
    await model.load()
    model.title.value = ' 我在 '
    await model.search()
    expect(mocks.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: '我在', sourceBrowse: true, resultsPerProvider: 20, providers: ['fanqie', 'qidian'] }),
    )
    wrapper.unmount()
  })
})

describe('task record deletion', () => {
  it('requires confirmation, keeps the result book, and refreshes the list after deletion', async () => {
    mocks.hasPermission.mockReturnValue(true)
    const { model, wrapper } = harness()
    const completed = { ...job, status: 'completed' as const, resultBookId: 31 }
    mocks.api.mockImplementation((_url, options) =>
      Promise.resolve(new Response(JSON.stringify(options?.method === 'DELETE' ? completed : { items: [], nextCursor: null }))),
    )
    model.requestRemoval(completed)
    expect(mocks.api).not.toHaveBeenCalled()
    await model.confirmRemoval()
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/book-sources/jobs/11', { method: 'DELETE' })
    expect(model.removingJob.value).toBeNull()
    expect(completed.resultBookId).toBe(31)
    expect(mocks.api.mock.calls.some(([url]) => String(url).includes('/books/'))).toBe(false)
    wrapper.unmount()
  })
  it('rejects running tasks, supports cancellation of the dialog and retains failed deletion for retry', async () => {
    mocks.hasPermission.mockReturnValue(true)
    const { model, wrapper } = harness()
    for (const status of ['queued', 'downloading', 'importing'] as const) model.requestRemoval({ ...job, status })
    expect(model.removingJob.value).toBeNull()
    const completed = { ...job, status: 'completed' as const }
    model.requestRemoval(completed)
    model.cancelRemoval()
    expect(model.removingJob.value).toBeNull()
    model.requestRemoval(completed)
    mocks.api.mockResolvedValueOnce(new Response('{"message":"Conflict"}', { status: 409 }))
    await model.confirmRemoval()
    expect(model.removingJob.value?.id).toBe(job.id)
    expect(model.error.value).toBeTruthy()
    wrapper.unmount()
  })
})

it('uses real chapter counts and never estimates unknown or invalid progress', () => {
  expect(sourceJobPercent({ ...job, progress: { phase: 'downloading', completedChapters: 25, totalChapters: 100 } })).toBe(25)
  expect(sourceJobPercent({ ...job, progress: { phase: 'preparing' } })).toBeUndefined()
  expect(sourceJobPercent({ ...job, progress: { phase: 'downloading', completedChapters: 101, totalChapters: 100 } })).toBeUndefined()
  expect(sourceJobPercent({ ...job, status: 'completed' })).toBe(100)
})

describe('GitHub byte progress', () => {
  it('reports only real byte progress and keeps unknown totals indeterminate', () => {
    expect(sourceJobPercent({ ...job, status: 'downloading', progress: { phase: 'downloading', downloadedBytes: 25, totalBytes: 100 } })).toBe(25)
    expect(sourceJobPercent({ ...job, status: 'downloading', progress: { phase: 'downloading', downloadedBytes: 25 } })).toBeUndefined()
    expect(
      sourceJobPercent({ ...job, status: 'downloading', progress: { phase: 'downloading', downloadedBytes: 101, totalBytes: 100 } }),
    ).toBeUndefined()
  })
})
