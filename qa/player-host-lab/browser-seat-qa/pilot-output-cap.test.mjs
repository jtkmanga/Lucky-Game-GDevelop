import assert from 'node:assert/strict';
import {test} from 'node:test';
import {outputAllowance} from './pilot-output-cap.mjs';
test('reserve cumulative allowance and stop once before writing excess',()=>{
 let calls=0;
 const cap=outputAllowance(100,()=>calls++);
 assert.equal(cap.claim(20),true);
 assert.equal(cap.claim(80),true);
 assert.equal(cap.claim(1),false);
 assert.equal(cap.claim(1),false);
 assert.deepEqual(cap.read(),{used:100,stopped:true});
 assert.equal(calls,1);
});
test('invalid estimate fails closed',()=>{
 const cap=outputAllowance(8,()=>{});
 assert.equal(cap.claim(-1),false);
 assert.equal(cap.claim(1),false);
});
