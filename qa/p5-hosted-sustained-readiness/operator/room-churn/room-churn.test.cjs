'use strict';
const { test } = require('node:test'), a = require('node:assert/strict');
const { Client, Pool } = require('pg'), path = require('node:path');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const catalogDir = path.resolve(process.env.PINNED_CATALOG_DIR);
const { render } = require(path.join(catalogDir, 'render-catalog.cjs'));
const url = new URL(process.env.LUCKY_CATALOG_OPERATOR_URL);
a.equal(url.hostname, '127.0.0.1');
a.equal(url.pathname, '/lucky_catalog_qa');
a.equal(url.username, 'lucky_catalog_operator');

const root = path.resolve(process.env.LUCKY_REHEARSAL_RUNTIME);
const storeFile = path.join(root, 'backend/supabase/room-lease-store.cjs');
for (const [file, expected] of [
  [storeFile, '5c62b7fa248a02b62ca0905fe11a3ca423a150f71f839612c929b08f5886b386'],
  [path.join(catalogDir, 'catalog-prepare.sql.in'), '5b4e9dbd2f8ffcc3af982e87045be41a3c2e111d003a6661b90cfb2dff0b0b2f'],
]) a.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), expected);
const { createRoomLeaseStore } = require(storeFile);
const rules = require(path.join(root, 'backend/railway/multi-board-rules.cjs'));
const { requireRuleTransition } = require(path.join(root, 'backend/railway/rule-transition-guard.cjs'));

