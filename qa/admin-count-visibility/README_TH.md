# P3 Admin: Count certainty under PostgreSQL RLS

QA-only: patch the dormant reader in a temporary copy, not the Integration branch or a hosted database. Input pins are from [Integration bbefbd63](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/bbefbd63a50c5cb742827edf3ec0d676978f85ef). Run with Git, the locally installed `pg` dependency and PostgreSQL 17:

```sh
LUCKY_PG17_BIN=/absolute/pg17/bin \\
LUCKY_ADMIN_COUNTS_CHECKOUT=/absolute/checkout-at-bbefbd63 \\
NODE_PATH=/absolute/existing-runtime/node_modules \\
node --test qa/admin-count-visibility/native.test.cjs
```

**Contract:** for this dedicated global aggregate, allow exactly the reviewed unconditional permissive SELECT policy `read_count_groups` for `lucky_count_reader`. Reject an extra applicable SELECT/ALL policy (including PUBLIC), a missing policy, or a different rule. Unrelated policies are ignored. This check is in the same query as the human grant and aggregation; it does not rely on a previous checkout's validation. Keep the existing restricted pool-role, column ACL, search path, statement timeout and per-statement human authorization. Do not leak policy details or feed the unavailable sentinel to the dashboard. An executed query for a revoked operator still produces `ADMIN_ACCESS_DENIED`; an authorized request with an invalid visibility contract yields `ROOM_COUNTS_UNAVAILABLE`. If the underlying connection fails, existing error handling still controls the result.

**Evidence:** 3/3 fresh loopback SCRAM clusters with the actual Node pg pool. Baseline controls reproduced the misleading empty/partial results on the same populated fixture. Candidate returned true zero on a genuinely empty database, rejected missing/partially filtering/PUBLIC restrictive policies, and recovered when policy and human grant were restored. A policy for an unrelated role had no effect. Six persisted rows exercised both modes and live/expired/released leases. A playing row remains counted in the stored `playing` group regardless of lease; **this is not live presence**. 1.26–1.59s per fixture including local setup (n=3); no benchmark claim. All temporary clusters removed.

Next before activation: verify the exact deployed relation and policy contract, the predicate's grants, intended dataset, TLS and session affinity in Staging. Do not copy an offline pass to hosted. Separate ephemeral presence measurements from this dashboard count. No app routes, managed state, payments, or additional cost ($0).
