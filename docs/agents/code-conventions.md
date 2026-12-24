# Code conventions

Read when writing or reviewing source. Scoped intent nodes own domain and runtime
constraints; [Effect examples](effect-examples.md) point to current implementations.

## Reading order and extraction

- Put the main operation first and read it in execution order. Move independent
  helpers below their callers when useful; preserve initialization order.
- Extract for reuse, a meaningful policy decision or a complex boundary. Inline
  trivial single-use expressions; avoid forwarding wrappers and generic helper files.
- Split modules by responsibility or consumers, not line count.

## Names, types and control flow

- Keep local names concise and exported names unambiguous. Preserve domain terms
  and aliases that distinguish collisions.
- Infer locals; declare public success, failure and dependency contracts where useful.
  Derive data types from their owning schemas.
- Prefer `const` and early returns. Name intermediate decisions and repeated work.
  Choose loops, array methods and destructuring for clarity; avoid nested multi-step
  expressions. Backend Effect lint restrictions still apply.
- Workspace, user and resource identities are `@b2b-saas-starter/db/ids` brands.
  Decode them where they enter (HTTP and server-fn inputs, queue messages, Better
  Auth callbacks, columns typed `.$type<Brand>()`) and keep them branded through
  service contracts. Build fixtures and generated IDs with `Brand.make`, never `as`.

## State machines

Stored status machines follow [ADR 0077](../adr/0077-explicit-state-machine-transitions.md):
one owner module per machine declares the states (imported from
`@b2b-saas-starter/db` enums), an exhaustive transition map or one named
decision function when this repository writes the status, and the predicate sets (`open`, `terminal`, `replayable`,
`settled`) surrounding it.

- Adapters never write a status literal inline; they route through the owner
  module's transition function, and SQL filters compose from its exported
  sets.
- Where SQL mirrors a predicate set — partial index, trigger guard, retention
  `CASE` — the owner module's doc comment names the table and migration; the
  migration file itself is never edited after apply.
- Contract tests pin legal transitions and refuse illegal ones.
- No `xstate` or `@xstate/store` dependency: durable row state keeps guarded
  SQL as its concurrency authority, Effect owns in-process orchestration, and
  UI finite modes stay small pure reducers with direct tests.

## Effects and boundaries

- Bind services before calling them: `const feed = yield* NotificationFeed`, then
  `yield* feed.markRead(ids)`.
- Keep pure calculations synchronous. Use Effect when failure, dependencies,
  scheduling or resource ownership require it.
- Decode untrusted data at its owning boundary. Recheck authorization, current state
  invariants and data arriving through another external boundary.
- Keep failure, cancellation and concurrency policy visible.
- Turn a failure into success only through an owner that records it:
  [`bestEffort`](../../packages/capabilities/src/internal/best-effort.ts) for
  side channels, `recordCompletedAudit` for audit rows written after the action.
  A bare `Effect.catch(() => Effect.void)`, `Effect.ignore` or `orElseSucceed`
  leaves an outage indistinguishable from success.
- Bound fan-out over a runtime-sized collection with a numeric `concurrency`;
  keep `'unbounded'` for a fixed set of effects. A Worker invocation holds six
  outbound connections, and a request's timeout runs while it waits for one.
- Count with a query, not by loading rows and measuring their length.
- Retry only typed transient failures of idempotent calls. A provider that
  consumes its input on receipt (a Turnstile token) turns the retry into a
  rejection; a write without an idempotency key turns it into a duplicate.
- Check a provider response's status before decoding its body, so an error
  response cannot decode as a business answer.
- Keep a secret `Redacted.Redacted<string>` from the point that reads it (the env
  reader after `hasValue`, or the D1 read) through every config, service and
  operation input. Call `Redacted.value` only inside the I/O call that needs the
  plaintext (HTTP header or body, HMAC key, SDK argument); never build plaintext
  headers or option bags ahead of time.
- Narrow a provider, storage or decode failure into a code-owned error only
  through `narrowFailure`, `attempt`/`attemptPromise` (for `Effect.try` and
  `tryPromise`) or `orUnavailable`, which keep the replaced failure's tag as the
  wide event's `causeTag`. An error built in a bare `catch` or `mapError` loses
  the original failure's identity.

### Execution ownership

