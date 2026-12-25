import type { GithubSourceCandidate, MetadataCandidate } from '@bookorbit/types'

export function sourceBookUrl(book: MetadataCandidate | GithubSourceCandidate) {
  if ('provider' in book) {
    const id = book.providerId
    if (book.provider === 'fanqie' && /^\d{10,25}$/.test(id)) return `https://fanqienovel.com/page/${id}`
    if (book.provider === 'qidian' && /^[1-9]\d{0,15}$/.test(id)) return `https://www.qidian.com/book/${id}/`
    return
  }

  const { repository, commitSha, path } = book
  if (!/^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i.test(repository) || !/^[a-f0-9]{40,64}$/i.test(commitSha)) return
  const segments = path.split('/')
  if (/[\\\p{Cc}]/u.test(path) || segments.some((part) => !part || part === '.' || part === '..')) return
  return `https://github.com/${repository}/blob/${commitSha}/${segments.map(encodeURIComponent).join('/')}`
}
