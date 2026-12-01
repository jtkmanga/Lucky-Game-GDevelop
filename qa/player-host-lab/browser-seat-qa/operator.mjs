import {connect} from './page.mjs';
const $=id=>document.getElementById(id);
let current, busy=false, autoAttempts=0, retryAfter=0, offlineSeen=false, skippedWhileOffline=0, recoveredConnections=0, previous={p2p:0,wss:0,missing:0,snapshot:0,expected:0};
const priorTiming={repairRequested:0,repairRequestToVerifiedMs:[],pushArrivalToDomMs:[]};
function timing(){
 const n=current?.timingReport();
 return {repairRequested:priorTiming.repairRequested+(n?.repairRequested??0),
  repairRequestToVerifiedMs:[...priorTiming.repairRequestToVerifiedMs,...(n?.repairRequestToVerifiedMs??[])],
  pushArrivalToDomMs:[...priorTiming.pushArrivalToDomMs,...(n?.pushArrivalToDomMs??[])]};
}
const status=message=>{$('status').textContent=message;};
const counters=()=>{
 const newer=current?.routeReport()??{}, result={};
 for(const k of ['p2p','wss','missing','snapshot','expected'])result[k]=previous[k]+(newer[k]??0);
 return {...result,p2pShare:result.p2p+result.wss?result.p2p/(result.p2p+result.wss):null};
};
const retryDelays=[0,800,1500,2400,3500,5000,6500,8000];
function resetRetry(){
 autoAttempts=0;retryAfter=0;
}
function paint(){
 if(!current)return;
 const network=navigator.onLine!==false, state=current.state(), online=current.usable()&&network, active=current.roomActive();
 $('room').textContent='ที่นั่ง '+(current.seat+1)+' · Host '+(state.host+1)+' · ตาถัดไป '+(state.game.current+1)+' · revision '+state.rev;
 $('score').textContent='ตำแหน่ง: '+state.game.players.map(p=>p.pos).join(' / ');
 current.rendered(state.rev);
 $('play').disabled=busy||!online||!active||state.game.current!==current.seat||state.game.over;
 $('resume').disabled=busy||online;
 const r=counters();
 for(const k of ['p2p','wss','missing','snapshot'])$(k).textContent=String(r[k]);
 $('share').textContent=r.p2pShare===null?'ยังไม่มีข้อมูล':(100*r.p2pShare).toFixed(1)+'%';
 if(!busy)status(!network?'กำลังรอให้เครือข่ายกลับมา':!online?(autoAttempts<retryDelays.length?'กำลังเชื่อมต่อที่นั่งเดิมอัตโนมัติ':'การเชื่อมต่อขาด กดเชื่อมต่อที่นั่งเดิม'):active?'พร้อมทดสอบ':'รอให้ครบ 4 ที่นั่ง');
 if(!online&&network&&!busy&&autoAttempts<retryDelays.length&&performance.now()>=retryAfter){
  autoAttempts++;
  void join(null,true);
 }
}
function refreshResume(){ $('resume-entry').hidden=$('join').hidden||!/^[0-3]$/.test(sessionStorage.getItem('lucky-qa-seat')??''); }
$('resume-entry').onclick=()=>void join(null);
refreshResume();
async function join(invite,automatic=false){
 if(busy)return;busy=true;
 try{
  const old=current;
  if(old?.usable())return;
  const replacement=await connect(invite,{mobile:true,singleAttempt:automatic});
  if(old){
   const before=old.state(), after=replacement.state();
   if(replacement.seat!==old.seat||after.room!==before.room||after.rev<before.rev||after.epoch<before.epoch){
    replacement.close();throw Error('RESUME_REWIND');
   }
   Object.assign(priorTiming,timing());
   const prior=counters();for(const k of Object.keys(previous))previous[k]=prior[k];
   skippedWhileOffline+=after.rev-before.rev;
   recoveredConnections++;
   old.close();
  }
  current=replacement;resetRetry();
  $('join').hidden=true;$('game').hidden=false;paint();
 }catch{
  if(!automatic)status('เข้าห้องไม่ได้: ตรวจรหัสเชิญหรือสิทธิ์ที่นั่ง');
  else retryAfter=performance.now()+(retryDelays[autoAttempts]??0);
 }
 finally{busy=false;refreshResume();}
}
$('join').onsubmit=e=>{e.preventDefault();const input=$('invite'),value=input.value.trim();input.value='';void join(value);};
$('resume').onclick=()=>{resetRetry();void join(null);};
addEventListener('offline',()=>{
 offlineSeen=true;
 current?.close();
 paint();
});
addEventListener('online',()=>{
 if(offlineSeen){offlineSeen=false;resetRetry();}
 paint();
});
$('play').onclick=async()=>{if(busy)return;busy=true;paint();try{await current.play();}catch{status('ยังเล่นตานี้ไม่ได้');}finally{busy=false;}};
$('export').onclick=()=>{
 const row={source:'private-qa-panel',transport:counters(),timing:timing(),rtc:current?.rtcDiagnostics()??null,resume:{recoveredConnections,skippedWhileOffline},observedRevision:current?.state().rev??0};
 const url=URL.createObjectURL(new Blob([JSON.stringify(row,null,2)+'\n'],{type:'application/json'}));
 const a=document.createElement('a');a.href=url;a.download='lucky-route-qa.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1200);
};
setInterval(paint,120);
