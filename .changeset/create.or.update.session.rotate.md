---
'@maroonedsoftware/authentication': minor
---

`createOrUpdateSession` takes an optional seventh argument, `{ rotate: true }`, that rotates an existing session instead of updating it in place. By default a factor proved on a live session is added to that session's current token, so any copy of the token gains it too (after enrolling an authenticator, say). With `rotate`, the factor and claims go onto a new session through `rotateSession`'s atomic take and successor claim, the old token stops working, and the new session is returned for the caller to issue tokens with `issueTokenForSession` as before. A session for another subject is refused with a 401 before anything is consumed. Without a live session it creates one, as before. Rotate as the last step of the request, after your own fallible database work: a rollback cannot undo the cache write. Existing calls are unchanged.
