'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {join}=require('node:path');
const {Pool}=require('pg');
const {createGateway}=require('./gateway.cjs');
const {WebSocket}=require('ws');
const db=new URL(process.env.LUCKY_QA_DATABASE_URL);
assert.equal(db.hostname,'127.0.0.1');assert.equal(db.pathname,'/lucky_queue_qa');
const pool=new Pool({connectionString:db.toString()});
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function worker(owner){
 const p=fork(join(__dirname,'worker.cjs'),[],{env:{...process.env,LUCKY_QA_OWNER:id(owner)}});
 let seq=0;const pending=new Map();
 p.on('message',m=>{const done=pending.get(m.seq);if(done){pending.delete(m.seq);m.error?done.reject(Error(m.error)):done.resolve(m.value);}});
 p.on('exit',()=>{for(const x of pending.values())x.reject(Error('worker stopped'));pending.clear();});
 return {p,ask(op,...args){return new Promise((resolve,reject)=>{const n=++seq;pending.set(n,{resolve,reject});p.send({seq:n,op,args},err=>{if(err){pending.delete(n);reject(err);}});});}};
}
let a,b;
const reg=(w,n,m='free',g=n)=>w.ask('register',id(n),m,id(g));
before(async()=>{
 const r=await pool.query('SHOW server_version_num');
 assert.equal(Math.floor(Number(r.rows[0].server_version_num)/10000),17);
 const uids=Array.from({length:4},(_,i)=>id(i+1));
 await pool.query('INSERT INTO auth.users SELECT unnest($1::uuid[])',[uids]);
 await pool.query("INSERT INTO game.players(uid,display_name,name_key) SELECT uid,'Player '||n,'player '||n FROM unnest($1::uuid[]) WITH ORDINALITY x(uid,n)",[uids]);
 a=worker(301);b=worker(302);
 assert.notEqual(a.p.pid,b.p.pid);
 for(const w of [a,b])assert.deepEqual(await w.ask('identity'),{
  role:'lucky_game_server_login',login:'lucky_game_server_login',vip_write:false,browser_queue:false,
 });
});
after(async()=>{
 await Promise.all([a,b].filter(Boolean).map(async w=>{if(w.p.exitCode===null){const exited=once(w.p,'exit');w.p.send({op:'stop'});await exited;}}));
 await pool.end();
});

test('wrong-worker WebSocket resumes after owner change and persists one server-authored turn', {timeout:8000}, async()=>{
 await reg(a,1);await reg(b,2);await reg(a,3);await reg(b,4);
 const room=id(100);
 assert.equal((await a.ask('allocate','free',room)).roomId,room);
 const peers=new Map([[id(301),a],[id(302),b]]);
 // Gateway runs separately from A and B; its database lookups go through
 // the worker that is *not* the room owner after takeover.
 let gatewayWorker=b,ownerCalls=0;
 const g=createGateway({authorizedUid:id(1),route:uid=>gatewayWorker.ask('route',uid),
  peer:(peer,op,request)=>{
   ownerCalls++;
   const w=peers.get(peer);
   if(!w)throw Error('unknown private worker');
   return op==='roll'?w.ask('roll',request):w.ask('ownerSnapshot',request.uid,request.roomId,request.epoch);
  }});
 let c;
 try{
  await once(g.ws,'listening');
  c=new WebSocket('ws://127.0.0.1:'+g.ws.address().port);
  await once(c,'open');
  async function exchange(packet){const msg=once(c,'message');c.send(JSON.stringify(packet));return JSON.parse((await msg)[0]);}
  assert.equal((await exchange({type:'join',token:'invalid'})).type,'error');
  assert.equal(ownerCalls,0);
  // The submitted UID is not trusted; authenticated fixture seats the caller at 0.
  const before=await exchange({type:'join',token:g.ticket,uid:id(3)});
  assert.equal(before.type,'state');assert.equal(before.roomId,room);assert.equal(before.seat,0);
  await pool.query("UPDATE game.rooms SET lease_until=clock_timestamp()-interval '1 second' WHERE room_id=$1",[room]);
  assert.equal((await b.ask('claim',room)).leaseEpoch,2);
  gatewayWorker=a;
  assert.equal((await exchange({type:'roll',epoch:'2'})).type,'resume_wait');
  assert.deepEqual(await b.ask('roll',{uid:id(1),roomId:room,epoch:'1',revision:'0'}),{status:'sync'});
  assert.equal((await pool.query('SELECT 1 FROM game.turn_receipts WHERE room_id=$1',[room])).rowCount,0);
  const joined=await exchange({type:'join',token:g.ticket});
  assert.equal(joined.roomId,room);assert.equal(joined.seat,0);assert.equal(joined.revision,0);
  const moved=await exchange({type:'roll',dice:999,uid:id(3)});
  assert.equal(moved.type,'state');assert.equal(moved.revision,1);assert.equal(moved.roomId,room);
  assert.ok(moved.event.dice>=1&&moved.event.dice<=6);assert.equal(moved.event.actor,0);
  const receipts=await pool.query('SELECT revision,lease_epoch,event_type,actor_index,roll FROM game.turn_receipts WHERE room_id=$1',[room]);
  assert.deepEqual(receipts.rows,[{revision:'1',lease_epoch:'2',event_type:'roll',actor_index:0,roll:moved.event.dice}]);
  assert.equal((await exchange({type:'roll'})).type,'resume_wait');
  assert.equal((await pool.query('SELECT 1 FROM game.turn_receipts WHERE room_id=$1',[room])).rowCount,1);
 }finally{if(c)c.terminate();await new Promise(resolve=>g.ws.close(resolve));}
});