test('sample physical storage and WAL across indexed renewal and mixed windows', { timeout: 60000 }, async t => {
  const op = new Client({ connectionString: url.href });
  await op.connect(); t.after(() => op.end());
  const q = async (sql, args) => (await op.query(sql, args)).rows[0];
  const version = +(await q("SELECT current_setting('server_version_num') AS v")).v;
  a.equal(Math.floor(version / 10000), 17);
  const settings = await q(`SELECT current_setting('checkpoint_timeout') AS checkpoint_timeout,
    current_setting('autovacuum') AS autovacuum, current_setting('autovacuum_naptime') AS autovacuum_naptime,
    current_setting('full_page_writes') AS full_page_writes,
    current_setting('wal_compression') AS wal_compression, current_setting('wal_segment_size') AS wal_segment_size`);
  const roster = Array.from({ length: 100 }, () => randomUUID()), run = randomUUID(), owner = randomUUID();
  const catalog = { run, ref: 'tpwmcozkzlvolehozzri', db: 'lucky_catalog_qa', uids: roster };
  const { sql, role } = render(catalog, 'prepare');
  await op.query(sql);
  const pass = randomBytes(20).toString('hex');
  await op.query("ALTER ROLE " + role + " LOGIN PASSWORD '" + pass + "'");
  const dsn = new URL(url.href); dsn.username = role; dsn.password = pass;
  const pool = new Pool({ connectionString: dsn.href, max: 1, connectionTimeoutMillis: 1000 });
  let ended = false;
  t.after(async () => { if (!ended) await pool.end(); });
  const lease = createRoomLeaseStore(pool), now = () => Date.now() + 120000;
  let rematches = 0;
  const names = ['A', 'B', 'C', 'D'];
  async function make(seats, nearFinish = false) {
    const room = { id: randomUUID(), game: rules.create(names, 'free', () => 0.37, 2), rev: 0, seats };
    if (nearFinish) room.game.players[0].pos = 99;
    await pool.query(`INSERT INTO lg_p5p_game.rooms(room_id,mode,seats,game_state,deadline_ms,status,lease_owner,lease_epoch,lease_until)
      VALUES($1,'free',$2,$3,$4,'playing',$5,1,clock_timestamp()+interval '30 seconds')`,
      [room.id, JSON.stringify(seats), JSON.stringify(room.game), now(), owner]);
    return room;
  }
  for (const [i, uid] of roster.entries()) await pool.query("INSERT INTO lg_p5p_game.players(uid,display_name,name_key) VALUES($1,$2::text,$2::text)", [uid, "fixture-" + i]);
  const rooms = [];
  for (let i = 0; i < 25; i++) rooms.push(await make(roster.slice(i * 4, i * 4 + 4).map(uid => ({ uid })), i < 5));
  async function turn(room, dice) {
    const game = structuredClone(room.game), actorIndex = game.current;
    const outcome = rules.turn(game, dice, () => 0.37);
    const receipt = { type: 'roll', actorIndex, dice, outcome }, awards = [];
    const award = (tag, kind, points) => ({ eventId: room.id + ':' + tag, gameId: room.id, uid: room.seats[actorIndex].uid, mode: 'free', kind, points });
    if (outcome.reward) awards.push(award('lucky', 'lucky_box', outcome.reward));
    if (game.over) awards.push(award('win', 'win', 10));
    requireRuleTransition(room.game, game, receipt, awards);
    const rev = await lease.commitFencedTurn({ roomId: room.id, ownerId: owner, leaseEpoch: 1,
      expectedRevision: room.rev, deadlineMs: game.over ? null : now(), game, receipt, awards });
    a.equal(rev, room.rev + 1);
    room.rev = rev; room.game = game;
  }
  // Force the writer backend to flush its cumulative stats, not the provider's autovacuum.
  async function snapshot() {
    await pool.query('SELECT pg_stat_force_next_flush()');
    try { await q('SELECT pg_stat_force_next_flush()'); } catch (error) { if (error.code !== '42501') throw error; }
    return q(`SELECT s.n_tup_upd::int AS upd,s.n_tup_hot_upd::int AS hot,s.n_dead_tup::int AS dead,
      s.autovacuum_count::int AS autovacuum, s.vacuum_count::int AS vacuum,
      pg_relation_size(s.relid)::int AS heap, pg_indexes_size(s.relid)::int AS indexes,
      pg_total_relation_size(s.relid)::int AS rooms_total,
      pg_total_relation_size('lg_p5p_game.turn_receipts')::int AS receipts_total,
      pg_database_size(current_database())::int AS db_bytes,
      pg_current_wal_insert_lsn()::text AS lsn,
      (SELECT wal_fpi::int FROM pg_stat_wal) AS fpi,
      (SELECT wal_bytes::text FROM pg_stat_wal) AS wal_counter,
      (SELECT COALESCE(sum(size),0)::int FROM pg_ls_waldir() WHERE name ~ '^[A-F0-9]{24}$') AS retained
      FROM pg_stat_user_tables s WHERE s.relid='lg_p5p_game.rooms'::regclass`);
  }
  const windows = [], baselines = {};
  for (const mode of ['renewal', 'mixed']) {
    await op.query('CHECKPOINT');
    let prev = await snapshot();
    baselines[mode] = prev;
    for (let round = 0; round < 3; round++) {
      for (let n = 0; n < 10; n++) {
        for (let i = 0; i < rooms.length; i++) {
          const room = rooms[i];
          a.equal(await lease.renew(room.id, owner, 1, 30), true);
          if (mode === 'mixed') {
            for (let j = 0; j < 2; j++) {
              await turn(rooms[i], 1 + (round + n + i + j) % 6);
              if (rooms[i].game.over) { rooms[i] = await make(room.seats); rematches++; }
            }
          }
        }
      }
      const after = await snapshot();
      const wal = (await q('SELECT pg_wal_lsn_diff($1::pg_lsn,$2::pg_lsn)::int AS bytes',[after.lsn, prev.lsn])).bytes;
      const updates = after.upd - prev.upd, hot = after.hot - prev.hot;
      a.equal(updates, mode === 'renewal' ? 250 : 750);
      a.equal(hot, 0);
      a.ok(wal > 0);
      windows.push({ mode, round: round + 1, updates, hot, wal,
        fpi: after.fpi - prev.fpi, walCounterDelta: Number(BigInt(after.wal_counter) - BigInt(prev.wal_counter)), deadEstimate: after.dead, autovacuumCount: after.autovacuum,
        heap: after.heap, indexes: after.indexes, roomsTotal: after.rooms_total,
        receiptsTotal: after.receipts_total, dbBytes: after.db_bytes, retainedWal: after.retained });
      prev = after;
    }
  }
  const proof = await q(`SELECT (SELECT count(*)::int FROM lg_p5p_game.rooms WHERE status='playing') AS live,
    (SELECT count(*)::int FROM lg_p5p_game.rooms WHERE status='finished') AS finished,
    (SELECT count(*)::int FROM lg_p5p_game.score_events WHERE kind='win' AND points=10) AS wins,
    (SELECT count(*)::int FROM lg_p5p_game.turn_receipts) AS receipts,
    (SELECT sum(revision)::int FROM lg_p5p_game.rooms) AS revisions,
    (SELECT used FROM lg_p5p_scope.receipt_budget) AS budget`);
  a.ok(rematches >= 5);
  a.deepEqual(proof, { live: 25, finished: rematches, wins: rematches, receipts: 1500, revisions: 1500, budget: 1500 });
  await op.query('VACUUM (ANALYZE) lg_p5p_game.rooms');
  const afterManualVacuum = await snapshot();
  a.equal(afterManualVacuum.dead, 0);
  a.equal(afterManualVacuum.vacuum, 1);
  t.diagnostic('ROOM_CHURN ' + JSON.stringify({ version, settings, baselines, windows, proof, afterManualVacuum }));
  await pool.end(); ended = true;
  await op.query(render(catalog, 'retire').sql);
  await op.query(render(catalog, 'drop').sql);
  a.equal((await q("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname LIKE 'lg_p5p_%'")).n, 0);
});
