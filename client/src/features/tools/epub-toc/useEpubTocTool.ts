import { computed, onScopeDispose, ref, watch } from 'vue'
import type { BookCard, BookDetail } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { apiJson } from '@/lib/api-json'
import { useMergeBookPicker } from '@/features/book/composables/useMergeBookPicker'
import { useLibraryPermissions } from '@/features/library/composables/useLibraryPermissions'

export function useEpubTocTool() {
  const { user } = useAuth()
  const picker = useMergeBookPicker()
  const { hasLibraryPermission, hasPermissionInAnyLibrary } = useLibraryPermissions()
  const canUse = computed(() => hasPermissionInAnyLibrary('library_edit_metadata', 'editor'))
  const results = computed(() => picker.results.value.filter((book) => hasLibraryPermission('library_edit_metadata', book.libraryId, 'editor')))
  const detail = ref<BookDetail | null>(null)
  const files = computed(() => detail.value?.files.filter((file) => file.format === 'epub') ?? [])
  const target = ref<{ bookId: number; fileId: number } | null>(null)
  const loading = ref(false)
  const failed = ref(false)
  let generation = 0
  let controller: AbortController | null = null
  function search(event: Event) {
    picker.search(null, (event.target as HTMLInputElement).value)
  }
  async function selectBook(book: BookCard) {
    const current = ++generation
    controller?.abort()
    controller = new AbortController()
    detail.value = null
    target.value = null
    failed.value = false
    loading.value = false
    if (!hasLibraryPermission('library_edit_metadata', book.libraryId, 'editor')) return
    loading.value = true
    try {
      const value = await apiJson<BookDetail>(`/api/v1/books/${book.id}`, { signal: controller.signal }, 'epubToc.loadFailed')
      if (current !== generation) return
      if (value.id !== book.id || !hasLibraryPermission('library_edit_metadata', value.libraryId, 'editor')) {
        failed.value = true
        return
      }
      detail.value = value
    } catch {
      if (current === generation) failed.value = true
    } finally {
      if (current === generation) loading.value = false
    }
  }
  function openFile(fileId: number) {
    if (!detail.value || detail.value.libraryReadOnly || !files.value.some((file) => file.id === fileId)) return
    target.value = { bookId: detail.value.id, fileId }
  }
  function close() {
    target.value = null
  }
  watch(
    () => user.value?.id,
    () => {
      generation++
      controller?.abort()
      picker.reset()
      detail.value = null
      target.value = null
      loading.value = false
      failed.value = false
    },
  )
  onScopeDispose(() => {
    generation++
    controller?.abort()
  })
  return { picker, canUse, results, detail, files, target, loading, failed, search, selectBook, openFile, close }
}
