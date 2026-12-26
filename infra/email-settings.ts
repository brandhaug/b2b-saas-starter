import * as Schema from 'effect/Schema'

export const Identifier = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u))
export const Domain = Schema.String.check(
  Schema.isPattern(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u)
)
const decodeDomain = Schema.decodeUnknownSync(Domain)
const Sender = Schema.Struct({
  zoneId: Identifier,
  from: Schema.String.check(
    Schema.isPattern(/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[^@]+$/)
  )
})
export type EmailSettings = typeof Sender.Type
const decodeSender = Schema.decodeUnknownSync(Sender)

export function emailSettings(value: EmailSettings | undefined) {
  const sender = decodeSender(value)
  return {
    ...sender,
    domain: decodeDomain(sender.from.slice(sender.from.indexOf('@') + 1))
  }
}
