import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n, setI18nLocale } from '@/i18n'
import { Permission } from '@bookorbit/types'
import LibraryImportClassification from './LibraryImportClassification.vue'
const access = vi.hoisted(() => vi.fn<(name: string) => boolean>())
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: access }) }))
const global = { plugins: [i18n] }
describe('Library import classification', () => {
  beforeEach(async () => {
    access.mockReturnValue(true)
    await setI18nLocale('zh')
  })
  it('requires both library administration and metadata editing, and pauses for read-only libraries', () => {
    access.mockImplementation((key) => key === Permission.ManageLibraries)
    expect(mount(LibraryImportClassification, { global, props: { modelValue: [] } }).text()).toBe('')
    access.mockReturnValue(true)
    const view = mount(LibraryImportClassification, { global, props: { modelValue: [], readOnly: true } })
    expect(view.text()).toContain('只读书库')
    expect(view.find('input').exists()).toBe(false)
  })
  it('adds validated, trimmed and deduplicated rules and lets the user remove them explicitly', async () => {
    const view = mount(LibraryImportClassification, { global, props: { modelValue: [] } })
    const add = view.findAll('button').at(-1)!
    expect(add.attributes('disabled')).toBeDefined()
    await view.get('input[aria-label="包含"]').setValue(' 科幻 ')
    expect(add.attributes('disabled')).toBeDefined()
    await view.get('input[aria-label="补充分类"]').setValue('小说, 冒险、小说')
    await view.get('input[aria-label="添加标签"]').setValue('推荐，已购')
    await view.get('input[aria-label="补充系列"]').setValue('行星')
    await add.trigger('click')
    const rule = { field: 'title' as const, contains: '科幻', genres: ['小说', '冒险'], tags: ['推荐', '已购'], series: '行星' }
    expect(view.emitted('update:modelValue')?.[0]).toEqual([[rule]])
    await view.setProps({ modelValue: [rule] })
    await view
      .findAll('button')
      .find((btn) => btn.text() === '移除')!
      .trigger('click')
    expect(view.emitted('update:modelValue')?.[1]).toEqual([[]])
  })
})
