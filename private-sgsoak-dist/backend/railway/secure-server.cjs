'use strict';
const leaseBarrier=require('./lease-renewal-barrier.cjs');
const qa=require('../../private-runtime-context.cjs').get();
// The operator-only P5 probe must never fall through to the gameplay entry.
if(process.env.LUCKY_P5_PREFLIGHT!==undefined&&process.env.LUCKY_P5_PREFLIGHT!=='false')
 throw Error('P5_PREFLIGHT_REQUIRES_SEPARATE_OPERATOR_COMMAND');
/**
 * Draft Railway single-instance authoritative multiplayer listener.
 * Requires DATABASE_URL, SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY; no unauthenticated fallback.
 * NOT tested, deployed, or production-ready. Web UI must send Supabase Auth access token.
 *
 * This server cannot safely scale to multiple replicas without a shared
 * room coordinator / routing strategy. Restart recovery and fencing are
 * untested drafts, not a multi-replica solution. Payment/VIP grants and
 * admin API are deliberately absent.
 */
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {WebSocket,WebSocketServer}=require('ws');
// Multi-board adapter deliberately defaults to board 1 until client board rendering is reviewed.
const Rules=require('./multi-board-rules.cjs');
const {requireRuleTransition}=require('./rule-transition-guard.cjs');
const {requirePlayerIdentity,readConfig}=require('../auth/supabase-access-token.cjs');
const {requireRoomAccess,requireVipExpiry}=require('../auth/room-access.cjs');
const {createRailwayStore}=require('../supabase/game-store.cjs');
const {respondHealth}=require('./health-http-handler.cjs');
const {beginListening}=require('./startup-lifecycle.cjs');
const {beginSocketShutdown}=require('./socket-shutdown.cjs');
const {startSocketHeartbeat}=require('./socket-heartbeat.cjs');
const {MAX_OBSERVERS}=require('./remote-room-feed.cjs');
const {createObserverSlotBudget}=require('./observer-slot-budget.cjs');
const {classifyRoomReconciliation}=require('../supabase/room-reconciliation.cjs');
const {prepareManualRecoveryDecision}=require('../supabase/manual-room-recovery.cjs');

const {readFree4Pilot}=require('./free4-pilot.cjs');
const {readHosted,authenticate:authenticateHosted}=require('./staging-free4-host.cjs');
const hosted=readHosted();
const {createJoinPhaseProbe}=require('./p5-join-phases.cjs');
const joinPhase=createJoinPhaseProbe({flag:process.env.LUCKY_P5_JOIN_PHASES,hosted});
const timed=(phase,operation)=>joinPhase?joinPhase.span(phase,operation):operation();
const pilot=readFree4Pilot(process.env);
const supabaseConfig={};
const store=createRailwayStore(qa.dsn,
 pilot ? {roomId:pilot.roomId,cutoffMs:pilot.cutoffMs} : null,{hosted,joinPhase});
const PORT=Number(process.env.PORT||8080);
const WEB=path.resolve(__dirname,'public');
const MAX_CONNECTIONS=50; // isolated sustained QA candidate only
const TURN_MS=20000;
const OWNER_ID=crypto.randomUUID(); // unique per Node process; never supplied by a player
const sharedQueue=store.sharedQueue?.(OWNER_ID);
const writeScope=store.writeScope;
const scopeExpired=()=>(Date.now()>=qa.m.intake);
if(sharedQueue&&(!store.rollMailbox||!store.readRemoteRoomFeed))throw Error('Shared Free4 requires a working room feed and roll relay');
const LEASE_MS=30000;
const RENEW_MS=10000;
const waiting={free:[],vip:[]}, rooms=new Map(), sessions=new Map();
const clients=new Set(), dispatchBusy={free:false,vip:false};
const restoreTasks=new Map(); // single-process de-duplication, not cross-replica coordination
const pendingCreates=new Set(); // DB insertion may be in-flight; never requeue these seats
const uidJoinLocks=new Map(); // serialize joins for one verified account in this process
async function withUidJoinLock(uid,task){
 const prior=uidJoinLocks.get(uid)||Promise.resolve();
 const current=prior.catch(()=>{}).then(task);
 const barrier=current.catch(()=>{});
 uidJoinLocks.set(uid,barrier);
 try{return await current;}
 finally{if(uidJoinLocks.get(uid)===barrier)uidJoinLocks.delete(uid);}
}
let pilotQuarantined=false,pilotCreateUncertain=false;
let pilotRecoveryTimer=null,pilotRecoveryAttempts=0;
const isTransientPilotRead=error=>/^08/.test(error?.code||'')||
 ['57P01','57P02','57P03','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE'].includes(error?.code);
