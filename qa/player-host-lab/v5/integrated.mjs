import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {createRoom} from '../v2/host-authority.mjs';
import {postgresResult} from '../v2/pg-finalize.mjs';
import {openWire} from '../v2/secure-wire.mjs';
import {apply} from '../protocol.mjs';
import {decode} from '../packed-receipt.mjs';
import {rtcPair} from '../transport.mjs';
import {staggered} from './heartbeat.mjs';

const require=createRequire(import.meta.url);
const {Client}=require(process.env.LUCKY_PG_PATH??'pg');
const rules=require(process.env.LUCKY_RULES_PATH);
const port=Number(process.env.LUCKY_V5_PG_PORT);
assert.ok(port>=55000 && port<56000);
const members=['lab-a','lab-b','lab-c','lab-d'],seats=[0,1,2,3];
const faults=['lost-ack','rollback'], roomId=fault=>'v5-free4-'+fault;
const pg=async user=>{
 const password=process.env[user==='lab_writer'?'LUCKY_V5_PG_WRITER_PW':'LUCKY_V5_PG_ADMIN_PW'];
 assert.match(password,/^[a-f0-9]{48}$/);
 const c=new Client({host:'127.0.0.1',port,database:'lucky_p2p_lab',user,password,connectionTimeoutMillis:2500,query_timeout:3000});
 await c.connect();return c;
};
const verifyKey=k=>crypto.subtle.importKey('jwk',k,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
const ms=x=>+x.toFixed(2);
const p=(xs,percent)=>ms(xs.toSorted((a,b)=>a-b)[Math.ceil(percent*xs.length)-1]);
const meter=c=>c.connection.stream.bytesRead+c.connection.stream.bytesWritten;
const awardsOf=record=>record.awards.filter(x=>x.points>0).toSorted((a,b)=>a.uid.localeCompare(b.uid));
const admin=await pg('postgres');
try{
 const pgVersion=Number((await admin.query('SHOW server_version_num')).rows[0].server_version_num);
 assert.ok(pgVersion>=170000&&pgVersion<180000);
 if(process.argv.includes('--readback')){
   const ids=await admin.query('SELECT match_id FROM lab_rank.result ORDER BY match_id');
   assert.deepEqual(ids.rows.map(x=>x.match_id),faults.map(roomId));
   const rows=[];
   for(const fault of faults){
    const id=roomId(fault);
    const {record}= (await admin.query('SELECT record FROM lab_rank.result WHERE match_id=$1',[id])).rows[0];
    const receipt=await decode(record.ctx,Buffer.from(record.receipt,'base64url'),await verifyKey(record.publicKey));
    const q=await admin.query('SELECT uid,points FROM lab_rank.award WHERE match_id=$1 ORDER BY uid',[id]);
    assert.deepEqual(q.rows,awardsOf(record)); assert.ok(q.rows.some(x=>x.uid===record.winner&&x.points>=10));
    assert.equal(receipt.rev,record.terminal.rev);assert.equal(receipt.epoch,2);
    rows.push({fault,rev:receipt.rev,epoch:receipt.epoch,awards:q.rows.map(x=>x.points)});
   }
   console.log(JSON.stringify({phase:'new node process after fast stop and start PG',pgVersion,rows}));
 } else {
  const {RTCPeerConnection}=require(process.env.LUCKY_WERIFT_PATH??'werift');
  const config={iceServers:[],iceUseDefaultStunServer:false,iceUseIpv6:false,iceUseTcp:false,
    iceInterfaceAddresses:{udp4:'127.0.0.1'},iceAdditionalHostAddresses:['127.0.0.1']};
  const tls={key:await readFile(process.env.LUCKY_LAB_TLS_KEY),cert:await readFile(process.env.LUCKY_LAB_TLS_CERT)};
  const wrap=claim=>({claim,wire:randomBytes(24).toString('hex')});
  async function waitFor(fn,max=2500){
   const end=performance.now()+max;
   do {const val=await fn();if(val)return val;await sleep(5);} while(performance.now()<end);
   throw Error('QA_TIMEOUT');
  }
  const rows=[];
  for(const fault of faults){
   let writer=await pg('lab_writer'),wire,record,tries=0,rtcError,pulseError;
   const pairs=new Map(),views=[],claims=[];
   const delay=monitorEventLoopDelay({resolution:10});
   const closePairs=()=>{for(const pair of pairs.values())pair.close();pairs.clear();};
   try{
    const room=await createRoom({rules,room:roomId(fault),members,leaseMs:680,
      rng:max=>max===6?5:11,saveResult:async next=>{
       if(record)assert.deepEqual(next,record);else record=next;
       tries++;
       const added=await postgresResult(writer).persist(next,{injectRollback:fault==='rollback'&&tries===1});
       if(fault==='lost-ack'&&tries===1)throw Error('LAB_ACK_LOST');
       assert.equal(added,fault==='rollback');
      }});
    const key=await verifyKey(room.publicKey);
    const lossActor=[], fallbackRoll=[],rtcRoll=[];
    for(const member of members){const c=await room.join(member);claims.push(wrap(c));views.push(c.state);}
    wire=await openWire({room,tls,claims,heartbeat:({refresh})=>staggered({groups:4,stepMs:40,refresh,onError:e=>{pulseError=e;}})});
    // Preserve registration order so the four actual sockets span distinct buckets.
    for(const seat of seats)await wire.add(seat);
    const opened=await Promise.allSettled([1,2,3].map(async seat=>{
      const pair=await rtcPair(async s=>s,config,RTCPeerConnection);pairs.set(seat,pair);
      const stats=await pair.stats();assert.equal(stats.local,'host');assert.equal(stats.remote,'host');
      pair.peer.addEventListener('message',async ({data})=>{
       try{views[seat]=apply(rules,views[seat],await decode(room.ctx,data,key));}catch(e){rtcError=e;}
      });
    }));
    const bad=opened.find(x=>x.status==='rejected');if(bad)throw bad.reason;
    await waitFor(()=>wire.heartbeatCounts().refreshes>=12);
    const start=wire.counts(), db0=meter(writer), cpu=process.cpuUsage(), wall=performance.now();
    delay.enable();
    const roll=async ({direct=false,withhold=false}={})=>{
     if(rtcError||pulseError)throw rtcError||pulseError;
     const before=await room.snapshot(),t=performance.now();
     const raw=await wire.run(before.game.current,before,seats);
     const ev=await decode(room.ctx,raw,key);
     if(withhold){lossActor.push(before.game.current);return raw;}
     if(direct){
      views[0]=apply(rules,views[0],ev);
      for(const pair of pairs.values())pair.host.send(Buffer.from(raw));
      await waitFor(()=>{if(rtcError)throw rtcError;return views.every(x=>x.rev===ev.rev);});
     }else{
      for(const seat of seats)views[seat]=apply(rules,views[seat],ev);
     }
     const authoritative=await room.snapshot();
     for(const view of views)assert.deepEqual(view,authoritative);
     (direct?rtcRoll:fallbackRoll).push(performance.now()-t);
     return raw;
    };
    for(let i=0;i<7;i++)await roll({direct:true});
    const withheld=await roll({withhold:true});
    const held=await room.snapshot();
    assert.equal(held.rev,8);assert.ok(views.every(v=>v.rev===7));
    assert.equal(meter(writer),db0);
    const migratedStart=performance.now();
    await wire.drop(0);closePairs();
    const moved=await waitFor(async()=>{const t=await room.tick();return t.type==='migrated'&&t;});
    const migrationMs=ms(performance.now()-migratedStart);
    assert.equal(moved.state.host,1);assert.equal(moved.state.epoch,2);
    assert.equal(moved.state.rev,held.rev);
    const staleEvent=await decode(room.ctx,withheld,key);
    for(const i of [1,2,3]){
     views[i]=await wire.repair(i,views[i],{snapshot:true});
     assert.deepEqual(views[i],moved.state);
     assert.throws(()=>apply(rules,views[i],staleEvent),/SEQUENCE/);
    }
    const prejoin=claims[0].claim;
    claims[0]=wrap(await room.join(members[0]));
    assert.notEqual(claims[0].claim.gen,prejoin.gen);
    await wire.add(0,claims[0]);
    views[0]=await wire.repair(0,views[0],{snapshot:true});
    assert.deepEqual(views[0],moved.state);
    wire.setFallback(true);
    await roll();
    const firstPlayableMs=ms(performance.now()-migratedStart);
    let terminal, beforeRetry;
    for(let i=0;i<190;i++){
     try{await roll();assert.equal(meter(writer),db0);}
     catch(e){
      if(e.message!==(fault==='lost-ack'?'LAB_ACK_LOST':'LAB_ROLLBACK'))throw e;
      beforeRetry=(await room.snapshot());
      assert.equal(beforeRetry.game.over,false);assert.ok(views.every(v=>v.rev===beforeRetry.rev));
      const q=await admin.query('SELECT count(*)::int n FROM lab_rank.result WHERE match_id=$1',[room.ctx.room]);
      assert.equal(q.rows[0].n,fault==='lost-ack'?1:0);
      // Force a new DB connection rather than trusting the original client.
      await writer.end();writer=await pg('lab_writer');
      terminal=await roll();break;
     }
    }
    assert.ok(terminal);assert.equal(tries,2);
    assert.ok(views.every(v=>v.game.over&&v.rev===beforeRetry.rev+1&&v.epoch===2));
    assert.equal((await room.tick()).type,'finished');
    const q=await admin.query('SELECT uid,points FROM lab_rank.award WHERE match_id=$1 ORDER BY uid',[room.ctx.room]);
    assert.deepEqual(q.rows,awardsOf(record));assert.ok(q.rows.some(x=>x.uid===record.winner&&x.points>=10));
    assert.equal(terminal.toString('base64url'),record.receipt);
    assert.equal(wire.heartbeatCounts().errors,0);
    const end=wire.counts(), c=process.cpuUsage(cpu);
    assert.equal(end.snapshotResponses-start.snapshotResponses,4);
    rows.push({fault,rtcTurns:rtcRoll.length,wssTurns:fallbackRoll.length,migrationMs,firstPlayableMs,heldRev:held.rev,
     finalRev:views[0].rev,settlementAttempts:tries,storedAwards:q.rows.map(x=>x.points),
     rtcTurnP95Ms:p(rtcRoll,.95),wssTurnP95Ms:p(fallbackRoll,.95),
     eventLoopP99Ms:ms(delay.percentile(99)/1e6),cpuMs:ms((c.user+c.system)/1000),elapsedMs:ms(performance.now()-wall),
     rssBytes:process.memoryUsage().rss,wssWindow:Object.fromEntries(Object.keys(start).map(k=>[k,end[k]-start[k]])),
     heartbeat:wire.heartbeatCounts(),preTerminalPgBytes:0});
   }catch(e){console.error('fixture',fault,e.message);throw e;}
   finally {delay.disable();closePairs();if(wire)await wire.close();await writer.end().catch(()=>{});}
  }
  console.log(JSON.stringify({phase:'loopback TLS WSS + direct WebRTC + native PostgreSQL',pgVersion,rows}));
 }
}finally{await admin.end();}
