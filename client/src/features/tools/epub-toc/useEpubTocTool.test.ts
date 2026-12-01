import { effectScope, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookCard, BookDetail } from '@bookorbit/types'
import { apiJson } from '@/lib/api-json'
import { useEpubTocTool } from './useEpubTocTool'

const deps = vi.hoisted(() => ({ allowed: true, reset: vi.fn<() => void>(), search: vi.fn<(libraryId: number | null, term: string) => void>() }))
const account = ref<{ id: number } | null>({ id: 1 })
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: account }) }))
vi.mock('@/lib/api-json', () => ({ apiJson: vi.fn<typeof import('@/lib/api-json').apiJson>() }))
vi.mock('@/features/library/composables/useLibraryPermissions', () => ({
  useLibraryPermissions: () => ({
    hasPermissionInAnyLibrary: () => deps.allowed,
    hasLibraryPermission: (_permission: string, libraryId: number) => deps.allowed && libraryId === 2,
  }),
}))
vi.mock('@/features/book/composables/useMergeBookPicker', () => ({
  useMergeBookPicker: () => ({ results: ref([]), reset: deps.reset, search: deps.search }),
}))
const card = { id: 7, libraryId: 2 } as BookCard
beforeEach(() => {
  vi.mocked(apiJson).mockReset()
  deps.allowed = true
  account.value = { id: 1 }
  deps.reset.mockClear()
})
describe('EPUB directory tool entry', () => {
  it('does not open a write editor for a read-only book', async () => {
    const scope = effectScope()
    const tool = scope.run(useEpubTocTool)!
    vi.mocked(apiJson).mockResolvedValue({ ...card, libraryReadOnly: true, files: [{ id: 11, format: 'epub' }] } as unknown as BookDetail)
    await tool.selectBook(card)
    tool.openFile(11)
    expect(tool.target.value).toBeNull()
    scope.stop()
  })
  it('loads one selected book and only opens an EPUB belonging to it', async () => {
    const scope = effectScope()
    const tool = scope.run(useEpubTocTool)!
    vi.mocked(apiJson).mockResolvedValue({
      ...card,
      files: [
        { id: 11, format: 'epub' },
        { id: 12, format: 'txt' },
      ],
    } as unknown as BookDetail)
    await tool.selectBook(card)
    expect(apiJson).toHaveBeenCalledWith('/api/v1/books/7', expect.objectContaining({ signal: expect.any(AbortSignal) }), 'epubToc.loadFailed')
    expect(tool.files.value.map((file) => file.id)).toEqual([11])
    tool.openFile(12)
    expect(tool.target.value).toBeNull()
    tool.openFile(11)
    expect(tool.target.value).toEqual({ bookId: 7, fileId: 11 })
    scope.stop()
  })
  it('does not request an inaccessible book', async () => {
    const scope = effectScope()
    const tool = scope.run(useEpubTocTool)!
    await tool.selectBook({ ...card, libraryId: 3 })
    expect(apiJson).not.toHaveBeenCalled()
    scope.stop()
  })
  it('drops a delayed book response after an account change', async () => {
    const scope = effectScope()
    const tool = scope.run(useEpubTocTool)!
    let complete!: (value: BookDetail) => void
    vi.mocked(apiJson).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve
        }),
    )
    const request = tool.selectBook(card)
    account.value = { id: 9 }
    await nextTick()
    complete({ ...card, files: [] } as unknown as BookDetail)
    await request
    await flushPromises()
    expect(tool.detail.value).toBeNull()
    expect(tool.target.value).toBeNull()
    expect(deps.reset).toHaveBeenCalled()
    scope.stop()
  })
})
