import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type { MyFollowItem } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { useMyFollows, useFollowDetails } from './useMyFollows'
const mocks = vi.hoisted(() => ({ api: vi.fn<typeof import('@/lib/api').api>(), hasPermission: vi.fn<(value: string) => boolean>() }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.hasPermission }) }))

const item: MyFollowItem = {
  bookId: 5,
  fileId: 8,
  title: '连载测试',
  libraryName: '书库',
  editable: true,
  readOnly: false,
  sourceBookId: '123456789012345678',
  sourceStatus: 'ongoing',
  statusOverride: null,
  autoEnabled: true,
  intervalHours: 6,
  checkedAt: null,
  nextCheckAt: null,
  chapterCount: 40,
  availableChapters: 0,
  reviewReason: null,
  lastJobStatus: 'completed',
  lastError: null,
  update: null,
}
let wrapper: VueWrapper
let state: ReturnType<typeof useMyFollows>
let details: ReturnType<typeof useFollowDetails>
async function render(items: MyFollowItem[] = [item]) {
  mocks.api.mockImplementation(async () => Response.json({ items, total: items.length, downloadEnabled: true }))
  wrapper = mount(
    defineComponent({
      setup() {
        state = useMyFollows()
        details = useFollowDetails(5)
        return () => h('div')
      },
    }),
    { global: { plugins: [i18n] } },
  )
  await flushPromises()
}
beforeEach(() => {
  mocks.api.mockReset()
  mocks.hasPermission.mockReturnValue(true)
})
afterEach(() => {
  wrapper?.unmount()
})
describe('my follows', () => {
  it('applies a bounded interval only to editable idle rows and explains partial results', async () => {
    await render([
      item,
      { ...item, bookId: 6, editable: false },
      { ...item, bookId: 7, lastJobStatus: 'running' },
      { ...item, bookId: 8, title: 'Busy' },
    ])
    state.all.value = true
    expect(state.checked.value).toEqual([5, 8])
    state.interval.value = 169
    await state.setIntervalHours()
    expect(mocks.api).toHaveBeenCalledTimes(1)
    state.interval.value = 12
    mocks.api.mockResolvedValueOnce(
      Response.json([
        { bookId: 5, outcome: 'accepted' },
        { bookId: 8, outcome: 'busy' },
      ]),
    )
    await state.setIntervalHours()
    expect(mocks.api).toHaveBeenNthCalledWith(
      2,
      '/api/v1/book-follows/batch',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ action: 'interval', bookIds: [5, 8], intervalHours: 12 }) }),
    )
    expect(state.feedback.value[0]).toContain('1/2')
    expect(state.feedback.value[1]).toContain('Busy')
    expect(state.checked.value).toEqual([])
  })
  it('clears manual completion without resetting the baseline or auto-enabling', async () => {
    const completed = { ...item, statusOverride: 'completed' as const }
    await render([completed])
    await state.correct(completed)
    expect(mocks.api).toHaveBeenNthCalledWith(
      2,
      '/api/v1/books/5/follow',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ fileId: 8, sourceBookId: item.sourceBookId, statusOverride: null, autoEnabled: false }),
      }),
    )
  })
  it('does not send mutation requests for read-only viewers', async () => {
    mocks.hasPermission.mockReturnValue(false)
    await render()
    state.all.value = true
    await state.check()
    await state.correct(item)
    expect(state.checked.value).toEqual([])
    expect(mocks.api).toHaveBeenCalledTimes(1)
  })
  it('filters on the server, clears selections and uses read-only previews', async () => {
    await render()
    state.all.value = true
    state.draft.value = '  A&B  '
    state.filter.value = 'review'
    await flushPromises()
    expect(mocks.api).toHaveBeenNthCalledWith(2, '/api/v1/book-follows?filter=review&page=1&q=A%26B', expect.any(Object))
    expect(state.checked.value).toEqual([])
    mocks.api.mockResolvedValueOnce(Response.json({ rows: [], localChanged: true }))
    details.compare()
    await flushPromises()
    expect(mocks.api).toHaveBeenNthCalledWith(3, '/api/v1/book-follows/5/compare', { signal: expect.anything() })
    expect(details.comparison.value?.localChanged).toBe(true)
    mocks.api.mockResolvedValueOnce(Response.json([{ id: 6 }]))
    details.history()
    await flushPromises()
    expect(mocks.api).toHaveBeenNthCalledWith(4, '/api/v1/book-follows/5/history?page=1', { signal: expect.anything() })
    expect(details.records.value).toEqual([{ id: 6 }])
  })
})
