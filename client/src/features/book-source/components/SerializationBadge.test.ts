import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import SerializationBadge from './SerializationBadge.vue'

const state = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1 }) }) }))
vi.mock('../composables/useSerializationBadge', () => ({ useSerializationBadge: () => ref(state.current) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
beforeEach(() => {
  state.current = null
})
describe('serialization badge priority', () => {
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
      const wrapper = mount(SerializationBadge, { props: { bookId: 1, insetForEdit: true } })
      expect(wrapper.text()).toBe('bookFollow.badgeUpdated')
      expect(wrapper.find('[role="status"]').classes()).toContain('right-12')
    }
  })
})
