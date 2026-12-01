'use strict';
const { test } = require('node:test'), a = require('node:assert/strict');
const { readFileSync } = require('node:fs'), path = require('node:path');
const { createHash, randomUUID, randomBytes } = require('node:crypto');
const { runInNewContext } = require('node:vm');
const { setTimeout: sleep } = require('node:timers/promises');
const dir = path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME, 'backend/railway');
const base = readFileSync(path.join(dir, 'secure-server.cjs'), 'utf8');
const candidate = readFileSync(process.env.EARLY_REARM_LISTENER, 'utf8');
const hash = s => createHash('sha256').update(s).digest('hex');
a.equal(hash(base), 'd655c800bc899063d76e9859637ed746a412cd8ebc616ed5c727657e68112366');
a.equal(hash(candidate), '13f0cab488b89797ae73530fa2fd9ccfe2e5a6c7d526bb91e6bbeed912977216');
const Rules = require(path.join(dir, 'multi-board-rules.cjs'));
const owner = randomUUID();
const scopeStart = Date.now();
const turnMs = 20000;

function fixture(source, room, durable) {
  const rooms = new Map([[room.id, room]]), timers = new Set(), outcomes = [], calls = [];
  const start = source.indexOf('function schedule(room)'), end = source.indexOf('async function handle(ws,msg)', start);
  a.ok(start >= 0 && end > start);
  let elapsed = 0, adjustment = 0, scopeClosed = false;
  const now = () => scopeStart + elapsed + adjustment;
  function setTimer(fn, delay) {
    const timer = { fn, at: elapsed + delay, unref() {} };
    timers.add(timer); return timer;
  }
  async function runTo(at, waitForIo = true) {
    while (true) {
      const timer = [...timers].sort((x, y) => x.at - y.at)[0];
      if (!timer || timer.at > at) break;
      elapsed = timer.at; timers.delete(timer); timer.fn();
      if (waitForIo) {
        for (let i = 0; room.busy && i < 200; i++) await sleep(3);
        a.equal(room.busy, false, 'callback settled');
      }
    }
    elapsed = at;
  }
  const api = runInNewContext(source.slice(start, end) + '\n({ schedule, advance })', {
    Date: { now }, setTimeout: setTimer, clearTimeout: timer => timers.delete(timer), setImmediate,
    Rules, TURN_MS: turnMs, OWNER_ID: owner, rooms, pilot: null,
    scopeExpired: () => scopeClosed, structuredClone, crypto: require('node:crypto'),
    requireRuleTransition: require(path.join(dir, 'rule-transition-guard.cjs')).requireRuleTransition,
    leaseBarrier: require(path.join(dir, 'lease-renewal-barrier.cjs')),
    renewRoomLease() { throw Error('unexpected deferred renew'); },
    transmit: (_room, event) => outcomes.push(event.type),
    retireFinishedSharedFreeRoom() {},
    haltRoom(r, why) { r.halted = why; timers.delete(r.timer); },
    console: { error() {} },
    store: { async commitFencedTurn(c) {
      calls.push({ args: c, wallMs: now() - scopeStart });
      return durable ? durable(c) : c.expectedRevision + 1;
    } },
  });
  return { ...api, runTo, now, calls, outcomes, timers, rooms, room,
    closeScope: () => { scopeClosed = true; }, jump: offset => { adjustment = offset; } };
}
function gameRoom(uids = Array.from({ length: 4 }, () => randomUUID())) {
  return { id: randomUUID(), rev: 0, revision: 0, mode: 'free', leaseEpoch: 1, busy: false,
    seats: uids.map(uid => ({ uid })), game: Rules.create(['A', 'B', 'C', 'D'], 'free', () => 0.37, 2),
    deadline: scopeStart + turnMs };
}
function pendingAt(f) { return [...f.timers].map(t => t.at); }
for (const [name, source] of [['baseline', base], ['candidate', candidate]]) {
  test(name + ': stable clock commits one skip and arms the next turn', async () => {
    const f = fixture(source, gameRoom());
    f.schedule(f.room); await f.runTo(20001);
    a.equal(f.calls.length, 1); a.equal(f.calls[0].wallMs, 20001);
    a.deepEqual(f.outcomes, ['timeout']); a.deepEqual(pendingAt(f), [40002]);
  });
}
test('baseline loses an early tick; candidate re-arms and writes one timeout only', async () => {
  for (const [source, repaired] of [[base, false], [candidate, true]]) {
    const f = fixture(source, gameRoom());
    f.schedule(f.room); await f.runTo(10000); f.jump(-500);
    await f.runTo(20001);
    a.equal(f.now() - scopeStart, 19501);
    a.equal(f.calls.length, 0); a.deepEqual(pendingAt(f), repaired ? [20501] : []);
    await f.runTo(20501);
    a.equal(f.calls.length, repaired ? 1 : 0);
    if (repaired) {
      a.equal(f.calls[0].wallMs, 20001);
      a.equal(f.calls[0].args.receipt.type, 'timeout');
      a.deepEqual(pendingAt(f), [40502]);
    }
  }
});
test('early re-arm, concurrent legitimate roll and busy retry do not double-advance', async () => {
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const f = fixture(candidate, gameRoom(), async c => { await barrier; return c.expectedRevision + 1; });
  f.schedule(f.room); f.jump(-500); await f.runTo(20001);
  const roll = f.advance(f.room, 1);
  a.equal(f.room.busy, true);
  await f.runTo(20501, false);
  a.deepEqual(pendingAt(f), [20601]);
  a.equal(f.calls.length, 1);
  release(); await roll; await f.runTo(20601);
  a.deepEqual(f.outcomes, ['roll']); a.equal(f.calls.length, 1);
  a.deepEqual(pendingAt(f), [40002]);
});
for (const kind of ['halted', 'scope-closed', 'stale-revision', 'untracked-early']) {
  test('candidate does not re-arm or commit the ineligible callback: ' + kind, async () => {
    const f = fixture(candidate, gameRoom());
    f.schedule(f.room); f.jump(-500);
    if (kind === 'halted') f.room.halted = true;
    if (kind === 'scope-closed') f.closeScope();
    if (kind === 'stale-revision') f.room.revision++;
    if (kind === 'untracked-early') f.rooms.delete(f.room.id);
    await f.runTo(20501);
    a.equal(f.calls.length, 0); a.deepEqual(pendingAt(f), []);
  });
}

