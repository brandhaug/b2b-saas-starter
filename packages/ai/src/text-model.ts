import { Schema } from 'effect'
import { AiError, type LanguageModel } from 'effect/ai'

export const ChatMessage = Schema.Struct({
  role: Schema.Literals(['system', 'user', 'assistant']),
  content: Schema.String
})
export type ChatMessage = typeof ChatMessage.Type

export type PlainChat =
  | { readonly messages: ReadonlyArray<ChatMessage> }
  | { readonly reason: AiError.AiErrorReason }

export function plainChat(options: LanguageModel.ProviderOptions): PlainChat {
  if (options.tools.length > 0) {
    return {
      reason: new AiError.InvalidRequestError({
        description: 'carries tools these text-only adapters cannot send'
      })
    }
  }
  if (options.responseFormat.type === 'json') {
    return {
      reason: new AiError.UnsupportedSchemaError({
        description:
          'asks for structured output these text-only adapters cannot produce'
      })
    }
  }
  const messages: Array<ChatMessage> = []
  for (const message of options.prompt.content) {
    if (
      message.role !== 'system' &&
      message.role !== 'user' &&
      message.role !== 'assistant'
    ) {
      return {
        reason: new AiError.InvalidUserInputError({
          description: `carries a '${message.role}' message; only system, user and assistant text are sent`
        })
      }
    }
    if (message.role === 'system') {
      messages.push({ role: 'system', content: message.content })
      continue
    }
    const content: Array<string> = []
    for (const part of message.content) {
      if (part.type !== 'text') {
        return {
          reason: new AiError.InvalidUserInputError({
            description: `carries a '${part.type}' part; only text is sent`
          })
        }
      }
      content.push(part.text)
    }
    messages.push({ role: message.role, content: content.join('') })
  }
  return { messages }
}
