import { lintConfig } from '../../../lint.config.ts'
import { createRuleHarness } from './harness.ts'
export function rootPolicy(rule: string, ruleId = rule) {
  const overrides = (lintConfig.overrides ?? []).flatMap((override) => {
    const setting = override.rules?.[rule]
    if (setting !== 'off' && setting !== 'error' && !Array.isArray(setting)) {
      return []
    }
    return [{ files: override.files, rules: { [ruleId]: setting } }]
  })
  return createRuleHarness(ruleId, {}, overrides)
}
