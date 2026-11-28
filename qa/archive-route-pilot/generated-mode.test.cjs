'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../../railway-runtime/backend/railway/public/index.html'),'utf8');
function from(label,next){
 const start=html.indexOf(label),end=html.indexOf(next,start);
 assert.ok(start>=0&&end>start);return html.slice(start,end);
}
function buildUi(){
 const map=new Map(),queued=[],removed=new Set();
 const box=()=>({textContent:'',children:[],style:{},replaceChildren(){this.children.length=0;},
  append(...a){this.children.push(...a);},appendChild(a){this.children.push(a);},setAttribute(){}});
 const document={
  querySelectorAll:()=>[],createElement:box,
  getElementById:id=>{if(removed.has(id)||!new RegExp('id=["\']'+id+'["\']').test(html))return null;
   if(!map.has(id))map.set(id,box());return map.get(id);}
 };
 const inject=from('function createPreviousArchiveClient(repaint){','function luckyPilotAuth()');
 const code=`
 ${inject}
 const state={mode:'free'},$=id=>document.getElementById(id),LEADERBOARD_DATA={free:[],vip:[]};
 const luckyPreviousArchive=createPreviousArchiveClient(()=>renderLeaderboard());
 function renderPlayerSlots(){} function renderLocalNames(){}
 ${from('function updateMode(){','function updateCharacter(){')}
 ${from('function renderLeaderboard(){','const luckyKnownBoards=')}
 ({state,updateMode,renderLeaderboard,client:luckyPreviousArchive});
 `;
 const ui=vm.runInNewContext(code,{document,AbortController,
  fetch:(url,opt)=>new Promise(resolve=>queued.push({url,opt,resolve}))});
 assert.ok(document.getElementById('needPlayersLine'),'v12 initially contains the line');
 // The event log replaces its children before users switch modes.
 removed.add('needPlayersLine');map.delete('needPlayersLine');
 return {map,queued,ui,missing:!document.getElementById('needPlayersLine')};
}
const wait=()=>new Promise(r=>setImmediate(r));
const okay=(mode,score)=>({ok:true,json:async()=>({provisional:true,status:'available',period:{mode},rows:[['🥇','👤','ผู้เล่น',score]]})});
const row=map=>map.get('rankRows').children[0];
test('generated v12 switch works with missing optional node, clears stale Free and renders VIP separately',async()=>{
 const {map,queued,ui,missing}=buildUi();assert.equal(missing,true);
 ui.client.setSession({access_token:'synthetic-token'});ui.updateMode();
 assert.match(queued[0].url,/mode=free$/);queued[0].resolve(okay('free','30'));await wait();
 assert.equal(row(map).children.at(-1).textContent,'30');
 ui.state.mode='vip';ui.updateMode();
 assert.match(queued[1].url,/mode=vip$/);
 assert.match(map.get('boardScopeChip').textContent,/ข้อมูลทดสอบ.*VIP/);
 assert.equal(row(map).children.length,0);
 queued[1].resolve(okay('vip','9'));await wait();
 assert.equal(row(map).children.at(-1).textContent,'9');
 assert.match(row(map).children[2].children[1].textContent,/VIP$/);
});
test('generated v12 switch aborts an outstanding Free query; denied VIP renders no Free scores',async()=>{
 const {map,queued,ui}=buildUi();ui.client.setSession({access_token:'synthetic-token'});
 ui.updateMode();ui.state.mode='vip';ui.updateMode();assert.equal(queued[0].opt.signal.aborted,true);
 queued[1].resolve({ok:false,status:403});queued[0].resolve(okay('free','30'));await wait();
 assert.match(map.get('boardScopeChip').textContent,/VIP/);
 assert.equal(row(map).children.length,0);
});
