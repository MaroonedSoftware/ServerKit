---
'@maroonedsoftware/authentication': minor
---

`OidcFactorService.beginAuthorization` refuses a `redirectAfter` longer than `OidcFactorServiceOptions.maxRedirectAfterLength` with a 400 (`{ redirectAfter: 'must be at most N characters' }`), before any provider work or cache write. The value is cached with the state record for `stateExpiration` on every start, anonymous ones included, so it is now bounded. The new fourth constructor parameter defaults to 2048 characters, ample for an in-app path and query; raise or lower it there.
