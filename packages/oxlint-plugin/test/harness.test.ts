import { expect, it } from 'vite-plus/test'
import { messagesByCase } from './harness.ts'

it('refuses an unparsed fixture even when the requested rule is silent', () => {
  expect(() =>
    messagesByCase('starter/named-effect-operation', [
      { directory: 'case-000', filename: 'fixture.ts', code: 'Effect.fn(' }
    ])
  ).toThrow(/fixture.ts/)
})
