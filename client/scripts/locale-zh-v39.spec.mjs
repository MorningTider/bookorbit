// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { flattenCatalog, validateCatalogs } from './locale-catalog-validation.mjs'

const readCatalog = (locale) => flattenCatalog(JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8')))
const scopes = ['taxonomy.', 'jobsArea.', 'setupOverview.', 'aiArea.', 'settings.admin.ai.', 'bookDock.', 'settings.reader.bookDock.']

describe('Chinese translations for the 3.9 management pages', () => {
  const english = readCatalog('en')
  const chinese = readCatalog('zh')

  it('covers the full English catalog, including reading status messages', () => {
    expect([...english.keys()].filter((key) => !chinese.has(key))).toEqual([])
    expect(chinese.get('book.detail.details.readingNotStarted')).toBe('尚未开始')
    expect(chinese.get('book.detail.details.readingNotStartedHint')).toContain('阅读时长')
  })

  it.each(scopes)('covers every message in %s', (scope) => {
    const keys = [...english.keys()].filter((key) => key.startsWith(scope))
    expect(keys.length).toBeGreaterThan(0)
    expect(keys.filter((key) => !chinese.has(key))).toEqual([])
  })

  it('keeps message arguments and valid ICU branches', () => {
    expect(
      validateCatalogs({
        catalogs: new Map([
          ['en', english],
          ['zh', chinese],
        ]),
      }),
    ).toEqual([])
  })
})
