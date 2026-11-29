'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{decide,LIMITS}=require('./soak-stop.cjs');
const live={elapsedMs:0,ageMs:0,listeners:[50,50],rooms:25,roomsCreated:25,receipts:0,reconnects:0,badStates:0};
test('permits only bounded samples and separates cutoff from a bad result',()=>{
 a.equal(decide(live),'CONTINUE');
 a.equal(decide({...live,elapsedMs:LIMITS.activeMs-1}),'CONTINUE');
 a.equal(decide({...live,elapsedMs:LIMITS.activeMs}),'STOP_TIME_COMPLETE');
 a.equal(decide({...live,elapsedMs:LIMITS.activeMs,badStates:1}),'STOP_DIVERGENCE');
});
test('never assumes scope, evidence, or budget when measurements are invalid or missing',()=>{
 a.equal(decide(),'STOP_INVALID_MEASUREMENT');
 a.equal(decide({...live,ageMs:30001}),'STOP_STALE_MEASUREMENT');
 a.equal(decide({...live,listeners:[49,51]}),'STOP_CAP_REACHED');
 a.equal(decide({...live,receipts:18000}),'STOP_CAP_REACHED');
 a.equal(decide({...live,reconnects:300}),'STOP_CAP_REACHED');
 a.equal(decide({...live,paused:true}),'STOP_OPERATOR');
});
