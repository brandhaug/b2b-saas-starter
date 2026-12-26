import {
  readPluginBindingFailure,
  type PluginBindingFailure
} from '@b2b-saas-starter/capabilities/governance/plugin-binding-failure'
import { Option, Schema } from 'effect'

const TaggedRejection = Schema.Struct({ _tag: Schema.String })
const decodeTag = Schema.decodeUnknownOption(TaggedRejection)

type BindingRejection = {
  /** `'resolved'` when the call did not reject at all, which is a failure here. */
  readonly tag: string
  readonly failure: PluginBindingFailure
}

export async function rejectionOf(
  call: () => Promise<void>
): Promise<BindingRejection> {
  try {
    await call()
    return { tag: 'resolved', failure: { refusedByWorkspace: false, reason: 'none' } }
  } catch (error) {
    return {
      tag: Option.match(decodeTag(error), {
        onNone: () => 'untagged',
        onSome: (rejection) => rejection._tag
      }),
      failure: readPluginBindingFailure(error)
    }
  }
}
