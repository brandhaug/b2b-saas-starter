import { expect, it, vi } from 'vite-plus/test'
import { preloadCommandPalette } from './command-palette-loader'

const attempted = vi.hoisted(() => vi.fn())

// oxlint-disable-next-line starter/no-vite-module-mocking -- Simulate an offline dynamic chunk import at the browser boundary.
vi.mock('@/components/command-palette-dialog', () => {
  attempted()
  throw new Error('offline')
})

it('settles a speculative preload when the dialog chunk is unavailable', async () => {
  preloadCommandPalette()
  await vi.dynamicImportSettled()
  expect(attempted).toHaveBeenCalledOnce()
})
