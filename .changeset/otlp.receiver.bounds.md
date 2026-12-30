---
'@maroonedsoftware/telemetry': minor
---

Security: `OtlpMetricsReceiver` bounds what a sender can make it keep.

**Default changes:**

- A point timed more than 1 day before now or 1 hour after it is dropped and counted in `dropped`. Set `maxAge` and `maxAhead` to change the window, for a backfill say.
- A metric name over 255 characters, or a label set over 2048, is dropped. Set `maxNameLength` and `maxLabelsLength` to change them.
- A series with no point for 1 day gives up its place under `maxSeriesPerName` and `maxNames`, and its cumulative baseline. It used to hold them until the process restarted. Set `idleAfter` to change it.

Also fixed: a timestamp past the range a date can hold is read as now, and infinite values and `U+0000` in a name or label are counted as unsupported. Each used to produce a bucket PostgreSQL refuses, which failed the whole `upsertMinutes` batch.
