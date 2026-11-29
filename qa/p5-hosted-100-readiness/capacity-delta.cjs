'use strict';
// Read-only preflight. No network, providers, billing, or changes to the tested bundle.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
function audit(root){
 const load=f=>fs.readFileSync(path.join(root,f),'utf8');
 const listener=load('backend/railway/secure-server.cjs');
 const feed=load('backend/railway/remote-room-feed.cjs');
 const manifest=load('private-qa-contract.cjs');
 const admission=load('startup-admission.cjs');
 const runner=load('private-runner.cjs');
 const int=(s,re)=>{const m=s.match(re);assert.ok(m,'pin or contract changed');return Number(m[1]);};
 const limits={socketsPerListener:int(listener,/const MAX_CONNECTIONS=(\d+)/),
  observerBatch:int(feed,/const MAX_OBSERVERS=(\d+)/),
  players:int(manifest,/x\.maxConnections!==(\d+)/),
  rooms:int(manifest,/x\.maxRooms!==(\d+)/),
  rolls:int(manifest,/x\.maxTurns!==(\d+)/),
  runnerWindowMs:int(runner,/Math\.min\((\d+),m\.intake-Date\.now\(\)/)};
 assert.equal(int(admission,/p\.roster\.length!==(\d+)/),limits.players);
 assert.equal(limits.players,limits.socketsPerListener*2);
 assert.equal(limits.players,limits.rooms*4);
 const target={players:100,rooms:25,socketsPerListener:50,seatsPerRoom:4};
 assert.equal(target.players,target.rooms*target.seatsPerRoom);
 assert.equal(target.players,target.socketsPerListener*2);
 // Fixed 50+50 does not establish topology; it only fits the per-batch bound.
 return {limits,target,reviewedObserverHeadroomPerListener:limits.observerBatch-target.socketsPerListener,
  blockedInExistingPin:target.players>limits.players||target.rooms>limits.rooms||
   target.socketsPerListener>limits.socketsPerListener,
  hostedWasRun:false};
}
if(require.main===module)console.log(JSON.stringify(audit(process.argv[2]),null,2));
module.exports={audit};