Services, repositories and constructors compose Effects. Execute them only at
HTTP/Worker, React lifecycle, CLI or SDK callback boundaries, including framework
conversions such as `HttpRouter.toWebHandler`. Never hide a service behind a Promise
that another service immediately wraps back into Effect.

Compose shared resources once in their application-owned Layer and lifetime.
Browser hooks own their scopes and cancellation locally. Approved runners, managed
runtimes, synchronous crypto and test/setup adapters are listed with reasons in
[`lint.config.ts`](../../lint.config.ts). New exemptions must identify the external
caller and lifetime owner. Effect-native tests use `it.effect` or `it.live`;
native-runner interop requires a justified exception.

### Operation tracing

Use named `Effect.fn('Service.operation')` for reusable service operations and I/O.
Preserve existing labels and span options; new labels are static, code-owned names,
never request data. Do not add a second `withSpan` for the same operation.
Inline programs, callbacks and Layer construction may use `Effect.gen`.
A service operation without arguments is an Effect value, not a function returning
one: `Effect.gen(...).pipe(Effect.withSpan('Service.operation'))`. Lint rejects an
immediately invoked `Effect.fn`, and zero-argument exported functions and service
members that return an Effect.

Use `Effect.fnUntraced` for per-event work, tight loops or small helpers already
covered by an operation. Explain the frequency or enclosing boundary in a local
lint suppression.

`Effect.fn` suspends its body. Preserve call-time snapshots, generics, error and
dependency channels, scope and interruption when converting functions. Explicit
generator return types use `Effect.fn.Return<A, E, R>`; whole-operation combinators
follow the body and receive the effect, then the original arguments.

## Comments

Explain non-obvious constraints and failure modes, especially atomicity, isolation,
cancellation, serialization and runtime limits. Remove narration and duplicated
tutorials. Put cross-file invariants in intent nodes and local reasons beside code.

Every lint suppression must explain why the rule is inappropriate, using `-- reason`
or adjacent prose. Stacked directives may share a reason; blank lines and code break
adjacency. A syntactically valid explanation must still justify the exception.

## Removable features

[`features.json`](../../features.json) lists the features a fork can delete, with
the files each one owns ([ADR 0078](../adr/0078-removable-features.md)).

- Put new code for such a feature in a file it owns. A folder in the list covers
  every file under it.
- In a shared file, wrap its lines in `#region feature:<name>` and
  `#endregion feature:<name>` comments. Include the imports only it needs. Regions
  do not nest.
- Keep expressions valid without the region. Put the feature's operand before an
  `&&` or `||`, not last, and its element anywhere in a list.
- Shared tests must pass without it: assert names inside regions, not totals.

The `feature-removal` CI job removes each feature and runs every check.

## Test synchronization

Wait for observable readiness with locators, responses or events. Do not add fixed
delays or inflate deadlines/retries to hide flakes. Existing runner deadlines and
operation/assertion timeouts remain valid. Diagnose first-attempt evidence and keep
focused/skipped-test bans enabled. In Vitest, await the hand-off itself: a
deferred promise the double resolves (`apps/web/src/test/deferred.ts`), not `vi.waitFor` or
`expect.poll` on spy or recorder state. `starter/no-fixed-sleep`,
`starter/no-unsignaled-poll` and `starter/no-test-retry` enforce the syntactic
cases. Follow the [testing policy](../../AGENTS.md#testing)
and preserve meaningful existing assertions during cleanup.

## Enforcement and review

[`lint.config.ts`](../../lint.config.ts) owns enabled rules and exemptions;
[`vite.config.ts`](../../vite.config.ts) owns formatting. Prefer existing rules;
custom checks follow the [plugin guidance](../../packages/oxlint-plugin/AGENTS.md).

Syntax checks cannot prove ownership, meaningful extraction or deterministic waits.
Review indirect aliases, wrappers and dynamic access too. Reviewers also ask what
no rule can answer:

- Would this test fail if the behavior broke? Assertions inside an unchecked
  branch (`if (Option.isSome(x))`) run zero times when the value is missing, and a
  test of a transition function proves nothing when no adapter calls it.
- Does a write guard on the state it read, or can a concurrent writer land between?

See the
[style-rule limits](../../packages/oxlint-plugin/test/style-rule-matrix.md) and
[suppression, browser and test-synchronization fixtures](../../packages/oxlint-plugin/test/conventions-failure-matrix.md).
Do not impose blanket bans on loops, aliases, destructuring or `else`, or arbitrary
name-length and file-size limits.
