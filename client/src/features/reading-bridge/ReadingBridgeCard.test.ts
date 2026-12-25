import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookDetail } from '@bookorbit/types'
import ReadingBridgeCard from './ReadingBridgeCard.vue'

const mock = vi.hoisted(() => ({ api: vi.fn<typeof import('@/lib/api').api>(), push: vi.fn<(to: unknown) => void>(), canGenerate: true }))
const user = ref({ id: 8 })
vi.mock('@/lib/api', () => ({ api: mock.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => mock.canGenerate }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mock.push }) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ locale: { value: 'zh' } }) }))

const epub = {
  id: 1,
  title: '测试',
  files: [{ id: 5, role: 'primary', format: 'epub' }],
  linkedBooks: [{ bookId: 2, title: '有声版', formats: ['m4b'] }],
} as unknown as BookDetail
const audio = {
  id: 2,
  title: '有声版',
  files: [{ id: 6, role: 'primary', format: 'm4b' }],
  linkedBooks: [{ bookId: 1, title: '测试', formats: ['epub'] }],
} as unknown as BookDetail
function card(book = epub) {
  const view = mount(ReadingBridgeCard, { props: { book } })
  const click = async (label: string) => {
    const target = view.findAll('button').find((button) => button.text().includes(label))
    expect(target).toBeDefined()
    await target!.trigger('click')
    await flushPromises()
  }
  return { view, click }
}
function response(value: unknown) {
  return new Response(JSON.stringify(value), { status: 200 })
}
beforeEach(() => {
  mock.api.mockReset()
  mock.push.mockReset()
  mock.canGenerate = true
  user.value = { id: 8 }
})

describe('ReadingBridgeCard', () => {
  it('does not request AI or chapters on page load and checks generator permission', () => {
    mock.canGenerate = false
    const { view } = card()
    expect(view.text()).not.toContain('生成已读回顾')
    expect(view.text()).toContain('接着读')
    expect(mock.api).not.toHaveBeenCalled()
    expect(card({ ...epub, linkedBooks: [] }).view.text()).toBe('')
  })
  it('submits only consent, displays connections, and clears the result when the user changes', async () => {
    const { view, click } = card()
    mock.api.mockResolvedValueOnce(
      response({
        outcome: 'ready',
        sectionCount: 2,
        summary: '甲遇见乙。',
        characters: ['甲', '乙'],
        relations: [{ from: '甲', to: '乙', label: '朋友' }],
      }),
    )
    await click('生成已读回顾')
    expect(mock.api).toHaveBeenCalledWith(
      '/api/v1/books/1/reading-bridge/5/recap',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ consent: true }) }),
    )
    expect(view.text()).toContain('甲遇见乙。')
    expect(view.text()).toContain('朋友')
    expect(view.findAll('line')).toHaveLength(1)
    user.value = { id: 12 }
    await flushPromises()
    expect(view.text()).not.toContain('甲遇见乙。')
  })
  it('discards an in-flight response from the previous account', async () => {
    let resolve!: (r: Response) => void
    mock.api.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done
        }),
    )
    const { click, view } = card()
    await click('生成已读回顾')
    user.value = { id: 15 }
    resolve(response({ outcome: 'ready', summary: '前一位读者', characters: [], relations: [] }))
    await flushPromises()
    expect(view.text()).not.toContain('前一位读者')
  })
  it('waits for confirmation before opening the matched timeline', async () => {
    const { click } = card()
    const chapter = { title: '起航', bookId: 2, fileId: 6, format: 'm4b', location: { at: 12000 } }
    mock.api.mockResolvedValueOnce(response({ sourceTitle: '起航', match: chapter, chapters: [chapter], total: 1 }))
    await click('接着听')
    expect(mock.api.mock.calls[0][0]).toContain('audioBookId=2&direction=listen')
    expect(mock.push).not.toHaveBeenCalled()
    await click('从章首打开')
    expect(mock.push).toHaveBeenCalledWith({ name: 'reader', params: { bookId: 2, fileId: 6 }, query: { format: 'm4b', at: '12000' } })
  })
  it('opens the linked EPUB only after a manual selection if the match is ambiguous', async () => {
    const { click, view } = card(audio)
    const chapter = { title: '归来', bookId: 1, fileId: 5, format: 'epub', location: { cfi: 'epubcfi(/6/4!/4)' } }
    mock.api.mockResolvedValueOnce(response(epub)).mockResolvedValueOnce(response({ sourceTitle: null, match: null, chapters: [chapter], total: 1 }))
    await click('接着读')
    expect(mock.api.mock.calls[0][0]).toBe('/api/v1/books/1')
    expect(mock.api.mock.calls[1][0]).toContain('/api/v1/books/1/reading-bridge/5/chapters?audioBookId=2&direction=read')
    expect(view.text()).toContain('原进度已保留')
    expect(mock.push).not.toHaveBeenCalled()
    await click('归来')
    expect(mock.push).toHaveBeenCalledWith({ name: 'reader', params: { bookId: 1, fileId: 5 }, query: { format: 'epub', cfi: 'epubcfi(/6/4!/4)' } })
  })
})
