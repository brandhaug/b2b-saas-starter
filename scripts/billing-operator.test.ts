import { Schema } from 'effect'
import { describe, expect, it } from 'vite-plus/test'

import { runOperator } from './billing-operator.ts'

const decodeStatement = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ sql: Schema.String, params: Schema.Array(Schema.String) })
  )
)
const environment = {
  CLOUDFLARE_ACCOUNT_ID: 'account-1',
  CLOUDFLARE_API_TOKEN: 'token-1',
  CLOUDFLARE_DATABASE_ID: 'database-1',
  CLOUDFLARE_BILLING_QUEUE_ID: 'queue-1'
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function requestUrl(input: RequestInfo | URL): string {
  if (input instanceof URL) {
    return input.href
  }
  if (input instanceof Request) {
    return input.url
  }
  return input
}

describe('billing operator CLI', () => {
  it('decodes Cloudflare D1 query results wrapped in an array', async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = []
    const output: Array<string> = []
    async function fetchImpl(input: RequestInfo | URL, init?: RequestInit) {
      requests.push({ url: requestUrl(input), init })
      return response({
        success: true,
        errors: [],
        result: [{ success: true, results: [{ query: requests.length }] }]
      })
    }

    await runOperator(
      ['inspect', '--workspace', 'wrk_starter', '--limit', '2'],
      environment,
      fetchImpl,
      (text) => output.push(text)
    )

    const result = JSON.parse(output.join(''))
    expect(result).toMatchObject({
      workspaceId: 'wrk_starter',
      synchronization: [{ query: 1 }],
      subscriptions: [{ query: 2 }],
      providerEvents: [{ query: 3 }],
      checkoutClaims: [{ query: 4 }]
    })
    const statements = await Promise.all(
      requests.map(async ({ init }) =>
        decodeStatement(await new Response(init?.body).text())
      )
    )
    expect(statements).toMatchObject([
      {
        sql: expect.stringContaining('FROM billing_synchronization'),
        params: ['wrk_starter']
      },
      {
        sql: expect.stringContaining('FROM workspace_subscriptions'),
        params: ['wrk_starter']
      },
      {
        sql: expect.stringContaining('FROM billing_provider_events'),
        params: ['wrk_starter', '2']
      },
      {
        sql: expect.stringContaining('FROM billing_checkout_claims'),
        params: ['wrk_starter', '2']
      }
    ])
    expect(requests).toHaveLength(4)
    expect(requests[0]?.url).toContain('/d1/database/database-1/query')
    expect(new Headers(requests[0]?.init?.headers).get('authorization')).toBe(
      'Bearer token-1'
    )
  })

  it.each(
    [
      [],
      [{ success: false }],
      [{ success: false, results: [] }],
      [{ success: true }],
      [{ results: [] }, { results: [] }]
    ].map((result) => ({ result }))
  )('rejects malformed or failed statements $result', async ({ result }) => {
    const lines: Array<string> = []
    await expect(
      runOperator(
        ['inspect', '--workspace', 'wrk_starter'],
        environment,
        async () => response({ success: true, errors: [], result }),
        (text) => lines.push(text)
      )
    ).rejects.toThrow('D1 inspection')
    expect(lines).toEqual([])
  })

  it('accepts a successful empty SELECT', async () => {
    const lines: Array<string> = []
    await runOperator(
      ['inspect', '--workspace', 'wrk_starter'],
      environment,
      async () =>
        response({
          success: true,
          errors: [],
          result: [{ success: true, results: [] }]
        }),
      (text) => lines.push(text)
    )
    expect(JSON.parse(lines.join(''))).toMatchObject({
      synchronization: [],
      subscriptions: [],
      providerEvents: [],
      checkoutClaims: []
    })
  })

  it.each([
    ['', 'operator'],
    ['  ', 'operator'],
    ['wrk_starter', ''],
    ['wrk_starter', '  ']
  ])(
    'refuses blank retry identities %s %s before publishing',
    async (workspace, operator) => {
      let requests = 0
      await expect(
        runOperator(
          ['retry', '--workspace', workspace, '--operator', operator, '--execute'],
          environment,
          async () => {
            requests++
            return response({ success: true, errors: [], result: null })
          },
          () => {}
        )
      ).rejects.toThrow(/workspace|operator/)
      expect(requests).toBe(0)
    }
  )

  it.each([
    ['--customer', 'customerId'],
    ['--checkout-session', 'checkoutSessionId']
  ])('sends only the supplied %s field', async (flag, key) => {
    const lines: Array<string> = []
    await runOperator(
      ['retry', '--workspace', 'wrk_starter', '--operator', 'operator', flag, 'value'],
      { CLOUDFLARE_BILLING_QUEUE_ID: 'queue-1' },
      async () => {
        throw new Error('dry run attempted publication')
      },
      (text) => lines.push(text)
    )
    expect(JSON.parse(lines.join('')).message.recovery).toEqual({ [key]: 'value' })
  })

  it('pushes an authenticated JSON operator retry only when executed', async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = []
    const output: Array<string> = []
    async function fetchImpl(input: RequestInfo | URL, init?: RequestInit) {
      requests.push({ url: requestUrl(input), init })
      return response({ success: true, errors: [], result: null })
    }

    await runOperator(
      [
        'retry',
        '--workspace',
        'wrk_starter',
        '--operator',
        'operator@example.com',
        '--execute'
      ],
      environment,
      fetchImpl,
      (text) => output.push(text)
    )

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toContain('/queues/queue-1/messages')
    const body = requests[0]?.init?.body
    const receipt = JSON.parse(output.join(''))
    expect(receipt.message.operatorRequestId).toMatch(/^[0-9a-f-]{36}$/)
    expect(await new Response(body).json()).toEqual({
      body: {
        kind: 'billing.seat_sync',
        workspaceId: 'wrk_starter',
        reason: 'operator_retry',
        operatorId: 'operator@example.com',
        operatorRequestId: receipt.message.operatorRequestId
      },
      content_type: 'json'
    })
    expect(receipt.dryRun).toBe(false)
  })

  it('lists supplied recovery evidence in a dry run', async () => {
    const output: Array<string> = []
    let requests = 0
    async function fetchImpl() {
      requests += 1
      return response({ success: true, errors: [], result: null })
    }

    await runOperator(
      [
        'retry',
        '--workspace',
        'wrk_starter',
        '--operator',
        'operator@example.com',
        '--customer',
        'cus_starter',
        '--checkout-session',
        'cs_starter'
      ],
      environment,
      fetchImpl,
      (text) => output.push(text)
    )

    expect(requests).toBe(0)
    expect(JSON.parse(output.join(''))).toMatchObject({
      dryRun: true,
      message: {
        recovery: {
          customerId: 'cus_starter',
          checkoutSessionId: 'cs_starter'
        }
      }
    })
  })
})
