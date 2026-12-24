# Assistant persistence

The directory owns immutable conversation addresses and content policy revisions. Admission coordinates Member limits across conversation objects. Lifecycle collects private personal exports and retries object deletion through the host port. Conversation transcripts and attempt idempotency belong to the Durable Object. The host calls the capability-owned execution workflow and SSE observation protocol.

## Contracts

- A directory row contains metadata only. Titles, questions, evidence and answer text stay in the object. Resolve current authority before reading the object, then check the directory revision again before disclosing its snapshot.
- Required permissions only grow. `raisePolicy` unions them in SQL before evidence is saved. An ambiguous failure retains the stricter policy. Access changes also advance the revision, invalidating previously generated archives even after membership restoration. Membership, role and suspension changes additionally advance `runAccessRevision`; accepted answers retain that revision so restoring access cannot resume earlier work. Credential-specific invalidation leaves this run revision unchanged. Member invalidation scopes include both Workspace and creator identity.
- `reserve` uses a single conditional D1 insert for both concurrency and rolling rate limits. The object serializes admission, persists accepted input, then calls `commit` before provider execution. Duplicate reservation IDs cannot move across identities. `release` is idempotent; ambiguous reservations expire at the attempt deadline plus shutdown grace. Released reservations still count toward the rolling minute.
- A deletion fence hides the conversation and releases slots before cleanup. Directory tombstones retain immutable addresses after account or Workspace removal and successful object cleanup. Parent-deletion triggers protect plugin paths and concurrent teardown. Never cascade these rows or reuse a fenced conversation ID.
- Stored state machines are explicit (ADR 0077): `reservation-transitions.ts` owns the reservation states, their audit-named transitions and the deadline/shutdown-grace bound; `directory.ts` owns the conversation tombstone lifecycle (live → deleted → cleaned). The admission and directory adapters read reservation and tombstone state through these predicates instead of inline column checks.
- Browsing, management and export work without a model provider; generation is refused before it reserves a slot.
- Lifecycle and invalidation ports return Effects failing with `ConversationUnavailable`, so the caller's span, interruption and typed reason reach the object call. The Durable Object stub's `fetch` is the only Promise edge, and it receives the caller's abort signal.
- Personal exports carry conversation IDs and policy revisions. The lifecycle host rechecks current session, membership, permissions and assurance for every export and cached download. Workspace export collectors never include conversation content.

- Execution policy belongs in `developer-platform/assistant-conversation-execution.ts`: current authority, metadata, deadline and failure outcomes, terminal writes and quota release. The SQLite host supplies ledger operations, event delivery and output persistence, and owns SDK recovery and sockets. Finalization persists partial output before terminal completion and preserves an already committed Stop or interruption.
- SSE changes belong in `developer-platform/assistant-conversation-events.ts`. It owns replay IDs, suffix events, snapshot fallback and terminal refusal output.

- Native conversation hosts use `runtime.ts` for directory, admission, current authority and task evidence. A missing D1 binding is a configuration refusal. The full reference application keeps `layers.ts`; its task evidence adapter shares the task instance used by mutations. Host evidence reads scope both the task and replay endpoint to the current Workspace, and use the same outcome and sanitization rules as that adapter.

## Verification

The directory and lifecycle contracts run against migrated local D1. The observation contract runs against the native host in `apps/web/src/lib/assistant/conversation-host.live.test.ts`. Keep cases for concurrent admission, deadline expiry, policy races, export invalidation, identity-owned deletion and failed cleanup. Tests of the admission, execution and transcript logic use `makeTestConversationLedger` from `testing/conversation-ledger.ts`; it is a ledger, not a second host.
