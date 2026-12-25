import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import SerializationBadge from './SerializationBadge.vue'

const state = vi.hoisted(() => ({ current: null as unknown }))
const mocks = vi.hoisted(() => ({ push: vi.fn<(to: unknown) => void>(), api: vi.fn<typeof import('@/lib/api').api>() }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1 }) }) }))
vi.mock('../composables/useSerializationBadge', () => ({ useSerializationBadge: () => ref(state.current) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
beforeEach(() => {
  state.current = null
  vi.clearAllMocks()
})
describe('serialization badge priority', () => {
  it('opens the new chapter in preview mode only on an explicit click', async () => {
    state.current = { status: 'completed', unreadUpdate: true, fileId: 2 }
    mocks.api.mockResolvedValue(Response.json({ bookId: 1, fileId: 2, href: 'OPS/42.xhtml' }))
    const wrapper = mount(SerializationBadge, { props: { bookId: 1 } })
    expect(mocks.api).not.toHaveBeenCalled()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(mocks.api).toHaveBeenCalledWith('/api/v1/book-follows/1/update', expect.any(Object))
    expect(mocks.push).toHaveBeenCalledWith({
      name: 'reader',
      params: { bookId: 1, fileId: 2 },
      query: { mode: 'peek', format: 'epub', followHref: 'OPS/42.xhtml' },
    })
  })
  it.each([
    { fileId: 3, href: 'OPS/42.xhtml' },
    { fileId: 2, href: 'https://example.org/' },
    { fileId: 2, href: '../private' },
  ])('falls back to book details for a stale or invalid update %j', async (target) => {
    state.current = { status: 'ongoing', unreadUpdate: true, fileId: 2 }
    mocks.api.mockResolvedValue(Response.json({ bookId: 1, ...target }))
    const wrapper = mount(SerializationBadge, { props: { bookId: 1 } })
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(mocks.push).toHaveBeenCalledWith({ name: 'book-detail', params: { bookId: 1 } })
  })
  it('hides completed and unknown books without unread updates', () => {
    for (const status of ['completed', 'unknown']) {
      state.current = { status, unreadUpdate: false }
      const wrapper = mount(SerializationBadge, { props: { bookId: 1 } })
      expect(wrapper.find('[role="status"]').exists()).toBe(false)
    }
  })
  it('shows ongoing only until new chapters have been read', () => {
    state.current = { status: 'ongoing', unreadUpdate: false }
    expect(mount(SerializationBadge, { props: { bookId: 1 } }).text()).toBe('bookFollow.badgeOngoing')
  })
  it('prioritizes an update even when the last chapters complete the book', () => {
    for (const status of ['ongoing', 'completed']) {
      state.current = { status, unreadUpdate: true }
      const wrapper = mount(SerializationBadge, { props: { bookId: 1 } })
      expect(wrapper.text()).toBe('bookFollow.badgeUpdated')
      expect(wrapper.find('[role="status"]').classes()).toContain('left-2')
    }
  })
})
