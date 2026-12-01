import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acceptEvidence} from './mobile-evidence.mjs';
const base={evidence:'synthetic',server:'isolated-local',os:'android',network:'mixed',peerNetwork:'wifi-mixed',scenario:'lock-return',
 routeBefore:'srflx',routeAfter:'wss',wssRepairMs:105,hostSwitchMs:340,firstPlayableMs:420,rtcRestoredMs:null,
 clock:'observer-monotonic',revBefore:3,revAfter:4,epochBefore:1,epochAfter:2,signedReceiptVerified:true,
 clientsAgree:true,scoreCheck:'not-final',appProbes:3,out:'played'};
test('validated synthetic result remains synthetic',()=>assert.equal(acceptEvidence(base).verifiedPlayed,true));
test('blocks unknown fields and raw network identity',()=>{
 assert.throws(()=>acceptEvidence({...base,networkAddress:'fixture'}),/EVIDENCE_FIELDS/);
 assert.throws(()=>acceptEvidence({...base,routeBefore:'raw-address'}),/EVIDENCE_VALUE/);
});
test('cannot label synthetic evidence Railway',()=>assert.throws(()=>acceptEvidence({...base,server:'railway-private-qa'}),/SYNTHETIC_NOT_HOSTED/));
test('timeouts, stale state and duplicate score remain non-pass',()=>{
 for(const patch of [{out:'blocked'},{revAfter:2},{scoreCheck:'duplicate'},{firstPlayableMs:null},
  {signedReceiptVerified:false},{clientsAgree:false},{hostSwitchMs:null}]){
  assert.equal(acceptEvidence({...base,...patch}).verifiedPlayed,false);
 }
});
test('repair before migration and P2P unavailable can still resume',()=>{
 const report=acceptEvidence({...base,routeBefore:'unavailable'});
 assert.ok(report.verifiedPlayed&&report.wssRepairMs<report.hostSwitchMs);
});

test('desktop fixture cannot count as physical phone',()=>assert.throws(()=>acceptEvidence({...base,os:'desktop-fixture',evidence:'private-device'}),/DESKTOP_NOT_MOBILE/));
