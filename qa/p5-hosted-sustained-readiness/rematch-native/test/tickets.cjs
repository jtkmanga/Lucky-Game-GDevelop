'use strict';
const {createHmac,timingSafeEqual}=require('node:crypto');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function tickets(m,key,clock=Date.now){
 if(!/^[a-f0-9]{64}$/.test(key??'')||!m.roster.length)throw Error('BAD_REHEARSAL_SCOPE');
 const roster=new Set(m.roster),mac=(uid,side,room)=>
  createHmac('sha256',Buffer.from(key,'hex')).update(JSON.stringify(['local-rematch',m.run,m.environment,m.expiry,uid,side,room])).digest('hex');
 const base=require(require('node:path').join(process.env.LUCKY_REHEARSAL_RUNTIME,'private-qa-contract.cjs')).tickets(m,key,clock);
 function valid(uid,side,room){
  const at=clock();
  if(!roster.has(uid)||!['a','b'].includes(side)||(room!==null&&!UUID.test(room??''))||at<m.armedAt||at>=m.intake)
   throw Error('REHEARSAL_TICKET_REFUSED');
 }
 return {...base,
  issue(uid,side,room=null){valid(uid,side,room);return uid+'.'+mac(uid,side,room);},
  identify(msg,side){
   const room=Object.hasOwn(msg,'resumeRoomId')?msg.resumeRoomId:null;
   if(msg.type!=='join'||msg.mode!=='free'||typeof msg.accessToken!=='string'||msg.accessToken.length!==101||
      (Object.hasOwn(msg,'resumeRoomId')&&room===null))throw Error('REHEARSAL_TICKET_REFUSED');
   const [uid,sig]=msg.accessToken.split('.');
   valid(uid,side,room);
   if(!/^[a-f0-9]{64}$/.test(sig??'')||!timingSafeEqual(Buffer.from(sig,'hex'),Buffer.from(mac(uid,side,room),'hex')))
    throw Error('REHEARSAL_TICKET_REFUSED');
   return {uid};
  }
 };
}
module.exports={tickets};
