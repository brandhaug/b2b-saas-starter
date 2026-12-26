import { Schema } from 'effect'
import { it, expect } from 'vite-plus/test'
import { WorkspaceName, validateWorkspaceName } from './workspace-name'

it('requires a nonblank name and limits the original input to 80 characters', () => {
  const valid = Schema.is(WorkspaceName)
  expect(valid('  ')).toBe(false)
  expect(validateWorkspaceName('  ')).toBe('Workspace name is required')
  const name = 'a'.repeat(80)
  expect(valid(name)).toBe(true)
  expect(validateWorkspaceName(name)).toBeUndefined()
  expect(valid(`${name} `)).toBe(false)
  expect(validateWorkspaceName(`${name} `)).toBe(
    'Workspace name must be at most 80 characters'
  )
})
