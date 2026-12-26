import { PropExpr, ResourceExpr } from 'alchemy/Output'
import { type ResourceLike } from 'alchemy/Resource'
import { type CreatedResourceState } from 'alchemy/State/ResourceState'

type TestResource = ResourceLike<
  string,
  Record<string, unknown>,
  object,
  undefined,
  undefined,
  undefined
>

function resource(
  id: string,
  type: string,
  props: Record<string, unknown>
): TestResource {
  return {
    FQN: id,
    LogicalId: id,
    Type: type,
    Props: props,
    RemovalPolicy: 'destroy',
    Namespace: undefined,
    Adopt: undefined,
    Mode: undefined,
    RequiresImplementation: undefined,
    FormerFqns: undefined,
    Attributes: {},
    Binding: undefined,
    Providers: undefined,
    Lookup: undefined
  }
}

export function row(
  value: TestResource,
  props: Record<string, unknown>,
  attr: Record<string, unknown>,
  downstream: Array<string> = []
): CreatedResourceState {
  return {
    status: 'created',
    namespace: undefined,
    fqn: value.FQN,
    logicalId: value.LogicalId,
    instanceId: value.FQN,
    resourceType: value.Type,
    props,
    attr,
    providerVersion: 0,
    bindings: [],
    downstream,
    removalPolicy: 'destroy'
  }
}

export function emailResources(
  senderProps: { zoneId: string; name: string; previewEnabled: boolean },
  subscriptionProps: {
    accountId: string
    zoneId: string
    queueId: string
    domain: string
    name: string
  }
) {
  const { accountId } = subscriptionProps
  const sender = resource('sender', 'Cloudflare.Email.SendingSubdomain', senderProps)
  const senderOutput = new ResourceExpr<
    typeof senderProps & { subdomainId: string; enabled: boolean }
  >(sender)
  const privacy = resource('privacy', 'Starter.EmailSendingPrivacy', {
    accountId,
    zoneId: new PropExpr(senderOutput, 'zoneId'),
    subdomainId: new PropExpr(senderOutput, 'subdomainId'),
    domain: new PropExpr(senderOutput, 'name'),
    senderState: {
      enabled: new PropExpr(senderOutput, 'enabled'),
      previewEnabled: new PropExpr(senderOutput, 'previewEnabled')
    }
  })
  const privacyOutput = new ResourceExpr<{ zoneId: string; domain: string }>(privacy)
  const delivery = resource('subscription', 'Starter.EmailSendingSubscription', {
    ...subscriptionProps,
    zoneId: new PropExpr(privacyOutput, 'zoneId'),
    domain: new PropExpr(privacyOutput, 'domain')
  })
  return { sender, privacy, subscription: delivery }
}
