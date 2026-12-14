---
"loopzero-sdk": minor
---

An HTTP MCP server's `auth.oauth` no longer needs `authorizationEndpoint` and `tokenEndpoint`: left out, they are discovered from the server, from the `resource_metadata` its 401 names (RFC 9728) or the well-known paths, then from the authorization server's metadata (RFC 8414). The `resource` indicator (RFC 8707) goes with the authorization and token requests, taken from discovery or from the new `auth.oauth.resource`. An `https://` `CLIENT_ID` is used as a Client ID Metadata Document, and refused with `ConfigurationError` code `oauth_client_metadata_unsupported` when the authorization server does not advertise support. A discovery that finds nothing fails with code `oauth_discovery_failed`, naming every URL it tried (#37).
