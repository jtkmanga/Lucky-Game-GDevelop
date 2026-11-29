'use strict';
const {WebSocket}=require('ws');

// This is a disposable QA controller, not a hosted runner.
function makeRamp(target) {
 const endpoints=Array.isArray(target)?target:[target];
 if(endpoints.length<1||endpoints.length>2)throw Error('One or two loopback listeners required');
 const urls=endpoints.map(target=>{
 const url=new URL(target);
 if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||!url.port||
    url.pathname!=='/ws'||url.username||url.password||url.search||url.hash)
  throw Error('Loopback WebSocket fixture only');
 return url;
 });
 if(new Set(urls.map(u=>u.href)).size!==urls.length)throw Error('Distinct loopback listeners required');
 let limit=20,peak=0,attempts=0,opens=0,stopped=false;
 const active=new Map(), byPlayer=new Map();
 function snapshot(){
  let connecting=0,open=0,closing=0,authenticated=0;
  const rooms=new Map();
  for(const slot of active.values()){
   if(slot.phase==='connecting')connecting++;
   if(slot.phase==='closing')closing++;
   if(slot.phase!=='open')continue;
   open++;
   if(slot.player!==null)authenticated++;
   if(slot.room!==null){
    const seats=rooms.get(slot.room)||new Set();
    seats.add(slot.seat);rooms.set(slot.room,seats);
   }
  }
  return {limit,attempts,opens,peak,reserved:active.size,connecting,open,closing,authenticated,
   readyRooms:[...rooms.values()].filter(x=>x.size===4).length,stopped};
 }
 function connect(listener=0){
  if(!Number.isInteger(listener)||!urls[listener]) throw Error('Unknown loopback listener');
  if(stopped||active.size>=limit)return null;
  const id=Symbol(),slot={phase:'connecting',player:null,room:null,seat:null};
  active.set(id,slot);peak=Math.max(peak,active.size);attempts++;
  // Reservation is made before upgrade. Constructor failure stops the runner
  // rather than treating uncertain transport state as a released slot.
  let ws;
  try{ws=new WebSocket(urls[listener],{followRedirects:false,handshakeTimeout:2000});}
  catch{stopped=true;throw Error('Transport construction failed; ramp closed');}
  ws.on('error',()=>{}); // errors alone never release a reservation
  ws.once('open',()=>{opens++;if(slot.phase==='connecting')slot.phase='open';});
  ws.once('close',()=>{
   if(slot.player!==null)byPlayer.delete(slot.player);
   slot.phase='closed';active.delete(id);
  });
  function close(){
   if(slot.phase==='closed'||slot.phase==='closing')return;
   slot.phase='closing'; ws.close();
  }
  slot.close=close;
  return {ws,close,
   confirmAuthenticated(player){
    if(slot.phase!=='open'||slot.player!==null||typeof player!=='string'||!player||byPlayer.has(player))
     throw Error('Invalid live authentication evidence');
    slot.player=player;byPlayer.set(player,id);
   },
   confirmSeat(room,seat){
    if(slot.phase!=='open'||slot.player===null||slot.room!==null||typeof room!=='string'||!room||
       !Number.isInteger(seat)||seat<0||seat>3||
       [...active.values()].some(s=>s.room===room&&s.seat===seat))
     throw Error('Invalid live seat evidence');
    slot.room=room;slot.seat=seat;
   }};
 }
 return {connect,snapshot,
  promote(){
   const s=snapshot();
   if(stopped||limit!==20||s.open!==20||s.authenticated!==20||s.readyRooms!==5||
      s.connecting||s.closing) throw Error('Initial stage incomplete');
   limit=100;
  },
  stop(){stopped=true;for(const s of active.values())s.close?.();}
 };
}
function roomTiming(values){
 if(!Array.isArray(values)||!values.length||values.some(x=>!Number.isFinite(x)||x<0))throw Error('Invalid timings');
 const s=values.toSorted((a,b)=>a-b);
 const percentile=p=>s[Math.ceil(s.length*p)-1];
 return {n:s.length,p50:percentile(.5),p95:percentile(.95),max:s.at(-1)};
}
module.exports={makeRamp,roomTiming};
