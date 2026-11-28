# Provisional archive role rehearsal

Disposable PostgreSQL 17.12 only. No credentials, source records, managed migration, listener, public route or job are part of this change. It is a review descendant of the bounded catch-up branch, not a Staging deployment artifact.

- **Gameplay** retains the proven period writer and cannot read any snapshot.
- **Closer** reads the epoch and can call a scoped, period-lock-gated ranked total function. It cannot select raw ledger, players or auth tables. The function runs as a separate NOLOGIN role with per-column ledger access, only returns sums, and refuses changed or incomplete RLS visibility. It requires the same canonical closed period, seven-window cap and epoch as the append checks.
- **Reader** is distinct from the closer. Its boot check requires exact session identity, dedicated read privileges, expected RLS policy and complete read visibility; excess access or restrictive policies reject it. Rows are sanitized again and explicitly provisional. A stored snapshot with wrong shape is an error; missing is not a zero rank and never falls back to the live ledger. Caller authentication and Free/VIP access must be supplied by a future verified route and are not exposed here.
- An ALWAYS INSERT trigger independently forbids persisting names/IDs/extra fields, validates only the four anonymous v12 rank cells with score order and range, and leaves the existing mutation deny guard in place. The shape check does not prove a trusted closer's numeric aggregate is truthful; the lock-gated aggregate is the intended write path.

Native PostgreSQL and pg driver test: **12/12**, including separate-role grant/restrictive-policy drift, no raw account or score access, unlocked/partial aggregate denial, rejection of a PII-shaped fixture snapshot, zero snapshots before close, anonymous 10-point provisional result after close, and no UPDATE as reader/closer. Earlier catch-up cases remain included. Only the fixture clock for closer-side date assertions moves.

```sh
LUCKY_PG17_BIN=/absolute/pg17/bin LUCKY_PG_DRIVER=/absolute/node_modules/pg \
node --test qa/archive-cutover-d15/{verified-epoch-native,catchup-plan,provisional-reader}.test.cjs
```

Next rehearsal should use a disposable private namespace on the already isolated managed service, no real score or account records, expiring separated roles and a readback that shows no synthetic row escaped. Do not activate the unmounted closer or choose an official coverage epoch based on this fixture.
