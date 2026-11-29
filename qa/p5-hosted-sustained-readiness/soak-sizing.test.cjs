'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{size}=require('./soak-sizing.cjs');
test('one-hour checkpoint validates a 50/50 split and bounds measurable work',()=>{
 const s=size(60);
 a.deepEqual([s.clients,s.rooms,s.listenerSockets,s.activeTurns,s.postTurnFrames,s.maxMissedTurnWavesAt20s],[100,25,50,18000,72000,180]);
 a.equal(s.containerFullUtilizationUsd,.17149);
 a.equal(s.fallbackVmFullUtilizationUsd,.41446);
});
test('six and twenty-four hours are distinct profiles, not authorization from hourly pricing',()=>{
 const h1=size(60),h6=size(360),h24=size(1440);
 a.equal(h6.activeTurns,h1.activeTurns*6);a.equal(h24.activeTurns,h1.activeTurns*24);
 a.ok(h24.containerFullUtilizationUsd>h6.containerFullUtilizationUsd);
 a.throws(()=>size(Infinity));a.throws(()=>size(120));
});
