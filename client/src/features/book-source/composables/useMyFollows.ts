import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Permission,
  followReviewDetail,
  type BookFollowSettings,
  type MyFollowAction,
  type MyFollowBatch,
  type MyFollowBatchResult,
  type MyFollowItem,
  type MyFollowFilter,
  type MyFollowsPage,
  type FollowComparisonPreview,
  type FollowRun,
} from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'
import { followLabels as labels } from '../my-follows-labels'
import { sourceErrorMessage, sourceResponseError } from './source-errors'

const base = '/api/v1/book-follows'
export const pageSize = 20
export const filters = Object.entries(labels.filters).map(([value, label]) => ({ value: value as MyFollowFilter, label }))
export const isActive = (item: MyFollowItem) => item.lastJobStatus === 'queued' || item.lastJobStatus === 'running'

async function request<T>(url: string, options: RequestInit) {
  const response = await api(url, options)
  if (!response.ok) throw sourceResponseError((await response.json().catch(() => null))?.message, response.status)
  return response.json() as Promise<T>
}

export function useMyFollows() {
  const { hasPermission } = usePermissions()
  const canEdit = computed(() => [Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata].every(hasPermission))
  const filter = ref<MyFollowFilter>('all')
  const draft = ref('')
  const search = ref('')
  const page = ref(1)
  const result = ref<MyFollowsPage>({ items: [], total: 0, downloadEnabled: false })
  const pages = computed(() => Math.max(1, Math.ceil(result.value.total / pageSize)))
  const interval = ref(6)
  const validInterval = computed(() => Number.isInteger(interval.value) && interval.value >= 1 && interval.value <= 168)
  const checked = ref<number[]>([])
  const selectable = computed(() =>
    canEdit.value ? result.value.items.filter((item) => item.editable && !isActive(item)).map((item) => item.bookId) : [],
  )
  const all = computed({
    get: () => checked.value.length > 0 && checked.value.length === selectable.value.length,
    set: (value: boolean) => {
      checked.value = value ? [...selectable.value] : []
    },
  })
  const loading = ref(false)
  const busy = ref(false)
  const blocked = computed(() => loading.value || busy.value || !checked.value.length)
  const canEnable = computed(
    () =>
      result.value.downloadEnabled &&
      result.value.items.some(
        (item) =>
          checked.value.includes(item.bookId) && !item.readOnly && !item.reviewReason && (item.statusOverride ?? item.sourceStatus) === 'ongoing',
      ),
  )
  const error = ref('')
  const feedback = ref<string[]>([])
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let unmounted = false
  onUnmounted(() => {
    unmounted = true
    controller?.abort()
    clearTimeout(timer)
  })
  async function load() {
    clearTimeout(timer)
    controller?.abort()
    const active = new AbortController()
    controller = active
    loading.value = true
    error.value = ''
    const params = new URLSearchParams({ filter: filter.value, page: String(page.value), q: search.value })
    try {
      const data = await request<MyFollowsPage>(`${base}?${params}`, { signal: active.signal })
      if (active.signal.aborted) return
      result.value = data
      checked.value = checked.value.filter((id) => selectable.value.includes(id))
      if (page.value > pages.value) {
        page.value = pages.value
        void load()
        return
      }
      if (data.items.some(isActive)) timer = setTimeout(load, 4000)
    } catch (cause) {
      if (!active.signal.aborted) error.value = sourceErrorMessage(cause, 'bookFollow.loadError')
    } finally {
      if (!active.signal.aborted) loading.value = false
    }
  }
  onMounted(load)
  function navigate(n: number) {
    checked.value = []
    feedback.value = []
    page.value = n
    result.value = { items: [], total: 0, downloadEnabled: false }
    void load()
  }
  function submit() {
    search.value = draft.value.trim()
    navigate(1)
  }
  function previous() {
    navigate(page.value - 1)
  }
  function next() {
    navigate(page.value + 1)
  }
  watch(filter, submit)
  async function mutate(work: () => Promise<string[]>) {
    if (busy.value || loading.value || !canEdit.value) return
    clearTimeout(timer)
    busy.value = true
    feedback.value = []
    error.value = ''
    try {
      feedback.value = await work()
      checked.value = []
      if (!unmounted) await load()
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'bookFollow.saveError')
    } finally {
      busy.value = false
    }
  }
  async function batch(action: MyFollowAction, bookIds = checked.value) {
    if (!bookIds.length || bookIds.some((id) => !selectable.value.includes(id))) return
    if ((action === 'enable' || action === 'check') && !result.value.downloadEnabled) return
    if (action === 'interval' && !validInterval.value) return
    const body: MyFollowBatch = { action, bookIds, ...(action === 'interval' ? { intervalHours: interval.value } : {}) }
    await mutate(async () => {
      const outcomes = await request<MyFollowBatchResult[]>(`${base}/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const skipped = outcomes.filter((row) => row.outcome !== 'accepted')
      return [
        `${labels.accepted} ${outcomes.length - skipped.length}/${outcomes.length}`,
        ...skipped.map(
          (row) => `${result.value.items.find((item) => item.bookId === row.bookId)?.title ?? row.bookId} · ${labels.outcomes[row.outcome]}`,
        ),
      ]
    })
  }
  const check = () => batch('check')
  const retry = (item: MyFollowItem) => batch('check', [item.bookId])
  const pause = () => batch('pause')
  const enable = () => batch('enable')
  const setIntervalHours = () => batch('interval')
  function correct(item: MyFollowItem) {
    if (!selectable.value.includes(item.bookId)) return
    const body: BookFollowSettings = {
      fileId: item.fileId,
      sourceBookId: item.sourceBookId,
      statusOverride: item.statusOverride ? null : 'ongoing',
      autoEnabled: false,
    }
    return mutate(async () => {
      await request(`/api/v1/books/${item.bookId}/follow`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      return [`${item.title} · ${labels.correctionHint}`]
    })
  }
  return {
    filter,
    draft,
    page,
    result,
    pages,
    interval,
    validInterval,
    canEdit,
    selectable,
    checked,
    all,
    loading,
    busy,
    blocked,
    canEnable,
    error,
    feedback,
    load,
    submit,
    previous,
    next,
    check,
    retry,
    pause,
    enable,
    setIntervalHours,
    correct,
  }
}

export function useFollowReviewMessage() {
  const { t } = useI18n()
  return (message: string | null | undefined) => {
    if (message === '下载期间源目录已变化，请重新检查') return t('bookFollow.catalogChanged')
    const detail = followReviewDetail(message)
    if (!detail) return message
    if (detail.expected) return t('bookFollow.lengthAt', { position: detail.position, expected: detail.expected, actual: detail.actual })
    if (detail.position) return t('bookFollow.conflictAt', { position: detail.position })
    return t(`jobsArea.types.book-follow.reasons.${detail.reason}`)
  }
}

export function useFollowDetails(bookId: number) {
  const opened = ref<'history' | 'compare' | null>(null)
  const page = ref(1)
  const records = ref<FollowRun[]>([])
  const comparison = ref<FollowComparisonPreview | null>(null)
  const loading = ref(false)
  const error = ref('')
  let controller: AbortController | undefined
  onUnmounted(() => controller?.abort())
  async function show(tab: 'history' | 'compare', n = 1) {
    controller?.abort()
    const active = new AbortController()
    controller = active
    opened.value = tab
    loading.value = true
    error.value = ''
    page.value = n
    try {
      if (tab === 'history') {
        const rows = await request<FollowRun[]>(`${base}/${bookId}/history?page=${n}`, { signal: active.signal })
        if (!active.signal.aborted) records.value = rows
      } else {
        const data = await request<FollowComparisonPreview>(`${base}/${bookId}/compare`, { signal: active.signal })
        if (!active.signal.aborted) comparison.value = data
      }
    } catch (cause) {
      if (!active.signal.aborted) error.value = sourceErrorMessage(cause, 'bookFollow.loadError')
    } finally {
      if (!active.signal.aborted) loading.value = false
    }
  }
  function toggle(tab: 'history' | 'compare') {
    if (opened.value === tab) {
      controller?.abort()
      opened.value = null
    } else void show(tab)
  }
  const history = () => toggle('history')
  const compare = () => toggle('compare')
  const previous = () => show('history', page.value - 1)
  const next = () => show('history', page.value + 1)
  return { opened, records, comparison, loading, error, page, history, compare, previous, next }
}
