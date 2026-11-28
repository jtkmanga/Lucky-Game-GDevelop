# P5: Free4 registration transaction setup A/B (local only)

Base `ac871876e45b3885de3ee8f6719e414c5073c5b8`, exact reader blob `725995b1e64a691771118a61803b484afbd7a619`. The hosted diagnostic showed ~240 ms responses for the profile read and seat bind, with warm checkout under 2 ms. This lab tests one less serial client round trip; it does not measure or attribute the live SQL round-trip floor.

The variant batches static BEGIN plus SET LOCAL timeout limits only in register. The advisory lock and protected statement remain separate so READ COMMITTED acquires a fresh statement snapshot *after* obtaining the lock; the COMMIT reconciliation code is untouched. No SQL from users is interpolated. No change in grants, rules, data schema, v12 or deployed source.

| Injected query response delay + Auth delay | Fourth join WS payload to all states, base → variant | Register range, base → variant |
| --- | --- | --- |
| 80 ms + 900 ms | 4004.9 → 3916.1 ms | 404.7–889.8 → 323.5–803.6 ms |
| 220 ms + 900 ms | 10373.1 → 8033.3 ms | 1105.7–2432.8 → 885.5–2260.6 ms |

One sample per fixture combination, 4/4 packaged loopback samples pass. High-delay join difference includes allocator scheduling/deferred reads and is not the direct saved RTT or proof of passing the hosted click-to-board gate. Native contention/replacement/FIFO and stale watch/renewal **2/2**. Generated v12 hash unchanged `d63ea39bc1db1796fe3f9cf268886df0f93e7ac122be1068d0c1f754dbe38975`. **No hosted run or cost.**

Run the exact base/variant separately with `PGBIN` pointing to PG17, runtime dependencies installed and the packaged app rebuilt. Use `LUCKY_QA_PHASES=1 LUCKY_QA_PHASE_AUTH=900 LUCKY_QA_PHASE_RX=80` then `220` with `bash qa/p5-hosted-d15/run-local.sh`. For contention, use `LUCKY_QA_QUEUE_CASE=contention bash qa/p5-queue-int-d15/run-local.sh`. All runners are local fixtures. The draft patch is not a deploy artifact. Next, compare verified warm SQL from both regions in a separately scoped run and keep the existing browser acceptance gate.

```diff
--- a/backend/railway/shared-free-queue.cjs
+++ b/backend/railway/shared-free-queue.cjs
@@ -3,12 +3,14 @@
 const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 function id(x){if(typeof x!=='string'||!UUID.test(x))throw Error('invalid UUID');return x.toLowerCase();}
 function mode(x){if(x!=='free')throw Error('Experimental shared queue is Free4 only');return x;}
-async function withTx(pool,fn,probe=null,phase=null){
+async function withTx(pool,fn,probe=null,phase=null,batchSetup=false){
  const c=await (probe&&phase?probe.span(phase,()=>pool.connect()):pool.connect());
  let good=false,committing=false;
  try{
-  await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
-  await c.query("SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '4s'");
+  const begin='BEGIN ISOLATION LEVEL READ COMMITTED';
+  const limits="SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '4s'";
+  if(batchSetup)await c.query(begin+'; '+limits);
+  else {await c.query(begin);await c.query(limits);}
   const r=await fn(c);
   committing=true;
   const result=await c.query('COMMIT');
@@ -61,7 +63,7 @@
     if(row.prior_count===1)return {state:'assigned',roomId:row.room_id};
     if(!row.queued)throw Error('registration not confirmed');
     return {state:'waiting'};
-   },probe,'register_checkout');
+   },probe,'register_checkout',true);
   },
   async cancel(uid,generation){
    uid=id(uid);generation=id(generation);
```
