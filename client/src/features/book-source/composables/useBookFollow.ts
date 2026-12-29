import { computed, onUnmounted, ref, watch, type Ref } from 'vue'
import { followReviewDetail, Permission, type BookFollowResponse, type BookFollowSettings, type SerializationStatus } from '@bookorbit/types'
import { api } from '@/lib/api'
import { describeFollowReview, legacyCatalogChange } from '@/lib/follow-review'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useI18n } from 'vue-i18n'
import { sourceErrorMessage } from './source-errors'

export function useBookFollow(bookId: Ref<number>) {
  const { t } = useI18n()
  const { hasPermission } = usePermissions()
  const canEdit = computed(() => [Permission.LibraryUpload, Permission.BookRequestSelfFulfill, Permission.LibraryEditMetadata].every(hasPermission))
  const response = ref<BookFollowResponse | null>(null)
  const busy = ref(false)
  const error = ref('')
  const fileId = ref('')
  const sourceBookId = ref('')
  const statusOverride = ref('source')
  const autoEnabled = ref(false)
  const revision = ref(0)
  let controller: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  const active = computed(() => ['queued', 'running'].includes(response.value?.job?.status ?? ''))
  const review = computed(() => followReviewDetail(response.value?.follow?.reviewReason))
  const keepMapping = computed(() => review.value?.reason !== 'file-changed' && review.value?.reason !== 'missing-baseline')
  const reviewMessage = computed(() => describeFollowReview(response.value?.job?.error, response.value?.follow?.reviewReason))
  const scheduled = computed(() => {
    const follow = response.value?.follow
    return follow?.autoEnabled || (follow?.activateAfterCheck && !!follow.nextCheckAt)
  })
  const visible = computed(() => {
    const data = response.value
    if (!data || (!data.follow && !data.candidates.length)) return false
    return (
      data.follow?.effectiveStatus !== 'completed' ||
      active.value ||
      data.job?.status === 'failed' ||
      data.follow.activateAfterCheck ||
      !data.follow.checkedAt ||
      !!data.follow.availableChapters ||
      !!data.follow.reviewReason
    )
  })
  const savedTarget = computed(() => {
    const saved = response.value?.follow
    return saved && saved.sourceBookId === sourceBookId.value && String(saved.fileId) === fileId.value ? saved : null
  })
  const settingsChanged = computed(() => {
    const saved = savedTarget.value
    return !saved || (saved.statusOverride ?? 'source') !== statusOverride.value || saved.autoEnabled !== autoEnabled.value
  })
  const canAuto = computed(() => {
    if (review.value?.reason === 'commit-uncertain') return false
    if (statusOverride.value !== 'source') return statusOverride.value === 'ongoing'
    const saved = savedTarget.value
    return (
      saved?.sourceStatus === 'ongoing' ||
      (saved?.sourceStatus === 'completed' && saved.autoEnabled && saved.statusOverride === null && saved.availableChapters > 0)
    )
  })
  const saveDisabled = computed(
    () =>
      busy.value ||
      active.value ||
      !fileId.value ||
      !sourceBookId.value ||
      (canAuto.value && autoEnabled.value && !response.value?.readOnly && !response.value?.downloadEnabled),
  )
  const checkDisabled = computed(() => busy.value || active.value || !fileId.value || !sourceBookId.value || !response.value?.downloadEnabled)
  const downloadDisabled = computed(
    () =>
      checkDisabled.value || Boolean(response.value?.readOnly) || !savedTarget.value?.availableChapters || Boolean(savedTarget.value.reviewReason),
  )
  const autoDisabled = computed(
    () =>
      busy.value || active.value || Boolean(response.value?.readOnly) || (!autoEnabled.value && (!canAuto.value || !response.value?.downloadEnabled)),
  )
  const canResume = computed(() => {
    const saved = savedTarget.value
    return (
      saved !== null &&
      (saved.reviewReason === 'chapter-changed' ||
        saved.reviewReason === legacyCatalogChange ||
        (review.value?.reason === 'chapter-length' && !review.value.position)) &&
      !saved.autoEnabled &&
      !autoEnabled.value &&
      canEdit.value &&
      !autoDisabled.value &&
      !checkDisabled.value &&
      (saved.statusOverride ?? 'source') === statusOverride.value
    )
  })

  async function load(preserveError = false) {
    if (timer) clearTimeout(timer)
    timer = null
    controller?.abort()
    const own = new AbortController()
    controller = own
    const id = bookId.value
    try {
      const result = await api(`/api/v1/books/${id}/follow`, { signal: own.signal })
      if (!result.ok) throw new Error(t('bookFollow.loadError'))
      const data = (await result.json()) as BookFollowResponse
      if (own.signal.aborted || id !== bookId.value || disposed) return
      if (!preserveError) error.value = ''
      const previous = response.value
      if (
        previous &&
        data.job &&
        !['queued', 'running'].includes(data.job.status) &&
        (data.job.id !== previous.job?.id || data.job.status !== previous.job?.status)
      )
        revision.value++
      const resetForm = !previous || !settingsChanged.value || (preserveError && !error.value)
      response.value = data
      if (!busy.value && resetForm) {
        fileId.value = String(data.follow?.fileId ?? data.files[0]?.id ?? '')
        sourceBookId.value = data.follow?.sourceBookId ?? data.candidates[0]?.sourceBookId ?? ''
        statusOverride.value = data.follow?.statusOverride ?? 'source'
        autoEnabled.value = data.follow?.autoEnabled ?? false
      }
      if (active.value && !disposed) timer = setTimeout(load, 3000)
      else if (scheduled.value && !disposed) timer = setTimeout(load, 60000)
    } catch (cause) {
      if (!own.signal.aborted && !disposed) {
        error.value = sourceErrorMessage(cause, 'bookFollow.loadError')
        if (active.value || scheduled.value || preserveError) timer = setTimeout(load, 5000)
      }
    }
  }

  async function mutate(operation: 'save' | 'check' | 'update' | 'recheck') {
    if (busy.value || active.value || !canEdit.value) return
    if (operation !== 'save' && !response.value?.downloadEnabled) return
    if (operation === 'update' && downloadDisabled.value) return
    busy.value = true
    error.value = ''
    const id = bookId.value
    try {
      const resetBaseline = operation === 'recheck' && !keepMapping.value
      if (operation === 'save' || settingsChanged.value || resetBaseline) {
        const settings: BookFollowSettings = {
          fileId: Number(fileId.value),
          sourceBookId: sourceBookId.value,
          statusOverride: statusOverride.value === 'source' ? null : (statusOverride.value as SerializationStatus),
          autoEnabled: !response.value?.readOnly && canAuto.value && autoEnabled.value,
          ...(resetBaseline ? { resetBaseline: true } : {}),
        }
        const settingsResponse = await api(`/api/v1/books/${id}/follow`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(settings),
        })
        if (!settingsResponse.ok) throw new Error(t('bookFollow.saveError'))
        if (id === bookId.value && !disposed) revision.value++
      }
      if (operation !== 'save') {
        const result = await api(`/api/v1/books/${id}/follow/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operation: operation === 'recheck' ? 'check' : operation }),
        })
        if (!result.ok) throw new Error(t('bookFollow.jobError'))
      }
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'bookFollow.jobError')
    } finally {
      busy.value = false
      if (id === bookId.value && !disposed) await load(true)
    }
  }
  function save() {
    return mutate('save')
  }
  function resume() {
    if (!canResume.value) return
    autoEnabled.value = true
    return save()
  }
  function check() {
    return mutate('check')
  }
  function update() {
    return mutate('update')
  }
  function recheck() {
    return mutate('recheck')
  }
  watch(
    bookId,
    () => {
      if (timer) clearTimeout(timer)
      response.value = null
      error.value = ''
      void load()
    },
    { immediate: true },
  )
  onUnmounted(() => {
    disposed = true
    controller?.abort()
    if (timer) clearTimeout(timer)
  })
  return {
    response,
    reviewMessage,
    keepMapping,
    canResume,
    resume,
    revision,
    busy,
    error,
    fileId,
    sourceBookId,
    statusOverride,
    autoEnabled,
    canEdit,
    canAuto,
    active,
    visible,
    saveDisabled,
    downloadDisabled,
    checkDisabled,
    autoDisabled,
    save,
    check,
    update,
    recheck,
  }
}
