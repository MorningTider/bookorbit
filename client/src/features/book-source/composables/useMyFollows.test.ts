import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import type { MyFollowItem } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { useMyFollows, useFollowDetails } from './useMyFollows'
import MyFollowsView from '../MyFollowsView.vue'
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
  activateAfterCheck: false,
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
  mocks.api.mockImplementation(async () => Response.json({ items, total: items.length, downloadEnabled: true, activeJobIds: [] }))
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
  vi.useRealTimers()
})
describe('my follows', () => {
  it('shows the pending schedule, the latest error and any unresolved file review in the list', async () => {
    const nextCheckAt = '2026-12-30T01:45:00Z'
    const items = [
      { ...item, autoEnabled: false, activateAfterCheck: true, nextCheckAt },
      {
        ...item,
        bookId: 6,
        autoEnabled: false,
        lastJobStatus: 'failed',
        lastError: '番茄目录访问失败 (HTTP 445)',
        reviewReason: '写入结果未确认，请核对原书与备份',
      },
    ]
    mocks.api.mockImplementation(async () => Response.json({ items, total: 2, downloadEnabled: true, activeJobIds: [] }))
    wrapper = mount(MyFollowsView, {
      global: { plugins: [i18n], stubs: { PageTitleRow: true, ReadingSubscriptions: true, RouterLink: true, ChoiceSelect: true } },
    })
    await flushPromises()
    const [pending, review] = wrapper.findAll('article')
    expect(pending.text()).toContain('核对后启用自动追更')
    expect(pending.get('time').attributes('datetime')).toEqual(nextCheckAt)
    expect(review.text()).toContain('HTTP 445')
    expect(review.text()).toContain('backup')
  })
  it('tracks accepted checks outside the failed filter through transient errors and stops once all have finished', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const failed = { ...item, lastJobStatus: 'failed' }
    await render([failed, { ...failed, bookId: 6 }, { ...failed, bookId: 7 }])
    state.filter.value = 'failed'
    await flushPromises()
    state.all.value = true
    const empty = { items: [], total: 0, downloadEnabled: true }
    mocks.api
      .mockResolvedValueOnce(
        Response.json([
          { bookId: 5, outcome: 'accepted', jobId: 42 },
          { bookId: 6, outcome: 'accepted', jobId: 43 },
          { bookId: 7, outcome: 'busy' },
        ]),
      )
      .mockResolvedValueOnce(Response.json({ ...empty, activeJobIds: [42, 43, 77] }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ ...empty, activeJobIds: [43, 77] }))
      .mockResolvedValueOnce(Response.json({ ...empty, items: [failed], total: 1, activeJobIds: [77] }))
    await state.check()
    expect(state.result.value.items).toEqual([])
    await vi.advanceTimersByTimeAsync(4000)
    expect(state.error.value).not.toBe('')
    await vi.advanceTimersByTimeAsync(4000)
    expect(state.error.value).toBe('')
    expect(state.result.value.items).toEqual([])
    await vi.advanceTimersByTimeAsync(4000)
    expect(state.result.value.items).toEqual([failed])
    expect(mocks.api).toHaveBeenLastCalledWith('/api/v1/book-follows?filter=failed&page=1&q=', expect.any(Object))
    await vi.advanceTimersByTimeAsync(8000)
    expect(mocks.api).toHaveBeenCalledTimes(7)
  })
  it('continues polling a single retry across a filter change and stops on unmount', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await render()
    mocks.api
      .mockResolvedValueOnce(Response.json([{ bookId: 5, outcome: 'accepted', jobId: 42 }]))
      .mockImplementation(async () => Response.json({ items: [], total: 0, downloadEnabled: true, activeJobIds: [42] }))
    await state.retry(item)
    state.filter.value = 'review'
    await flushPromises()
    await vi.advanceTimersByTimeAsync(4000)
    expect(mocks.api).toHaveBeenNthCalledWith(5, '/api/v1/book-follows?filter=review&page=1&q=', expect.any(Object))
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(8000)
    expect(mocks.api).toHaveBeenCalledTimes(5)
  })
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
