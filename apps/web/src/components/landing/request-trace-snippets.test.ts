// oxlint-disable-next-line effect/noNodeBuiltinImport -- the guard reads the quoted sources off the repository tree; a colocated test runs in Node, not in a Worker
import { readFileSync } from 'node:fs'
// oxlint-disable-next-line effect/noNodeBuiltinImport -- same: resolving a repository path is a Node-side job, and the test never ships to the Worker
import { resolve } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { QUOTED_SNIPPETS } from './request-trace-snippets'

/**
 * Each panel in the request trace captions itself with a repository path, so
 * the landing page claims the code it shows is the code that runs. This test
 * reads those files: a renamed helper, a moved guard, or a hand-written
 * snippet nobody ever wrote in the source fails here instead of shipping.
 */
const repoRoot = resolve(import.meta.dirname, '../../../../..')

function sourceOf(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

function normalize(text: string) {
  const lines = text
    .trim()
    .split('\n')
    .map((line) => line.trim())
  return ['', ...lines, ''].join('\n')
}

describe('request trace snippets', () => {
  it.each(QUOTED_SNIPPETS)('quotes $path verbatim', (snippet) => {
    const blocks = snippet.code.split(/^\s*…\s*$/mu).map(normalize)
    const declarations = sourceOf(snippet.path).split(
      /(?=^(?:export |const |function |class ))/mu
    )
    const declaration = declarations.find((text) =>
      normalize(text).includes(blocks[0]!)
    )
    expect(declaration).toBeDefined()
    let remaining = normalize(declaration ?? '')
    for (const block of blocks) {
      const start = remaining.indexOf(block)
      expect(remaining).toContain(block)
      remaining = remaining.slice(start + block.length)
    }
  })
})
