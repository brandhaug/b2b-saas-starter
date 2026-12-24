import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vite-plus/test'

// Ways removal could go wrong, written before the command:
// - an unclosed, crossed or misspelled region deletes code to the end of a file
// - a refusal leaves the tree half edited
// - uncommitted work is mixed into, or lost by, the removal
// - a renamed file leaves a manifest path that silently matches nothing
// - another feature's files or regions disappear too
// - the list keeps a feature that is gone, so CI tries to remove it again
// The `feature-removal` CI job proves a real removal still builds and passes.

const script = join(import.meta.dirname, 'remove-feature.ts')
const manifest = { alpha: ['src/alpha'], beta: ['src/beta.ts'] }

function open(feature: string) {
  return `// #region feature:${feature}`
}

function close(feature: string) {
  return `// #endregion feature:${feature}`
}

function repository(files: Readonly<Record<string, string>>) {
  const root = mkdtempSync(join(tmpdir(), 'remove-feature-'))
  const all = {
    'features.json': JSON.stringify(manifest),
    'src/alpha/one.ts': 'export const one = 1\n',
    'src/beta.ts': 'export const beta = 1\n',
    ...files
  }
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  function git(...args: ReadonlyArray<string>) {
    return execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args],
      { cwd: root }
    )
  }
  git('init', '-q')
  git('add', '-A')
  git('commit', '-qm', 'start')
  return {
    root,
    read: (path: string) => readFileSync(join(root, path), 'utf8'),
    status: () => git('status', '--porcelain').toString(),
    remove: (feature: string) =>
      spawnSync(process.execPath, [script, feature, `--root=${root}`], {
        encoding: 'utf8'
      })
  }
}

const shared = [
  'const list = [',
  open('alpha'),
  "  'alpha',",
  close('alpha'),
  open('beta'),
  "  'beta',",
  close('beta'),
  "  'core'",
  ']',
  ''
].join('\n')

it('deletes one feature and leaves the others alone', () => {
  const repo = repository({ 'src/shared.ts': shared })
  const result = repo.remove('alpha')
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  expect(existsSync(join(repo.root, 'src/alpha'))).toBe(false)
  expect(repo.read('src/beta.ts')).toContain('beta')
  expect(JSON.parse(repo.read('features.json'))).toEqual({ beta: ['src/beta.ts'] })
  expect(repo.read('src/shared.ts')).toBe(
    [
      'const list = [',
      open('beta'),
      "  'beta',",
      close('beta'),
      "  'core'",
      ']',
      ''
    ].join('\n')
  )
})

it.each([
  ['an unclosed region', [open('alpha'), 'a', '']],
  ['a close without an open', ['a', close('alpha'), '']],
  ['crossed regions', [open('alpha'), open('beta'), close('alpha'), close('beta'), '']],
  ['an unknown feature in a region', [open('alhpa'), 'a', close('alhpa'), '']]
])('refuses %s without touching the tree', (_name, lines) => {
  const repo = repository({ 'src/shared.ts': lines.join('\n') })
  const result = repo.remove('alpha')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('src/shared.ts:')
  expect(repo.status()).toBe('')
})

it('refuses an unknown feature and names the known ones', () => {
  const repo = repository({})
  const result = repo.remove('gamma')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('alpha, beta')
  expect(repo.status()).toBe('')
})

it('refuses to run over uncommitted changes', () => {
  const repo = repository({})
  writeFileSync(join(repo.root, 'src/beta.ts'), 'export const beta = 2\n')
  const result = repo.remove('alpha')
  expect(result.status).toBe(1)
  expect(existsSync(join(repo.root, 'src/alpha/one.ts'))).toBe(true)
  expect(repo.read('src/beta.ts')).toContain('2')
})

it('refuses a manifest path that matches no file', () => {
  const repo = repository({
    'features.json': JSON.stringify({ alpha: ['src/alpha', 'src/renamed.ts'] })
  })
  const result = repo.remove('alpha')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('src/renamed.ts')
  expect(repo.status()).toBe('')
})
