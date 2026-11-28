'use strict';
const {randomInt,randomBytes}=require('node:crypto');
const Rules=require('../../backend/railway/multi-board-rules.cjs');
const {requireRuleTransition}=require('../../backend/railway/rule-transition-guard.cjs');
function digits(s){if(typeof s!=='string'||!/^(0|[1-9][0-9]*)$/.test(s)||!Number.isSafeInteger(Number(s)))throw Error('invalid counter');return Number(s);}
function ownerTurn({owner,lookup,commit}){
 return async ({uid,roomId,epoch,revision})=>{
  const expectedRevision=digits(revision),leaseEpoch=digits(epoch);
  const r=await lookup(uid,roomId,epoch);
  if(!r||r.revision!==revision)return {status:'sync'};
  const old=r.game_state,deadline=Number(r.deadline_ms),now=Date.now();
  if(!Number.isSafeInteger(deadline)||now>=deadline||old.over||old.current!==r.seat)return {status:'sync'};
  const dice=randomInt(1,7);
  const game=structuredClone(old);
  const outcome=Rules.turn(game,dice,()=>randomBytes(4).readUInt32BE(0)/0x100000000);
  const receipt={type:'roll',actorIndex:r.seat,dice,outcome};
  const awards=[];
  const give=(tag,kind,points)=>awards.push({eventId:roomId+':'+tag,gameId:roomId,mode:r.mode,uid,kind,points});
  if(outcome.reward>0)give('lucky','lucky_box',outcome.reward);
  if(game.over)give('win','win',10);
  requireRuleTransition(old,game,receipt,awards);
  const nextDeadline=game.over?null:now+20000;
  // The actual lease adapter fences the final write even if the owner or
  // revision changed after the read. Never blindly retry a commit.
  const next=await commit({roomId,ownerId:owner,leaseEpoch,expectedRevision,game,deadlineMs:nextDeadline,awards,receipt});
  if(next!==expectedRevision+1)throw Error('unexpected committed revision');
  return {status:'rolled',roomId,seat:r.seat,revision:next,game,deadline:nextDeadline,event:{type:'roll',actor:r.seat,dice,outcome}};
 };
}
module.exports={ownerTurn};
