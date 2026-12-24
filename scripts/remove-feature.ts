// Deletes one optional feature: the paths `features.json` lists for it, and
// every region of a shared file that names it.
//
// Usage: pnpm run feature:remove <feature>
//
// A region is a pair of comments on their own lines, in whatever comment syntax
// the file uses: `#region feature:<name>` and `#endregion feature:<name>`. The
// command plans every change before it writes one, so a refusal leaves the tree
// untouched. This is a Node CLI entry point; it runs outside any Effect runtime.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Schema } from 'effect'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { root: { type: 'string' } }
})
const root = resolve(values.root ?? join(import.meta.dirname, '..'))
const [feature = ''] = positionals

const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Array(Schema.String)))
)
const REGION = /#(region|endregion) feature:([a-z][a-z-]*)/

function git(...args: ReadonlyArray<string>): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
}

function refuse(problems: ReadonlyArray<string>): never {
  console.error(problems.join('\n'))
  process.exit(1)
}

const manifest = decodeManifest(readFileSync(join(root, 'features.json'), 'utf8'))
const paths = manifest[feature]
if (paths === undefined) {
  refuse([
    `Unknown feature '${feature}'. Known features: ${Object.keys(manifest).join(', ')}`
  ])
}
if (git('status', '--porcelain', '--untracked-files=no') !== '') {
  refuse(['Commit or stash your changes first, so the removal is one reviewable diff.'])
}

const problems: Array<string> = []
const deleted = new Set<string>()
for (const path of paths) {
  const matches = git('ls-files', '-z', '--', path).split('\0').filter(Boolean)
  if (matches.length === 0) {
    problems.push(`features.json: '${path}' matches no tracked file`)
  }
  for (const match of matches) {
    deleted.add(match)
  }
}

/** The file without the feature's regions; reports every malformed region. */
function strip(file: string, source: string): string {
  const kept: Array<string> = []
  let current: { readonly name: string; readonly line: number } | undefined
  for (const [index, line] of source.split('\n').entries()) {
    const at = `${file}:${index + 1}`
    const [, kind, name] = REGION.exec(line) ?? []
    if (name !== undefined && manifest[name] === undefined) {
      problems.push(`${at}: region names unknown feature '${name}'`)
    }
    if (kind === 'region' && name !== undefined) {
      if (current !== undefined) {
        problems.push(`${at}: region opens inside '${current.name}'`)
      }
      current = { name, line: index + 1 }
    }
    if (kind === 'endregion' && current?.name !== name) {
      problems.push(`${at}: region closes '${name}' but it is not open`)
    }
    if (current?.name !== feature) {
      kept.push(line)
    }
    if (kind === 'endregion') {
      current = undefined
    }
  }
  if (current !== undefined) {
    problems.push(`${file}:${current.line}: region '${current.name}' never closes`)
  }
  return kept.join('\n')
}

const edits = new Map<string, string>()
// `git grep` exits 1 when no file has a region, which is not an error here.
const marked = spawnSync(
  'git',
  [
    'grep',
    '-lIzE',
    '#(end)?region feature:[a-z]',
    '--',
    '.',
    ':!scripts/remove-feature*'
  ],
  { cwd: root, encoding: 'utf8' }
)
if (marked.status !== 0 && marked.status !== 1) {
  refuse([`git grep failed: ${marked.stderr}`])
}
for (const file of marked.stdout.split('\0').filter(Boolean)) {
  if (deleted.has(file)) {
    continue
  }
  const source = readFileSync(join(root, file), 'utf8')
  const stripped = strip(file, source)
  if (stripped !== source) {
    edits.set(file, stripped)
  }
}
if (problems.length > 0) {
  refuse(problems)
}

// `git rm` also removes the folders it empties.
git('rm', '-rq', '--', ...paths)
for (const [file, content] of edits) {
  writeFileSync(join(root, file), content)
}
const rest = Object.fromEntries(
  Object.entries(manifest).filter(([name]) => name !== feature)
)
writeFileSync(join(root, 'features.json'), `${JSON.stringify(rest, null, 2)}\n`)
console.log(
  `Removed '${feature}': deleted ${deleted.size} files, edited ${edits.size}.
Next: docs/setup.md#remove-a-feature`
)
