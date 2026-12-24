# Deterministic seed workspace

Local development, pull-request previews, and tests share one deterministic workspace. It is plain data in `packages/capabilities/src`:

- `seed-identity.ts` owns the demo identity and the workspace members. It loads no capability code, so browser code can import it.
- `seed-fixture.ts` owns the remaining rows.
- `seed-statements.ts` turns both into SQL. It is the only path into a database.

`scripts/seed.ts` runs those statements with the demo password hash, and the test harness runs them with a value no password can match. Tests therefore read the rows a developer sees, and a renamed column breaks the seed at compile time.
