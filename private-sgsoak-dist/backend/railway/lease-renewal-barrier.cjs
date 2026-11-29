'use strict';
// A false renewal can race with the existing fenced terminal commit. Never
// treat that false return as a valid lease; re-read after the current write.
function onFalseRenewal(room,isCurrent){
 if(!isCurrent()||room.halted||room.game.over)return 'retired';
 if(room.busy){room.renewAfterTurn=true;return 'deferred';}
 return 'inspect';
}
function endTurn(room,isCurrent,recheck){
 room.busy=false;
 if(!room.renewAfterTurn)return;
 room.renewAfterTurn=false;
 if(isCurrent()&&!room.halted&&!room.game.over)recheck();
}
module.exports={onFalseRenewal,endTurn};
