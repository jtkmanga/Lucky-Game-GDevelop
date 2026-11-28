'use strict';
const {WebSocketServer,WebSocket}=require('ws');
const {resumeViaOwner}=require('../p5-durable-d15/resume.cjs');
const {randomBytes}=require('node:crypto');
async function bounded(task,ms=900){
 let timer;
 try{return await Promise.race([task,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);})]);}
 finally{clearTimeout(timer);}
}
function createGateway({route,peer,authorizedUid}){
 // A tiny loopback-only test adapter, not the hosted secure-server listener.
 const ticket=randomBytes(32).toString('hex');
 const ws=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:2048,perMessageDeflate:false});
 const resume=resumeViaOwner({route,callOwner:(owner,request)=>peer(owner,'resume',request)});
 ws.on('connection',socket=>{
  let session=null, busy=false;
  const send=o=>{if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(o));};
  socket.on('message',async raw=>{
   if(busy)return send({type:'resume_wait'});
   busy=true;
   try{
    const m=JSON.parse(raw);
    if(m?.type==='join'){
     session=null;
     if(m.token!==ticket)return send({type:'error'});
     const r=await resume(authorizedUid);
     if(r.status!=='resumed')return send({type:'resume_wait'});
     const s=r.snapshot;
     session={roomId:s.room_id,seat:s.seat,epoch:r.epoch,revision:s.revision};
     return send({type:'state',roomId:s.room_id,seat:s.seat,revision:Number(s.revision),
      game:s.game_state,deadline:Number(s.deadline_ms),event:{type:'resume'}});
    }
    if(m?.type!=='roll'||!session)return send({type:'error'});
    const live=await bounded(route(authorizedUid));
    if(!live||live.room_id!==session.roomId||live.lease_epoch!==session.epoch||live.seat!==session.seat){
     session=null;return send({type:'resume_wait'});
    }
    // The socket never supplies a trusted UID, dice, lease epoch or revision.
    const out=await bounded(peer(live.lease_owner,'roll',{uid:authorizedUid,roomId:session.roomId,epoch:session.epoch,revision:session.revision}));
    // A timed-out command might still commit; never replay it here.
    const after=out?await bounded(route(authorizedUid)):null;
    if(out?.status!=='rolled'||!after||after.room_id!==live.room_id||after.lease_owner!==live.lease_owner||after.lease_epoch!==live.lease_epoch||
        out.roomId!==live.room_id||out.seat!==session.seat){
     session=null;return send({type:'resume_wait'});
    }
    session.revision=String(out.revision);
    const {status,...game}=out;
    send({type:'state',...game});
   }catch{session=null;send({type:'resume_wait'});}finally{busy=false;}
  });
 });
 return {ws,ticket};
}
module.exports={createGateway};
