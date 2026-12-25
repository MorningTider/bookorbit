import type { FollowUpdateTarget } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'

export function isFollowHref(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !/^(?:[a-z][\w+.-]*:|\/)/i.test(value) &&
    !value.includes('\\') &&
    !value.split('/').includes('..')
  )
}

export function updateRoute(target: FollowUpdateTarget): RouteLocationRaw {
  if (!isFollowHref(target.href)) return { name: 'book-detail', params: { bookId: target.bookId } }
  return {
    name: 'reader',
    params: { bookId: target.bookId, fileId: target.fileId },
    query: { mode: 'peek', format: 'epub', followHref: target.href },
  }
}
