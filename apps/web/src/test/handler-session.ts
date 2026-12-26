import { vi } from 'vite-plus/test'
import { fixtureAuthModule } from './fixture-session'
import type * as AuthModule from '@/lib/server/auth'

export const actor = { userId: 'usr_demo' }

// oxlint-disable-next-line starter/no-vite-module-mocking -- Server functions import both session readers directly. Keep the real authorization and storage paths.
vi.mock('@/lib/server/auth', async (importOriginal) =>
  fixtureAuthModule(await importOriginal<typeof AuthModule>(), actor)
)
