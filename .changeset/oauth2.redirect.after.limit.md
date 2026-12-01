---
'@maroonedsoftware/authentication': minor
---

`OAuth2FactorService.beginAuthorization` refuses a `redirectAfter` longer than `OAuth2FactorServiceOptions.maxRedirectAfterLength` with a 400 (`{ redirectAfter: 'must be at most N characters' }`), before any provider work or cache write, matching `OidcFactorService`. The value is cached with the state record for `stateExpiration` on every start, anonymous ones included, so it is now bounded. The new third constructor parameter defaults to 2048 characters.
