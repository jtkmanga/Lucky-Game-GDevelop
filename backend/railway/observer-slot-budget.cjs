'use strict';
// One reservation budget per listener. Queue and remote attach share it. A
// reservation is for a verified UID and owned by a disposable token, not a
// client-supplied claim. The observer registry also keys by UID.
function createObserverSlotBudget(limit){
 if(!Number.isSafeInteger(limit)||limit<1)throw Error('Invalid observer limit');
 const active=new Map();
 return {acquire(uid){
  if(typeof uid!=='string'||!uid)throw Error('Missing observer identity');
  const previous=active.get(uid)??0;
  if(!previous&&active.size>=limit)return null;
  active.set(uid,previous+1);
  let held=true;
  return function release(){
   if(!held)return;
   held=false;
   const count=active.get(uid);
   if(count===1)active.delete(uid);else active.set(uid,count-1);
  };
 }};
}
module.exports={createObserverSlotBudget};
