import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import {applyAction} from './codec.mjs';
const require=createRequire(import.meta.url);
const WS=require(process.env.LUCKY_WS_MODULE || 'ws');
const {Client}=require(process.env.LUCKY_PG_MODULE || 'pg');
const rules=require(process.env.LUCKY_RULES_PATH);
const port=Number(process.env.LUCKY_WIRE_PORT),password=process.env.LUCKY_WIRE_PW;
assert.ok(port>=55000&&port<56000&&/^[a-f0-9]{48}$/.test(password));
const db=new Client({host:'127.0.0.1',port,database:'lucky_wire_lab',user:'lucky_wire_lab',password});
const children=new Set(), sockets=new Set();
const start=async (arm,crashRev)=>{
  const p=fork(new URL('./authority.mjs',import.meta.url),[],{env:{...process.env,LUCKY_ARM:arm,LUCKY_CRASH_REV:String(crashRev)}});
  children.add(p); p.once('exit',()=>children.delete(p));
  const asyncReady=once(p,'message'), earlyExit=once(p,'exit').then(([code,signal])=>{throw Error('authority exited before reply: '+(code??signal));});
  const [hello]=await Promise.race([asyncReady,earlyExit]);
  assert.ok(hello.port);
  return {p,...hello};
};
const makeSeats=async (port,mode)=>Promise.all(Array.from({length:4},(_,seat)=>new Promise((resolve,reject)=>{
  const ws=new WS('ws://127.0.0.1:'+port+'/seat/'+seat);
  sockets.add(ws); ws.once('close',()=>sockets.delete(ws)); ws.once('error',reject);
  const client={ws,state:null,published:0};
  ws.on('message',(data,isBinary)=>{
    if(!isBinary) client.state=JSON.parse(data.toString()).state;
    else client.state=applyAction(rules,client.state,data.readUInt32BE(),data.subarray(4));
    client.published++;
    if(client.published===1) resolve(client);
  });
})));
const sameStates=(seats,baseline)=>{for(const s of seats)assert.deepEqual(s.state,baseline);};
const advance=async seats=>{
  const state=seats[0].state;
  const all=Promise.all(seats.map(s=>once(s.ws,'message')));
  seats[state.game.current].ws.send(JSON.stringify({roll:state.rev}));
  await all;
  assert.equal(seats[0].state.rev,state.rev+1);sameStates(seats,seats[0].state);
  return seats[0].state;
};
const stats=async p=>{
  const exit=once(p,'exit');
  const result=once(p,'message');p.send('stats');
  const [message]=await result; assert.ok(message.stats,JSON.stringify(message));
  assert.deepEqual(await exit,[0,null]);
  return message.stats;
};
const schema=`
CREATE SCHEMA replay;
CREATE TABLE replay.room(arm text PRIMARY KEY, rev integer NOT NULL, cp integer NOT NULL, state jsonb NOT NULL);
CREATE TABLE replay.action(arm text REFERENCES replay.room, rev integer NOT NULL, action bytea NOT NULL, PRIMARY KEY(arm,rev));
CREATE TABLE replay.award(arm text REFERENCES replay.room, seat integer NOT NULL, points integer NOT NULL CHECK(points>0),PRIMARY KEY(arm,seat));
CREATE PROCEDURE replay.append(k text,r integer,a bytea,s jsonb,awards integer[]) LANGUAGE plpgsql AS $$
BEGIN
 IF octet_length(a)<>11 THEN RAISE EXCEPTION 'bad action'; END IF;
 IF s IS NOT NULL AND (s->>'rev')::int IS DISTINCT FROM r THEN RAISE EXCEPTION 'bad checkpoint'; END IF;
 UPDATE replay.room SET rev=r, cp=CASE WHEN s IS NULL THEN cp ELSE r END,state=coalesce(s,state)
 WHERE arm=k AND rev=r-1 AND (state->'game'->>'over')::boolean=false;
 IF NOT FOUND THEN RAISE EXCEPTION 'revision fence'; END IF;
 IF s IS NULL THEN INSERT INTO replay.action VALUES(k,r,a);
 ELSE DELETE FROM replay.action WHERE arm=k AND rev<=r;
 END IF;
 IF awards IS NOT NULL THEN
   IF s IS NULL OR (s->'game'->>'over')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'bad settlement'; END IF;
   INSERT INTO replay.award SELECT k,i,p FROM unnest(awards) WITH ORDINALITY AS x(p,i) WHERE p>0;
 END IF;
END $$;
`;
const arm=async mode=>{
  const run=await start(mode,-1),seats=await makeSeats(run.port,mode),samples=[];
  const trace=[];
  while(!seats[0].state.game.over){
    assert.ok(seats[0].state.rev<220);
    const t=performance.now(); const state=await advance(seats);samples.push(performance.now()-t);
    trace.push(state);
  }
  const evidence=await stats(run.p);
  const state=trace.at(-1); assert.ok(state.game.players[state.game.winner].score>=10);
  assert.equal(trace[4].game.lastRoll,null);
  assert.ok(state.game.giftUsed,'must exercise Lucky Box');
  assert.equal(state.game.players.reduce((n,x)=>n+(x.luckyEarned>0),0),1);
  for(const player of state.game.players) assert.equal(player.score,player.luckyEarned+(player.id===state.game.winner?10:0));
  const read=(await db.query('SELECT seat,points FROM replay.award WHERE arm=$1 ORDER BY seat',[mode])).rows;
  assert.deepEqual(read,state.game.players.filter(x=>x.score>0).map(x=>({seat:x.id+1,points:x.score})));
  assert.equal((await db.query('SELECT count(*)::int n FROM replay.action WHERE arm=$1',[mode])).rows[0].n,0);
  await assert.rejects(()=>db.query('CALL replay.append($1,$2,$3,$4,$5)',[mode,state.rev,Buffer.alloc(11),state,[10,0,0,0]]));
  assert.deepEqual((await db.query('SELECT seat,points FROM replay.award WHERE arm=$1 ORDER BY seat',[mode])).rows,read);
  samples.sort((a,b)=>a-b);
  return {trace,read,evidence:{...evidence,allFourSeatsP95Ms:samples[Math.ceil(samples.length*.95)-1]}};
};
const timeout=setTimeout(()=>{throw Error('fixture exceeded 25s');},25000);
try {
  await db.connect(); await db.query(schema);
  const baseline=await arm('snapshot'),candidate=await arm('compact');
  assert.deepEqual(candidate.trace,baseline.trace);
  assert.deepEqual(candidate.read,baseline.read); assert.equal(candidate.evidence.reads,0);
  await db.query("DELETE FROM replay.award WHERE arm='compact'; DELETE FROM replay.room WHERE arm='compact'");
  const crash=await start('compact',19), seats=await makeSeats(crash.port);
  for(let i=0;i<18;i++)await advance(seats);
  sameStates(seats,candidate.trace[17]);
  const exited=once(crash.p,'exit'), last=once(crash.p,'message');
  const closed=Promise.all(seats.map(s=>once(s.ws,'close')));
  seats[seats[0].state.game.current].ws.send('{"roll":18}');
  assert.deepEqual((await last)[0],{crashReady:19});assert.deepEqual(await exited,[null,'SIGKILL']);
  await closed;
  assert.ok(seats.every(s=>s.state.rev===18));
  const onDisk=(await db.query("SELECT cp,rev FROM replay.room WHERE arm='compact'")).rows[0];
  assert.deepEqual(onDisk,{cp:16,rev:19});
  const recovered=await start('compact',-1), again=await makeSeats(recovered.port);
  sameStates(again,candidate.trace[18]);
  while(!again[0].state.game.over) await advance(again);
  sameStates(again,candidate.trace.at(-1));
  const scores=(await db.query("SELECT seat,points FROM replay.award WHERE arm='compact' ORDER BY seat")).rows;
  assert.deepEqual(scores,candidate.read);
  await stats(recovered.p);
  console.log(JSON.stringify({baseline:baseline.evidence,candidate:candidate.evidence,turns:candidate.trace.length,
    statesVerified:candidate.trace.length*4,points:scores,
    recovery:{lastSent:18,checkpoint:16,committedBeforeKill:19,recovered:recovered.revision,
      replayedActions:3,dbRecoveryUpBytes:recovered.recoveryBytes[0],dbRecoveryDownBytes:recovered.recoveryBytes[1],rejoinedSeats:4},
    scope:'Loopback plain WebSocket, native rules.js + PG17; not application route/auth, hosted traffic, or billing'},null,2));
} finally {
  clearTimeout(timeout);
  for(const ws of sockets)ws.terminate();
  for(const child of children)child.kill('SIGKILL');
  await db.end();
}
