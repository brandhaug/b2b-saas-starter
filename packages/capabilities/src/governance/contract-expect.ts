/**
 * The slice of vitest's `expect` the contract files draw from. One type keeps
 * the case lists on a small, common set of matchers.
 */
export type ContractExpect = <A>(actual: A) => {
  readonly toBe: (expected: A) => void
  readonly toEqual: (expected: A) => void
  readonly toHaveLength: (expected: number) => void
  readonly toContain: (expected: A) => void
  /**
   * Partial match for "the fields I care about on a row I just looked up" —
   * including a row an array `find` may not have found, which this reports as
   * a null/undefined actual with a diff rather than a coerced `false`.
   */
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- vitest's own signature: any partial of the actual. Narrowing it would force `value !== undefined && {…}` coercions back at every call site.
  readonly toMatchObject: (expected: Record<string, unknown>) => void
}
