import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  isAudioFormat,
  isContentBookFile,
  Permission,
  type BookDetail,
  type ReadingBridgeChapter,
  type ReadingBridgeChapters,
  type ReadingBridgeRecap,
} from '@bookorbit/types'
import { api } from '@/lib/api'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'

type Action = 'read' | 'listen' | 'recap'

function isEpub(format: string) {
  return format === 'epub' || format === 'kepub'
}

function epubFiles(book: BookDetail) {
  return book.files
    .filter((file) => isContentBookFile(file) && isEpub(file.format ?? ''))
    .map((file) => ({ value: file.id, label: file.filename || file.format + ' · ' + file.id }))
}

export function useReadingBridge(book: Ref<BookDetail>) {
  const router = useRouter()
  const { user } = useAuth()
  const { hasPermission } = usePermissions()
  const canRecap = computed(() => hasPermission(Permission.LibraryGenerateStoryGuide))
  const editions = computed(() => [
    { bookId: book.value.id, title: book.value.title, formats: book.value.files.filter(isContentBookFile).map((file) => file.format ?? '') },
    ...(book.value.linkedBooks ?? []),
  ])
  const options = (accept: (format: string) => boolean) =>
    computed(() =>
      editions.value
        .filter((edition) => edition.formats.some(accept))
        .map((edition) => ({
          value: edition.bookId,
          label: (edition.title ?? '') + ' · ' + edition.bookId,
        })),
    )
  const ebooks = options(isEpub)
  const audiobooks = options(isAudioFormat)
  const visible = computed(
    () => ebooks.value.length > 0 && (audiobooks.value.length > 0 || (canRecap.value && ebooks.value[0]?.value === book.value.id)),
  )
  const ebookId = ref(0)
  const audioBookId = ref(0)
  const fileId = ref(0)
  const files = ref<ReturnType<typeof epubFiles>>([])
  const busy = ref(false),
    failed = ref(false),
    action = ref<Action | null>(null)
  const recap = ref<ReadingBridgeRecap | null>(null)
  const chapters = ref<ReadingBridgeChapters | null>(null)
  const search = ref(''),
    page = ref(0),
    filter = ref('')
  const nextAvailable = computed(() => !!chapters.value && (page.value + 1) * 40 < chapters.value.total)
  let controller: AbortController | undefined

  function clear() {
    controller?.abort()
    action.value = null
    busy.value = failed.value = false
    recap.value = null
    chapters.value = null
    search.value = filter.value = ''
    page.value = 0
  }

  function chooseFiles(detail: BookDetail) {
    files.value = epubFiles(detail)
    fileId.value = files.value[0]?.value ?? 0
  }

  watch(
    [() => book.value, () => user.value?.id, canRecap],
    () => {
      clear()
      ebookId.value = ebooks.value[0]?.value ?? 0
      audioBookId.value = audiobooks.value[0]?.value ?? 0
      chooseFiles(book.value)
    },
    { immediate: true, flush: 'sync' },
  )
  watch(
    ebookId,
    () => {
      clear()
      files.value = []
      fileId.value = 0
      if (ebookId.value === book.value.id) chooseFiles(book.value)
    },
    { flush: 'sync' },
  )
  watch(audioBookId, clear, { flush: 'sync' })
  function pickFile(id: number) {
    clear()
    fileId.value = id
  }
  onBeforeUnmount(clear)

  async function request(kind: Action, nextPage = 0) {
    if (busy.value || !visible.value || (kind === 'recap' && !canRecap.value)) return
    const ctrl = new AbortController()
    controller = ctrl
    const signal = ctrl.signal
    action.value = kind
    busy.value = true
    failed.value = false
    recap.value = null
    chapters.value = null
    try {
      if (!fileId.value) {
        const response = await api('/api/v1/books/' + ebookId.value, { signal })
        if (!response.ok) throw new Error('Edition unavailable')
        const detail = (await response.json()) as BookDetail
        if (signal.aborted) return
        if (detail.id !== ebookId.value) throw new Error('Edition mismatch')
        chooseFiles(detail)
        if (!fileId.value) throw new Error('No EPUB found')
        if (files.value.length > 1) return
      }
      const base = '/api/v1/books/' + ebookId.value + '/reading-bridge/' + fileId.value
      if (kind === 'recap') {
        const response = await api(base + '/recap', {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ consent: true }),
        })
        if (!response.ok) throw new Error('Recap unavailable')
        const result = (await response.json()) as ReadingBridgeRecap
        if (!signal.aborted) recap.value = result
      } else {
        const query = new URLSearchParams({ audioBookId: String(audioBookId.value), direction: kind, page: String(nextPage), search: filter.value })
        const response = await api(base + '/chapters?' + query, { signal })
        if (!response.ok) throw new Error('Chapters unavailable')
        const result = (await response.json()) as ReadingBridgeChapters
        if (!signal.aborted) {
          chapters.value = result
          page.value = nextPage
        }
      }
    } catch {
      if (!signal.aborted) failed.value = true
    } finally {
      if (!signal.aborted) busy.value = false
    }
  }

  function listen() {
    clear()
    return request('listen')
  }
  function read() {
    clear()
    return request('read')
  }
  function generate() {
    clear()
    return request('recap')
  }
  function find() {
    filter.value = search.value.trim()
    if (action.value) return request(action.value)
  }
  function previous() {
    if (action.value && page.value > 0) return request(action.value, page.value - 1)
  }
  function next() {
    if (action.value && nextAvailable.value) return request(action.value, page.value + 1)
  }
  function open(chapter: ReadingBridgeChapter) {
    const { bookId, fileId, format, location } = chapter
    return router.push({
      name: 'reader',
      params: { bookId, fileId },
      query: { format, ...('at' in location ? { at: String(location.at) } : { cfi: location.cfi }) },
    })
  }
  function acceptMatch() {
    if (chapters.value?.match) return open(chapters.value.match)
  }
  return {
    visible,
    canRecap,
    ebooks,
    audiobooks,
    ebookId,
    audioBookId,
    files,
    fileId,
    pickFile,
    action,
    busy,
    failed,
    recap,
    chapters,
    search,
    page,
    nextAvailable,
    listen,
    read,
    generate,
    find,
    previous,
    next,
    open,
    acceptMatch,
    clear,
  }
}
