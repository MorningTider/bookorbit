import { computed, onUnmounted, shallowReactive, watch, type Ref } from 'vue'
import type { BookSerializationBadge } from '@bookorbit/types'
import { api } from '@/lib/api'

const cache = shallowReactive(new Map<string, BookSerializationBadge | null>())
const active = new Map<string, { bookId: number; userId: number; count: number }>()
const queued = new Map<string, { bookId: number; userId: number; resolve: ((value: BookSerializationBadge | null) => void)[] }>()
let scheduled = false
let running = false
let timer: ReturnType<typeof setInterval> | null = null

function store(key: string, value: BookSerializationBadge | null) {
  cache.set(key, value)
  while (cache.size > 2000) cache.delete(cache.keys().next().value!)
}
async function flush() {
  if (running) return
  running = true
  scheduled = false
  const entries = [...queued.entries()].slice(0, 100)
  for (const [key] of entries) queued.delete(key)
  try {
    const response = await api('/api/v1/book-sources/serialization/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookIds: [...new Set(entries.map(([, item]) => item.bookId))] }),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error('Badge lookup failed')
    const values = (await response.json()) as BookSerializationBadge[]
    for (const [key, item] of entries) {
      const value = values.find((row) => row.bookId === item.bookId && row.viewerId === item.userId) ?? null
      store(key, value)
      for (const resolve of item.resolve) resolve(value)
    }
  } catch {
    for (const [, item] of entries) for (const resolve of item.resolve) resolve(null)
  } finally {
    running = false
    if (queued.size && !scheduled) {
      scheduled = true
      queueMicrotask(flush)
    }
  }
}
function enqueue(bookId: number, userId: number) {
  const key = `${userId}:${bookId}`
  return new Promise<BookSerializationBadge | null>((resolve) => {
    const existing = queued.get(key)
    if (existing) existing.resolve.push(resolve)
    else queued.set(key, { bookId, userId, resolve: [resolve] })
    if (!scheduled && !running) {
      scheduled = true
      queueMicrotask(flush)
    }
  })
}
export function useSerializationBadge(bookId: Ref<number>, userId: Ref<number | null>) {
  let key: string | null = null
  function release() {
    if (key) {
      const item = active.get(key)
      if (item && --item.count === 0) active.delete(key)
    }
    key = null
    if (!active.size && timer) {
      clearInterval(timer)
      timer = null
    }
  }
  watch(
    [bookId, userId],
    ([id, viewer]) => {
      release()
      if (!viewer || !id) return
      key = `${viewer}:${id}`
      const entry = active.get(key)
      if (entry) entry.count++
      else active.set(key, { bookId: id, userId: viewer, count: 1 })
      void enqueue(id, viewer)
      if (!timer)
        timer = setInterval(() => {
          for (const item of active.values()) void enqueue(item.bookId, item.userId)
        }, 30000)
    },
    { immediate: true },
  )
  onUnmounted(release)
  return computed(() => (userId.value ? (cache.get(`${userId.value}:${bookId.value}`) ?? null) : null))
}

export async function captureSerializationRevision(bookId: number): Promise<BookSerializationBadge | null> {
  try {
    const response = await api('/api/v1/book-sources/serialization/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookIds: [bookId] }),
      signal: AbortSignal.timeout(15000),
    })
    return response.ok ? (((await response.json()) as BookSerializationBadge[]).find((row) => row.bookId === bookId) ?? null) : null
  } catch {
    return null
  }
}
export async function acknowledgeSerializationRevision(value: BookSerializationBadge) {
  try {
    const response = await api('/api/v1/book-sources/serialization/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ viewerId: value.viewerId, fileId: value.fileId, revision: value.revision, fileHash: value.fileHash }),
    })
    if (!response.ok) return
    const values = (await response.json()) as BookSerializationBadge[]
    for (const [key, item] of active) {
      const current = values.find((row) => row.bookId === item.bookId && row.viewerId === item.userId)
      if (current) store(key, current)
    }
  } catch {
    /* Reading progress stays independent of badge acknowledgement. */
  }
}
