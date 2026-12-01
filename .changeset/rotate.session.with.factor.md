---
'@maroonedsoftware/authentication': minor
---

`rotateSession` takes an optional fifth argument, `factor`, and records it on the rotated session as `updateSession` would: an entry with the same `methodId` is re-stamped, anything else is added. The factor goes into the same write that creates the new session, so a step-up or an enrolment no longer needs a separate `updateSession` call after the rotation, which could fail after the old session was already gone and leave the person signed out. Existing calls are unchanged.
