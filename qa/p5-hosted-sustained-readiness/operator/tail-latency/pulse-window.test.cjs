'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{canPulse}=require('./pulse-window.cjs');
test('no pulse for absent rooms, shutdown, or stalled/unknown progress',()=>{
 const x={active:true,closed:false,progressAt:10,now:1000};
 assert.equal(canPulse(x),true);
 for(const change of [{active:false},{closed:true},{now:1011},{progressAt:NaN},{now:9}])
  assert.equal(canPulse({...x,...change}),false);
});
