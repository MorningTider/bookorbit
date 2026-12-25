import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n, setI18nLocale } from '@/i18n'
import type { MetadataCandidate, SourceCatalogPage } from '@bookorbit/types'
import { api } from '@/lib/api'
import { aggregateSourceResults, sourceFilters, sourceMatchesFilter, sourceImportCandidates } from '../composables/source-discovery'
import SourceCatalogPreview from './SourceCatalogPreview.vue'
import SourceHealthCheck from './SourceHealthCheck.vue'
import SourceFilterBar from './SourceFilterBar.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof import('@/lib/api').api>() }))
const book: MetadataCandidate = {
  provider: 'fanqie',
  providerId: '7166580408522378292',
  title: '网页书名',
  authors: ['大茄子'],
  fanqie: { status: 'ongoing' },
}
const global = { plugins: [i18n] }
describe('Novel source discovery', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await setI18nLocale('zh')
  })
  it('keeps books with different identities and merges alternate names within a single source', () => {
    const rows = aggregateSourceResults(
      [book, { ...book, title: '别名' }, { ...book, provider: 'qidian', fanqie: undefined }, { ...book, providerId: '8', authors: ['大茄子二'] }],
      '别名',
      '大茄子',
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]?.fanqie?.aliases).toEqual(['别名'])
    expect(sourceImportCandidates(rows, []).map((row) => row.key)).toEqual(['fanqie:' + book.providerId, 'qidian:' + book.providerId])
    expect(sourceMatchesFilter(book, { ...sourceFilters(), serialization: 'ongoing' })).toBe(true)
    expect(sourceMatchesFilter(book, { ...sourceFilters(), provider: 'qidian' })).toBe(false)
    expect(sourceMatchesFilter(book, { ...sourceFilters(), library: 'inLibrary' })).toBe(false)
  })
  it('uses themed filters and offers a reset after selecting a provider', async () => {
    const view = mount(SourceFilterBar, {
      global,
      props: { modelValue: { ...sourceFilters(), provider: 'qidian' }, sources: ['fanqie', 'qidian'], github: true, canCheck: false },
    })
    expect(view.find('select').exists()).toBe(false)
    await view
      .findAll('button')
      .find((button) => button.text().includes('重置筛选'))!
      .trigger('click')
    expect(view.emitted('reset')).toHaveLength(1)
  })
  it('loads only on demand and offers reader links for public chapters on the official host', async () => {
    const page: SourceCatalogPage = {
      title: '网页书名',
      total: 43,
      offset: 0,
      nextOffset: 40,
      excluded: 1,
      webLocked: 1,
      chapters: [
        { id: '1', title: '开篇', access: 'public', sampleUrl: 'https://fanqienovel.com/reader/1' },
        { id: '2', title: '受限章节', access: 'restricted', sampleUrl: 'https://fanqienovel.com/reader/2' },
        { id: '3', title: '锁定', access: 'web-locked' },
        { id: '4', title: '错误地址', access: 'public', sampleUrl: 'https://other.invalid/read/4' },
      ],
    }
    const view = mount(SourceCatalogPreview, { global, props: { book } })
    expect(api).not.toHaveBeenCalled()
    vi.mocked(api).mockResolvedValueOnce(Response.json(page))
    await view.get('button').trigger('click')
    await flushPromises()
    expect(view.text()).toContain('共 43 章，公开 41 章')
    expect(view.findAll('a')).toHaveLength(1)
    expect(view.get('a').attributes()).toMatchObject({ href: 'https://fanqienovel.com/reader/1', target: '_blank', rel: 'noopener noreferrer' })
    vi.mocked(api).mockResolvedValueOnce(
      Response.json({ ...page, offset: 40, nextOffset: null, chapters: [{ id: '43', title: '结尾', access: 'restricted' }] }),
    )
    await view.findAll('button').at(-1)!.trigger('click')
    await flushPromises()
    expect(api).toHaveBeenLastCalledWith('/api/v1/book-sources/fanqie/' + book.providerId + '/catalog?offset=40', expect.anything())
    expect(view.text()).toContain('结尾')
    vi.mocked(api).mockResolvedValueOnce(Response.json(page))
    await view.findAll('button').at(-2)!.trigger('click')
    await flushPromises()
    expect(view.text()).toContain('开篇')
  })
  it('distinguishes search health from the downloader and local index', async () => {
    const view = mount(SourceHealthCheck, { global })
    expect(api).not.toHaveBeenCalled()
    vi.mocked(api).mockResolvedValueOnce(
      Response.json([
        { source: 'fanqie', state: 'available', downloader: 'unavailable' },
        { source: 'github', state: 'unconfigured' },
      ]),
    )
    await view.get('button').trigger('click')
    await flushPromises()
    expect(api).toHaveBeenCalledWith('/api/v1/book-sources/health', expect.anything())
    expect(view.text()).toContain('番茄下载器 · 暂不可用')
    expect(view.text()).toContain('GitHub 本地索引 · 未就绪')
  })
})
