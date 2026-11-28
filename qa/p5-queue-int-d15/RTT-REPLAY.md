# Free4 latency replay (disposable PostgreSQL only)

Run the archived candidate source and pinned runtime with:

    LUCKY_QA_QUEUE_CASE=rtt LUCKY_QA_RX_MS=80 bash qa/p5-queue-int-d15/run-local.sh

Use PostgreSQL 17 binaries in `PGBIN`. The valid delay settings are 0, 35, 80 and 140 ms. Copy only the QA harness files to the baseline checkout and build each runtime independently. Never point the harness at a hosted database. Start each trial with a clean loopback cluster and no other local test using the same port.

Each trial uses two real packaged listeners, six rooms and 24 fresh, synthetic WebSocket identities. It checks exact FIFO seats, one room per group, revision zero and unique durable placements. Browser substitute timestamps record the command send and first `preparing` and `state` packets. Added delay is in the Node/PostgreSQL boundary after each successful response. A real database COMMIT releases locks. This is not a physical network emulator, an end-to-end browser test or a Railway capacity limit. Lock wait ends when Node receives the real advisory-acquire response; lock hold ends at the actual COMMIT or ROLLBACK response before the injected delay. A busy optional claim is not counted as acquired; report deferred attempts and errors separately.

The rejected experimental scheduler used a 25 ms retry after a deferred allocation/watch, with a 350 ms per-listener quiet period before another early retry. It did not activate without waiters. Keep the ordinary scheduler if that faster retry adds contention under higher delays, even when a local no-delay run improves. Do not apply the experimental variant in Staging.

For a future, separately approved one-room latency pilot: pin exact SHA, run the fresh production-shaped writer gate with the exact scoped credential, collect queue entry, fourth join, preparing, and state, distinguish client elapsed time from listener send time, and count advisory-lock timeouts. Stop on scope drift, unexpected data writes, auth failure or budget/cutoff. The fixed one-room scope does not authorize multi-room capacity tests.
