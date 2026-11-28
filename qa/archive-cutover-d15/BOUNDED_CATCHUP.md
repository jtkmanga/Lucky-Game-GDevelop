# Bounded archive catch-up — disposable review only

The unmounted verified closer can target **one** explicitly selected, canonical Bangkok period, limited to the most recent **seven closed periods of that mode**. It reacquires the existing exclusive per-mode/per-window protection and confirms the selection again under the lock. The independently enabled database guards enforce the same horizon, canonical bounds, lock and verified epoch. Gameplay cannot read archives, the reader cannot write them, and the closer cannot write scores. It is intentionally provisional and does not publish a route, deploy a service, or schedule a job.

The read-only planner returns the oldest eligible missing period for review without writing anything. An older unresolved hole produces `hold_aged_out`, not a truncated plan that appears complete. No unbounded historical rebuild or reset exists. Do not infer coverage or assign a real epoch from date arithmetic or the presence of a few ledger rows; the verified boundary requires independent proof of every writer. The closer trusts its archive-only role to compute truthful aggregates; the database trigger proves date/lock/epoch, not the correctness of arbitrary snapshot payloads from that trusted role.

PostgreSQL 17.12, pg 8.23.1, separate loopback physical sessions with SCRAM: Free and VIP both passed at the **seventh** closed period, while the eighth/active period and the wrong lock were refused by the database. A delayed award blocked closing; after commit the snapshot captured the 10 points once, and acknowledgement-loss readback and retry did not duplicate it. A pre-epoch or missing-epoch period cannot be closed. No managed changes occurred. The closer and guard clocks are controlled only inside native fixture sessions; real writer, locks, queries and commits run on PostgreSQL.

```sh
LUCKY_PG17_BIN=/absolute/pg17/bin LUCKY_PG_DRIVER=/absolute/node_modules/pg \
node --test qa/archive-cutover-d15/{verified-epoch-native,catchup-plan}.test.cjs
```

Combined result: **8/8**. Next: stage-only rehearsal with separate closer/reader credentials and an audited per-mode test epoch, in a scoped provisional output path. Keep the production schedule, application route and managed archive unchanged until the rehearsal and release checks succeed.
