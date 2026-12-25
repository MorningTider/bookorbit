import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { closeReadingAlerts, showReadingAlert } from './desktop'
import ReadingSubscriptions from './ReadingSubscriptions.vue'
import ReadingSubscribeButton from './ReadingSubscribeButton.vue'
const mocks = vi.hoisted(() => ({ api: vi.fn<typeof import('@/lib/api').api>(), hasPermission: vi.fn<(value: string) => boolean>() }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: mocks.hasPermission, isDemoRestrictedAccount: ref(false) }),
}))
const options = { updates: true, completions: true, failures: true, newBooks: true, digest: false, digestEmail: false, desktop: false, inApp: true }
beforeEach(() => {
  mocks.hasPermission.mockReturnValue(true)
  mocks.api.mockReset()
})
afterEach(() => {
  closeReadingAlerts()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
describe('reading subscriptions', () => {
  it('hides controls and sends no request when notification access is absent', () => {
    mocks.hasPermission.mockReturnValue(false)
    expect(
      mount(ReadingSubscribeButton, { props: { kind: 'series', targetId: 10 } })
        .find('button')
        .exists(),
    ).toBe(false)
    expect(mount(ReadingSubscriptions).find('details').exists()).toBe(false)
    expect(mocks.api).not.toHaveBeenCalled()
  })
  it('loads a target afresh when navigating and uses the correct subscribe and unsubscribe paths', async () => {
    mocks.api.mockImplementation(async (_url, init) => Response.json({ subscribed: init?.method === 'PUT' }))
    const wrapper = mount(ReadingSubscribeButton, { props: { kind: 'author', targetId: 10 } })
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.get('button').attributes('aria-pressed')).toBe('true')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    await wrapper.setProps({ kind: 'series', targetId: 20 })
    await flushPromises()
    expect(mocks.api.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/v1/reading-subscriptions/author/10', 'GET'],
      ['/api/v1/reading-subscriptions/author/10', 'PUT'],
      ['/api/v1/reading-subscriptions/author/10', 'DELETE'],
      ['/api/v1/reading-subscriptions/series/20', 'GET'],
    ])
    wrapper.unmount()
  })
  it('only requests browser permission on save and does not persist denied desktop settings', async () => {
    const requestPermission = vi.fn<() => Promise<NotificationPermission>>().mockResolvedValue('denied')
    vi.stubGlobal('Notification', { permission: 'default', requestPermission })
    mocks.api.mockResolvedValueOnce(Response.json({ items: [], total: 0, options, emailAvailable: false }))
    const wrapper = mount(ReadingSubscriptions)
    const details = wrapper.get('details')
    details.element.open = true
    await details.trigger('toggle')
    await flushPromises()
    const checkboxes = wrapper.findAll('input')
    await checkboxes.at(-1)!.setValue(true)
    expect(requestPermission).not.toHaveBeenCalled()
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(mocks.api).toHaveBeenCalledTimes(1)
    expect(wrapper.get('[role=alert]').text()).not.toBe('')
    await checkboxes.at(-1)!.setValue(false)
    mocks.api.mockResolvedValueOnce(Response.json(options))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.api).toHaveBeenLastCalledWith(
      '/api/v1/reading-subscriptions/alerts',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify(options) }),
    )
    wrapper.unmount()
  })
  it('keeps notifications scoped to an active viewer and closes them on logout', () => {
    vi.useFakeTimers()
    const open = vi.fn<(...args: unknown[]) => void>()
    const close = vi.fn<() => void>()
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted'
        constructor(...args: unknown[]) {
          open(...args)
        }
        close = close
      },
    )
    const event = { userId: 1, key: 'job:101' }
    showReadingAlert(undefined, event)
    showReadingAlert(2, event)
    expect(open).not.toHaveBeenCalled()
    showReadingAlert(1, event)
    expect(open).toHaveBeenCalledWith('BookOrbit', expect.objectContaining({ tag: 'bookorbit-1-job:101' }))
    closeReadingAlerts()
    vi.runAllTimers()
    expect(close).toHaveBeenCalledTimes(1)
  })
  it('unchecks email with the digest and closes active desktop alerts when that channel is disabled', async () => {
    const saved = { ...options, digest: true, digestEmail: true, desktop: true }
    mocks.api.mockResolvedValueOnce(Response.json({ items: [], total: 0, options: saved, emailAvailable: true }))
    const wrapper = mount(ReadingSubscriptions)
    const details = wrapper.get('details')
    details.element.open = true
    await details.trigger('toggle')
    await flushPromises()
    const close = vi.fn<() => void>()
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted'
        close = close
      },
    )
    showReadingAlert(2, { userId: 2, key: 'job:20' })
    const labels = wrapper.findAll('label')
    const checkbox = (label: string) => labels.find((item) => item.text() === label)!.get('input')
    await checkbox('更新日报').setValue(false)
    expect(checkbox('邮件日报').element.checked).toBe(false)
    await checkbox('浏览器通知').setValue(false)
    mocks.api.mockResolvedValueOnce(Response.json(options))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.api).toHaveBeenLastCalledWith(
      '/api/v1/reading-subscriptions/alerts',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify(options) }),
    )
    expect(close).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})
