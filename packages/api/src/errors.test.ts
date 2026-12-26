import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { AuthorizationDenied } from '@b2b-saas-starter/authz/errors'
import { Option, Schema } from 'effect'
import { describe, expect, it } from 'vite-plus/test'

import {
  guardFailureResponse,
  RateLimited,
  Unauthorized,
  type GuardFailure
} from './errors.ts'
import { WorkspaceSuspended } from '@b2b-saas-starter/capabilities/errors'
import { WorkspaceId } from '@b2b-saas-starter/db/ids'

const StatusAnnotation = Schema.Struct({ httpApiStatus: Schema.Finite })
const decodeStatusAnnotation = Schema.decodeUnknownOption(StatusAnnotation)

function annotatedStatus(schema: Schema.Top): number {
  const decoded = decodeStatusAnnotation(schema.ast.annotations)
  if (Option.isNone(decoded)) {
    throw new Error(`no httpApiStatus annotation on ${String(schema.ast)})`)
  }
  return decoded.value.httpApiStatus
}

describe('guardFailureResponse', () => {
  const cases = {
    WorkspaceSuspended: {
      failure: new WorkspaceSuspended({ workspaceId: WorkspaceId.make('ws_test') }),
      schema: WorkspaceSuspended
    },
    Unauthorized: {
      failure: new Unauthorized({ message: 'no bearer token' }),
      schema: Unauthorized
    },
    AuthorizationDenied: {
      failure: new AuthorizationDenied({ reason: 'insufficient_permission' }),
      schema: AuthorizationDenied
    },
    RateLimited: {
      failure: new RateLimited({ bucket: 'write' }),
      schema: RateLimited
    },
    CapabilityUnavailable: {
      failure: new CapabilityUnavailable({
        capability: 'test',
        reason: 'store unreachable'
      }),
      schema: CapabilityUnavailable
    }
  } satisfies {
    [Tag in GuardFailure['_tag']]: {
      failure: Extract<GuardFailure, { _tag: Tag }>
      schema: Schema.Schema<Extract<GuardFailure, { _tag: Tag }>>
    }
  }

  it('answers every guard failure with its schema’s REST status', () => {
    for (const { failure, schema } of Object.values(cases)) {
      expect(guardFailureResponse(failure).status).toBe(annotatedStatus(schema))
    }
  })
})
