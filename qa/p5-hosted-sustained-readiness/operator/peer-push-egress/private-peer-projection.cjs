'use strict';
// Local-only projection. The fixture's private parent routes authenticated
// process IPC. This is NOT a Railway transport or a source of game authority.
const MAX_BYTES=4096;
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
function stateless(frame){
 return frame?.op==='peerTurn'&&uuid(frame.owner)&&uuid(frame.roomId)&&
  typeof frame.epoch==='string'&&/^[1-9][0-9]{0,18}$/.test(frame.epoch)&&
  Number.isSafeInteger(frame.revision)&&frame.revision>0&&
  !!frame.game&&typeof frame.game.over==='boolean'&&Number.isInteger(frame.game.current)&&frame.game.current>=0&&frame.game.current<=3&&
  (frame.game.over?frame.deadline===null:Number.isSafeInteger(frame.deadline)&&frame.deadline>0)&&
  (frame.event?.type==='timeout'||(frame.event?.type==='roll'&&Number.isInteger(frame.event.actor)&&frame.event.actor>=0&&frame.event.actor<=3&&
  Number.isInteger(frame.event.dice)&&frame.event.dice>=1&&frame.event.dice<=6&&frame.event.outcome&&typeof frame.event.outcome==='object'));
}
function wireBytes(frame){try{return Buffer.byteLength(JSON.stringify(frame));}catch{return Infinity;}}
function decision(frame,{owner,roomId,epoch,revision}){
 if(!stateless(frame)||frame.roomId!==roomId||frame.owner!==owner||frame.epoch!==String(epoch))return 'ignore';
 const rev=BigInt(frame.revision);
 if(rev<=revision)return 'ignore';
 return rev===revision+1n?'apply':'repair';
}
function publish(send,room,event,owner){
 if(room.mode!=='free'||room.halted)return false;
 const m={op:'peerTurn',owner,roomId:room.id,epoch:String(room.leaseEpoch),revision:room.revision,
  deadline:room.deadline,game:room.game,event};
 if(!stateless(m)||wireBytes(m)>MAX_BYTES)return false;
 try{return send(m);}catch{return false;}
}
function acceptFromChild(frame,knownOwner){
 return !!knownOwner&&stateless(frame)&&frame.owner===knownOwner&&wireBytes(frame)<=MAX_BYTES;
}
module.exports={MAX_BYTES,stateless,decision,wireBytes,publish,acceptFromChild};
