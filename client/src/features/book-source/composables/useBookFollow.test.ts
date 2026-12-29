import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { BookFollowResponse } from '@bookorbit/types'
import { i18n } from '@/i18n'
import BookFollowCard from '../components/BookFollowCard.vue'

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
function render(withCard = false) {
  wrapper = mount(
    defineComponent({
      setup() {
        state = useBookFollow(ref(10))
        return () => (withCard ? h(BookFollowCard, { state, editable: true }) : h('div'))
      },
    }),
    { global: { plugins: [i18n], stubs: { RouterLink: true, ChoiceSelect: true } } },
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
  it.each([
    ['chapter-duplicate:3:6', '3 and 6'],
    ['chapter-empty:3', 'Entry 3'],
    ['chapter-image:9', 'Entry 9'],
    ['上次任务中断，请检查文件后重新发起', 'backup'],
    ['写入结果未确认，请核对原书与备份', 'backup'],
    ['文件已有不同的原始来源，需要核对后关联', 'original'],
  ])('explains how to handle %s and preserves the mapping', async (reviewReason, expected) => {
    const follow = { fileId: 20, sourceBookId: response.candidates[0]!.sourceBookId, reviewReason, autoEnabled: false }
    mocks.api.mockImplementation(async () => Response.json({ ...response, follow }))
    await render()
    expect(state.reviewMessage.value).toContain(expected)
    expect(state.keepMapping.value).toBe(true)
    expect(state.canResume.value).toBe(false)
  })
  it('still warns about an uncertain write after a later request fails, and requires review before enabling updates', async () => {
    const follow = {
      fileId: 20,
      sourceBookId: response.candidates[0]!.sourceBookId,
      sourceStatus: 'ongoing',
      reviewReason: '写入结果未确认，请核对原书与备份',
      statusOverride: null,
      autoEnabled: false,
    }
    const job = { status: 'failed', error: '番茄目录访问失败 (HTTP 445)' }
    mocks.api.mockImplementation(async () => Response.json({ ...response, follow, job }))
    await render(true)
    const alert = wrapper!.get('[role="alert"]').text()
    expect(alert).toContain('HTTP 445')
    expect(alert).toContain('backup')
    expect(state.autoDisabled.value).toBe(true)
    state.statusOverride.value = 'ongoing'
    expect(state.canAuto.value).toBe(false)
    expect(state.checkDisabled.value).toBe(false)
    await state.check()
    const settings = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(settings?.[1]?.body))).toMatchObject({ autoEnabled: false, statusOverride: 'ongoing' })
  })
  it('keeps the import request pending on a plain retry and lets the user cancel it with an explicit save', async () => {
    const follow = {
      fileId: 20,
      sourceBookId: response.candidates[0]!.sourceBookId,
      sourceStatus: 'unknown',
      statusOverride: null,
      autoEnabled: false,
      activateAfterCheck: true,
      nextCheckAt: '2026-01-01T03:15:00Z',
    }
    const job = { id: 1, status: 'failed', error: '番茄目录访问失败 (HTTP 445)' }
    mocks.api.mockImplementation(async () => Response.json({ ...response, follow, job }))
    await render(true)
    expect(wrapper!.get('time').attributes('datetime')).toBe(follow.nextCheckAt)
    expect(wrapper!.text()).toContain('Automatic updates are pending')
    await state.check()
    const writes = mocks.api.mock.calls.filter(([, init]) => init?.method)
    expect(writes.map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body))])).toEqual([
      ['/api/v1/books/10/follow/jobs', 'POST', { operation: 'check' }],
    ])
    await state.save()
    const settings = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(settings?.[1]?.body))).toEqual({
      fileId: 20,
      sourceBookId: follow.sourceBookId,
      statusOverride: null,
      autoEnabled: false,
    })
  })
  it('saves a changed target before checking, even if the original source needs review', async () => {
    const follow = {
      fileId: 20,
      sourceBookId: response.candidates[0]!.sourceBookId,
      sourceStatus: 'unknown',
      reviewReason: 'chapter-changed',
      statusOverride: null,
      autoEnabled: false,
    }
    const replacement = { sourceBookId: '9876543210123456' }
    mocks.api.mockImplementation(async () => Response.json({ ...response, follow, candidates: [...response.candidates, replacement] }))
    await render()
    state.sourceBookId.value = replacement.sourceBookId
    await state.check()
    const writes = mocks.api.mock.calls.filter(([, init]) => init?.method)
    expect(writes.map(([, init]) => init?.method)).toEqual(['PUT', 'POST'])
    expect(JSON.parse(String(writes[0]![1]?.body))).toMatchObject({ sourceBookId: replacement.sourceBookId, autoEnabled: false })
  })
  it('keeps pending changes across a scheduled refresh and saves them before a check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const follow = {
      fileId: 20,
      sourceBookId: response.candidates[0]!.sourceBookId,
      sourceStatus: 'ongoing',
      statusOverride: null,
      autoEnabled: true,
    }
    mocks.api.mockImplementation(async () => Response.json({ ...response, follow }))
    await render()
    state.autoEnabled.value = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.autoEnabled.value).toBe(false)
    await state.check()
    const writes = mocks.api.mock.calls.filter(([, init]) => init?.method)
    expect(writes.map(([, init]) => init?.method)).toEqual(['PUT', 'POST'])
    expect(JSON.parse(String(writes[0]![1]?.body))).toMatchObject({ autoEnabled: false })
  })
  it.each([true, false])('shows the persisted check time and only shows the next date for active subscriptions (enabled=%s)', async (autoEnabled) => {
    const follow = {
      fileId: 20,
      sourceBookId: response.candidates[0]!.sourceBookId,
      sourceStatus: 'ongoing',
      effectiveStatus: 'ongoing',
      chapterCount: 4,
      autoEnabled,
      checkedAt: '2026-01-01T03:00:00Z',
      nextCheckAt: '2026-01-01T03:15:00Z',
      reviewReason: 'chapter-changed',
    }
    const job = { status: 'failed', error: '服务暂不可用' }
    mocks.api.mockResolvedValue(Response.json({ ...response, follow, job }))
    await render(true)
    expect(wrapper!.findAll('time').map((node) => node.attributes('datetime'))).toEqual(
      autoEnabled ? [follow.checkedAt, follow.nextCheckAt] : [follow.checkedAt],
    )
    expect(wrapper!.get('[role="alert"]').text()).toContain(job.error)
  })
  it.each(['chapter-changed', 'chapter-changed:456', 'catalog-shrank:10'])('keeps a verified mapping when rechecking %s', async (reviewReason) => {
    const follow = {
      fileId: 20,
      sourceBookId: response.candidates[0]!.sourceBookId,
      reviewReason,
      chapterCount: 458,
      sourceStatus: 'ongoing',
      autoEnabled: false,
    }
    mocks.api.mockImplementation(async () => Response.json({ ...response, follow }))
    await render()
    expect(state.keepMapping.value).toBe(true)
    expect(state.reviewMessage.value).not.toContain(reviewReason)
    expect(state.reviewMessage.value).toContain(reviewReason.split(':')[1] ?? 'Check for updates')
    await state.recheck()
    expect(mocks.api.mock.calls.flatMap(([, init]) => init?.method ?? [])).toEqual(['POST'])
  })
  it.each(['chapter-changed', '新增章节正文与来源字数不符，可能为预览或不完整内容，未更新原文件', '下载期间源目录已变化，请重新检查'])(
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
      expect(state.reviewMessage.value?.includes('catalogue changed')).toBe(reviewReason.startsWith('下载期间'))
      state.fileId.value = '21'
      expect(state.canResume.value).toBe(false)
      state.fileId.value = '20'
      await state.resume()
      const write = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
      expect(JSON.parse(String(write?.[1]?.body))).toEqual({ fileId: 20, sourceBookId: follow.sourceBookId, autoEnabled: true, statusOverride: null })
    },
  )
  it.each(['新增目录包含受限章节，未更新原文件', '上次任务中断，请检查文件后重新发起', 'chapter-length:488:2364:2360', '账号已停用'])(
    'does not clear the mapping or skip review when retrying %s',
    async (reviewReason) => {
      const follow = {
        reviewReason,
        fileId: 20,
        sourceBookId: response.candidates[0]!.sourceBookId,
        chapterCount: 458,
        availableChapters: 1,
        sourceStatus: 'ongoing',
        autoEnabled: false,
      }
      mocks.api.mockImplementation(() => Promise.resolve(Response.json({ ...response, follow })))
      await render()
      expect(state.keepMapping.value).toBe(true)
      expect(state.canResume.value).toBe(false)
      expect(state.downloadDisabled.value).toBe(true)
      await state.update()
      expect(mocks.api.mock.calls.every(([, init]) => !init?.method)).toBe(true)
      await state.recheck()
      const writes = mocks.api.mock.calls.filter(([, init]) => init?.method)
      expect(writes.map(([, init]) => init?.method)).toEqual(['POST'])
      expect(JSON.parse(String(writes[0]![1]?.body))).toEqual({ operation: 'check' })
    },
  )
  it.each([
    { autoEnabled: true, availableChapters: 1, keepEnabled: true },
    { autoEnabled: false, availableChapters: 1, keepEnabled: false },
    { autoEnabled: true, availableChapters: 0, keepEnabled: false },
  ])('keeps automatic final updates only for the original active subscription %j', async ({ autoEnabled, availableChapters, keepEnabled }) => {
    const follow = {
      fileId: 20,
      sourceBookId: response.candidates[0]!.sourceBookId,
      sourceStatus: 'completed',
      statusOverride: null,
      autoEnabled,
      availableChapters,
    }
    mocks.api.mockImplementation(() => Promise.resolve(Response.json({ ...response, follow })))
    await render()
    expect(state.canAuto.value).toBe(keepEnabled)
    state.fileId.value = '21'
    expect(state.canAuto.value).toBe(false)
    state.fileId.value = '20'
    state.statusOverride.value = 'completed'
    expect(state.canAuto.value).toBe(false)
    state.statusOverride.value = 'source'
    await state.save()
    const settings = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(settings?.[1]?.body)).autoEnabled).toBe(keepEnabled)
  })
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
  it.each(['本地文件发生变化，请重新核对目录映射', 'missing-baseline'])(
    'only resets chapter mapping on explicit local recheck for %s',
    async (reviewReason) => {
      const follow = { reviewReason, fileId: 20, sourceBookId: response.candidates[0]!.sourceBookId, sourceStatus: 'ongoing', autoEnabled: false }
      mocks.api.mockImplementation(() => Promise.resolve(Response.json({ ...response, follow })))
      await render()
      expect(state.keepMapping.value).toBe(false)
      await state.check()
      expect(mocks.api.mock.calls.flatMap(([, init]) => init?.method ?? [])).toEqual(['POST'])
      mocks.api.mockClear()
      await state.recheck()
      const settings = mocks.api.mock.calls.find(([, init]) => init?.method === 'PUT')
      expect(JSON.parse(String(settings?.[1]?.body))).toMatchObject({ resetBaseline: true })
      mocks.api.mockClear()
      state.statusOverride.value = 'ongoing'
      state.autoEnabled.value = true
      await state.recheck()
      const writes = mocks.api.mock.calls.filter(([, init]) => init?.method)
      expect(JSON.parse(String(writes[0]![1]?.body))).toMatchObject({ statusOverride: 'ongoing', resetBaseline: true })
      expect(JSON.parse(String(writes[1]![1]?.body))).toEqual({ operation: 'check' })
    },
  )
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
