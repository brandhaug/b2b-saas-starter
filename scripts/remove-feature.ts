// Deletes one optional feature: the paths `features.json` lists for it, and
// every region of a shared file that names it.
//
// Usage: pnpm run feature:remove <feature>
//
// A region is a pair of comments, each alone on its line, in whatever comment
// syntax the file uses: `#region feature:<name>` and `#endregion feature:<name>`.
// Markdown is prose and holds no regions. The command plans every change before
// it writes one, so a refusal leaves the tree untouched. This is a Node CLI entry
// point; it runs outside any Effect runtime.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, resolve } from 'node:path'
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
/** Anything that looks like a marker; `MARKER` is the only accepted form. */
const MARKER_LIKE = /#(?:end)?region\b.*feature/
const MARKER =
  /^\s*(?:\/\/|#|\/\*|\{\/\*) #(region|endregion) feature:(\S+)(?: \*\/\}?)?$/
const MARKDOWN_LINK = /\]\(([^)#\s]+)/g

function git(...args: ReadonlyArray<string>): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
}

function files(...args: ReadonlyArray<string>): ReadonlyArray<string> {
  return git('ls-files', '-z', ...args)
    .split('\0')
    .filter(Boolean)
}

function read(file: string): string {
  return readFileSync(join(root, file), 'utf8')
}

function refuse(problems: ReadonlyArray<string>): never {
  console.error(problems.join('\n'))
  process.exit(1)
}

const manifest = new Map(Object.entries(decodeManifest(read('features.json'))))
const paths = manifest.get(feature)
if (paths === undefined) {
  refuse([
    `Unknown feature '${feature}'. Known features: ${[...manifest.keys()].join(', ')}`
  ])
}
if (git('status', '--porcelain', '--untracked-files=no') !== '') {
  refuse(['Commit or stash your changes first, so the removal is one reviewable diff.'])
}

const problems = files('--others', '--exclude-standard', '--', ...paths).map(
  (file) => `${file}: untracked, so the removal would leave it behind`
)
const deleted = new Set<string>()
for (const path of paths) {
  const matches = files('--', path)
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
    const [, kind, name] = MARKER.exec(line) ?? []
    if (name === undefined && MARKER_LIKE.test(line)) {
      problems.push(`${at}: marker must be a comment alone on its line`)
    }
    if (name !== undefined && !manifest.has(name)) {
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
    '#(end)?region.*feature',
    '--',
    '.',
    ':!*.md',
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
  const source = read(file)
  const stripped = strip(file, source)
  if (stripped !== source) {
    edits.set(file, stripped)
  }
}
if (problems.length > 0) {
  refuse(problems)
}

const dangling = files('--', '*.md', ':!*CLAUDE.md').filter(
  (file) =>
    !deleted.has(file) &&
    [...read(file).matchAll(MARKDOWN_LINK)].some(([, target = '']) =>
      deleted.has(normalize(join(dirname(file), target)))
    )
)

// `git rm` also removes the folders it empties.
git('rm', '-rq', '--', ...paths)
for (const [file, content] of edits) {
  writeFileSync(join(root, file), content)
}
manifest.delete(feature)
writeFileSync(
  join(root, 'features.json'),
  `${JSON.stringify(Object.fromEntries(manifest), null, 2)}\n`
)
console.log(
  `Removed '${feature}': deleted ${deleted.size} files, edited ${edits.size}.`
)
if (dangling.length > 0) {
  console.log(`These docs link to a deleted file:\n  ${dangling.join('\n  ')}`)
}
console.log('Next: docs/setup.md#remove-a-feature')
