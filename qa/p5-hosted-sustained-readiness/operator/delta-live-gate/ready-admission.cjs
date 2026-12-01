'use strict';
// A websocket's hint is advisory. Only the unchanged SQL INSERT predicate
// can admit an action. Never guess across an unknown/gapped/recovering lease.
function shouldCheck({current,forming,gap,errors,knownOwner,seat,actor,deadline,revision,now,lastDbAt,clockNow}){
 return current===true&&!forming&&!gap&&!errors&&!!knownOwner&&Number.isInteger(seat)&&seat>=0&&seat<=3&&seat===actor&&
  typeof revision==='bigint'&&revision>=0n&&Number.isFinite(now)&&Number.isFinite(lastDbAt)&&
  now>=lastDbAt&&now-lastDbAt<=5000&&Number.isSafeInteger(deadline)&&deadline>clockNow;
}
module.exports={shouldCheck};
