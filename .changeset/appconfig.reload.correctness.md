---
'@maroonedsoftware/appconfig': minor
---

**Behaviour change:** `AppConfigSourceDotenv` no longer replaces variables the process already had. `overrideProcessEnv` now defaults to `false`, so a stray `.env` cannot override a container's settings in `process.env`. Pass `overrideProcessEnv: true` for the old behaviour. Values a dotenv source wrote itself are still updated on reload.

Fixes to hot reload:

- A reload resolves `${…}` tokens afresh. They were resolved in place on the stored snapshots, so rotated secrets and changed `${ref:…}` targets could be missed until a restart.
- Reloads run one at a time. When two sources changed together, one update could be lost.

Other fixes:

- `${ref:…}` interpolation keeps `$` sequences in the referenced value intact.
- An empty or comment-only YAML file is an empty layer. It used to wipe the config from earlier sources. A file holding only a single value is now an error.
- `AppConfigSourcePostgres` releases its connection when `LISTEN` fails.

New: `new AppConfigResolverEnv(undefined, { missing: 'throw' })` fails when a referenced variable is not set. The default is still an empty string.
