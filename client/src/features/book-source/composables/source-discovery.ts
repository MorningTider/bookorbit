import {
  fanqieTitleMatch,
  type GithubSourceCandidate,
  type MetadataCandidate,
  type ImportCandidateCheck,
  type ImportDuplicateMatch,
} from '@bookorbit/types'

export interface SourceFilters {
  provider: 'all' | 'fanqie' | 'qidian' | 'github'
  serialization: 'all' | 'ongoing' | 'completed' | 'unknown'
  library: 'all' | 'inLibrary' | 'new'
}

export function sourceFilters(): SourceFilters {
  return { provider: 'all', serialization: 'all', library: 'all' }
}

export function sourceIdentity(item: MetadataCandidate | GithubSourceCandidate) {
  return 'provider' in item ? `${item.provider}:${item.providerId}` : `github:${item.id}`
}

export function sourceMatchesFilter(book: MetadataCandidate | GithubSourceCandidate, filters: SourceFilters, match?: ImportDuplicateMatch) {
  const provider = 'provider' in book ? book.provider : 'github'
  if (filters.provider !== 'all' && filters.provider !== provider) return false
  const state = 'provider' in book ? book.fanqie?.status : undefined
  if (filters.serialization !== 'all' && filters.serialization !== (state ?? 'unknown')) return false
  if (filters.library === 'inLibrary') return !!match
  if (filters.library === 'new') return !match
  return true
}

export function aggregateSourceResults(rows: MetadataCandidate[], query: string, author: string) {
  const books = new Map<string, MetadataCandidate>()
  for (const row of rows) {
    if (!row.providerId || !row.title?.trim() || (author && !row.authors?.some((name) => name.trim() === author))) continue
    const key = sourceIdentity(row)
    const before = books.get(key)
    if (!before) books.set(key, row)
    else if (row.provider === 'fanqie') {
      const aliases = [...new Set([...(before.fanqie?.aliases ?? []), ...(row.fanqie?.aliases ?? []), row.title])]
        .filter((name) => name !== before.title)
        .slice(0, 8)
      books.set(key, { ...before, fanqie: { ...row.fanqie, ...before.fanqie, aliases } })
    }
  }
  const score = (book: MetadataCandidate) => (book.provider === 'fanqie' ? fanqieTitleMatch(book, query).score : 0)
  return [...books.values()]
    .map((book) => ({ book, rank: score(book) }))
    .sort((a, b) => b.rank - a.rank)
    .map(({ book }) => book)
}

export function sourceImportCandidates(books: MetadataCandidate[], files: GithubSourceCandidate[]): ImportCandidateCheck[] {
  const candidates: ImportCandidateCheck[] = books.map((book) => ({
    key: sourceIdentity(book),
    identity: {
      title: book.title?.slice(0, 1000),
      authors: book.authors?.slice(0, 50).map((name) => name.slice(0, 500)),
      format: 'epub',
      origin: { provider: book.provider, id: book.providerId },
      ...(book.isbn10 ? { isbn10: book.isbn10 } : {}),
      ...(book.isbn13 ? { isbn13: book.isbn13 } : {}),
    },
  }))
  for (const file of files) {
    if (file.originId)
      candidates.push({
        key: sourceIdentity(file),
        identity: { title: file.title.slice(0, 1000), format: file.format, origin: { provider: 'github', id: file.originId } },
      })
  }
  return candidates
}
