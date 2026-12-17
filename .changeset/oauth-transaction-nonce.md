---
"loopzero-sdk": minor
---

`OAuthTransaction` now carries a `nonce`, minted by `defineAuth` for every sign-in from its own random bytes, separate from the `state`. An OpenID Connect provider sends it in the authorization request and checks that the ID token returns it, which ties the token to the sign-in that asked for it. The field is optional, so providers that are not OIDC keep working and ignore it.
