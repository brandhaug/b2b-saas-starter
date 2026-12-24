import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { type Member, type Workspace } from './governance/workspace-identity.ts'

/**
 * The Seed Workspace's identity and roster, kept in a data-only leaf so
 * browser code (the public showcase and the /demo preview) can render the
 * same workspace the app seeds without pulling the fixture's Effect Schema
 * graph into the client bundle.
 */
export const seedWorkspaceRecord: Workspace = {
  id: WorkspaceId.make('wrk_starter'),
  slug: 'starter-lab',
  name: 'Starter Lab',
  planId: 'team'
}

/**
 * The demo credential account's identity. `scripts/seed.ts` adds only its
 * password.
 */
export const demoUserIdentity: Member = {
  id: UserId.make('usr_demo'),
  name: 'Demo Admin',
  email: 'demo@starter.local',
  role: 'owner',
  systemRole: 'admin',
  banned: false
}

/**
 * The plain `member` of the seed workspace, named because the seed script gives
 * it a credential account too: signing in as it is how the role-gated UI (the
 * hidden API-token and webhook sections) is visible in local dev and e2e. The
 * demo user is an owner and therefore shows none of it.
 */
export const demoMemberIdentity: Member = {
  id: UserId.make('usr_dev'),
  name: 'Product Engineer',
  email: 'engineer@example.com',
  role: 'member',
  systemRole: 'user',
  banned: false
}

export const seedMembers: ReadonlyArray<Member> = [
  demoUserIdentity,
  {
    id: UserId.make('usr_martin'),
    name: 'Martin Brandhaug',
    email: 'martin@example.com',
    role: 'owner',
    systemRole: 'admin',
    banned: false
  },
  {
    id: UserId.make('usr_ops'),
    name: 'Ops Lead',
    email: 'ops@example.com',
    role: 'admin',
    systemRole: 'user',
    banned: false
  },
  demoMemberIdentity
]
