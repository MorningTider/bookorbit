import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { useRecoveryShelf } from './useRecoveryShelf'
const auth = vi.hoisted(() => ({ manager: true, demo: false }))
vi.mock('@/lib/api', () => ({ api: vi.fn<typeof import('@/lib/api').api>() }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => auth.manager, isDemoRestrictedAccount: { value: auth.demo } }),
}))
const base = '/api/v1/maintenance/recovery'
const page = { enabled: false, next: '23', items: [] }
async function setup() {
  let state!: ReturnType<typeof useRecoveryShelf>
  const wrapper = mount(
    defineComponent({
      setup() {
        state = useRecoveryShelf()
        return () => h('div')
      },
    }),
  )
  await flushPromises()
  return { state, wrapper }
}
describe('file recovery shelf', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    auth.manager = true
    auth.demo = false
  })
  it('scopes list, preferences, preview and confirmation to the server contract', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ enabled: true }))
      .mockResolvedValueOnce(Response.json({ ...page, next: null }))
      .mockResolvedValueOnce(Response.json({ id: 'abc', allowed: true, action: 'delete' }))
      .mockResolvedValueOnce(Response.json({ restored: true }))
      .mockResolvedValueOnce(Response.json({ ...page, next: null }))
    const { state, wrapper } = await setup()
    expect(state.page.value).toEqual(page)
    await state.toggle()
    expect(api).toHaveBeenLastCalledWith(base + '/preferences', expect.objectContaining({ method: 'PUT', body: '{"enabled":true}' }))
    expect(state.page.value?.enabled).toBe(true)
    await state.next()
    expect(api).toHaveBeenLastCalledWith(base + '?before=23', undefined)
    await state.inspect('abc')
    expect(api).toHaveBeenLastCalledWith(base + '/abc/preview', undefined)
    await Promise.all([state.restore(), state.restore()])
    expect(api).toHaveBeenNthCalledWith(5, base + '/abc/restore', { method: 'POST' })
    expect(api).toHaveBeenCalledTimes(6)
    expect(state.message.value).toBe('recovered')
    expect(state.preview.value).toBeUndefined()
    wrapper.unmount()
  })
  it('rejects occupied targets and requires a fresh preview after a conflict', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(Response.json({ id: 'a', allowed: false, reason: 'occupied' }))
      .mockResolvedValueOnce(Response.json({ id: 'b', allowed: true }))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
    const { state, wrapper } = await setup()
    await state.inspect('a')
    await state.restore()
    expect(api).toHaveBeenCalledTimes(2)
    await state.inspect('b')
    await state.restore()
    expect(state.error.value).toBe('stale')
    await state.restore()
    expect(api).toHaveBeenCalledTimes(4)
    wrapper.unmount()
  })
  it('does not load for non-managers or write from demo accounts', async () => {
    auth.manager = false
    const { wrapper } = await setup()
    expect(api).not.toHaveBeenCalled()
    wrapper.unmount()
    auth.manager = true
    auth.demo = true
    vi.mocked(api).mockResolvedValueOnce(Response.json(page))
    const demo = await setup()
    await demo.state.toggle()
    expect(api).toHaveBeenCalledTimes(1)
    demo.wrapper.unmount()
  })
})
