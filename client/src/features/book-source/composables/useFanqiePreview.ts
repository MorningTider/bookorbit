import { computed, onUnmounted, ref, watch } from 'vue'
import { fanqieTitleMatch, type MetadataCandidate } from '@bookorbit/types'
import { api } from '@/lib/api'

export function fanqieSourceId(query: string) {
  return /^(?:https:\/\/fanqienovel\.com\/page\/)?(\d{10,25})\/?(?:[?#].*)?$/.exec(query.trim())?.[1]
}

export async function fetchFanqiePreview(id: string, signal: AbortSignal) {
  const response = await api('/api/v1/book-sources/fanqie/' + encodeURIComponent(id) + '/preview', { signal })
  if (!response.ok) throw new Error('Preview unavailable')
  const result: MetadataCandidate = await response.json()
  if (result.provider !== 'fanqie' || result.providerId !== id) throw new Error('Unexpected book identity')
  return result
}

export function useFanqiePreview(props: { book: MetadataCandidate; query?: string; featured?: boolean }) {
  const detail = ref<MetadataCandidate>()
  const loading = ref(false)
  const failed = ref(false)
  const sourceId = computed(() => (props.book.provider === 'fanqie' && /^\d{10,25}$/.test(props.book.providerId) ? props.book.providerId : undefined))
  const info = computed(() => ({ ...props.book.fanqie, ...detail.value?.fanqie }))
  const genres = computed(() => (detail.value?.genres?.length ? detail.value.genres : props.book.genres))
  const description = computed(() => props.book.description || detail.value?.description)
  const match = computed(() => (sourceId.value ? fanqieTitleMatch({ ...props.book, description: description.value }, props.query ?? '') : undefined))
  const synopsis = computed(() => {
    if (!match.value?.related.length && !match.value?.aliases.length) return description.value
    return description.value?.replace(/^\s*【(?:别名|原名|又名|曾用名|[^【】\n：:]{0,18}短剧)[：:][^】\n]{1,300}】\s*/u, '') || description.value
  })
  const canLoad = computed(() => !!sourceId.value && !detail.value && props.book.fanqie?.chapterCount == null)
  let current: AbortController | undefined
  async function loadMore() {
    const id = sourceId.value
    if (!id || !canLoad.value || loading.value) return
    const request = new AbortController()
    current = request
    failed.value = false
    loading.value = true
    try {
      const result = await fetchFanqiePreview(id, request.signal)
      if (!request.signal.aborted) detail.value = result
    } catch {
      if (!request.signal.aborted) failed.value = true
    } finally {
      if (current === request) loading.value = false
    }
  }
  watch(sourceId, () => {
    current?.abort()
    detail.value = undefined
    loading.value = false
    failed.value = false
  })
  watch(
    [sourceId, () => props.featured],
    () => {
      if (props.featured) void loadMore()
    },
    { immediate: true },
  )
  onUnmounted(() => current?.abort())
  return { sourceId, info, genres, description, synopsis, match, loading, failed, canLoad, loadMore }
}
