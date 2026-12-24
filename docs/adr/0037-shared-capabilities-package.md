# Shared capabilities package

`packages/capabilities` owns business use cases. Web server functions, REST handlers, MCP tools, and background workers call those services so authorization boundaries can differ without duplicating application behavior. Transport decoding and presentation remain at their entry points.

Billing and email delivery are folders in this package. They were separate packages, but billing needs the workspace context, audit log, notifications and webhooks, so it carried its own copies of those interfaces and capabilities carried adapters for them. The cost is that `packages/email`, which only records send claims, now depends on capabilities; every app that uses it already does. Split a folder out when something needs it without the rest of capabilities. The package's `exports` list keeps billing and email-delivery internals private.
