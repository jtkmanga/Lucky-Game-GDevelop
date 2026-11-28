# Rollback-only managed archive rehearsal

For the already isolated Lucky Game Supabase Staging project only. This does not activate any feature, set a live verified epoch or use the live ledger. The pinned script requires a closed isolated binding, no playing room or archive, and unused scratch identifiers. It creates one separate namespace and three NOLOGIN roles inside a rollback subtransaction. Only synthetic rows and separate advisory keys are used. A sentinel is reachable only after all mode and access assertions; it removes every scratch object, role, grant, row and advisory transaction lock. Unexpected errors fail the whole statement and roll back. The provider can retain its standard migration-history entry only.

Free and VIP each aggregate ranked totals 30 and 9 in the seventh closed Bangkok window; the event exactly at the upper bound must not count. The script verifies an unlocked aggregate is denied; the closer has no raw player/ledger access; a PII-shaped snapshot and overwrite are denied; deduplication works; and the reader sees the anonymous snapshot but cannot aggregate, access raw ledger or overwrite. Checks exercise native SQL under role transitions in one connection; this does not prove physical Session Pooler affinity for a future standalone archive service, real epoch attestation, the public reader, or orchestration over multiple connections.

The checked-in SQL uses namespace/role substitutions from the pinned native role rehearsal, with private synthetic fixture data and an outer rollback guard. Run the included bootstrap only on a disposable local PostgreSQL 17 installation:

```sh
bash qa/managed-archive-rehearsal/verify-local.sh /absolute/pg17/bin \
  qa/managed-archive-rehearsal/REHEARSE.PROPOSAL.sql
```

Managed readback after execution must verify the named scratch schema/roles are absent, the live writer guard remains installed, and live archive/ledger totals are unchanged. Do not use this script as a production or archive-enabling migration.
