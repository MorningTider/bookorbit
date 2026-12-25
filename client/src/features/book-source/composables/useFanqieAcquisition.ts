import { aggregateSourceResults, sourceFilters, sourceIdentity, sourceImportCandidates, sourceMatchesFilter } from './source-discovery'
import { sourceResponseError, sourceErrorMessage } from './source-errors'
import { githubSourceError } from './github-source-errors'
import { i18n } from '@/i18n'
import { selectSourceDestination, selectSourceFolder } from './source-destination'
import { computed, onUnmounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { fanqieSourceId, fetchFanqiePreview } from './useFanqiePreview'
import { fanqieTitleMatch, MetadataProviderKey, Permission } from '@bookorbit/types'
import type {
  ImportDuplicateMatch,
  ImportResolution,
  ImportReviewResponse,
  PublicChapterSource,
  BookSourceRetryRequest,
  BookSourceJob,
  BookSourceJobPage,
  BookSourceJobStatus,
  BookSourceStatus,
  FanqieAcquisitionRequest,
  MetadataCandidate,
  SourceSearchPage,
  GithubSourceCandidate,
  GithubSourceSearchPage,
  BookSourceAliasHint,
  BookSourceAliasHints,
} from '@bookorbit/types'
import { useMetadataSearch } from '@/features/book/composables/useMetadataSearch'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { api } from '@/lib/api'
import { useRequestDestinationDefault } from '@/features/book-requests/composables/useRequestDestinationDefault'

const statusLabels: Record<BookSourceJobStatus, string> = {
  queued: 'chapterSources.status.queued',
  downloading: 'chapterSources.status.downloading',
  importing: 'chapterSources.status.importing',
  completed: 'chapterSources.status.completed',
  failed: 'chapterSources.status.failed',
  cancelled: 'chapterSources.status.cancelled',
  awaiting_choice: 'importReview.awaitingChoice',
}
export function sourceJobPercent(job: BookSourceJob): number | undefined {
  if (job.status === 'completed' || job.status === 'awaiting_choice') return 100
  const progress = job.progress
  if (
    progress &&
    Number.isSafeInteger(progress.downloadedBytes) &&
    Number.isSafeInteger(progress.totalBytes) &&
    progress.totalBytes! > 0 &&
    progress.downloadedBytes! >= 0 &&
    progress.downloadedBytes! <= progress.totalBytes!
  )
    return Math.floor((100 * progress.downloadedBytes!) / progress.totalBytes!)
  if (
    !progress ||
    !Number.isSafeInteger(progress.completedChapters) ||
    !Number.isSafeInteger(progress.totalChapters) ||
    !progress.totalChapters ||
    progress.totalChapters < 1 ||
    progress.completedChapters! < 0 ||
    progress.completedChapters! > progress.totalChapters
  )
    return
  return Math.floor((100 * progress.completedChapters!) / progress.totalChapters)
}
export function useFanqieAcquisition() {
  const metadata = useMetadataSearch()
  const filters = ref(sourceFilters())
  const author = ref('')
  let previousTitle = ''
  const moreOffset = ref<number | null>(null)
  const continued = ref(false)
  const extending = ref(false)
  let continuation: AbortController | undefined
  const autoFollow = ref<Record<string, boolean>>({})
  function resetFilters() {
    filters.value = sourceFilters()
  }
  const aliasHints = ref<BookSourceAliasHint[]>([])
  const aliasLoading = ref(false)
  const destinations = useRequestDestinationDefault()
  const { libraries, fetchLibraries } = useLibraries()
  const { hasPermission } = usePermissions()
  const { user } = useAuth()
  const title = ref('')
  const searchedTitle = ref('')
  let directRequest: AbortController | undefined
  const githubResults = ref<GithubSourceCandidate[]>([])
  const githubCursor = ref<string | null>(null)
  const githubLoading = ref(false)
  const searched = ref(false)
  const githubPaged = ref(false)
  let githubQuery = ''
  let searchSequence = 0
  const customSources = ref<PublicChapterSource[]>([])
  const customSource = ref('')
  const customBookId = ref('')
  const canManageSources = computed(() => hasPermission(Permission.ManageBookRequests))
  const libraryId = ref<number | null>(null)
  const folderId = ref<number | null>(null)
  const destinationFolders = computed(() => editableLibraries.value.find((library) => library.id === libraryId.value)?.folders ?? [])
  const hasDestination = computed(() => destinationFolders.value.some((folder) => folder.id === folderId.value))
  function settleFolder() {
    const preferred = destinations.defaultFor('ebook')
    folderId.value = selectSourceFolder(destinationFolders.value, preferred.libraryId === libraryId.value ? preferred.folderId : null)
  }
  watch(libraryId, settleFolder)
  const status = ref<BookSourceStatus | null>(null)
  const pendingId = ref<string | null>(null)
  const error = ref<string | null>(null)
  const jobs = ref<BookSourceJob[]>([])
  const nextCursor = ref<number | null>(null)
  const cursor = ref<number | null>(null)
  const taskError = ref<string | null>(null)
  const removingJob = ref<BookSourceJob | null>(null)
  const importedMatches = ref<Record<string, ImportDuplicateMatch[]>>({})
  const reviewingDuplicate = ref<ImportReviewResponse | null>(null)
  const duplicateCandidate = ref<MetadataCandidate | null>(null)
  const checkingImports = ref(false)
  const importCheckError = ref<string | null>(null)
  let checkTimer: ReturnType<typeof setTimeout> | undefined
  let checkSequence = 0
  const reviewingImport = ref<BookSourceJob | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let refreshPromise: Promise<void> | null = null
  let refreshRequested = false
  const canAcquire = computed(() => hasPermission(Permission.LibraryUpload) && hasPermission(Permission.BookRequestSelfFulfill))
  const editableLibraries = computed(() =>
    libraries.value.filter(
      (library) =>
        !library.readOnly &&
        (!library.allowedFormats.length ||
          library.allowedFormats.some(
            (format) =>
              format.toLowerCase() === 'epub' ||
              (status.value?.github?.enabled && ['pdf', 'mobi', 'azw3', 'txt', 'fb2'].includes(format.toLowerCase())),
          )) &&
        (user.value?.isSuperuser || library.accessLevel === 'editor' || library.accessLevel === 'owner'),
    ),
  )
  const enabledSources = computed(() =>
    [MetadataProviderKey.FANQIE, MetadataProviderKey.QIDIAN].filter(
      (key) => metadata.providers.value.some((provider) => provider.key === key) && status.value?.[key]?.enabled !== false && status.value !== null,
    ),
  )
  const fanqieEnabled = computed(() => enabledSources.value.length > 0 || status.value?.github?.enabled === true)
  const configured = computed(
    () => enabledSources.value.some((key) => status.value?.[key]?.configured === true) || status.value?.github?.configured === true,
  )
  const canAutoFollow = computed(() => canAcquire.value && hasPermission(Permission.LibraryEditMetadata))
  const candidates = computed(() =>
    aggregateSourceResults(
      metadata.results.value.filter((candidate) => enabledSources.value.includes(candidate.provider as 'fanqie' | 'qidian')),
      searchedTitle.value,
      author.value,
    ),
  )
  const results = computed(() => candidates.value.filter((item) => sourceMatchesFilter(item, filters.value, existingMatch(item))))
  const filteredFiles = computed(() => githubResults.value.filter((item) => sourceMatchesFilter(item, filters.value, existingMatch(item))))
  const featuredId = computed(() => (metadata.isStreaming.value ? undefined : results.value.find((book) => book.provider === 'fanqie')?.providerId))
  function existingMatch(candidate: MetadataCandidate | GithubSourceCandidate) {
    const matches = importedMatches.value[sourceIdentity(candidate)] ?? []
    return matches.find((match) => match.exact) ?? matches[0]
  }
  async function checkImported() {
    const sequence = ++checkSequence
    const destination = libraryId.value
    const rows = sourceImportCandidates(candidates.value, githubResults.value)
    if (!destination || !rows.length || stopped) {
      importedMatches.value = {}
      checkingImports.value = false
      return
    }
    checkingImports.value = true
    try {
      const collected: Record<string, ImportDuplicateMatch[]> = {}
      for (let index = 0; index < rows.length; index += 40) {
        if (sequence !== checkSequence || stopped) return
        const response = await readResponse<{ key: string; matches: ImportDuplicateMatch[] }[]>(
          await api('/api/v1/imports/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ libraryId: destination, candidates: rows.slice(index, index + 40) }),
          }),
        )
        for (const row of response) collected[row.key] = row.matches
      }
      if (sequence === checkSequence && !stopped) {
        importedMatches.value = collected
        importCheckError.value = null
      }
    } catch {
      if (sequence === checkSequence && !stopped) importCheckError.value = i18n.global.t('importReview.checkFailed')
    } finally {
      if (sequence === checkSequence) checkingImports.value = false
    }
  }
  watch([candidates, githubResults, libraryId], () => {
    clearTimeout(checkTimer)
    checkSequence++
    importedMatches.value = {}
    checkingImports.value = candidates.value.length > 0 || githubResults.value.some((file) => !!file.originId)
    importCheckError.value = null
    checkTimer = setTimeout(checkImported, 300)
  })
  function canDownload(candidate: MetadataCandidate) {
    return (
      destinationAllows('epub') &&
      enabledSources.value.includes(candidate.provider as 'fanqie' | 'qidian') &&
      status.value?.[candidate.provider as 'fanqie' | 'qidian']?.configured === true
    )
  }

  function destinationAllows(format: string) {
    const library = editableLibraries.value.find((item) => item.id === libraryId.value)
    return (
      hasDestination.value &&
      !!library &&
      !library.readOnly &&
      (!library.allowedFormats.length || library.allowedFormats.some((item) => item.toLowerCase() === format))
    )
  }
  function canDownloadGithub(book: GithubSourceCandidate) {
    return canAcquire.value && status.value?.github?.enabled === true && destinationAllows(book.format)
  }
  async function acquireGithub(book: GithubSourceCandidate) {
    if (!canDownloadGithub(book) || pendingId.value || !libraryId.value) return
    pendingId.value = `github:${book.id}`
    error.value = null
    try {
      await readResponse(
        await api(`/api/v1/libraries/${libraryId.value}/sources/github`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entryId: book.id, blobSha: book.blobSha, folderId: folderId.value }),
        }),
      )
      cursor.value = null
      toast.success(i18n.global.t('chapterSources.queuedNotice'))
      await refreshJobs()
    } catch (cause) {
      error.value = githubSourceError(sourceErrorMessage(cause, 'chapterSources.submitFailed'))
    } finally {
      pendingId.value = null
    }
  }
  async function searchGithub(query: string, more = false) {
    const sequence = searchSequence
    githubLoading.value = true
    try {
      const parameters = new URLSearchParams({ query })
      if (more && githubCursor.value) parameters.set('cursor', githubCursor.value)
      const page = await readResponse<GithubSourceSearchPage>(await api(`/api/v1/book-sources/github/search?${parameters}`))
      if (stopped || sequence !== searchSequence) return
      githubResults.value = page.items
      githubPaged.value = more
      githubCursor.value = page.nextCursor
    } catch (cause) {
      if (!stopped && sequence === searchSequence) error.value = githubSourceError(sourceErrorMessage(cause, 'chapterSources.searchFailed'))
    } finally {
      if (sequence === searchSequence) githubLoading.value = false
    }
  }
  function moreGithub() {
    return searchGithub(githubQuery, true)
  }
  function firstGithub() {
    return searchGithub(githubQuery)
  }

  async function readResponse<T>(response: Response): Promise<T> {
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const message = data && typeof data === 'object' && 'message' in data ? data.message : null
      throw sourceResponseError(message, response.status)
    }
    return data as T
  }

  function refreshJobs(): Promise<void> {
    if (stopped || !canAcquire.value) return Promise.resolve()
    clearTimeout(timer)
    refreshRequested = true
    if (refreshPromise) return refreshPromise
    refreshPromise = readJobs().finally(() => {
      refreshPromise = null
      if (!stopped) timer = setTimeout(refreshJobs, 3000)
    })
    return refreshPromise
  }

  async function readJobs() {
    while (refreshRequested && !stopped && canAcquire.value) {
      refreshRequested = false
      const requestedCursor = cursor.value
      try {
        const page = await readResponse<BookSourceJobPage>(
          await api(`/api/v1/book-sources/jobs${requestedCursor ? `?cursor=${requestedCursor}` : ''}`),
        )
        if (stopped || requestedCursor !== cursor.value) continue
        jobs.value = page.items
        nextCursor.value = page.nextCursor
        taskError.value = null
      } catch (cause) {
        if (!stopped && requestedCursor === cursor.value) taskError.value = sourceErrorMessage(cause, 'chapterSources.tasksFailed')
      }
    }
  }

  async function loadChapterSources() {
    if (!canAcquire.value) return
    try {
      const list = await readResponse<PublicChapterSource[]>(await api('/api/v1/book-sources/chapter-sources'))
      customSources.value = Array.isArray(list) ? list : []
      if (!customSources.value.some((item) => item.key === customSource.value)) customSource.value = customSources.value[0]?.key ?? ''
    } catch (cause) {
      taskError.value = sourceErrorMessage(cause, 'chapterSources.requestFailed')
    }
  }

  async function acquireCustom() {
    if (
      !canAcquire.value ||
      !hasDestination.value ||
      !libraryId.value ||
      pendingId.value ||
      !customSource.value ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,15}$/.test(customBookId.value)
    )
      return
    pendingId.value = customBookId.value
    error.value = null
    try {
      await readResponse<BookSourceJob>(
        await api(`/api/v1/libraries/${libraryId.value}/sources/chapters`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: customSource.value, bookId: customBookId.value, folderId: folderId.value }),
        }),
      )
      cursor.value = null
      toast.success(i18n.global.t('chapterSources.queuedNotice'))
      await refreshJobs()
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'chapterSources.submitFailed')
    } finally {
      pendingId.value = null
    }
  }

  function canRetry(job: BookSourceJob) {
    if (job.source === 'github') return status.value?.github?.enabled === true
    if (!job.source || job.source === 'fanqie') return enabledSources.value.includes('fanqie') && status.value?.fanqie.configured === true
    if (job.source === 'qidian') return enabledSources.value.includes('qidian') && status.value?.qidian?.configured === true
    return customSources.value.some((item) => item.key === job.source)
  }

  async function load() {
    await Promise.all([metadata.loadProviders(), fetchLibraries(), destinations.load()])
    if (!canAcquire.value || stopped) return
    try {
      status.value = await readResponse<BookSourceStatus>(await api('/api/v1/book-sources/status'))
      const preferredId = destinations.defaultFor('ebook').libraryId
      if (!editableLibraries.value.some((library) => library.id === libraryId.value)) {
        libraryId.value = selectSourceDestination(editableLibraries.value, preferredId)
      }
      settleFolder()
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'chapterSources.statusFailed')
    }
    await loadChapterSources()
    await refreshJobs()
  }

  async function moreFanqie() {
    if (!moreOffset.value || extending.value || !enabledSources.value.includes('fanqie')) return
    const offset = moreOffset.value
    const sequence = searchSequence
    const request = new AbortController()
    continuation = request
    extending.value = true
    error.value = null
    try {
      const params = new URLSearchParams({ query: searchedTitle.value, offset: String(offset) })
      const page = await readResponse<SourceSearchPage>(await api('/api/v1/book-sources/fanqie/more?' + params, { signal: request.signal }))
      if (stopped || sequence !== searchSequence) return
      const before = new Set(metadata.results.value.filter((book) => book.provider === 'fanqie').map(sourceIdentity))
      const rows = page.items.filter((book) => book.provider === 'fanqie').slice(0, 10)
      metadata.results.value.push(...rows)
      moreOffset.value =
        offset < 40 && page.nextOffset === offset + 10 && rows.some((row) => !before.has(sourceIdentity(row))) ? page.nextOffset : null
      continued.value = true
    } catch (cause) {
      if (sequence === searchSequence && !stopped) error.value = sourceErrorMessage(cause, 'chapterSources.searchFailed')
    } finally {
      if (sequence === searchSequence) extending.value = false
    }
  }
  function search() {
    return runSearch('')
  }
  function searchAuthor(name: string) {
    if (!name.trim()) return
    if (!author.value) previousTitle = searchedTitle.value
    title.value = name.trim().slice(0, 200)
    resetFilters()
    return runSearch(title.value)
  }
  function backToResults() {
    title.value = previousTitle
    resetFilters()
    return search()
  }
  async function runSearch(authorName: string) {
    if (!title.value.trim() || !fanqieEnabled.value) return
    error.value = null
    searched.value = true
    searchSequence++
    author.value = authorName
    moreOffset.value = null
    continued.value = false
    continuation?.abort()
    extending.value = false
    autoFollow.value = {}
    const sequence = searchSequence
    aliasHints.value = []
    directRequest?.abort()
    aliasLoading.value = false
    githubLoading.value = false
    githubQuery = title.value.trim()
    searchedTitle.value = githubQuery
    githubResults.value = []
    githubCursor.value = null
    try {
      const direct = !authorName && enabledSources.value.includes(MetadataProviderKey.FANQIE) && fanqieSourceId(githubQuery)
      if (direct) {
        metadata.resetResults()
        aliasLoading.value = true
        directRequest = new AbortController()
        const book = await fetchFanqiePreview(direct, directRequest.signal)
        if (!stopped && sequence === searchSequence) metadata.results.value = [book]
        return
      }
      await Promise.all([
        ...(enabledSources.value.length
          ? [
              metadata.search({
                ...(authorName ? { author: authorName } : { title: githubQuery }),
                providers: enabledSources.value,
                mediaKind: 'ebook',
                resultsPerProvider: 20,
                sourceBrowse: true,
              }),
            ]
          : []),
        ...(!authorName && status.value?.github?.enabled ? [searchGithub(githubQuery)] : []),
      ])
      if (stopped || sequence !== searchSequence) return
      if (enabledSources.value.includes('fanqie') && metadata.results.value.filter((row) => row.provider === 'fanqie').length >= 10)
        moreOffset.value = 10
      if (
        !authorName &&
        !candidates.value.some((book) => book.provider === MetadataProviderKey.FANQIE && fanqieTitleMatch(book, githubQuery).score > 0) &&
        libraryId.value &&
        enabledSources.value.includes(MetadataProviderKey.FANQIE)
      ) {
        const destination = libraryId.value
        aliasLoading.value = true
        const query = new URLSearchParams({ title: githubQuery, libraryId: String(destination) })
        const hints = await readResponse<BookSourceAliasHints>(await api(`/api/v1/book-sources/title-hints?${query}`))
        if (!stopped && sequence === searchSequence && libraryId.value === destination) aliasHints.value = hints.hints
      }
    } catch {
      if (!stopped && sequence === searchSequence && (!results.value.length || !aliasLoading.value))
        error.value = i18n.global.t('chapterSources.searchFailed')
    } finally {
      if (sequence === searchSequence) aliasLoading.value = false
    }
  }
  function searchAlias(currentTitle: string) {
    title.value = currentTitle
    return search()
  }

  async function acquire(candidate: MetadataCandidate) {
    const matches = importedMatches.value[`${candidate.provider}:${candidate.providerId}`] ?? []
    if (matches.length && libraryId.value) {
      duplicateCandidate.value = candidate
      reviewingDuplicate.value = {
        id: '',
        libraryId: libraryId.value,
        filename: `${candidate.title}.epub`,
        format: 'epub',
        sizeBytes: 0,
        matches,
        expiresAt: '',
      }
      error.value = null
      return
    }
    await acquireNow(candidate)
  }
  async function acquireNow(candidate: MetadataCandidate, resolution?: ImportResolution) {
    if (!canAcquire.value || !canDownload(candidate) || !libraryId.value || pendingId.value) return
    pendingId.value = candidate.providerId
    error.value = null
    try {
      const body: FanqieAcquisitionRequest = {
        bookId: candidate.providerId,
        folderId: folderId.value!,
        ...(canAutoFollow.value &&
        candidate.provider === 'fanqie' &&
        candidate.fanqie?.status !== 'completed' &&
        autoFollow.value[candidate.providerId]
          ? { autoFollow: true }
          : {}),
        ...(resolution ? { importResolution: resolution } : {}),
      }
      await readResponse<BookSourceJob>(
        await api(`/api/v1/libraries/${libraryId.value}/sources/${candidate.provider}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
      cursor.value = null
      toast.success(i18n.global.t('chapterSources.queuedNotice'))
      await refreshJobs()
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'chapterSources.submitFailed')
    } finally {
      pendingId.value = null
    }
  }

  function cancelDuplicateReview() {
    if (!pendingId.value) {
      reviewingDuplicate.value = null
      duplicateCandidate.value = null
    }
  }
  async function confirmDuplicateImport(resolution: ImportResolution) {
    if (!reviewingDuplicate.value || pendingId.value) return
    if (duplicateCandidate.value) {
      const candidate = duplicateCandidate.value
      await acquireNow(candidate, resolution)
      if (!error.value) cancelDuplicateReview()
      return
    }
    const id = reviewingDuplicate.value.id
    pendingId.value = id
    try {
      await readResponse(
        await api(`/api/v1/imports/reviews/${id}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(resolution),
        }),
      )
      reviewingDuplicate.value = null
      await refreshJobs()
      await checkImported()
      error.value = null
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'importReview.failed')
    } finally {
      pendingId.value = null
    }
  }
  async function reviewJobDuplicate(job: BookSourceJob) {
    if (!job.reviewId || pendingId.value) return
    pendingId.value = String(job.id)
    error.value = null
    try {
      reviewingDuplicate.value = await readResponse<ImportReviewResponse>(await api(`/api/v1/imports/reviews/${job.reviewId}`))
      duplicateCandidate.value = null
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'importReview.loadFailed')
    } finally {
      pendingId.value = null
    }
  }
  async function act(job: BookSourceJob, action: 'cancel' | 'retry', confirmedImportNotCompleted = false) {
    if (!canAcquire.value || pendingId.value) return
    pendingId.value = String(job.id)
    error.value = null
    try {
      await readResponse<BookSourceJob>(
        await api(`/api/v1/book-sources/jobs/${job.id}/${action}`, {
          method: 'POST',
          ...(confirmedImportNotCompleted
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ confirmedImportNotCompleted: true } satisfies BookSourceRetryRequest),
              }
            : {}),
        }),
      )
      await refreshJobs()
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'chapterSources.actionFailed')
    } finally {
      pendingId.value = null
    }
  }
  async function cancel(job: BookSourceJob) {
    await act(job, 'cancel')
  }
  async function retry(job: BookSourceJob) {
    await act(job, 'retry')
  }
  function reviewImport(job: BookSourceJob) {
    if (canAcquire.value && job.status === 'failed' && !job.retryable) reviewingImport.value = job
  }
  function cancelImportReview() {
    if (!pendingId.value) reviewingImport.value = null
  }
  async function confirmImportRetry() {
    const job = reviewingImport.value
    if (!job || pendingId.value) return
    await act(job, 'retry', true)
    reviewingImport.value = null
  }
  function canRemove(job: BookSourceJob) {
    return ['completed', 'failed', 'cancelled'].includes(job.status)
  }
  function requestRemoval(job: BookSourceJob) {
    if (canAcquire.value && canRemove(job) && !pendingId.value) removingJob.value = job
  }
  function cancelRemoval() {
    if (!pendingId.value) removingJob.value = null
  }
  async function confirmRemoval() {
    const job = removingJob.value
    if (!job || !canAcquire.value || pendingId.value || !canRemove(job)) return
    pendingId.value = String(job.id)
    error.value = null
    try {
      await readResponse<BookSourceJob>(await api(`/api/v1/book-sources/jobs/${job.id}`, { method: 'DELETE' }))
      removingJob.value = null
      await refreshJobs()
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'chapterSources.actionFailed')
    } finally {
      pendingId.value = null
    }
  }
  async function nextPage() {
    if (nextCursor.value) {
      cursor.value = nextCursor.value
      await refreshJobs()
    }
  }
  async function firstPage() {
    cursor.value = null
    await refreshJobs()
  }
  function statusLabel(job: BookSourceJob) {
    if (job.status === 'downloading' && job.progress?.phase === 'preparing') return i18n.global.t('chapterSources.preparing')
    if (job.status === 'downloading' && job.progress?.phase === 'validating') return i18n.global.t('chapterSources.validating')
    return i18n.global.t(statusLabels[job.status])
  }
  onUnmounted(() => {
    stopped = true
    continuation?.abort()
    directRequest?.abort()
    clearTimeout(timer)
    clearTimeout(checkTimer)
    checkSequence++
  })
  return {
    filters,
    resetFilters,
    author,
    searchAuthor,
    backToResults,
    canAutoFollow,
    autoFollow,
    moreOffset,
    continued,
    moreFanqie,
    hasCandidates: computed(() => candidates.value.length + githubResults.value.length > 0),
    aliasHints,
    searchedTitle,
    featuredId,
    searchAlias,
    title,
    checkingImports,
    importCheckError,
    existingMatch,
    checkImported,
    reviewingDuplicate,
    cancelDuplicateReview,
    confirmDuplicateImport,
    reviewJobDuplicate,
    canRemove,
    removingJob,
    requestRemoval,
    cancelRemoval,
    confirmRemoval,
    enabledSources,
    canDownload,
    customSources,
    customSource,
    customBookId,
    canManageSources,
    loadChapterSources,
    acquireCustom,
    canRetry,
    reviewingImport,
    reviewImport,
    cancelImportReview,
    confirmImportRetry,
    libraryId,
    folderId,
    destinationFolders,
    hasDestination,
    editableLibraries,
    canAcquire,
    configured,
    fanqieEnabled,
    pendingId,
    error,
    jobs,
    nextCursor,
    cursor,
    taskError,
    refreshJobs,
    nextPage,
    firstPage,
    statusLabel,
    progressPercent: sourceJobPercent,
    results,
    githubResults: filteredFiles,
    githubCursor,
    githubEnabled: computed(() => status.value?.github?.enabled === true),
    acquireGithub,
    canDownloadGithub,
    moreGithub,
    firstGithub,
    githubPaged,
    isSearching: computed(() => extending.value || metadata.isStreaming.value || githubLoading.value || aliasLoading.value),
    hasSearched: computed(() => metadata.hasSearched.value || searched.value),
    providerErrors: metadata.interruptedProviders,
    load,
    search,
    acquire,
    cancel,
    retry,
  }
}