test('re-armed timeout persists one receipt; lost DB fence persists none', {
  skip: !process.env.LUCKY_CATALOG_OPERATOR_URL, timeout: 13000,
}, async t => {
  const { Client, Pool } = require('pg');
  const { render } = require(path.join(process.env.PINNED_CATALOG_DIR, 'render-catalog.cjs'));
  const url = new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
  a.equal(url.hostname, '127.0.0.1');
  a.equal(url.pathname, '/lucky_catalog_qa');
  a.equal(url.username, 'lucky_catalog_operator');
  const op = new Client({ connectionString: url.href }); await op.connect(); t.after(() => op.end());
  a.equal(Math.floor(+(await op.query("SHOW server_version_num")).rows[0].server_version_num / 10000), 17);
  a.equal(hash(readFileSync(path.join(process.env.PINNED_CATALOG_DIR, 'catalog-prepare.sql.in'), 'utf8')), '5b4e9dbd2f8ffcc3af982e87045be41a3c2e111d003a6661b90cfb2dff0b0b2f');
  const roster = Array.from({ length: 100 }, () => randomUUID()), run = randomUUID();
  const config = { run, ref: 'tpwmcozkzlvolehozzri', db: 'lucky_catalog_qa', uids: roster };
  const { sql, role } = render(config, 'prepare'); await op.query(sql);
  const pass = randomBytes(20).toString('hex'); await op.query("ALTER ROLE " + role + " LOGIN PASSWORD '" + pass + "'");
  const dsn = new URL(url.href); dsn.username = role; dsn.password = pass;
  const pool = new Pool({ connectionString: dsn.href, max: 1 }); let ended = false;
  t.after(async () => { if (!ended) await pool.end(); });
  const { createRoomLeaseStore } = require(path.join(dir, '../supabase/room-lease-store.cjs'));
  const store = createRoomLeaseStore(pool);
  for (const [offset, valid] of [[0, true], [4, false]]) {
    const room = gameRoom(roster.slice(offset, offset + 4));
    await pool.query(`INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until)
      VALUES($1,'free',$2,$3,$4,'playing',$5,1,clock_timestamp()+interval '30 seconds')`,
      [room.id, JSON.stringify(room.seats), JSON.stringify(room.game), room.deadline, valid ? owner : randomUUID()]);
    const f = fixture(candidate, room, c => store.commitFencedTurn(c));
    f.schedule(room); f.jump(-500);
    await f.runTo(20001); a.equal(f.calls.length, 0);
    await f.runTo(20501); a.equal(f.calls.length, 1);
    const read = (await op.query(`SELECT r.revision::int,r.game_state->>'current' AS actor,
      (SELECT count(*)::int FROM lg_p5p_game.turn_receipts t
        WHERE t.room_id=r.room_id AND t.event_type='timeout' AND t.roll IS NULL) AS skips,
      (SELECT count(*)::int FROM lg_p5p_game.score_events s WHERE s.game_id=r.room_id) AS awards
      FROM lg_p5p_game.rooms r WHERE r.room_id=$1`, [room.id])).rows[0];
    a.deepEqual(read, { revision: +valid, actor: valid ? '1' : '0', skips: +valid, awards: 0 });
    a.deepEqual(f.outcomes, valid ? ['timeout'] : []);
    a.equal(Boolean(room.halted), !valid);
    t.diagnostic('WALL_REARM_DB ' + JSON.stringify({ validOwner: valid, ...read }));
  }
  a.equal((await op.query('SELECT used FROM lg_p5p_scope.receipt_budget')).rows[0].used,1);
  await pool.end(); ended = true;
  await op.query(render(config, 'retire').sql); await op.query(render(config, 'drop').sql);
});
