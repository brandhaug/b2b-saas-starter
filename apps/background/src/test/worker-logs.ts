import { Console, References, Effect, Schema } from 'effect'
import { vi } from 'vite-plus/test'

const parseLog = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

/** Observe the same sanitized JSON the Worker emits, including failure signals. */
export function captureWorkerLogs<A, E, R>(program: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const lines: Array<string> = []
    function record(line: string) {
      lines.push(line)
    }
    const output = vi.spyOn(console, 'log').mockImplementation(record)
    const errors = vi.spyOn(console, 'error').mockImplementation(record)
    try {
      const value = yield* program.pipe(
        Effect.provideService(References.MinimumLogLevel, 'Info'),
        Effect.provideService(Console.Console, console)
      )
      return { value, lines, events: lines.map((line) => parseLog(line)) }
    } finally {
      output.mockRestore()
      errors.mockRestore()
    }
  })
}
