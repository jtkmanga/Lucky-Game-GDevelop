'use strict';
const assert=require('node:assert/strict');
const {Pool}=require('pg');
const {performance}=require('node:perf_hooks');
const {createPoolLanes}=require('./pool-lanes.cjs');
const password=process.env.LUCKY_BATCH_TEST_PASSWORD;
assert.match(password,/^[0-9a-f]{48}$/);
const lanes=createPoolLanes(Pool,{host:'127.0.0.1',port:55837,user:'lease_qa',database:'postgres',password,max:2,
 connectionTimeoutMillis:1200,statement_timeout:1500,application_name:'lucky-lanes-native'});
async function run(){
 const bg=await lanes.general.connect();
 let blockedSettled=false;
 let ordinary;
 try{
  // Intentionally hold the one background session while another query waits.
  ordinary=lanes.general.query('SELECT 7 AS v').then(r=>{blockedSettled=true;return r;});
  const start=performance.now();
  const turn=await lanes.turn.query('SELECT 3 AS v');
  const durationMs=Math.round(performance.now()-start);
  assert.equal(turn.rows[0].v,3);
  assert.equal(blockedSettled,false);
  assert.equal(lanes.general.totalCount,1);assert.equal(lanes.turn.totalCount,1);
  console.log(JSON.stringify({passed:true,turnWhileOrdinaryHeld:true,durationMs,peakConnections:2}));
 }finally{bg.release();}
 assert.equal((await ordinary).rows[0].v,7);
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>lanes.close());
