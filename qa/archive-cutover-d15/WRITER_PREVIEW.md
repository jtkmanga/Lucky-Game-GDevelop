# Staging acceptance: fenced award writer only

This QA artifact is not a release build. It requires the already authorized single-replica Railway Staging project/environment, the isolated Supabase Session Pooler with verified TLS, a new short binding, exactly two authorized VIP test identities, and `LUCKY_ARCHIVE_WRITER_QA=true`. No other runtime mode or unfenced fallback. The packaged server must prove the exact enabled ALWAYS INSERT guard and narrow private period predicate, effective privilege separation, independent Free and VIP checkout PIDs, consistent PID across transaction and rollback, and successful real predicate execution. Both probes discard their physical checkout and write no game rows. SQL status proof is evidence for those checkouts, not an assertion that any other pool mode is safe.

The archival closer, reader, backfill and archive endpoint are deliberately not packaged or enabled. `managed-writer-only.PROPOSAL.sql` is a reviewed candidate, not an applied migration. Its two function bodies match the earlier proven source; its ACL installation was tested in one disposable PostgreSQL 17.12 transaction by a non-superuser schema/table owner with CREATEROLE. There was no install on managed Staging. Both a disabled guard and a granted snapshot column prevent startup; active exact schema passes, and observer acquires both shared-lock keys exclusively afterwards to prove checkout/rollback did not leave locks behind.

```sh
python3 tools/prepare_railway_secure.py
LUCKY_PG17_BIN=/absolute/postgresql/17/bin \
LUCKY_PG_DRIVER=/absolute/node_modules/pg \
LUCKY_QA_ARCHIVE_PACKAGED=1 \
node --test qa/archive-cutover-d15/{native-cutover,wiring,coverage-plan}.test.cjs qa/free4-pilot-admission.test.cjs
```

Result: **45/45** on Node 24 and native PostgreSQL 17.12 with pg 8.23.1. Artifact UI v12 HTML SHA-256: `d63ea39bc1db1796fe3f9cf268886df0f93e7ac122be1068d0c1f754dbe38975` (same as hosted VIP2). These are native/package tests of the writer change, not a repeat of hosted VIP eligibility.

## Managed rehearsal, after exact deploy approval

1. Recheck Railway active rollback snapshot, one replica, no unrelated staged patch and isolated managed database idle / no snapshots. Confirm DB grant assumptions (do not use the existing shared Auth/DB). Stage the exact commit and short-lived new binding/credential together; never redeploy from stale desired settings.
2. Apply only the writer gate SQL on the isolated database in one transaction and verify catalog. Deploy via the explicit Railway Staging approval. Confirm `/health`, isolated Auth ref, and no archive or purchase route. Do not infer provider session affinity from the local native run.
3. In one approved VIP2 room trigger a normal scoring turn and verify exactly one room revision, receipt and score entry committed together. Record only aggregate evidence. Don't repeat old eligibility or Free4 acceptance unless the new boundary warrants it. If login or score cannot be verified, report the narrower result and restore.
4. Restore the previous running Railway snapshot and confirm restored Auth/ready. Close only the QA room, remove the two expiring test grants, rebind the previous closed room and retire the credential; disable the preview flag without redeploying. No actual snapshots are expected. Leaving the guard installed in the isolated database is safer than enabling unfenced scoring again; any later guard removal requires verified zero snapshots and an approved migration. A future managed archive is a separate release gate with its own roles, catch-up and readout.
