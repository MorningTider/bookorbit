import { computed, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { Permission, type LibraryCareFinding, type LibraryCarePage, type LibraryCareScope } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { useLibraryPermissions } from '@/features/library/composables/useLibraryPermissions'
import { usePermissions } from '@/features/auth/composables/usePermissions'

export function useLibraryCare() {
  const { libraries, fetchLibraries } = useLibraries()
  const { hasPermission, isDemoRestrictedAccount } = usePermissions()
  const { hasLibraryPermission } = useLibraryPermissions()
  const allowed = computed(() => hasPermission(Permission.ManageLibraries))
  const libraryId = ref<number | null>(null)
  const scope = ref<LibraryCareScope>('books')
  const selected = computed(() => libraries.value.find((library) => library.id === libraryId.value))
  const options = computed(() => libraries.value.map((library) => ({ value: library.id, label: library.name })))
  const canMove = computed(
    () =>
      allowed.value &&
      !!selected.value &&
      !selected.value.readOnly &&
      !isDemoRestrictedAccount.value &&
      hasLibraryPermission(Permission.LibraryEditMetadata, libraryId.value, 'editor'),
  )
  const busy = ref(false)
  const error = ref<'failed' | 'denied' | 'expired' | null>(null)
  const page = ref<LibraryCarePage>()
  const total = ref(0)
  const moved = ref(false)
  const correction = ref<LibraryCareFinding>()
  let active: AbortController | undefined

  function stop() {
    active?.abort()
    active = undefined
    busy.value = false
  }
  function reset() {
    stop()
    page.value = undefined
    error.value = null
    total.value = 0
    correction.value = undefined
    moved.value = false
  }

  async function load() {
    if (!allowed.value || !libraryId.value || busy.value) return
    const request = new AbortController()
    active = request
    busy.value = true
    error.value = null
    moved.value = false
    try {
      for (let batch = 0; batch < 20; batch++) {
        const params = new URLSearchParams({ scope: scope.value })
        if (page.value?.nextCursor) params.set('cursor', page.value.nextCursor)
        const res = await api('/api/v1/library-care/' + libraryId.value + '?' + params, { signal: request.signal })
        if (request.signal.aborted) return
        if (!res.ok) {
          error.value = res.status === 403 ? 'denied' : res.status === 409 ? 'expired' : 'failed'
          break
        }
        const data: LibraryCarePage = await res.json()
        if (request.signal.aborted) return
        page.value = data
        total.value += data.checked
        if (data.items.length || !data.nextCursor) break
      }
    } catch {
      if (!request.signal.aborted) error.value = 'failed'
    } finally {
      if (request === active) stop()
    }
  }

  function start() {
    reset()
    return load()
  }
  function next() {
    if (page.value?.nextCursor) return load()
  }
  function suggestion(item: LibraryCareFinding) {
    if (item.issues.includes('mixedMedia')) return
    return libraries.value
      .find((library) => library.id === (item.previousLibraryId ?? libraryId.value))
      ?.folders?.find((folder) => folder.id === item.suggestedFolderId)?.path
  }
  function mayCorrect(item: LibraryCareFinding) {
    return (
      canMove.value &&
      !!item.bookId &&
      !item.issues.includes('mixedMedia') &&
      (item.issues.includes('misplaced') ||
        (item.previousLibraryId != null &&
          !!suggestion(item) &&
          hasLibraryPermission(Permission.LibraryEditMetadata, item.previousLibraryId, 'editor') &&
          !libraries.value.find((library) => library.id === item.previousLibraryId)?.readOnly)) &&
      !item.issues.some((issue) => issue === 'missing' || issue === 'unreadable')
    )
  }
  function preview(item: LibraryCareFinding) {
    if (mayCorrect(item)) correction.value = item
  }
  function close(open: boolean) {
    if (!open) correction.value = undefined
  }
  function onMoved() {
    moved.value = true
    page.value = undefined
    total.value = 0
  }
  watch([libraryId, scope, allowed], reset)
  onMounted(async () => {
    if (!allowed.value) return
    await fetchLibraries()
    libraryId.value = options.value[0]?.value ?? null
  })
  onDeactivated(stop)
  onUnmounted(stop)
  return {
    allowed,
    scope,
    libraryId,
    options,
    busy,
    error,
    total,
    page,
    correction,
    moved,
    start,
    next,
    stop,
    suggestion,
    preview,
    mayCorrect,
    close,
    onMoved,
  }
}
