import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n'
import { api } from '@/lib/api'
import { useBookUpload } from '@/features/library/composables/useBookUpload'
import { useAddBookFile } from '@/features/book/composables/useAddBookFile'
import MaintenanceSettings from '../MaintenanceSettings.vue'

vi.mock('@/lib/api', () => ({
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
  getValidToken: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
}))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ isSuperuser: ref(true) }),
}))
vi.mock('@/features/migration/lib/migration-api', () => ({
  getWorkflowState: vi.fn<() => Promise<{ active: null }>>().mockResolvedValue({ active: null }),
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() } }))

const mockApi = vi.mocked(api)
let wrapper: VueWrapper

function makeFile(sizeMb: number): File {
  const file = new File(['audio'], 'audiobook.m4b')
  Object.defineProperty(file, 'size', { value: sizeMb * 1024 * 1024 })
  return file
}

async function mountSettings() {
  wrapper = mount(MaintenanceSettings, {
    global: { stubs: { MigrationModal: true, SettingsPageHeader: true, ToggleSwitch: true } },
  })
  await flushPromises()
}

describe('MaintenanceSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    i18n.global.locale.value = 'en'
    mockApi.mockResolvedValue(new Response(JSON.stringify([{ key: 'max_upload_size_mb', value: '1' }])))
  })

  afterEach(() => wrapper?.unmount())

  it('omits the retired upload limit even when an old setting exists', async () => {
    await mountSettings()
    expect(mockApi).toHaveBeenCalledWith('/api/v1/app-settings')
    expect(wrapper.find('input[type="number"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Maximum upload file size')
  })

  it.each([
    ['library uploads', useBookUpload],
    ['additional book files', useAddBookFile],
  ] as const)('ignores the old setting for %s', async (_name, useUpload) => {
    await mountSettings()
    const upload = useUpload()
    upload.addFiles([makeFile(8192)])
    expect(upload.files.value[0]).toMatchObject({ status: 'pending', validationError: false })
  })
})
