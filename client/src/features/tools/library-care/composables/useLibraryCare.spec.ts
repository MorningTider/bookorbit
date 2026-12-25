import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import type { LibraryCareFinding } from '@bookorbit/types'
import { useLibraryCare } from './useLibraryCare'
const access = vi.hoisted(() => ({ manage: true, edit: true }))
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof import('@/lib/api').api>() }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => access.manage, isDemoRestrictedAccount: { value: false } }),
}))
vi.mock('@/features/library/composables/useLibraryPermissions', () => ({
  useLibraryPermissions: () => ({ hasLibraryPermission: () => access.edit }),
}))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({
    libraries: { value: [{ id: 1, name: '书库', folders: [{ id: 2, path: 'ebook' }] }] },
    fetchLibraries: () => Promise.resolve(),
  }),
}))
async function harness() {
  let model!: ReturnType<typeof useLibraryCare>
  const wrapper = mount(
    defineComponent({
      setup() {
        model = useLibraryCare()
        return () => h('div')
      },
    }),
  )
  await flushPromises()
  return { model, wrapper }
}
const item: LibraryCareFinding = { bookId: 4, title: '样本', issues: ['misplaced'], suggestedFolderId: 2 }
describe('library care batches', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    access.manage = true
    access.edit = true
  })
  it('stops on the first page with findings and waits for a manual correction', async () => {
    const { model, wrapper } = await harness()
    model.scope.value = 'files'
    await nextTick()
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json({ items: [], checked: 20, nextCursor: '50' }))
      .mockResolvedValueOnce(Response.json({ items: [item], checked: 10, nextCursor: '70' }))
    await model.start()
    expect(api).toHaveBeenCalledTimes(2)
    expect(api).toHaveBeenLastCalledWith('/api/v1/library-care/1?scope=files&cursor=50', expect.anything())
    expect(model.total.value).toBe(30)
    expect(model.suggestion(item)).toBe('ebook')
    expect(model.correction.value).toBeUndefined()
    model.preview(item)
    expect(model.correction.value?.bookId).toBe(4)
    expect(api).toHaveBeenCalledTimes(2)
    model.onMoved()
    expect(model.page.value).toBeUndefined()
    wrapper.unmount()
  })
  it('limits each click to 20 pages even for a large healthy library', async () => {
    const { model, wrapper } = await harness()
    vi.mocked(api).mockImplementation(() => Promise.resolve(Response.json({ items: [], checked: 40, nextCursor: '123' })))
    await model.start()
    expect(api).toHaveBeenCalledTimes(20)
    expect(model.total.value).toBe(800)
    wrapper.unmount()
  })
  it('offers no whole-book correction or proposed folder when audio and ebook editions belong to the same book', async () => {
    const { model, wrapper } = await harness()
    const mixed: LibraryCareFinding = { ...item, issues: ['misplaced', 'mixedMedia'] }
    expect(model.suggestion(mixed)).toBeUndefined()
    expect(model.mayCorrect(mixed)).toBe(false)
    model.preview(mixed)
    expect(model.correction.value).toBeUndefined()
    wrapper.unmount()
  })
  it('prevents a late response from replacing results in a different scope', async () => {
    const { model, wrapper } = await harness()
    let resolve!: (r: Response) => void
    vi.mocked(api).mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r
        }),
    )
    const pending = model.start()
    model.scope.value = 'disk'
    await nextTick()
    resolve(Response.json({ items: [item], checked: 10, nextCursor: '70' }))
    await pending
    expect(model.page.value).toBeUndefined()
    wrapper.unmount()
  })
  it('offers no move for missing files, non-editors or records without a current destination', async () => {
    const { model, wrapper } = await harness()
    expect(model.mayCorrect({ ...item, issues: ['misplaced', 'missing'] })).toBe(false)
    expect(model.mayCorrect({ ...item, issues: ['relocated'] })).toBe(false)
    expect(model.mayCorrect({ ...item, issues: ['relocated'], previousLibraryId: 1 })).toBe(true)
    wrapper.unmount()
    access.edit = false
    const blocked = await harness()
    expect(blocked.model.mayCorrect(item)).toBe(false)
    blocked.wrapper.unmount()
  })
  it('does not request any records without library management permission', async () => {
    access.manage = false
    const { model, wrapper } = await harness()
    await model.start()
    expect(api).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
