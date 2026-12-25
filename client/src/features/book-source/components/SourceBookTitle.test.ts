import type { GithubSourceCandidate } from '@bookorbit/types'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import SourceBookTitle from './SourceBookTitle.vue'

const book: GithubSourceCandidate = {
  id: 1,
  repositoryId: 1,
  repository: 'owner/books',
  repositoryLabel: '测试仓库',
  branch: 'main',
  rootPath: '古籍',
  path: '古籍/书 #1.epub',
  commitSha: 'a'.repeat(40),
  blobSha: null,
  sizeBytes: null,
  format: 'epub',
  title: '书 #1',
  filename: '书 #1.epub',
}

describe('GitHub source title', () => {
  it('links to the indexed commit and encodes each filename segment', () => {
    const wrapper = mount(SourceBookTitle, { props: { book }, global: { plugins: [i18n] } })
    const link = wrapper.get('a')
    expect(link.text()).toBe(book.title)
    expect(link.attributes('href')).toBe(`https://github.com/owner/books/blob/${book.commitSha}/%E5%8F%A4%E7%B1%8D/%E4%B9%A6%20%231.epub`)
    wrapper.unmount()
  })

  it.each([{ repository: 'owner/..' }, { repository: 'https://other.test/books' }, { path: '../books/test.epub' }, { commitSha: 'main' }])(
    'keeps the title as plain text if the snapshot is invalid (%o)',
    (invalid) => {
      const wrapper = mount(SourceBookTitle, { props: { book: { ...book, ...invalid } }, global: { plugins: [i18n] } })
      expect(wrapper.find('a').exists()).toBe(false)
      expect(wrapper.text()).toBe(book.title)
      wrapper.unmount()
    },
  )
})
