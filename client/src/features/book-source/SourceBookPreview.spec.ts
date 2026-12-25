import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { i18n, setI18nLocale } from '@/i18n'
import { fanqieTitleMatch, type MetadataCandidate } from '@bookorbit/types'
import { api } from '@/lib/api'
import { fanqieSourceId } from './composables/useFanqiePreview'
import SourceBookPreview from './SourceBookPreview.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof import('@/lib/api').api>() }))
const target: MetadataCandidate = {
  provider: 'fanqie',
  providerId: '7166580408522378292',
  title: '天师在此，奇门风水震天下',
  authors: ['大茄子'],
  description: '【已改变多部短剧：风水天师、奇门风水大天师、天师在此，奇门风水震天下、民间风水师笔记等】',
  fanqie: { score: 8.5, status: 'completed' },
}
describe('SourceBookPreview', () => {
  it.each(['民间风水师笔记', '奇门风水大天师', '民间风水师笔记（奇门风水大天师）'])(
    'shows %s together with the actual source identity and details',
    async (query) => {
      await setI18nLocale('zh')
      vi.mocked(api).mockResolvedValueOnce(
        Response.json({
          ...target,
          genres: ['悬疑', '风水秘术'],
          fanqie: { words: 6313370, chapterCount: 2968, readers: 185617, latestChapter: '第 2968 章 大结局' },
        }),
      )
      const wrapper = mount(SourceBookPreview, { props: { book: target, query, featured: true }, global: { plugins: [i18n] } })
      await flushPromises()
      expect(wrapper.get('h3').text()).toBe(query)
      for (const text of [target.title, '大茄子', '已完结', '简介关联名', '631.3万', '18.5万', '8.5', '风水秘术', '第 2968 章 大结局'])
        expect(wrapper.text()).toContain(text)
      expect(wrapper.findAll('a')).toHaveLength(1)
      const link = wrapper.get('h3 a')
      expect(link.text()).toBe(query)
      expect(link.attributes()).toMatchObject({
        href: 'https://fanqienovel.com/page/' + target.providerId,
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': query + ' · 在新标签页打开原书',
      })
      expect(link.find('svg').exists()).toBe(true)
      expect(api).toHaveBeenLastCalledWith('/api/v1/book-sources/fanqie/' + target.providerId + '/preview', expect.anything())
      wrapper.unmount()
    },
  )
  it('builds Qidian title links from the numeric identity and leaves invalid IDs unlinked', async () => {
    const book: MetadataCandidate = { provider: 'qidian', providerId: '101', title: '标题', sourceUrl: 'https://other.test/book/101/' }
    const wrapper = mount(SourceBookPreview, { props: { book }, global: { plugins: [i18n] } })
    expect(wrapper.get('h3 a').attributes('href')).toBe('https://www.qidian.com/book/101/')
    for (const provider of ['qidian', 'fanqie'] as const) {
      await wrapper.setProps({ book: { ...book, provider, providerId: '7166580408522378292/../bad' } })
      expect(wrapper.find('a').exists()).toBe(false)
      expect(wrapper.get('h3').text()).toBe(book.title)
    }
    wrapper.unmount()
  })
  it('does not label a passing mention as a book alias or send an arbitrary URL', () => {
    expect(fanqieTitleMatch(target, '民间风水笔记(奇门风水大天师)')).toMatchObject({ heading: '奇门风水大天师', relatedHit: true, exact: false })
    expect(fanqieTitleMatch({ ...target, description: '作者自称奇门风水大天师' }, '奇门风水大天师').score).toBe(0)
    expect(fanqieTitleMatch({ ...target, description: '【曾用名：前书名】' }, '前书名').score).toBe(4)
    expect(fanqieSourceId('https://other.test/page/7166580408522378292')).toBeUndefined()
    expect(fanqieSourceId('https://fanqienovel.com/page/7166580408522378292?from=app')).toBe(target.providerId)
  })
  it('loads other details on demand and ignores a response for a different book', async () => {
    await setI18nLocale('zh')
    vi.mocked(api)
      .mockClear()
      .mockResolvedValueOnce(Response.json({ ...target, providerId: '1234567890123', fanqie: { words: 99 } }))
    const wrapper = mount(SourceBookPreview, { props: { book: target, query: '民间风水师' }, global: { plugins: [i18n] } })
    expect(api).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('民间风水师笔记')
    await wrapper.get('button:not([aria-expanded])').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('重试加载详情')
    expect(wrapper.text()).not.toContain('字数')
    expect(wrapper.text()).toContain(target.title)
    wrapper.unmount()
  })
  it('shows the full title, author and synopsis and supports expansion and failed covers', async () => {
    await setI18nLocale('zh')
    const wrapper = mount(SourceBookPreview, {
      props: {
        book: {
          provider: 'fanqie',
          providerId: '6982529841564224526',
          title: '我在精神病院学斩神',
          authors: ['三九音域'],
          description: '完整简介',
          coverUrl: 'https://p6-novel.byteimg.com/cover.jpg',
        },
      },
      global: { plugins: [i18n] },
    })
    expect(wrapper.text()).toContain('我在精神病院学斩神')
    expect(wrapper.text()).toContain('三九音域')
    expect(wrapper.text()).toContain('完整简介')
    expect(wrapper.get('button').attributes('aria-expanded')).toBe('false')
    await wrapper.get('button').trigger('click')
    expect(wrapper.get('button').attributes('aria-expanded')).toBe('true')
    await wrapper.get('img').trigger('error')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain('完整简介')
  })
})
