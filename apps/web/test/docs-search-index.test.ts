// @vitest-environment node
/* oxlint-disable effect/noNodeBuiltinImport -- These build-time checks verify generated assets against the public routes. */
import { readFileSync } from 'node:fs'
import { deLocalizeUrl, localizeUrl } from '@b2b-saas-starter/i18n/runtime'
import { expect, it } from 'vite-plus/test'
import { docsRelativePath } from '../scripts/docs-search-index'
import articles from 'virtual:docs-search'

it('uses slash-separated article paths for native and Vite watcher paths', () => {
  const root = String.raw`C:\site\content\docs`
  const file = 'getting-started/quickstart.mdx'
  expect(
    docsRelativePath(
      root,
      String.raw`C:\site\content\docs\getting-started\quickstart.mdx`
    )
  ).toBe(file)
  expect(docsRelativePath(root, `C:/site/content/docs/${file}`)).toBe(file)
  expect(docsRelativePath(root, `C:/site/content/docs-old/${file}`)).toBeUndefined()
})

it('resolves every exported canonical to its public search route in both locales', () => {
  const index: { articles: Array<{ canonicalUrl: string }> } = JSON.parse(
    readFileSync(new URL('../public/agent-docs/index.json', import.meta.url), 'utf8')
  )
  expect(index.articles.map((entry) => entry.canonicalUrl).toSorted()).toEqual(
    articles.map((entry) => entry.route).toSorted()
  )
  for (const { canonicalUrl } of index.articles) {
    const english = new URL(canonicalUrl, 'https://starter.example')
    const norwegian = localizeUrl(english, { locale: 'nb' })
    expect(norwegian.pathname).toBe(`/no${canonicalUrl}`)
    expect(deLocalizeUrl(norwegian).pathname).toBe(canonicalUrl)
  }
})