// One fixed room only. Four 10s retries cover a prior 30s lease, without
// spinning or renewing a lease that this process does not own.
function deferPilotRecovery(){
 if(!pilot||shuttingDown||pilotQuarantined||pilotRecoveryTimer||pilotRecoveryAttempts>=4)return;
 pilotRecoveryAttempts++;
 pilotRecoveryTimer=setTimeout(async()=>{
  pilotRecoveryTimer=null;
  if(shuttingDown||pilotQuarantined||rooms.has(pilot.roomId))return;
  try{await restoreRoom(pilot.roomId);}
  catch(error){
   console.error('Pilot recovery retry failed',error.code||error.message);
   if(isTransientPilotRead(error))deferPilotRecovery();
  }
 },RENEW_MS);
 pilotRecoveryTimer.unref?.();
}
async function checkPilot(room){
 if(shuttingDown||pilotQuarantined||room.halted||room.busy)return false;
 room.busy=true;
 const fence={roomId:room.id,ownerId:OWNER_ID,leaseEpoch:room.leaseEpoch,expectedRevision:room.revision};
 try{
  let status=await store.inspectPilotFence(fence);
  if(shuttingDown||room.halted)return false;
  if(status==='open')return true;
  if(status==='expired')status=await store.closeExpiredPilot(fence);
  if(status!=='closed'&&status!=='finished')throw Error('PILOT_FENCE_'+status);
  haltRoom(room,'PILOT_'+status);
 }catch(error){
  pilotQuarantined=true;
  haltRoom(room,error.code||error.message);
  if(error.code==='AMBIGUOUS_COMMIT'){
   try{
    const row=await store.loadRoom(room.id);
    console.error('Pilot close acknowledgement lost; read-back',row?.status||'absent');
   }catch(readError){console.error('Pilot close read-back failed',readError.message);}
  }
  throw error;
 }finally{room.busy=false;}
 return false;
}
function armPilotCutoff(room){
 if(!pilot||shuttingDown||room.halted||room.game.over)return;
 // Host time sets wake-up frequency. The locked database check decides expiry.
 const delay=Math.min(RENEW_MS,Math.max(250,pilot.cutoffMs-Date.now()));
 room.cutoffTimer=setTimeout(async()=>{
  if(room.halted||room.game.over)return;
  try{
   if(!room.busy)await checkPilot(room);
   armPilotCutoff(room);
  }catch(error){console.error('Pilot cutoff check failed',error.code||error.message);}
 },delay);
 room.cutoffTimer.unref?.();
}
async function restoreRoom(roomId,observer=null){
 if(shuttingDown)return null;
 if(writeScope&&(scopeExpired()||roomId!==writeScope.roomId))return null;
 if(pilot&&(roomId!==pilot.roomId||pendingCreates.has(roomId)))return null;
 if(rooms.has(roomId))return rooms.get(roomId);
 if(restoreTasks.has(roomId))return restoreTasks.get(roomId);
 const task=(async()=>{
  if(pilot){
   // Check the fixed row and roster before claiming any lease; check again
   // on the leased checkpoint before attaching sessions or starting timers.
   const candidate=await store.loadRoom(roomId);
   if(!candidate){
    if(pilotCreateUncertain)deferPilotRecovery();
    return null;
   }
   pilotCreateUncertain=false;
   if(['closed','finished'].includes(candidate.status))return null;
   if(candidate.status!=='playing'||candidate.mode!=='free'||!pilot.matches(roomId,candidate.seats))
    throw Error('Invalid Free4 pilot room');
  }
  // Claim ownership BEFORE any local timer/state is reconstructed. If another
  // worker has a valid lease, do not operate the room on this process.
  const claim=await store.acquireRoomLease(roomId,OWNER_ID,LEASE_MS/1000,observer);
  if(!claim){
   if(pilot){
    console.error('Pilot recovery deferred: lease unavailable');
    deferPilotRecovery();
   }
   return null;
  }
  const row=await store.loadRoom(roomId);
  if(!row||row.status!=='playing'||
     row.lease_owner!==OWNER_ID||
     Number(row.lease_epoch)!==claim.leaseEpoch)
    throw Error('Room lease changed during restore');
  const sourceSeats=row.seats;
  if(pilot&&(row.mode!=='free'||!pilot.matches(roomId,sourceSeats)))
   throw Error('Invalid Free4 pilot room');
  const readCheckpointInt=value=>{
    if(typeof value!=='number' &&
       (typeof value!=='string'||!/^\d+$/.test(value)))return null;
    const number=Number(value);
    return Number.isSafeInteger(number)&&number>=0?number:null;
  };
  const revision=readCheckpointInt(row.revision);
  const deadline=readCheckpointInt(row.deadline_ms);
  const preStart=Boolean(sharedQueue&&row.mode==='free'&&row.deadline_ms===null&&revision===0);
  const game=row.game_state;
  if(!['free','vip'].includes(row.mode)||!Array.isArray(sourceSeats)||
    sourceSeats.length!==capacity(row.mode)||revision===null||(!preStart&&(deadline===null||deadline===0))||
    !game||typeof game!=='object'||game.mode!==row.mode||game.over!==false||
    !Array.isArray(game.players)||game.players.length!==sourceSeats.length||
    !Number.isInteger(game.current)||game.current<0||game.current>=sourceSeats.length||
    game.players.some((player,index)=>!player||player.id!==index||
      !Number.isInteger(player.pos)||player.pos<0||player.pos>=100))
    throw Error('Invalid persisted room checkpoint');
  // A stored room can have been edited or corrupted while offline.
  // Refuse restoration before registering sessions or scheduling any turns.
  Rules.assertRoomBoard(row.game_state);
  // Validate ALL persisted seats before writing anything to the session map.
  const uids=sourceSeats.map(seat=>seat?.uid);
  if(uids.some(uid=>typeof uid!=='string'||!uid)||
     new Set(uids).size!==sourceSeats.length ||
     uids.some(uid=>{
       const session=sessions.get(uid);
       return session&&(session.mode!==row.mode||
         (session.roomId&&session.roomId!==roomId)||
         (session.pendingRoomId&&session.pendingRoomId!==roomId));
     }))throw Error('Invalid or conflicting persisted room seats');
  const members=sourceSeats.map((seat,i)=>{
   const existing=sessions.get(seat.uid);
   return existing||{uid:seat.uid,mode:row.mode,name:seat.name||'Player',
      avatar:'🐱',ws:null,roomId,index:i};
  });
  const room={id:roomId,mode:row.mode,seats:members,game,deadline,revision,
    timer:null,leaseTimer:null,leaseEpoch:claim.leaseEpoch,busy:false,halted:false};
  if(pilot && !await checkPilot(room))return null;
  members.forEach((member,i)=>{
    member.roomId=roomId;member.pendingRoomId=null;
    member.index=i;sessions.set(member.uid,member);
  });
  rooms.set(roomId,room);
  armPilotCutoff(room);
  renewRoomLease(room);
  schedule(room); // expired turns are skipped by authoritative timer, not auto-rolled
  return room;
 })();
 restoreTasks.set(roomId,task);
 try{return await task;}finally{restoreTasks.delete(roomId);}
}
const send=(ws,obj)=>{
 if(ws?.readyState!==WebSocket.OPEN||ws.bufferedAmount>=262144)return;
 if(hosted&&obj.type==='state'){
  const qaListener=OWNER_ID.slice(0,12);
  ws.send(JSON.stringify({...obj,qaListener}));
  joinPhase?.frame(ws,obj);
  if((obj.event?.type==='start'||obj.event?.type==='resume')&&
     Number.isInteger(obj.seat)&&obj.seat>=0&&obj.seat<4&&Number.isSafeInteger(obj.revision))
   console.log('P5_QA_DELIVERY '+JSON.stringify({listener:qaListener,seat:obj.seat,revision:obj.revision,event:obj.event.type}));
  return;
 }
 ws.send(JSON.stringify(obj));
 joinPhase?.frame(ws,obj);
};
function capacity(mode){return mode==='vip'?2:4;}
function verifiedRoomSnapshot(room){
 if(!room||room.halted)throw Error('ROOM_UNAVAILABLE');
 const board=Rules.assertRoomBoard(room.game);
 if(Object.hasOwn(room.game,'board'))return room.game;
 // Legacy map-one rows predate versioned board snapshots. Supply the
 // validated original layout to online clients without rewriting the row.
 return {...room.game,board:{version:1,id:board.id,snakes:board.snakes,ladders:board.ladders}};
}
function transmit(room,event){
 let game;
 try{game=verifiedRoomSnapshot(room);}
 catch(error){haltRoom(room,'INVALID_ROOM_BOARD');return;}
 for(let i=0;i<room.seats.length;i++){
  const s=room.seats[i];
  let message=event;
  if(event.type==='start'&&s.ws){
   const pending=startSeats.get(s.ws);
   if(pending?.roomId===room.id){message={type:pending.event};startSeats.delete(s.ws);}
  }
  send(s.ws,{type:'state',roomId:room.id,revision:room.revision,seat:i,game,
    deadline:room.deadline,event:message});
 }
}
// Only present in the test-enabled store. Free-only, read-only observe path;
// all writes and timers stay on the lease owner in the existing engine.
const startSeats=new Map();
function prepareStartSocket(ws,event,silent=false){
 if(!ws.rollBinding||ws.readyState!==WebSocket.OPEN)return;
 startSeats.set(ws,{...ws.rollBinding,event});
 if(!silent)send(ws,{type:'waiting',mode:'free',joined:4,needed:4,preparing:true});
}
function retireFormingRoom(room){
 if(rooms.get(room.id)!==room||room.revision!==0||room.deadline!==null)return;
 rooms.delete(room.id);
 room.halted=true;
 clearTimeout(room.timer);clearTimeout(room.leaseTimer);clearTimeout(room.cutoffTimer);
 for(const seat of room.seats){
  if(sessions.get(seat.uid)===seat)sessions.delete(seat.uid);
  const ws=seat.ws;
  if(ws?.session!==seat)continue;
  ws.session=null;seat.ws=null;
  startSeats.delete(ws);
  if(ws.rollBinding?.roomId===room.id){ws.rollBinding.dispose();ws.rollBinding=null;}
  send(ws,{type:'cancelled'});
 }
}
// The terminal packet stays on the same socket; the room and the old relay
// generation must not block the next Free4 join or retain completed games.
function retireFinishedSharedFreeRoom(room){
 if(!sharedQueue||room.mode!=='free'||!room.game.over||rooms.get(room.id)!==room)return;
 rooms.delete(room.id);
 clearTimeout(room.timer);clearTimeout(room.leaseTimer);clearTimeout(room.cutoffTimer);
 for(const seat of room.seats){
  if(sessions.get(seat.uid)===seat)sessions.delete(seat.uid);
  const ws=seat.ws;seat.ws=null;
  if(ws?.session!==seat)continue;
  ws.session=null;
  const pending=startSeats.get(ws);
  if(pending?.roomId===room.id)startSeats.delete(ws);
  if(ws.rollBinding?.roomId===room.id){ws.rollBinding.dispose();ws.rollBinding=null;}
 }
}
async function refreshRoomStarts(){
 if(!sharedQueue)return;
 const active=[...startSeats].filter(([ws,e])=>ws.readyState===WebSocket.OPEN&&ws.rollBinding?.generation===e.generation);
 const seats=active.map(([,e])=>e);
 for(let i=0;i<seats.length;i+=128)await store.rollMailbox.refreshStartSeats(seats.slice(i,i+128));
 const pending=[...rooms.values()].filter(r=>r.mode==='free'&&!r.game.over&&r.revision===0&&r.deadline===null);
 for(let i=0;i<pending.length;i+=32){
  const armed=await store.rollMailbox.beginClock(OWNER_ID,pending.slice(i,i+32));
  for(const row of armed){
   const r=rooms.get(row.room_id),deadline=Number(row.deadline_ms);
   if(!r||r.revision!==0||r.deadline!==null)continue;
   if(row.status==='closed'){retireFormingRoom(r);continue;}
   if(r.halted||String(r.leaseEpoch)!==row.lease_epoch||!Number.isSafeInteger(deadline)||deadline<=0)continue;
   r.deadline=deadline;transmit(r,{type:'start'});schedule(r);
  }
 }
}
const observers=new Map();
const observerSlots=createObserverSlotBudget(MAX_OBSERVERS);
const OBSERVE_INTERVAL_MS=250;
const FORMING_PROBE_MS=45;
const FORMING_WINDOW_MS=450;
let observeTimer=null,observeAt=Infinity,observeBusy=false,nextRegularObserve=0,nextFormingProbe=0;
// One claim per room on a listener, at most four in flight. No recovery
// based on a missing row or feed error, and no global recovery scan.
const observerRecovery=new Map();
function recoverForObserver(entry){
 if(!entry.current()||scopeExpired())return;
 const binding=entry.ws.rollBinding;
 if(binding?.roomId!==entry.roomId||binding.uid!==entry.uid)return entry.fail();
 if(observerRecovery.has(entry.roomId)||observerRecovery.size>=4)return;
 // An unchanged expired hint after a failed conditional claim is not a
 // reason to hold a stale/replaced session indefinitely.
 if(entry.recoveryFailures>=4)return entry.fail();
 const task=restoreRoom(entry.roomId,binding);
 observerRecovery.set(entry.roomId,task);
 task.then(room=>{
  if(!room||room.halted)entry.recoveryFailures++;
 },()=>{entry.recoveryFailures++;}).finally(()=>observerRecovery.delete(entry.roomId));
}
function scheduleObservation(){
 if(observeBusy||shuttingDown)return;
 if(!observers.size){
  clearTimeout(observeTimer);observeTimer=null;observeAt=Infinity;
  nextRegularObserve=0;nextFormingProbe=0;return;
 }
 const now=performance.now();
 if(!nextRegularObserve)nextRegularObserve=now+OBSERVE_INTERVAL_MS;
 let when=nextRegularObserve;
 // A short, coalesced extra read for newly bound forming seats. A stalled
 // match, an active room, and an idle listener keep their old cadence.
 for(const x of observers.values()){
  if(!x.forming||!x.current())continue;
  const due=Math.max(now,nextFormingProbe,x.probeFrom);
  if(due<x.probeUntil&&due+20<when)when=due;
 }
 if(observeTimer&&observeAt<=when)return;
 clearTimeout(observeTimer);observeAt=when;
 observeTimer=setTimeout(runObservation,Math.max(0,Math.ceil(when-now)));
 observeTimer.unref?.();
}
async function runObservation(){
 observeTimer=null;observeAt=Infinity;
 if(observeBusy||shuttingDown||!observers.size)return scheduleObservation();
 const now=performance.now(),regular=now>=nextRegularObserve;
 const batch=[...observers.values()].filter(x=>regular||
  (x.forming&&x.current()&&now>=x.probeFrom&&now<x.probeUntil&&now>=nextFormingProbe));
 if(!batch.length)return scheduleObservation();
 observeBusy=true;nextFormingProbe=now+FORMING_PROBE_MS;
 try{
  const rows=await store.readRemoteRoomFeed.batch(batch.map(({uid,roomId,forming})=>({
   uid,roomId,forming,recover:regular&&Boolean(sharedQueue)
  })));
  const byUid=new Map(),ambiguous=new Set();
  for(const row of rows){
   if(byUid.has(row.subscriber_uid))ambiguous.add(row.subscriber_uid);
   byUid.set(row.subscriber_uid,row);
  }
  for(const x of batch){
   const row=byUid.get(x.uid);
   // Extra probes may advance a first snapshot, never shorten the
   // failure budget or initiate lease recovery ahead of the normal tick.
   if(!regular&&(!row||ambiguous.has(x.uid)))continue;
   if(ambiguous.has(x.uid))x.fail();else x.deliver(row,regular);
  }
 }catch{if(regular)for(const x of batch)x.fail();}
 finally{
  if(regular)nextRegularObserve=performance.now()+OBSERVE_INTERVAL_MS;
  observeBusy=false;scheduleObservation();
 }
}
function retireOtherObserver(uid,ws){
 const prior=observers.get(uid);
 if(prior&&prior.ws!==ws){prior.stop();prior.ws.close(4000,'duplicate session');}
}
async function attachRemoteRoom(ws,uid,roomId,firstEvent='resume',stillCurrent=()=>true,silent=false,generation){
 if(!store.readRemoteRoomFeed)return false;
 const release=observerSlots.acquire(uid);
 if(!release)return false;
 let attached=false;
 try{
 const initial=await store.readRemoteRoomFeed.one(uid,roomId);
 if(!initial||initial.status!=='playing'||ws.readyState!==WebSocket.OPEN||shuttingDown||!stillCurrent())return false;
 let stopped=false, revision=-1n, epoch=0n, errors=0;
 const current=()=>!stopped&&observers.get(uid)===entry&&ws.readyState===WebSocket.OPEN&&!shuttingDown;
 const stop=()=>{
  stopped=true;release();
  if(observers.get(uid)===entry)observers.delete(uid);
  if(ws.observer===entry){
   ws.observer=null;
   startSeats.delete(ws);
   ws.rollBinding?.dispose();ws.rollBinding=null;
  }
 };
 const packet=(r,first)=>{
  const rev=BigInt(r.revision),e=BigInt(r.lease_epoch);
  if(e<epoch||rev<revision||rev>BigInt(Number.MAX_SAFE_INTEGER))return;
  if(!Number.isInteger(r.seat)||r.seat<0||r.seat>3||r.room_id!==roomId)throw Error('invalid observed room');
  if(rev===revision){epoch=e;return;} // refresh the relay fence, not the UI
  if(!first&&!['roll','timeout'].includes(r.event_type))throw Error('missing committed receipt');
  const game=verifiedRoomSnapshot({game:r.game_state});
  const event=first?{type:rev===0n?firstEvent:'resume'}:
   (e>epoch&&rev>revision+1n)?{type:'resume'}:r.event_type==='timeout'?{type:'timeout'}:
   {type:'roll',actor:r.actor_index,dice:r.roll,outcome:r.outcome};
  if(ws.bufferedAmount>=262144)throw Error('observer backpressure');
  send(ws,{type:'state',roomId,revision:Number(rev),seat:r.seat,game,deadline:r.deadline_ms===null?null:Number(r.deadline_ms),event});
  revision=rev;epoch=e;
 };
 const fail=()=>{
  if(!current())return stop();
  if(++errors>=4){ws.close(1013,'room feed unavailable');stop();}
 };
 const deliver=(r,regular=true)=>{
  if(!current())return stop();
  if(!r)return fail();
  try{
   if(r.recoverable){recoverForObserver(entry);return;}
   entry.recoveryFailures=0;
   if(entry.forming&&r.status==='closed'){stop();send(ws,{type:'cancelled'});return;}
   if(entry.forming&&r.revision==='0'&&r.deadline_ms===null){errors=0;return;}
   const first=revision<0n;
   if(first)startSeats.delete(ws);
   packet(r,first);if(revision>=0n)entry.forming=false;errors=0;if(r.status==='finished')stop();
  }
  catch{if(regular)fail();}
 };
 const entry={ws,uid,roomId,forming:Boolean(sharedQueue&&initial.revision==='0'&&initial.deadline_ms===null),
  probeFrom:Infinity,probeUntil:0,stop,fail,deliver,current,recoveryFailures:0,
  roll:()=>requestRelayRoll(ws,String(epoch),String(revision))};
 if(store.rollMailbox&& !await bindRollSocket(ws,uid,roomId,()=>!shuttingDown&&stillCurrent(),generation))return false;
 if(ws.readyState!==WebSocket.OPEN||shuttingDown||!stillCurrent())return false;
 retireOtherObserver(uid,ws);
 observers.set(uid,entry);ws.observer=entry;
 try{
  if(entry.forming){
   const now=performance.now();
   entry.probeFrom=now+FORMING_PROBE_MS;entry.probeUntil=now+FORMING_WINDOW_MS;
   prepareStartSocket(ws,firstEvent,silent);
  }
  else packet(initial,true);
 }catch(error){stop();throw error;}
 scheduleObservation();
 attached=true;return true;
 }finally{if(!attached)release();}
}
async function bindRollSocket(ws,uid,roomId,current,queueGeneration){
 if(!store.rollMailbox)return;
 const mailbox=store.rollMailbox;
 const generation=queueGeneration??crypto.randomUUID();
 if(!await timed('seat_bind',()=>mailbox.bind(roomId,uid,generation,{queued:queueGeneration!==undefined})))throw Error('Room roll session unavailable');
 const dispose=()=>mailbox.detach(roomId,uid,generation).catch(()=>{});
 if(ws.readyState!==WebSocket.OPEN||!current()){await dispose();return false;}
 ws.rollBinding={roomId,uid,generation,dispose};return true;
}
async function requestRelayRoll(ws,epoch,revision){
 const b=ws.rollBinding;
 if(!b||!await store.rollMailbox.offer(b.roomId,b.uid,b.generation,epoch,revision))
  send(ws,{type:'error',message:'ยังไม่ถึงตาหรือห้องกำลังอัปเดต'});
}
let relayTimer=null,relayBusy=false,relayTicks=0;
function pollRelay(){
 if(!store.rollMailbox||relayTimer||relayBusy||shuttingDown)return;
 relayTimer=setTimeout(async()=>{
  relayTimer=null;relayBusy=true;
  try{
   await refreshRoomStarts();
   if([...rooms.values()].some(r=>r.mode==='free'&&!r.game.over&&!r.halted)){
    const ready=await store.rollMailbox.ready(OWNER_ID);
    for(const command of ready){
     const room=rooms.get(command.room_id);
     if(!room||room.halted||room.busy||room.game.over||
        String(room.leaseEpoch)!==command.lease_epoch||String(room.revision)!==command.revision||
        room.seats[room.game.current]?.uid!==command.uid)continue;
     await advance(room,crypto.randomInt(1,7),command.generation);
    }
   }
   if(++relayTicks>=25){relayTicks=0;await store.rollMailbox.prune();}
  }catch(e){console.error('Relay poll deferred',e.code||'RELAY_POLL_FAILED');}
  finally{relayBusy=false;pollRelay();}
 },100);
 relayTimer.unref?.();
}
// The shared queue owns every new Free join in this experimental runtime.
const sharedWaiters=new Map();
let queueTimer=null,queueBusy=false,queuePruneAt=0,pendingAllocation=null;
function dropQueue(entry){
 if(sharedWaiters.get(entry.uid)===entry)sharedWaiters.delete(entry.uid);
 if(entry.ws.queueEntry===entry)entry.ws.queueEntry=null;
}
function queueCurrent(entry){
 return !shuttingDown&&sharedWaiters.get(entry.uid)===entry&&entry.ws.readyState===WebSocket.OPEN;
}
async function deliverSharedRoom(ws,uid,roomId,event,stillCurrent=()=>true,generation){
 const room=await restoreRoom(roomId);
 if(ws.readyState!==WebSocket.OPEN||shuttingDown||!stillCurrent())return false;
 if(!room)return attachRemoteRoom(ws,uid,roomId,event,stillCurrent,false,generation);
 const local=room.seats.find(s=>s.uid===uid);
 if(!local||room.halted||room.game.over||room.mode!=='free')return false;
 const old=local.ws;
 if(!await bindRollSocket(ws,uid,roomId,()=>local.ws===old&&!room.halted&&stillCurrent(),generation))return false;
 if(ws.readyState!==WebSocket.OPEN||local.ws!==old||room.halted||!stillCurrent()){
  if(ws.rollBinding?.roomId===roomId){ws.rollBinding.dispose();ws.rollBinding=null;}
  return false;
 }
 if(old&&old!==ws){old.session=null;old.close(4000,'duplicate session');}
 local.ws=ws;ws.session=local;
 retireOtherObserver(uid,ws);
 if(sharedQueue&&room.revision===0&&room.deadline===null){prepareStartSocket(ws,event);return true;}
 send(ws,{type:'state',roomId,revision:room.revision,seat:local.index,game:verifiedRoomSnapshot(room),
   deadline:room.deadline,event:{type:room.revision===0?event:'resume'}});
 return true;
}
function releaseWaiter(e){e.release?.();e.release=null;}
async function retireWaiter(e){
 dropQueue(e);
 try{
  await e.registerTask?.catch(()=>{});
  if(e.attempted)await sharedQueue.cancel(e.uid,e.generation);
  releaseWaiter(e);
 }catch{
  // An uncertain cancellation may leave a recent DB row; retain the slot
  // past the queue TTL, with room for the bounded in-flight query timeout.
  const timer=setTimeout(()=>releaseWaiter(e),35000);timer.unref?.();
 }
}
async function admitWaiter(e){
 if(!queueCurrent(e)||e.registered||e.assignedRoom||e.cancelling||e.registerTask)return;
 if(!e.release)e.release=observerSlots.acquire(e.uid);
 if(!e.release)return; // local waiting; no durable FIFO row/room deadline
 e.attempted=true;
 const task=timed('register',()=>sharedQueue.register(e.uid,'free',e.generation));
 e.registerTask=task;
 try{
  const r=await task;
  if(!queueCurrent(e))return; // retirement cancels the settled generation
  if(r.state==='assigned')e.assignedRoom=r.roomId;else e.registered=true;
 }finally{e.registerTask=null;}
}
function scheduleSharedQueue(){
 if(!sharedQueue||queueBusy||queueTimer||shuttingDown||!sharedWaiters.size)return;
 queueTimer=setTimeout(async()=>{
  queueTimer=null;queueBusy=true;
  try{
   const batch=[...sharedWaiters.values()];
   let promotions=0;
   for(const e of batch){
    if(promotions>=8)break;
    if(!e.registered&&!e.assignedRoom&&!e.cancelling){
     await admitWaiter(e);
     if(e.attempted)promotions++;
    }
   }
   if(pendingAllocation||batch.some(e=>queueCurrent(e)&&e.registered&&!e.cancelling)){
    const candidate=pendingAllocation||writeScope?.roomId||crypto.randomUUID();
    // Reconcile the same ID after a lost COMMIT reply.
    pendingAllocation=candidate;
    const allocation=await timed('allocate',()=>sharedQueue.allocate('free',candidate));
    if(!allocation?.deferred){
     pendingAllocation=null;
     if(allocation)await restoreRoom(allocation.roomId);
    }
   }
   const registered=batch.filter(e=>queueCurrent(e)&&e.registered&&!e.cancelling);
   const status=await sharedQueue.watch(registered);
   if(status===null)return; // no snapshot; retry without dropping waiters
   const byUid=new Map(status.map(row=>[row.uid,row]));
   for(const e of batch){
    if(!queueCurrent(e)||e.cancelling||!e.release)continue;
    const row=byUid.get(e.uid),roomId=e.assignedRoom??row?.room_id;
    if(row?.room_status==='closed'){
     dropQueue(e);releaseWaiter(e);send(e.ws,{type:'cancelled'});continue;
    }
    if(roomId){
     try{
      if(await deliverSharedRoom(e.ws,e.uid,roomId,e.assignedRoom?'resume':'start',
         ()=>queueCurrent(e)&&!e.cancelling,e.assignedRoom?undefined:e.generation)){
       dropQueue(e);releaseWaiter(e); // observer acquired its own same-UID slot
      }else if(queueCurrent(e)&&e.assignedRoom&&
         (await store.readRemoteRoomFeed.one(e.uid,roomId,true))?.status==='closed'&&queueCurrent(e)){
       dropQueue(e);releaseWaiter(e);send(e.ws,{type:'cancelled'});
      }
     }catch(err){console.error('Seat delivery deferred',err.code||'SEAT_DELIVERY_FAILED');}
    }else if(e.registered&&row&&!row.waiting){
     // Registration can settle while watch is in flight. A socket not in
     // that generation snapshot has no row, not evidence of expiration.
     dropQueue(e);releaseWaiter(e);e.ws.close(4000,'queue session replaced or expired');
    }
   }
   if(Date.now()>=queuePruneAt){queuePruneAt=Date.now()+3000;await sharedQueue.prune();}
  }catch(e){
   if(e.code!=='MATCH_OUTCOME_UNKNOWN')pendingAllocation=null;
   console.error('Shared queue deferred',e.code||'QUEUE_POLL_FAILED');
  }finally{queueBusy=false;scheduleSharedQueue();}
 },100);
 queueTimer.unref?.();
}
async function enterSharedQueue(ws,uid,name){
 if(!sharedWaiters.has(uid)&&sharedWaiters.size>=64)
  return send(ws,{type:'error',message:'คิวเต็ม กรุณาลองใหม่'});
 await timed('player',()=>store.player(uid,name));
 if(ws.readyState!==WebSocket.OPEN||shuttingDown)return;
 if(!sharedWaiters.has(uid)&&sharedWaiters.size>=64)
  return send(ws,{type:'error',message:'คิวเต็ม กรุณาลองใหม่'});
 const prior=sharedWaiters.get(uid);
 if(prior){void retireWaiter(prior);prior.ws.close(4000,'duplicate session');}
 const e={ws,uid,generation:crypto.randomUUID()};
 sharedWaiters.set(uid,e);ws.queueEntry=e;
 // Preserve the ordinary fast-path FIFO acknowledgement. At capacity
 // this returns without any SQL, so the waiting socket stays cancellable.
 try{await admitWaiter(e);}catch(err){console.error('Queue registration deferred',err.code||'QUEUE_REGISTER_FAILED');}
 if(!queueCurrent(e))return;
 send(ws,{type:'waiting',mode:'free',joined:1,needed:4});
 scheduleSharedQueue();
}
function takeOut(queue,session){
 const i=queue.indexOf(session);if(i>=0)queue.splice(i,1);
}
function reportWaiting(mode){
 waiting[mode].forEach((s,i)=>send(s.ws,
  {type:'waiting',mode,joined:i+1,needed:capacity(mode)}));
}
// Keep VIP joins responsive to cancel and takeover while the queue worker awaits storage.
async function dispatchAfterJoin(mode){
 if(mode==='vip'){
  dispatch(mode).catch(error=>console.error('VIP dispatch failed',error.code||error.message));
 }else await dispatch(mode);
}
async function dispatch(mode){
 if((sharedQueue&&mode==='free')||dispatchBusy[mode])return;
 dispatchBusy[mode]=true;
 try{
  const q=waiting[mode];
  while(q.length>=capacity(mode)){
   if(mode==='vip'){
    // Leave the FIFO intact while reading. Socket takeover can reuse the same session.
    const selected=q.slice(0,capacity(mode)).map(session=>({session,ws:session.ws}));
    const checks=await Promise.allSettled(selected.map(({session})=>requireVipExpiry(session.uid,store)));
    if(shuttingDown)return;
    const now=Date.now();
    for(const [i,{session,ws}] of selected.entries()){
     if(!q.includes(session)||session.ws!==ws)continue;
     const owned=sessions.get(session.uid)===session;
     const connected=owned && ws && ws.session===session && ws.readyState===WebSocket.OPEN;
     if(connected && checks[i].status==='fulfilled' && checks[i].value>now)continue;
     takeOut(q,session);
     if(owned)sessions.delete(session.uid);
     if(ws && ws.session===session)ws.session=null;
     session.ws=null;
     if(connected)send(ws,{type:'error',message:'ไม่สามารถยืนยันสิทธิ์ VIP ได้'});
    }
    // A changed queue head or replacement socket requires a fresh selection and read.
    if(selected.some(({session,ws},i)=>q[i]!==session||session.ws!==ws))continue;
   }
   const seats=q.splice(0,capacity(mode));
   if(seats.some(s=>s.ws?.readyState!==WebSocket.OPEN)){ // lost queue member
    for(const s of seats)if(s.ws?.readyState===WebSocket.OPEN)q.unshift(s);
    continue;
   }
   // Seats must be reserved BEFORE the DB call. A disconnect while INSERT is
   // pending must not return a seat to matchmaking (or create two rooms).
   const id=pilot?.roomId||crypto.randomUUID();
   if(pilot&&(mode!=='free'||!pilot.matches(id,seats)||rooms.has(id)))
    throw Error('Invalid Free4 pilot allocation');
   // Do not change deployed or fixed-pilot room allocation for this QA path.
   // Neither the join packet nor the player may choose a board.
   const randomBoards=mode==='free' && !pilot && process.env.NODE_ENV==='test' &&
     process.env.LUCKY_QA_RANDOM_BOARDS==='true' &&
     !Object.hasOwn(process.env,'RAILWAY_ENVIRONMENT_NAME') &&
     !Object.hasOwn(process.env,'RAILWAY_ENVIRONMENT_ID') &&
     !Object.hasOwn(process.env,'RAILWAY_PROJECT_ID');
   const game=Rules.create(seats.map(s=>s.name),mode,undefined,
    randomBoards ? Rules.selectRandomBoard() : 1);
   seats.forEach((s,i)=>{
     s.index=i;s.pendingRoomId=id;game.players[i].avatar=s.avatar;
   });
   pendingCreates.add(id);
   const deadline=Date.now()+TURN_MS;
   let room,initialized=false;
   try{
    const sockets=mode==='vip'?seats.map(s=>s.ws):null;
    const leaseEpoch=await store.initializeRoom({
      roomId:id,mode,game,ownerId:OWNER_ID,
      ...(sockets && {reservationCurrent:()=>!shuttingDown && seats.every((s,i)=>
       sessions.get(s.uid)===s && s.pendingRoomId===id && s.ws===sockets[i] &&
       s.ws?.readyState===WebSocket.OPEN && s.ws.session===s)}),
      seats:seats.map(s=>({uid:s.uid,name:s.name})),deadlineMs:deadline
    });
    initialized=true;
    if(pilot)pilotCreateUncertain=false;
    room={id,mode,seats,game,deadline,revision:0,timer:null,leaseTimer:null,leaseEpoch,busy:false,halted:false};
    if(pilot && !await checkPilot(room))break;
   }catch(err){
    if(initialized)throw err;
    if(mode==='vip' && err.code==='VIP_PAIR_DENIED'){
     for(const s of seats){
      if(s.ws?.session===s)s.ws.session=null;
      if(sessions.get(s.uid)===s)sessions.delete(s.uid);
      s.pendingRoomId=null;s.index=null;
      send(s.ws,{type:'error',message:'ไม่สามารถยืนยันสิทธิ์ VIP ได้'});
     }
     continue;
    }
    if(mode==='vip' && err.code==='VIP_CREATE_UNCERTAIN'){
     for(const s of seats)s.vipCreateUncertain=true;
    }
    // A network/transaction error does not prove the INSERT rolled back.
    // Quarantine reservations, including offline seats, rather than
    // automatically requeue and potentially create duplicate durable rooms.
    console.error('Room insert uncertain; reservations quarantined',err.code||err.message);
    if(pilot){pilotCreateUncertain=true;deferPilotRecovery();} // never replay INSERT here
    for(const s of seats)send(s.ws,{type:'error',
      message:'ไม่สามารถยืนยันการสร้างห้องได้ กรุณาเชื่อมต่อใหม่'});
    break;
   }finally{
    pendingCreates.delete(id);
   }
   rooms.set(id,room);
   armPilotCutoff(room);
   for(const s of seats){s.roomId=id;s.pendingRoomId=null;}
   if(store.rollMailbox&&mode==='free'){
    await Promise.allSettled(seats.map(s=>{
     const ws=s.ws;
     return ws?bindRollSocket(ws,s.uid,id,()=>s.ws===ws):null;
    }));
   }
   renewRoomLease(room);
   schedule(room);
   transmit(room,{type:'start'});
  }
  reportWaiting(mode);
 }finally{dispatchBusy[mode]=false;}
}
function haltRoom(room,reason){
 if(room.halted)return;
 room.halted=true;
 for(const seat of room.seats)startSeats.delete(seat.ws);
 clearTimeout(room.cutoffTimer);
 if(room.timer)clearTimeout(room.timer);
 if(room.leaseTimer)clearTimeout(room.leaseTimer);
 console.error('Room halted:',room.id,reason);
 for(const member of room.seats)
  send(member.ws,{type:'error',message:'ห้องถูกพักชั่วคราว กรุณาลองเชื่อมต่อใหม่ภายหลัง'});
}
// An ambiguous COMMIT has no safe automatic replay: an acknowledgement can
// be lost after the database commits. Read the authoritative checkpoint from
// a fresh pool query for operator diagnostics ONLY. Never mutate the local
// state, release or reacquire a lease, reschedule, or broadcast a guessed turn.
async function inspectAmbiguousCommit(room,expectedRevision,expectedGame,awards){
 try{
  const evidence=await store.readRoomAndAwards(room.id,expectedRevision);
  const assessment=classifyRoomReconciliation({
   ...evidence,expectedRevision,expectedGame,awards,
   ownerId:OWNER_ID,leaseEpoch:room.leaseEpoch
  });
  // This is advisory ONLY: it never clears the room halt flag and is not
  // an operator-controlled endpoint. A future explicit recovery workflow
  // must acquire/check a fresh lease and re-read canonical state.
  const recovery=prepareManualRecoveryDecision({
   assessment,room:evidence.room,expectedRevision,expectedGame,
   expectedAwards:awards
  });
  // Log category and counts only: no tokens, emails or user identifiers.
  console.error('AMBIGUOUS_COMMIT_RECONCILIATION',JSON.stringify({
   roomId:room.id,classification:assessment.classification,
   storedRevision:assessment.storedRevision,
   expectedRevision,ownerMatches:assessment.ownerMatches,
   missingKinds:assessment.missingKinds,
   conflictingKinds:assessment.conflictingKinds,
   duplicateKinds:assessment.duplicateKinds,
   receiptStatus:assessment.receiptStatus,
   recoveryDecision:recovery.decision,
   recoveryBlockingReasons:recovery.blockingReasons,
   nextAction:'HALTED_REQUIRES_REVIEW'
  }));
 }catch(error){
  console.error('AMBIGUOUS_COMMIT_UNRESOLVED',room.id,error.code||'READ_FAILED');
 }
}
function renewRoomLease(room,delayMs=RENEW_MS){
 if(room.halted||room.game.over)return;
 if(room.leaseTimer)clearTimeout(room.leaseTimer);
 room.leaseTimer=setTimeout(async()=>{
  if(room.halted||room.game.over)return;
  try{
   const renewed=await store.renewRoomLease(room.id,OWNER_ID,room.leaseEpoch,LEASE_MS/1000);
   if(room.halted||room.game.over||rooms.get(room.id)!==room)return;
   if(!renewed){
    if(leaseBarrier.onFalseRenewal(room,()=>rooms.get(room.id)===room)!=='inspect')return;
    if(sharedQueue&&room.revision===0&&room.deadline===null){
     const current=await store.loadRoom(room.id);
     if(current?.status==='closed')return retireFormingRoom(room);
    }
    return haltRoom(room,'LEASE_EXPIRED_OR_STOLEN');
   }
   renewRoomLease(room);
  }catch(e){if(!room.game.over&&rooms.get(room.id)===room)haltRoom(room,'LEASE_RENEW_FAILED: '+(e.code||e.message));}
 },delayMs);
 room.leaseTimer.unref?.();
}
function schedule(room){
 if(room.timer)clearTimeout(room.timer);
 if(room.halted)return;
 if(room.game.over){room.deadline=null;return;}
 if(room.deadline===null)return;
 const revision=room.revision, delay=Math.max(0,room.deadline-Date.now());
 room.timer=setTimeout(()=>{
  if(room.revision!==revision||room.game.over||room.halted)return;
  if(room.busy){
   // A previous roll is still committing. Don't discard the deadline forever:
   // the successful commit will reschedule; while busy, retry this revision.
   room.timer=setTimeout(()=>schedule(room),100);
   room.timer.unref?.();
   return;
  }
  advance(room,null).catch(err=>console.error('Timeout transition failed',err.code||err.message));
 },delay+1);
 room.timer.unref?.();
}
async function advance(room,roll,relay=null){
 if(scopeExpired()||room.deadline===null)return;
 if(room.busy||room.game.over||room.halted)return;
 room.busy=true;
 // Evidence must be visible to the catch handler after an ambiguous COMMIT.
 // Do not attempt forensic inspection with block-scoped values from try.
 let expectedRevision=null,expectedGame=null,expectedAwards=[];
 try{
  const now=Date.now();
  if(roll===null && now<room.deadline)return;
  if(roll!==null && now>=room.deadline){
   // A late roll must not consume the turn. Explicitly trigger the timeout
   // instead of relying on a timer that may have fired while a turn was busy.
   if(!room.halted)setImmediate(()=>advance(room,null).catch(
     e=>console.error('Late-roll timeout failed',e.code||e.message)));
   return;
  }
  const old=room.game;
  const next=structuredClone(old);
  const actor=next.current;
  let event, awards=[];
  if(roll===null){
   Rules.timeout(next);event={type:'timeout'};
  }else{
   const outcome=Rules.turn(next,roll,()=>{
     const b=crypto.randomBytes(4).readUInt32BE(0);
     return b/0x100000000;
   });
   event={type:'roll',actor,dice:roll,outcome};
   const target=room.seats[actor];
   if(outcome.reward>0)awards.push({
     eventId:room.id+':lucky',gameId:room.id,mode:room.mode,
     uid:target.uid,kind:'lucky_box',points:outcome.reward
   });
   if(next.over)awards.push({
     eventId:room.id+':win',gameId:room.id,mode:room.mode,
     uid:target.uid,kind:'win',points:10
   });
  }
  const nextDeadline=next.over?null:Date.now()+TURN_MS;
  expectedRevision=room.revision;
  expectedGame=next;
  expectedAwards=awards;
  const receipt={
   type:roll===null?'timeout':'roll',actorIndex:actor,
   dice:roll,outcome:roll===null?{}:{...event.outcome}
  };
  // Reject a corrupted/mismatched receipt BEFORE any PostgreSQL mutation.
  // This also prevents an invalid state from being broadcast to the room.
  requireRuleTransition(old,next,receipt,awards);
  const revision=await store.commitFencedTurn({
    roomId:room.id,ownerId:OWNER_ID,leaseEpoch:room.leaseEpoch,
    expectedRevision,game:next,deadlineMs:nextDeadline,awards,receipt,...(relay!==null?{relay}:{})
  });
  // A concurrent heartbeat failure may halt this worker while COMMIT is in
  // flight. Never broadcast or schedule from a locally halted coordinator;
  // persisted state will be reconciled by a future valid lease owner.
  if(room.halted)return;
  room.game=next;room.deadline=nextDeadline;room.revision=revision;
  if(next.over)clearTimeout(room.cutoffTimer);
  if(next.over&&room.leaseTimer)clearTimeout(room.leaseTimer);
  schedule(room);transmit(room,event);
  if(next.over)retireFinishedSharedFreeRoom(room);
 }catch(e){
  if(relay!==null&&e.code==='RELAY_STALE'&&!e.rollbackErrorCode)return;
  console.error('Turn commit failed',e.code||e.message);
  // Halt before any read or client-visible action; a COMMIT acknowledgement
  // may be lost even when the new state and award rows are persisted.
  if(pilot && e.message==='LEASE_LOST_OR_STALE_REVISION'){
   room.busy=false;
   if(!await checkPilot(room))return;
  }
  haltRoom(room,e.code==='AMBIGUOUS_COMMIT'?'AMBIGUOUS_COMMIT':'UNCONFIRMED_TURN_COMMIT');
  if(e.code==='AMBIGUOUS_COMMIT' &&
     expectedRevision!==null && expectedGame!==null)
   await inspectAmbiguousCommit(room,expectedRevision,expectedGame,expectedAwards);
  // Do not replay dice, write scores, renew a halted room or broadcast state.
 }finally{leaseBarrier.endTurn(room,()=>rooms.get(room.id)===room,()=>renewRoomLease(room,0));}
}
async function handle(ws,msg){
 if(scopeExpired())return ws.close(4001,'QA window closed');
 if(!msg||typeof msg!=='object'||Array.isArray(msg))return;
 if(msg.type==='join'){
  if(ws.session||ws.observer||ws.queueEntry)return send(ws,{type:'error',message:'อยู่ในคิวหรือห้องแล้ว'});
  const mode=msg.mode;
  const resumeOnly=Object.hasOwn(msg,'resumeRoomId');
  const requestedRoom=msg.resumeRoomId;
  if(resumeOnly&&(typeof requestedRoom!=='string'||
     !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestedRoom)))
   return send(ws,{type:'error',message:'ห้องเดิมไม่พร้อม'});
  if(mode!=='free'&&mode!=='vip')return send(ws,{type:'error',message:'โหมดไม่ถูกต้อง'});
  if(sharedQueue&&mode!=='free')return send(ws,{type:'error',message:'รุ่นทดสอบนี้รองรับเฉพาะ Free4'});
  // Every join and resume must supply a valid Supabase access token.
  const authAt=!resumeOnly?joinPhase?.start():undefined;
  const auth=qa.auth.identify(msg,qa.side);
  if(writeScope&&(!writeScope.allows(auth.uid,mode)||(resumeOnly&&requestedRoom!==writeScope.roomId)))
   return send(ws,{type:'error',message:'บัญชีหรือห้องนี้ไม่อยู่ในรอบทดสอบ'});
  if(!resumeOnly)joinPhase?.accepted(ws,authAt);
  if(pilot&&(pilotQuarantined||!pilot.admits(auth.uid,mode)))
   return send(ws,{type:'error',message:'บัญชีนี้ไม่ได้รับอนุญาตให้เข้าห้องทดสอบ'});
  await requireRoomAccess(auth,mode,store);
  const uid=auth.uid;
  // Different sockets for the SAME verified UID may authenticate concurrently.
  // Serialize all seat registration and takeover changes for this UID.
  await withUidJoinLock(uid,async()=>{
   if(ws.readyState!==WebSocket.OPEN||(pilot&&ws.session))return;
   let existing=sessions.get(uid);
   if(resumeOnly&&existing&&(existing.roomId!==requestedRoom||existing.mode!==mode||
     existing.pendingRoomId||!rooms.has(requestedRoom)||rooms.get(requestedRoom).game.over))
    return send(ws,{type:'error',message:'ห้องเดิมไม่พร้อม'});
  // On process restart, locate the unfinished verified UID seat in PostgreSQL.
  // The same-process cache remains the fast path. No guest bearer-token resume.
  if(!existing){
   let savedRoomId;
   if(pilot){
    // Read only the configured room. A previously used or malformed room ID
    // may not fall through to normal matchmaking or create a second room.
    const saved=await store.loadRoom(pilot.roomId);
    if(saved){
     if(saved.status!=='playing'||saved.mode!=='free'||!pilot.matches(pilot.roomId,saved.seats))
      return send(ws,{type:'error',message:'ห้องทดสอบไม่พร้อม'});
     if(resumeOnly&&!saved.seats.some(seat=>seat.uid===uid))
      return send(ws,{type:'error',message:'ห้องเดิมไม่พร้อม'});
     savedRoomId=pilot.roomId;
    }else if(Date.now()>=pilot.cutoffMs){
     return send(ws,{type:'error',message:'หมดเวลาทดสอบ'});
    }
   }else savedRoomId=await store.findResumableRoomForUid(uid);
   if(resumeOnly&&savedRoomId!==requestedRoom)
    return send(ws,{type:'error',message:'ห้องเดิมไม่พร้อม'});
   if(resumeOnly&&!pilot){
    const saved=await store.loadRoom(savedRoomId);
    if(!saved||saved.status!=='playing'||saved.mode!==mode||
       !Array.isArray(saved.seats)||!saved.seats.some(seat=>seat?.uid===uid))
     return send(ws,{type:'error',message:'ห้องเดิมไม่พร้อม'});
   }
   if(savedRoomId){
     const recovered=await restoreRoom(savedRoomId);
     if(!recovered&&!pilot&&mode==='free'&&await attachRemoteRoom(ws,uid,savedRoomId,'resume',()=>true,resumeOnly))return;
     if(!recovered&&resumeOnly&&!shuttingDown)
      return send(ws,{type:'resume_wait',roomId:requestedRoom});
     if(!recovered)return send(ws,{type:'error',
       message:'ห้องเดิมอยู่บนเซิร์ฟเวอร์อื่นหรือยังไม่พร้อม'});
   }
   existing=sessions.get(uid);
   if(resumeOnly&&(!existing||existing.roomId!==requestedRoom||existing.mode!==mode||
     existing.pendingRoomId||!rooms.has(requestedRoom)||rooms.get(requestedRoom).game.over))
    return send(ws,{type:'error',message:'ห้องเดิมไม่พร้อม'});
  }
  if(existing){
   if(existing.mode!==mode && (existing.roomId||existing.pendingRoomId))
     return send(ws,{type:'error',message:'กำลังอยู่ในห้องอื่นหรืออยู่ระหว่างสร้างห้อง'});
   if(existing.mode!==mode){
     takeOut(waiting[existing.mode],existing);
     sessions.delete(uid);
     if(existing.ws){existing.ws.session=null;existing.ws.close(4000,'duplicate session');}
     existing=null;
   }
  }
  if(existing){
   // No unverified bearer-token resume; the verified UID owns this seat.
   if(ws.readyState!==WebSocket.OPEN||(pilot&&ws.session))return;
   if(pilot && (existing.roomId||existing.pendingRoomId)){
    const fixedId=existing.roomId||existing.pendingRoomId;
    if(pendingCreates.has(fixedId))return send(ws,{type:'error',message:'ห้องทดสอบยังไม่พร้อม'});
    let room=rooms.get(fixedId);
    if(!room&&existing.pendingRoomId){
     const saved=await store.loadRoom(fixedId);
     if(shuttingDown||ws.readyState!==WebSocket.OPEN||ws.session)return;
     if(existing.pendingRoomId!==fixedId||pendingCreates.has(fixedId))
      return send(ws,{type:'error',message:'ห้องทดสอบยังไม่พร้อม'});
     if(!saved){
      // No automatic second INSERT. An approved reconnect before cutoff may
      // release the empty reservation for the same immutable room ID only.
      if(Date.now()>=pilot.cutoffMs)return send(ws,{type:'error',message:'หมดเวลาทดสอบ'});
      for(const member of sessions.values()){
       if(member.pendingRoomId!==fixedId)continue;
       member.pendingRoomId=null;member.index=null;
       if(member.ws?.readyState===WebSocket.OPEN){
        if(!waiting[member.mode].includes(member))waiting[member.mode].push(member);
       }else if(member!==existing){sessions.delete(member.uid);}
      }
     }else if(saved.status==='playing'){
      room=await restoreRoom(fixedId);
      if(!room)return send(ws,{type:'error',message:'ห้องทดสอบยังไม่พร้อม'});
     }else return send(ws,{type:'error',message:'ห้องทดสอบไม่พร้อม'});
    }
    if((!room&&existing.roomId)||(room&&(room.game.over||!await checkPilot(room)||room.halted||room.game.over)))
      return send(ws,{type:'error',message:'ห้องทดสอบไม่พร้อม'});
    if(shuttingDown||ws.readyState!==WebSocket.OPEN||ws.session)return;
   }
   if(existing.vipCreateUncertain)return send(ws,{type:'error',message:'ห้อง VIP รอการตรวจสอบ'});
   const last=existing.ws;
   if(last&&last!==ws){last.session=null;last.close(4000,'duplicate session');}
   existing.ws=ws;ws.session=existing;
   if(existing.pendingRoomId){
     const pendingId=existing.pendingRoomId;
     if(pendingCreates.has(pendingId)){
       return send(ws,{type:'waiting',mode,preparing:true,needed:capacity(mode)});
     }
     // Only a successful DB read can release an uncertain reservation.
     // DB outage => leave every seat quarantined, fail closed.
     const persisted=await store.loadRoom(pendingId);
     if(persisted && persisted.status==='playing'){
       const recovered=await restoreRoom(pendingId);
       if(!recovered)return send(ws,{type:'error',
         message:'ห้องเดิมกำลังถูกจัดการโดยเซิร์ฟเวอร์อื่น'});
     }else if(persisted){
       return send(ws,{type:'error',message:'ห้องเดิมไม่พร้อม กรุณาติดต่อผู้ดูแล'});
     }else{
       // Confirmed absent: release ALL seats held by this failed room.
       for(const member of sessions.values()){
         if(member.pendingRoomId!==pendingId)continue;
         member.pendingRoomId=null;member.index=null;
         if(member.ws?.readyState===WebSocket.OPEN){
           if(!waiting[member.mode].includes(member))waiting[member.mode].push(member);
         }else{sessions.delete(member.uid);}
       }
     }
   }
   const room=rooms.get(existing.roomId);
   if(room){
     if(pilot&&room.game.over)return send(ws,{type:'error',message:'ห้องทดสอบจบแล้ว'});
     if(room.halted)return send(ws,{type:'error',message:'ห้องถูกพักเพราะข้อมูลไม่ตรงกัน'});
     let resumedGame;
     try{resumedGame=verifiedRoomSnapshot(room);}
     catch(error){
      haltRoom(room,'INVALID_RESUME_BOARD');
      return send(ws,{type:'error',message:'ข้อมูลกระดานห้องเดิมไม่ถูกต้อง'});
     }
     if(store.rollMailbox&&room.mode==='free'){
      await bindRollSocket(ws,uid,room.id,()=>existing.ws===ws);
      if(ws.readyState!==WebSocket.OPEN||existing.ws!==ws||ws.session!==existing||room.halted)return;
      retireOtherObserver(uid,ws);
     }
     if(sharedQueue&&room.revision===0&&room.deadline===null){
      prepareStartSocket(ws,resumeOnly?'resume':'start',resumeOnly);return;
     }
     send(ws,{type:'state',roomId:room.id,revision:room.revision,seat:existing.index,
       game:resumedGame,deadline:room.deadline,event:{type:'resume'}});
   }else if(!existing.roomId){
     if(!waiting[mode].includes(existing))waiting[mode].push(existing);
     reportWaiting(mode);await dispatchAfterJoin(mode);
   }else{
     // Room restoration failure must never create a fresh match for this UID.
     send(ws,{type:'error',message:'ไม่สามารถกู้คืนห้องเดิมได้'});
   }
   return;
  }
  const name=String(msg.name||'Player').trim().slice(0,20)||'Player';
  const avatar=typeof msg.avatar==='string' && msg.avatar.length<=12?msg.avatar:'🐱';
  if(sharedQueue&&mode==='free')return enterSharedQueue(ws,uid,name);
  await store.player(uid,name);
  // The socket may close while the database operation is pending. Never leave
  // a ghost player in matchmaking or a stale active-session registry.
  if(ws.readyState!==WebSocket.OPEN||(pilot&&ws.session))return;
  const session={uid,mode,name,avatar,ws,roomId:null,pendingRoomId:null,index:null};
  ws.session=session;sessions.set(uid,session);
  waiting[mode].push(session);
  await dispatchAfterJoin(mode);
  }); // UID lock held through DB lookup, seat recovery and queue registration
  return;
 }
 if(ws.queueEntry){
  if(msg.type==='cancel'){
   const e=ws.queueEntry;
   e.cancelling=true;
   try{
    await e.registerTask?.catch(()=>{});
    const cancelled=!e.attempted||await sharedQueue.cancelIntent(e.uid,e.generation);
    if(cancelled&&queueCurrent(e)){dropQueue(e);releaseWaiter(e);send(ws,{type:'cancelled'});}
   }finally{e.cancelling=false;}
  }
  return;
 }
 if(sharedQueue&&msg.type==='cancel'){
  const pending=startSeats.get(ws);
  if(!pending||ws.rollBinding?.generation!==pending.generation)return;
  // Leave the ordinary polling path to read back and notify every member,
  // including after a lost acknowledgement of this UPDATE.
  await store.rollMailbox.cancelForming(pending);
  return;
 }
 if(ws.observer&&msg.type==='roll'){
  if(store.rollMailbox)return ws.observer.roll();
  return send(ws,{type:'error',message:'ห้องอยู่บนเซิร์ฟเวอร์อื่น'});
 }
 const s=ws.session;
 if(!s||s.ws!==ws)return;
 if(msg.type==='cancel'&&!s.roomId&&!s.pendingRoomId){
  takeOut(waiting[s.mode],s);sessions.delete(s.uid);ws.session=null;
  send(ws,{type:'cancelled'});reportWaiting(s.mode);return;
 }
 if(msg.type==='roll'){
  const room=rooms.get(s.roomId);
  if(!room||room.game.over||room.halted)return send(ws,{type:'error',message:'ห้องไม่พร้อม'});
  if(pilot && room.busy)return send(ws,{type:'error',message:'ห้องกำลังตรวจสอบ กรุณาลองใหม่'});
  if(room.game.current!==s.index)return send(ws,{type:'error',message:'ยังไม่ถึงตา'});
  if(Date.now()>=room.deadline)return send(ws,{type:'error',message:'หมดเวลา'});
  if(store.rollMailbox&&room.mode==='free')return requestRelayRoll(ws,room.leaseEpoch,room.revision);
  await advance(room,crypto.randomInt(1,7));
 }
}
// Readiness reports the completed startup database preflight, not ongoing
// database availability. Avoid an unapproved query on every /health request.
let startupReady=false;
let shuttingDown=false;
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/health'){respondHealth(req,res,{startupReady,shuttingDown});return;}
 res.writeHead(404);res.end('QA does not export public pages');
});
const wss=new WebSocketServer({server,path:'/ws',maxPayload:16384,perMessageDeflate:false,verifyClient:({req})=>{
 try{return clients.size<MAX_CONNECTIONS&&qa.auth.checkHeader(req.headers['x-lucky-qa-admission'],qa.side);}
 catch{return false;}
}});
const socketHeartbeat=startSocketHeartbeat({wss,open:WebSocket.OPEN});
wss.on('connection',ws=>{
 if(scopeExpired()){ws.close(4001,'QA window closed');return;}
 if(clients.size>=MAX_CONNECTIONS){ws.close(1013,'Server capacity gate');return;}
 clients.add(ws);
 let last=0,processing=false;
 ws.on('message',async raw=>{
  if(processing)return;
  const now=Date.now();
  if(now-last<100)return;last=now;
  processing=true;
  try{await handle(ws,JSON.parse(raw.toString()));}
  catch(e){
   console.error('WS action rejected',e.code||e.message);
   send(ws,{type:'error',message:'ไม่สามารถยืนยันตัวตนหรือทำคำสั่งนี้ได้'});
  }finally{processing=false;}
 });
 ws.on('close',()=>{
  clients.delete(ws);
  startSeats.delete(ws);
  if(ws.queueEntry){
   void retireWaiter(ws.queueEntry);
  }
  ws.observer?.stop();
  ws.rollBinding?.dispose();
  ws.rollBinding=null;
  const s=ws.session;
  if(s&&s.ws===ws){
   s.ws=null;
   if(!s.roomId&&!s.pendingRoomId){
     takeOut(waiting[s.mode],s);sessions.delete(s.uid);reportWaiting(s.mode);
   }
  }
 });
});
// Bounded startup sweep: at most 10 candidate rooms. A lease claim is
// mandatory; rooms owned by another live worker are never started here.
// No periodic global scan yet: defer to authenticated reconnect and avoid
// unexpected database costs while capacity remains untested.
async function recoverOrphanedRoomsAtStartup(){
 // The pilot startup path visits only its configured fixed row.
 if(pilot){
  await restoreRoom(pilot.roomId);
  return;
 }
 const candidates=await store.listRecoverableRooms(10);
 for(const item of candidates){
  try{await restoreRoom(item.room_id);}
  catch(error){console.error('Room recovery deferred:',item.room_id,error.code||error.message);}
 }
}
let scopedExpiryTimer;
function stopScopedWindow(){
 joinPhase?.close();
 shuttingDown=true;startupReady=false;socketHeartbeat.stop();
 clearTimeout(observeTimer);clearTimeout(relayTimer);clearTimeout(queueTimer);
 for(const r of rooms.values()){r.halted=true;clearTimeout(r.timer);clearTimeout(r.leaseTimer);}
 for(const ws of clients)ws.close(4001,'QA window closed');
 // Operator must stage restartPolicyType=NEVER for this pilot, then restore
 // the prior build/config. Do not leave stopped-scope compute running.
 if(hosted){
  const retire=setTimeout(()=>process.kill(process.pid,'SIGTERM'),3000);
  retire.unref?.();
 }
}
beginListening({
 health:()=>store.health(),
 recover:recoverOrphanedRoomsAtStartup,
 server,port:PORT,host:'::',shouldStop:()=>shuttingDown||scopeExpired(),
 onReady:()=>{
  startupReady=true;
  const qaRetire=setTimeout(()=>process.kill(process.pid,'SIGTERM'),Math.max(0,qa.m.intake-Date.now()));
  qaRetire.unref();
  if(writeScope){
   scopedExpiryTimer=setTimeout(stopScopedWindow,Math.max(0,writeScope.cutoffMs-Date.now()));
   scopedExpiryTimer.unref?.();
  }
  pollRelay();
  console.log('Lucky Game Supabase-auth leased draft listening on '+PORT);
 }
}).catch(err=>{
 startupReady=false;
 console.error('Database/startup preflight failed; server will NOT be ready:',err.code||'STARTUP_FAILED');
 process.exitCode=1;
 store.close().catch(()=>{}).finally(()=>process.exit(1));
});
let shutdownStarted=false;
process.on('SIGTERM',()=>{
 joinPhase?.close();
 if(shutdownStarted)return;
 shutdownStarted=true;
 shuttingDown=true;startupReady=false;
 socketHeartbeat.stop();
 clearTimeout(scopedExpiryTimer);
 clearTimeout(observeTimer);
 clearTimeout(relayTimer);
 clearTimeout(queueTimer);
 for(const entry of observers.values())entry.stop();
 clearTimeout(pilotRecoveryTimer);
 for(const room of rooms.values()){
  room.halted=true;clearTimeout(room.cutoffTimer);clearTimeout(room.timer);clearTimeout(room.leaseTimer);
 }
 beginSocketShutdown({clients,wss,server,graceMs:3000})
  .catch(()=>{})
  .finally(()=>store.close().catch(()=>{}).finally(()=>process.exit(0)));
});
