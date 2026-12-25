import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { BookFollowResponse } from '@bookorbit/types'
import { i18n } from '@/i18n'

const mocks = vi.hoisted(() => ({ api: vi.fn<typeof import('@/lib/api').api>(), hasPermission: vi.fn<(permission: string) => boolean>() }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: mocks.hasPermission }) }))
const { useBookFollow } = await import('./useBookFollow')
const response: BookFollowResponse = {
  downloadEnabled: true,
  follow: null,
  candidates: [{ sourceBookId: '1234567890123456' }],
  files: [{ id: 20, name: '原书.epub' }],
  job: null,
}
let wrapper: VueWrapper | null = null
let state: ReturnType<typeof useBookFollow>
function render() {
  wrapper = mount(
    defineComponent({
      setup() {
        state = useBookFollow(ref(10))
        return () => h('div')
      },
    }),
    { global: { plugins: [i18n] } },
  )
  return flushPromises()
}
beforeEach(() => {
  mocks.api.mockReset()
  mocks.hasPermission.mockReturnValue(true)
  mocks.api.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(response), { status: 200 })))
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
})

describe('book follow settings and jobs', () => {
  it.each(['chapter-changed', 'chapter-changed:456', 'catalog-shrank:10'])('keeps a verified mapping when rechecking %s', async (reviewReason) => {
    mocks.api.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ ...response, follow: { reviewReason, chapterCount: 458, sourceStatus: 'ongoing' } }))),
    )
    await render()
    expect(state.keepMapping.value).toBe(true)
    expect(state.reviewMessage.value).not.toContain(reviewReason)
    expect(state.reviewMessage.value).toContain(reviewReason.split(':')[1] ?? 'Check for updates')
    await state.recheck()
    const settings = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(settings?.[1]?.body))).not.toHaveProperty('resetBaseline')
  })
  it.each(['chapter-changed', '新增章节正文与来源字数不符，可能为预览或不完整内容，未更新原文件'])(
    'offers explicit resume without resetting chapters or changing file for %s',
    async (reviewReason) => {
      const follow = {
        reviewReason,
        sourceBookId: '1234567890123456',
        fileId: 20,
        autoEnabled: false,
        sourceStatus: 'ongoing',
        statusOverride: null,
      }
      mocks.api.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ...response, follow }))))
      await render()
      expect(state.canResume.value).toBe(true)
      state.fileId.value = '21'
      expect(state.canResume.value).toBe(false)
      state.fileId.value = '20'
      await state.resume()
      const write = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
      expect(JSON.parse(String(write?.[1]?.body))).toEqual({ fileId: 20, sourceBookId: follow.sourceBookId, autoEnabled: true, statusOverride: null })
    },
  )
  it('keeps source checks available while refusing file updates in a read-only library', async () => {
    mocks.api.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ...response, readOnly: true }), { status: 200 })))
    await render()
    expect(state.checkDisabled.value).toBe(false)
    expect(state.downloadDisabled.value).toBe(true)
    expect(state.autoDisabled.value).toBe(true)
    await state.save()
    const request = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(request?.[1]?.body)).autoEnabled).toBe(false)
  })
  it.each([
    { chapterCount: 100, availableChapters: 0, reviewReason: null, expected: false },
    { chapterCount: 100, availableChapters: 1, reviewReason: null, expected: true },
    { chapterCount: 0, availableChapters: 0, reviewReason: null, expected: false },
    { chapterCount: 100, availableChapters: 0, reviewReason: '需要核对', expected: true },
  ])('hides completed follow only after final chapters are mapped: %j', async ({ expected, ...fields }) => {
    mocks.api.mockResolvedValue(
      new Response(
        JSON.stringify({
          ...response,
          follow: {
            effectiveStatus: 'completed',
            checkedAt: '2026-11-27T00:00:00Z',
            ...fields,
          },
        }),
        { status: 200 },
      ),
    )
    await render()
    expect(state.visible.value).toBe(expected)
  })
  it('hides the follow tab when there is no original source', async () => {
    mocks.api.mockResolvedValue(new Response(JSON.stringify({ ...response, candidates: [] }), { status: 200 }))
    await render()
    expect(state.visible.value).toBe(false)
  })
  it('does not enable automatic updates for unknown source status', async () => {
    await render()
    expect(state.visible.value).toBe(true)
    expect(state.canAuto.value).toBe(false)
    expect(state.autoEnabled.value).toBe(false)
    await state.check()
    const writes = mocks.api.mock.calls.filter(([, init]) => init?.method)
    expect(writes.map(([path, init]) => [path, init?.method])).toEqual([
      ['/api/v1/books/10/follow', 'PUT'],
      ['/api/v1/books/10/follow/jobs', 'POST'],
    ])
    expect(JSON.parse(String(writes[0]![1]?.body))).toEqual({
      fileId: 20,
      sourceBookId: '1234567890123456',
      statusOverride: null,
      autoEnabled: false,
    })
    expect(JSON.parse(String(writes[1]![1]?.body))).toEqual({ operation: 'check' })
  })
  it('refreshes book metadata immediately after a successful manual status save', async () => {
    await render()
    const previous = state.revision.value
    state.statusOverride.value = 'completed'
    await state.save()
    expect(state.revision.value).toBe(previous + 1)
    expect(mocks.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })
  it('saves manual state before queueing and uses the same contract for rechecking a changed file', async () => {
    await render()
    state.statusOverride.value = 'ongoing'
    state.autoEnabled.value = true
    await state.recheck()
    const writes = mocks.api.mock.calls.filter(([, init]) => init?.method)
    expect(JSON.parse(String(writes[0]![1]?.body))).toMatchObject({ statusOverride: 'ongoing', resetBaseline: true })
    expect(JSON.parse(String(writes[1]![1]?.body))).toEqual({ operation: 'check' })
  })
  it('does not send mutations without every required permission', async () => {
    mocks.hasPermission.mockReturnValue(false)
    await render()
    await state.save()
    await state.update()
    expect(mocks.api.mock.calls.every(([, init]) => !init?.method)).toBe(true)
  })
  it('disables downloads when the provider download switch is off', async () => {
    mocks.api.mockResolvedValue(new Response(JSON.stringify({ ...response, downloadEnabled: false }), { status: 200 }))
    await render()
    expect(state.downloadDisabled.value).toBe(true)
    await state.check()
    await state.update()
    expect(mocks.api.mock.calls.every(([, init]) => !init?.method)).toBe(true)
  })
  it('does not queue an update after a failed settings save', async () => {
    await render()
    mocks.api.mockImplementation((_path, init) =>
      Promise.resolve(new Response(JSON.stringify(response), { status: init?.method === 'PUT' ? 400 : 200 })),
    )
    await state.check()
    expect(state.error.value).not.toBe('')
    expect(mocks.api.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })
  it('recovers polling after a transient failure and refreshes book data when a job finishes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const job = { id: 3, status: 'running', phase: 'checking', done: 0, total: null, error: null }
    mocks.api.mockResolvedValue(new Response(JSON.stringify({ ...response, job }), { status: 200 }))
    await render()
    mocks.api
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValue(new Response(JSON.stringify({ ...response, job: { ...job, status: 'completed' } }), { status: 200 }))
    await vi.advanceTimersByTimeAsync(3000)
    expect(state.error.value).not.toBe('')
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(state.revision.value).toBe(1)
    expect(state.error.value).toBe('')
    expect(state.active.value).toBe(false)
  })
})
