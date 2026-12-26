/* oxlint-disable effect/noNodeBuiltinImport -- Playwright discovers built browser assets on the local filesystem. */
import { readdirSync, readFileSync } from 'node:fs'
import { expect } from '@playwright/test'

function isMdx(url: URL) {
  return url.pathname.includes('/content/docs/') && url.pathname.endsWith('.mdx')
}

export function articleRequestMatcher() {
  if (process.env.E2E_SERVER === 'dev') {
    return isMdx
  }
  const assets = new URL('../dist-e2e/client/assets/', import.meta.url)
  const chunks = new Set(
    readdirSync(assets).filter(
      (file) =>
        file.endsWith('.js') &&
        /as frontmatter\s*\}/.test(readFileSync(new URL(file, assets), 'utf8'))
    )
  )
  expect(chunks.size).toBeGreaterThan(0)
  return (url: URL) =>
    isMdx(url) || chunks.has(url.pathname.slice(url.pathname.lastIndexOf('/') + 1))
}
