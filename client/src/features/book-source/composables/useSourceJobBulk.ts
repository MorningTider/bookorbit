import { computed, ref, watch, type Ref } from 'vue'
import { Permission, type BookSourceBulkAction, type BookSourceBulkResult, type BookSourceJob } from '@bookorbit/types'
import { api } from '@/lib/api'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { sourceResponseError, sourceErrorMessage } from './source-errors'

export function useSourceJobBulk(jobs: Ref<BookSourceJob[]>, pendingId: Ref<string | null>, refresh: () => Promise<void>) {
  const { hasPermission } = usePermissions()
  const ids = ref<number[]>([])
  const scope = ref<BookSourceBulkAction>('delete-records')
  const confirming = ref(false)
  const confirmedIds = ref<number[]>([])
  const results = ref<BookSourceBulkResult['results']>([])
  const error = ref('')
  const canDeleteBooks = computed(() => hasPermission(Permission.LibraryDeleteBooks))
  const allSelected = computed(() => jobs.value.length > 0 && jobs.value.every((job) => ids.value.includes(job.id)))
  const disabled = computed(() => pendingId.value !== null || !ids.value.length)
  watch(
    () => jobs.value.map((job) => job.id).join(','),
    () => {
      ids.value = ids.value.filter((id) => jobs.value.some((job) => job.id === id))
    },
  )
  function toggle(id: number) {
    ids.value = ids.value.includes(id) ? ids.value.filter((value) => value !== id) : [...ids.value, id]
  }
  function toggleAll() {
    ids.value = allSelected.value ? [] : jobs.value.map((job) => job.id)
  }
  function requestDelete() {
    if (!disabled.value) {
      scope.value = 'delete-records'
      confirmedIds.value = [...ids.value]
      confirming.value = true
    }
  }
  function requestSingleDelete(id: number) {
    if (pendingId.value || !jobs.value.some((job) => job.id === id)) return
    scope.value = 'delete-records'
    confirmedIds.value = [id]
    confirming.value = true
  }
  function cancelDelete() {
    if (!pendingId.value) confirming.value = false
  }
  async function run(action: BookSourceBulkAction, selected: number[], confirmed = false) {
    if (pendingId.value || !selected.length) return
    pendingId.value = 'bulk'
    error.value = ''
    try {
      const response = await api(
        action === 'delete-books' || action === 'delete-both' ? '/api/v1/book-sources/jobs/bulk-books' : '/api/v1/book-sources/jobs/bulk',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: selected, action, ...(confirmed ? { confirmed: true } : {}) }),
        },
      )
      const value = await response.json()
      if (!response.ok) throw sourceResponseError(value.message, response.status)
      results.value = (value as BookSourceBulkResult).results
      ids.value = results.value.filter((item) => item.outcome !== 'completed').map((item) => item.id)
      confirming.value = false
      await refresh()
    } catch (cause) {
      error.value = sourceErrorMessage(cause, 'chapterSources.actionFailed')
    } finally {
      pendingId.value = null
    }
  }
  function retrySelected() {
    return run('retry', [...ids.value])
  }
  function confirmDelete() {
    return run(scope.value, [...confirmedIds.value], true)
  }
  return {
    ids,
    scope,
    confirming,
    confirmedIds,
    results,
    error,
    canDeleteBooks,
    allSelected,
    disabled,
    toggle,
    toggleAll,
    requestDelete,
    requestSingleDelete,
    cancelDelete,
    retrySelected,
    confirmDelete,
  }
}
