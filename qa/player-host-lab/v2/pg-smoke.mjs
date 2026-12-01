import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createRoom} from './host-authority.mjs';
import {decode} from '../packed-receipt.mjs';
import {postgresResult} from './pg-finalize.mjs';
import {makeSerial} from './host-authority.mjs';

const req=createRequire(import.meta.url),{Client}=req(process.env.LUCKY_PG_PATH??'pg');
const rules=req(resolve(process.env.LUCKY_RULES_PATH));
const port=+process.env.LUCKY_V2_PG_PORT;
const passwords={postgres:process.env.LUCKY_V2_PG_ADMIN_PW,lab_writer:process.env.LUCKY_V2_PG_WRITER_PW,lab_player:process.env.LUCKY_V2_PG_PLAYER_PW};
assert.ok(port>=55000&&port<56000&&Object.values(passwords).every(s=>/^[a-f0-9]{48}$/.test(s)));
assert.equal(new Set(Object.values(passwords)).size,3);
const open=async user=>{const c=new Client({host:'127.0.0.1',port,database:'lucky_p2p_lab',user,password:passwords[user],connectionTimeoutMillis:2500});await c.connect();return c;};
const writer=await open('lab_writer'),player=await open('lab_player'),admin=await open('postgres');
const version=+(await admin.query('SHOW server_version_num')).rows[0].server_version_num;
assert.ok(version>=170000&&version<180000);
const bytes=client=>({pgDown:client.connection.stream.bytesRead,pgUp:client.connection.stream.bytesWritten});
const diff=(after,before)=>({pgDown:after.pgDown-before.pgDown,pgUp:after.pgUp-before.pgUp});
const members=['lab-a','lab-b','lab-c','lab-d'],now=()=>1800000000000,mono=()=>5;
const store=postgresResult(writer),queue=makeSerial();
try{
  await assert.rejects(()=>player.query("INSERT INTO lab_rank.award VALUES('fake-match', 'lab-a', 9000)"),{code:'42501'});
  await assert.rejects(()=>player.query('SELECT * FROM lab_rank.result'),{code:'42501'});
  await assert.rejects(()=>writer.query("UPDATE lab_rank.award SET points=9999 WHERE false"),{code:'42501'});
  await assert.rejects(()=>createRoom({rules,room:'vip-unentitled',mode:'vip',members:members.slice(0,2),
   checkVip:async uid=>uid==='lab-a'}),/VIP_REQUIRED/);
  const entitled=await createRoom({rules,room:'vip-entitled',mode:'vip',members:members.slice(0,2),checkVip:async()=>true});
  await assert.rejects(()=>entitled.join('lab-outsider'),/MEMBERSHIP/);
  const outcomes=[];
  for(const failure of ['none','rollback','lost-ack']){
    let pendingRecord, firstWritten, firstDown, retryData, calls=0, lost=false;
    const room=await createRoom({rules,room:'lucky-lab-'+failure,members,now,mono,
     rng:max=>max===6?5:11,
     saveResult:record=>queue(async()=>{
       calls++;
       if(pendingRecord)assert.deepEqual(record,pendingRecord);else pendingRecord=record;
       const before=bytes(writer);
       try{
         const added=await store.persist(record,{injectRollback:failure==='rollback'&&calls===1});
         if(calls===1){firstWritten=added;firstDown=diff(bytes(writer),before);}
         if(failure==='lost-ack'&&calls===1)throw Error('LAB_ACK_LOST');
         if(calls===2)retryData={added,...diff(bytes(writer),before)};
       }catch(e){if(calls===1)firstDown=diff(bytes(writer),before);throw e;}
     })});
    const claim=await Promise.all(members.map(x=>room.join(x)));
    const initial=bytes(writer);
    let finalPacket;
    for(let t=0;t<200;t++){
     const before=await room.snapshot(),meter=bytes(writer);
     try{
      const packet=await room.roll(claim[before.game.current],{epoch:before.epoch,rev:before.rev});
      if((await room.snapshot()).game.over){finalPacket=packet;break;}
      assert.deepEqual(bytes(writer),meter);
     }catch(e){
       if(!['LAB_ACK_LOST','LAB_ROLLBACK'].includes(e.message))throw e;
       lost=true;
       assert.equal((await room.snapshot()).game.over,false);
       const query=await admin.query('SELECT count(*)::int n FROM lab_rank.result WHERE match_id=$1',[room.ctx.room]);
       assert.equal(query.rows[0].n,failure==='lost-ack'?1:0);
       const last=await room.tick();
       assert.equal(last.type,'settled');finalPacket=last.packet;break;
     }
    }
    const finished=await room.snapshot();
    assert.equal(finished.game.over,true);assert.equal(lost,failure!=='none');
    assert.equal(calls,failure==='none'?1:2);
    const stream=await open('lab_writer');let restartRead;
    try{
      const meter=bytes(stream),durable=await postgresResult(stream).get(room.ctx.room);
      restartRead=diff(bytes(stream),meter);
      assert.deepEqual(durable.terminal,{epoch:finished.epoch,rev:finished.rev,map:finished.game.map,winnerSeat:finished.game.winner,
       positions:finished.game.players.map(p=>p.pos),scores:finished.game.players.map(p=>p.score)});
      assert.equal(durable.winner,members[finished.game.winner]);
      const pub=await crypto.subtle.importKey('jwk',durable.publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
      assert.ok(Buffer.from(finalPacket).equals(Buffer.from(durable.receipt,'base64url')));
      assert.equal((await decode(durable.ctx,finalPacket,pub)).rev,finished.rev);
    }finally{await stream.end();}
    const {rows:[sizes]}=await admin.query('SELECT pg_column_size(record)::int record FROM lab_rank.result WHERE match_id=$1',[room.ctx.room]);
    const {rows}=await admin.query('SELECT uid,points FROM lab_rank.award WHERE match_id=$1 ORDER BY uid',[room.ctx.room]);
    assert.deepEqual(rows,pendingRecord.awards.filter(x=>x.points>0).toSorted((a,b)=>a.uid.localeCompare(b.uid)));
    if(failure==='lost-ack')assert.equal(retryData.added,false);
    if(failure==='rollback')assert.equal(retryData.added,true);
    await assert.rejects(()=>store.persist({...pendingRecord,winner:'forged'}),/SETTLEMENT_CONFLICT/);
    outcomes.push({failure,turns:finished.rev,nonFinalPgBytes:0,finalizationFirst:firstDown,firstWritten,repeat:retryData??null,
     newConnectionReadbackAfterHandshake:restartRead,steadyPlusSettlement:diff(bytes(writer),initial),
     resultsRows:1,storedJsonbBytes:sizes.record,awardsRows:rows.length,finalizationAttempts:calls});
  }
  console.log(JSON.stringify({proof:'disposable PostgreSQL 17; no Supabase connection; phase counters exclude startup',
   version,denials:{unentitledVip:true,outsideMembership:true,clientRead:true,clientWrite:true,writerUpdate:true},outcomes}));
}finally{await Promise.all([writer.end(),player.end(),admin.end()]);}
