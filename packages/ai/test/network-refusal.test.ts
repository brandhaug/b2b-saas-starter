/// <reference types="node" />
// oxlint-disable-next-line effect/noNodeBuiltinImport -- real child Vitest exit status proves teardown failures survive caught request errors
import { spawnSync } from 'node:child_process'
// oxlint-disable-next-line effect/noNodeBuiltinImport -- read the child runner's structured report
import { readFileSync, unlinkSync } from 'node:fs'
// oxlint-disable-next-line effect/noNodeBuiltinImport -- isolate each child process report
import { randomUUID } from 'node:crypto'
import { Schema } from 'effect'
import { expect, it } from 'vite-plus/test'

const decodeReport = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      numPassedTests: Schema.Finite,
      testResults: Schema.Array(
        Schema.Struct({
          assertionResults: Schema.Array(
            Schema.Struct({
              title: Schema.String,
              status: Schema.String,
              failureMessages: Schema.Array(Schema.String)
            })
          )
        })
      )
    })
  )
)

it('fails caught native, Effect and production requests at teardown; restores stubs', () => {
  const path = new URL(`../.vitest/network-${randomUUID()}.json`, import.meta.url)
  const result = spawnSync(
    'vp',
    [
      'test',
      'run',
      '--config',
      'test/network-fixture.config.ts',
      '--reporter=json',
      `--outputFile=${path.pathname}`
    ],
    {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8'
    }
  )
  expect(result.status).toBe(1)
  const output = readFileSync(path, 'utf8')
  unlinkSync(path)
  const report = decodeReport(output)
  const failures = report.testResults
    .flatMap((test) => test.assertionResults)
    .filter((test) => test.status === 'failed')
  expect(report.numPassedTests).toBe(2)
  expect(failures.map((test) => test.title)).toEqual([
    'catches native fetch',
    'catches Effect fetch',
    'catches production adapter failure'
  ])
  for (const failure of failures) {
    expect(failure.failureMessages).toHaveLength(1)
    expect(failure.failureMessages[0]).toContain(
      'Unexpected external network attempt: https://'
    )
  }
  expect(output + result.stdout + result.stderr).not.toContain('secret-query')
})
