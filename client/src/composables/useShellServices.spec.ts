import { expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { Permission } from '@bookorbit/types'
import { useShellServices } from './useShellServices'

const user = ref<{ id: number; permissions: Permission[] } | null>(null)
const subscribe = vi.fn<(userId: number) => void>()
const disconnect = vi.fn<() => void>()
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/features/notifications/composables/useNotifications', () => ({ useNotifications: () => ({ subscribe, disconnect }) }))
vi.mock('@/features/command-palette/composables/useCommandPalette', () => ({
  useCommandPalette: () => ({ isOpen: ref(false), openPalette: vi.fn<() => void>() }),
}))
vi.mock('@/features/library/composables/useLibraryUploadEvents', () => ({
  useLibraryUploadEvents: () => ({ onLibraryUploadCompleted: () => vi.fn<() => void>() }),
}))
vi.mock('vue-router', () => ({ useRoute: () => ({}) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: vi.fn<(key: string) => string>() }) }))

it('subscribes only for the current eligible account and stops on a permission change or logout', () => {
  user.value = { id: 1, permissions: [Permission.NotificationAccess] }
  const shell = mount(
    defineComponent({
      setup() {
        useShellServices()
        return () => h('div')
      },
    }),
  )
  expect(subscribe).toHaveBeenCalledWith(1)
  user.value.permissions = [Permission.NotificationAccess, Permission.DemoRestricted]
  expect(disconnect).toHaveBeenCalledTimes(1)
  user.value = { id: 2, permissions: [Permission.NotificationAccess] }
  expect(subscribe).toHaveBeenLastCalledWith(2)
  user.value.permissions = []
  expect(disconnect).toHaveBeenCalledTimes(2)
  user.value.permissions = [Permission.NotificationAccess]
  user.value = null
  expect(disconnect).toHaveBeenCalledTimes(3)
  shell.unmount()
})
