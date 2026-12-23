---
'@maroonedsoftware/cache': minor
---

`CacheIdempotencyStore` no longer runs work again after it has succeeded.

- A cache error after `work` succeeded used to release the claim, so the redelivery repeated the work (a second payment, say). The completed marker is now retried, and if it still cannot be written the outcome is `processed` with the new `recordError`. Ack it and log it.
- A run that outlived its in-flight claim and then failed used to erase the completed marker of a later delivery. It now leaves anything it does not own alone.
- A cache error while counting a failure used to hide the error from `work` and leave the claim in place, so the next redelivery was skipped as a `duplicate`. The error from `work` is now thrown and the claim released.
