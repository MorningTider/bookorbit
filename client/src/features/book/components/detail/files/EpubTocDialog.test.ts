import { computed } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import EpubTocDialog from './EpubTocDialog.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof import('@/lib/api').api>() }))
vi.mock('@tanstack/vue-virtual', () => ({
  useVirtualizer: (options: { value: { count: number } }) =>
    computed(() => ({
      getVirtualItems: () => Array.from({ length: options.value.count }, (_, index) => ({ index, key: index, start: index * 112, size: 112 })),
      getTotalSize: () => options.value.count * 112,
    })),
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(message: string) => void>() } }))
beforeEach(() => {
  vi.mocked(api).mockReset()
  vi.mocked(api).mockResolvedValue(
    new Response(
      JSON.stringify({
        bookId: 7,
        fileId: 11,
        sha256: 'a'.repeat(64),
        entries: [
          { label: 'Book', href: 'a' },
          { label: 'Volume', href: 'b' },
          { label: 'Chapter', href: 'c' },
        ],
        suggestedGroups: [
          { index: 0, label: 'Book', level: 1 },
          { index: 1, label: 'Volume', level: 2 },
        ],
        suggestionSource: 'headings',
      }),
    ),
  )
})
describe('nested EPUB preview', () => {
  it('expands and collapses real chapter rows without saving or navigation', async () => {
    const wrapper = mount(EpubTocDialog, {
      props: { bookId: 7, fileId: 11 },
      global: { stubs: { DialogPortal: { template: '<div><slot /></div>' } } },
    })
    await flushPromises()
    expect(wrapper.find('button[aria-label="Expand Book"]').attributes('aria-expanded')).toBe('false')
    await wrapper.get('button[aria-label="Expand Book"]').trigger('click')
    await wrapper.get('button[aria-label="Expand Volume"]').trigger('click')
    expect(wrapper.findAll('span').some((node) => node.text() === 'Chapter')).toBe(true)
    await wrapper.get('button[aria-label="Collapse Book"]').trigger('click')
    expect(wrapper.find('button[aria-label="Collapse Volume"]').exists()).toBe(false)
    expect(api).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
