// Keep this entry point dependency-free; typed Effect errors live in ./capability.

/**
 * The message an `Error` carries, or `undefined` for anything else —
 * including an `Error` whose message is empty, which reads as no message
 * rather than as an empty toast.
 *
 * Callers choose what absence means: {@link failureMessage} falls back to the
 * value's own string form, while a UI falls back to copy naming the action
 * that failed.
 */
export function errorMessage(thrown: unknown): string | undefined {
  if (thrown instanceof Error && thrown.message.length > 0) {
    return thrown.message
  }
  return undefined
}

/** For local diagnostics only. Use code-owned reasons in typed failures. */
export function failureMessage(thrown: unknown): string {
  // oxlint-disable-next-line effect/noTryCatch -- this synchronous entry point stays independent of Effect
  try {
    return String(errorMessage(thrown) ?? thrown)
  } catch {
    return 'Unknown failure'
  }
}
