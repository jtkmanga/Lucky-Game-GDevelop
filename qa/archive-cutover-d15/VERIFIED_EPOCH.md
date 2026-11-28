# Archive first verified period (unmounted, lab only)

Use the verified closer for future archive release preparation, not the historical unguarded proposal. Neither is mounted in the approved writer-only runtime. An operator must establish separate canonical Free/VIP coverage epochs from actual writer cutover evidence. The tested overlay allows only the separate archive closer to read epoch metadata and forbids UPDATE/DELETE/TRUNCATE; it does not attest any real epoch. No historical period is promoted automatically.

The closer reads the epoch on the same connection while holding the exclusive archive lock, before querying rankings. A second ALWAYS trigger checks it independently of the caller, alongside the existing period and advisory-lock trigger. Missing/invalid epoch, partial coverage or pre-epoch windows fail closed. When the first fully covered period eventually closes, the normal late-award fence, once-only durable write and immutable readback still apply.

Run with a local PostgreSQL 17 installation and the release pg driver:

```sh
LUCKY_PG17_BIN=/absolute/pg17/bin LUCKY_PG_DRIVER=/absolute/node_modules/pg \
node --test qa/archive-cutover-d15/verified-epoch-native.test.cjs
```

Both native Free/VIP cases pass (3/3 including the parent): missing epoch, misaligned epoch, closer rejection of preceding unverified window, direct INSERT with correct period/lock independently rejected by the database, no archived rows before eligible boundary, immutable epoch, and one valid snapshot at the first eligible boundary including a delayed committed award. The lab simulates only the closer calendar; no managed database migration or new release.
