'use strict';
function wire(html){
 function once(a,b){if(html.split(a).length!==2)throw Error('v12 hook does not match exactly once');html=html.replace(a,b);}
 once('function onlineApplyMessage(msg){', `let luckyNotifiedRoom=null;
function onlineLuckOnce(msg,revision,points,finishing){
 if(!Number.isSafeInteger(revision)||revision<=0||revision>msg.revision||
    !Number.isSafeInteger(points)||points<=0||luckyNotifiedRoom===msg.roomId)return;
 luckyNotifiedRoom=msg.roomId;
 if(finishing)toast('🎁 Lucky Box +'+points+' คะแนน');
 else showResult('lucky',localGame.players[msg.seat],points);
}
function onlineApplyMessage(msg){`);
 once("  if(msg.event?.type==='roll'){", `  if(msg.committedLucky)
   onlineLuckOnce(msg,msg.committedLucky.revision,msg.committedLucky.points,
    localGame.over&&localGame.winner===onlineSeat);
  if(msg.event?.type==='roll'){`);
 once("if(ev.outcome?.reward>0&&onlineSeat===ev.actor)showResult('lucky',localGame.players[ev.actor],ev.outcome.reward);",
  "if(ev.outcome?.reward>0&&onlineSeat===ev.actor)onlineLuckOnce(msg,msg.revision,ev.outcome.reward,ev.outcome.gameOver);");
 return html;
}
module.exports={wire};
