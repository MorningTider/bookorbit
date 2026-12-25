import { ref, onUnmounted } from 'vue'
import type { SourceCatalogPage, SourceHealthResult, MetadataCandidate } from '@bookorbit/types'
import { api } from '@/lib/api'
import { sourceResponseError, sourceErrorMessage } from './source-errors'
import { sourceBookUrl } from './source-book-url'

function useDiscoveryRequest<T>() {
  const data = ref<T>()
  const loading = ref(false)
  const error = ref('')
  let active: AbortController | undefined

  function cancel() {
    active?.abort()
    active = undefined
    loading.value = false
    error.value = ''
  }
  async function read(url: string) {
    cancel()
    const controller = new AbortController()
    active = controller
    loading.value = true
    try {
      const response = await api(url, { signal: controller.signal })
      const payload = await response.json()
      if (!response.ok) throw sourceResponseError(payload?.message, response.status)
      if (!controller.signal.aborted) data.value = payload
    } catch (cause) {
      if (!controller.signal.aborted) error.value = sourceErrorMessage(cause, 'chapterSources.requestFailed')
    } finally {
      if (active === controller) loading.value = false
    }
  }
  onUnmounted(cancel)
  return { data, loading, error, cancel, read }
}

export function useSourceHealth() {
  const { data, loading, error, read } = useDiscoveryRequest<SourceHealthResult[]>()
  return { health: data, loading, error, check: () => read('/api/v1/book-sources/health') }
}

export function useSourceCatalog(props: { book: MetadataCandidate }) {
  const { data, loading, error, read, cancel } = useDiscoveryRequest<SourceCatalogPage>()
  const open = ref(false)
  const previousOffsets: number[] = []
  function loadPage(offset: number) {
    if (!sourceBookUrl(props.book)) return
    return read(`/api/v1/book-sources/${props.book.provider}/${props.book.providerId}/catalog?offset=${offset}`)
  }
  function toggle() {
    open.value = !open.value
    if (!open.value) cancel()
    else if (!data.value) void loadPage(0)
  }
  async function next() {
    if (!data.value?.nextOffset || loading.value) return
    const offset = data.value.offset
    await loadPage(data.value.nextOffset)
    if (data.value.offset !== offset) previousOffsets.push(offset)
  }
  async function previous() {
    const offset = previousOffsets.at(-1)
    if (offset == null || loading.value) return
    await loadPage(offset)
    if (data.value?.offset === offset) previousOffsets.pop()
  }
  function publicSample(chapter: SourceCatalogPage['chapters'][number]) {
    if (chapter.access !== 'public' || !/^\d{1,25}$/.test(chapter.id)) return
    const expected =
      props.book.provider === 'fanqie'
        ? `https://fanqienovel.com/reader/${chapter.id}`
        : `https://m.qidian.com/chapter/${props.book.providerId}/${chapter.id}/`
    return expected === chapter.sampleUrl ? expected : undefined
  }
  return { page: data, loading, error, open, toggle, previous, next, publicSample }
}
