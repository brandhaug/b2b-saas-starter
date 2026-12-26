import { describe } from 'vite-plus/test'
import { createRuleHarness } from '../../test/harness.ts'
describe('Vite+ module mocks', () => {
  const { valid, invalid } = createRuleHarness('starter/no-vite-module-mocking')
  invalid(
    'blocks vi.mock from Vite+',
    "import {vi} from 'vite-plus/test'; vi.mock('example')"
  )
  invalid(
    'blocks aliases and static keys',
    "import {vi as mocker} from 'vite-plus/test'; mocker['doMock']('example')"
  )
  valid(
    'allows shadowed vi',
    "import {vi} from 'vite-plus/test'; export function use(vi){ vi.mock('example') }"
  )
  valid(
    'leaves Vitest to the upstream rule',
    "import {vi} from 'vitest'; vi.mock('example')"
  )
})
