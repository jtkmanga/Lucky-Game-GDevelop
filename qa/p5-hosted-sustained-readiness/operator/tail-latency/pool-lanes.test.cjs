'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPoolLanes}=require('./pool-lanes.cjs');
test('fixed two-session budget and equal timeout bounds; closes both lanes',async()=>{
 let closed=0;class Pool{constructor(opts){this.opts=opts;}end(){closed++;return Promise.resolve();}}
 const source={max:2,connectionTimeoutMillis:1200,statement_timeout:1500,application_name:'local'};
 const l=createPoolLanes(Pool,source);
 for(const p of [l.general,l.turn]){
  assert.equal(p.opts.max,1);assert.equal(p.opts.connectionTimeoutMillis,1200);assert.equal(p.opts.statement_timeout,1500);
 }
 assert.notEqual(l.general,l.turn);assert.notEqual(l.general.opts.application_name,l.turn.opts.application_name);
 assert.equal(source.max,2);await l.close();assert.equal(closed,2);
 assert.throws(()=>createPoolLanes(Pool,{...source,max:5}),/exactly 2/);
});
