import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resumeRetry} from './resume-retry.mjs';

test('silent 35-second outage with immediate failures still resumes on a bounded attempt',()=>{
 let t=0,success=null,attempts=0;
 const r=resumeRetry(()=>t);
 for(;t<=75000;t+=100)if(r.take()){
  attempts++;
  if(t>=35000){success=t;break;}
  r.failed();
 }
 assert.equal(success,37700);
 assert.equal(attempts,9);
});
test('permanent silent outage stops after ten attempts and a real online event re-arms',()=>{
 let t=0,n=0;
 const r=resumeRetry(()=>t);
 for(;t<180000;t+=100)if(r.take()){n++;r.failed();}
 assert.equal(n,10);assert.ok(r.exhausted());
 r.network(true);assert.equal(r.take(),false);
 r.network(false);t+=60000;assert.equal(r.take(),false);
 r.network(true);assert.equal(r.take(),true);
});
test('slow failures do not open new attempts beyond the time budget',()=>{
 let t=0;
 const r=resumeRetry(()=>t);
 assert.equal(r.take(),true);
 t=75000;r.failed();assert.equal(r.take(),false);assert.equal(r.exhausted(),true);
});
