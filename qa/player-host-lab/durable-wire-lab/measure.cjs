'use strict';
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const {Client} = require(process.env.LUCKY_PG_MODULE || 'pg');
const port = Number(process.env.LUCKY_WIRE_PORT), password = process.env.LUCKY_WIRE_PW;
assert.ok(port >= 55000 && port < 56000 && /^[0-9a-f]{48}$/.test(password));
const open = async () => {
  const c = new Client({host:'127.0.0.1', port, database:'lucky_wire_lab',
    user:'lucky_wire_lab', password, ssl:false, connectionTimeoutMillis:2000});
  await c.connect();
  return c;
};
const sql = `
CREATE SCHEMA wire;
CREATE TABLE wire.rooms (id integer PRIMARY KEY, epoch integer NOT NULL DEFAULT 1, rev integer NOT NULL DEFAULT 0);
CREATE TABLE wire.outbox (id integer REFERENCES wire.rooms, rev integer, packet bytea NOT NULL, PRIMARY KEY(id,rev));
CREATE PROCEDURE wire.append_batch(p bytea) LANGUAGE plpgsql AS $$
DECLARE i int; r int; e int; s int; packet bytea; retained bytea; new_rev int;
BEGIN
 IF length(p) = 0 OR length(p) > 64*91 OR length(p)%91 <> 0 THEN
   RAISE EXCEPTION 'shape';
 END IF;
 FOR i IN 0..length(p)/91-1 LOOP
   r := get_byte(p,i*91)*256+get_byte(p,i*91+1);
   e := get_byte(p,i*91+2)*256+get_byte(p,i*91+3);
   s := get_byte(p,i*91+4)*256+get_byte(p,i*91+5);
   packet := substring(p from i*91+7 for 85);
   UPDATE wire.rooms SET rev = s WHERE id = r AND epoch = e AND rev = s-1 RETURNING rev INTO new_rev;
   IF FOUND THEN
     INSERT INTO wire.outbox VALUES(r,s,packet);
   ELSE
     SELECT o.packet INTO retained FROM wire.outbox o JOIN wire.rooms x USING(id)
       WHERE x.epoch=e AND o.id=r AND o.rev=s;
     IF retained IS DISTINCT FROM packet THEN RAISE EXCEPTION 'revision/epoch/payload'; END IF;
   END IF;
 END LOOP;
END $$;
`;
const snapshot = c => [c.connection.stream.bytesWritten, c.connection.stream.bytesRead];
const difference = (c,b) => snapshot(c).map((v,i)=>v-b[i]);
const pack = (room,rev,epoch=1) => {
  const p = Buffer.alloc(91, 0x77);
  p.writeUInt16BE(room,0); p.writeUInt16BE(epoch,2); p.writeUInt16BE(rev,4);
  return p;
};
const call = (c, packets) => c.query({name:'wire_append_v1',text:'CALL wire.append_batch($1)',values:[Buffer.concat(packets)]});
const summary = (v,n) => Number((v/n).toFixed(3));
(async () => {
  const a = await open();
  try {
    const version = Number((await a.query('SHOW server_version_num')).rows[0].server_version_num);
    assert.ok(version >= 170000 && version < 180000);
    assert.equal((await a.query('SHOW synchronous_commit')).rows[0].synchronous_commit,'on');
    assert.equal((await a.query('SHOW fsync')).rows[0].fsync,'on');
    await a.query(sql);
    const lsn = async () => (await a.query('SELECT pg_current_wal_insert_lsn() AS pos')).rows[0].pos;
    const arms = [];
    for (const batchSize of [1,4,8,16,32,64]) {
      await a.query('TRUNCATE wire.rooms, wire.outbox; INSERT INTO wire.rooms(id) SELECT generate_series(1,64)');
      const w = await open();
      try {
        for(let i=1; i<=64; i+=batchSize) await call(w, Array.from({length:batchSize},(_,j)=>pack(i+j,1)));
        const startWal = await lsn(), startBytes = snapshot(w), durations = [];
        for(let rev=2; rev<=65; rev++) {
          for(let i=1; i<=64; i+=batchSize) {
            const packets = Array.from({length:batchSize},(_,j)=>pack(i+j,rev));
            const start = performance.now();
            await call(w,packets);
            durations.push(performance.now()-start);
          }
        }
        const [up,down] = difference(w,startBytes), endWal = await lsn();
        const wal = Number((await a.query('SELECT pg_wal_lsn_diff($1,$2) AS n',[endWal,startWal])).rows[0].n);
        const turns = 4096;
        assert.equal(Number((await a.query('SELECT count(*) AS n FROM wire.outbox')).rows[0].n), turns+64);
        assert.equal(Number((await a.query('SELECT count(*) AS n FROM wire.rooms WHERE rev=65')).rows[0].n),64);
        durations.sort((x,y)=>x-y);
        arms.push({batchSize,turns,pgUpBytesPerTurn:summary(up,turns),pgDownBytesPerTurn:summary(down,turns),
          clusterWalBytesPerTurn:summary(wal,turns),sequentialCallAckP95ms:summary(durations[Math.ceil(durations.length*.95)-1],1)});
      } finally {await w.end();}
    }
    let w = await open();
    const recorded = pack(1,66);
    try {
      // The outer authority considers this response lost, even though PostgreSQL really committed.
      await call(w,[recorded]);
    } finally {await w.end();}
    w=await open();
    try {
      const rt = (await w.query('SELECT packet FROM wire.outbox WHERE id=1 AND rev=66')).rows[0].packet;
      assert.deepEqual(rt,recorded.subarray(6));
      await call(w,[recorded]);
      const altered = Buffer.from(recorded); altered[90] ^= 1;
      await assert.rejects(call(w,[altered]));
      await assert.rejects(call(w,[pack(1,67), pack(2,67)])); // second skips a revision
      assert.deepEqual((await w.query('SELECT rev FROM wire.rooms WHERE id=1')).rows,[{rev:66}]);
      assert.equal((await w.query('SELECT packet FROM wire.outbox WHERE id=1 AND rev=67')).rowCount,0);
      await a.query('UPDATE wire.rooms SET epoch=2 WHERE id=1');
      await assert.rejects(call(w,[recorded]));
      await assert.rejects(call(w,[pack(1,67)]));
      await call(w,[pack(1,67,2)]);
      assert.equal((await w.query('SELECT packet FROM wire.outbox WHERE id=1 AND rev=67')).rowCount,1);
    } finally {await w.end();}
    console.log(JSON.stringify({version,fixture:'Loopback PostgreSQL, synthetic 85-byte packets, no settlement/Auth/TLS/WSS',
      checks:['row counts and final revisions','committed response ignored; fresh connection read/replay',
        'same revision payload conflict','batch rollback on skipped revision','stale epoch rejected'],
      arms},null,2));
  } finally {await a.end();}
})().catch(e=>{ console.error(e); process.exitCode=1; });
