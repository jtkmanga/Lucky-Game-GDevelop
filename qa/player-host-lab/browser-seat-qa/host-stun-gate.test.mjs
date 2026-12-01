import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSocket} from 'node:dgram';
import {once} from 'node:events';
import {bindingRequest,checkBinding,probeStun} from './host-stun-gate.mjs';

const fakeResponse=body=>{
 const response=Buffer.alloc(32);
 body.copy(response,0,0,20);
 response.writeUInt16BE(0x0101);response.writeUInt16BE(12,2);
 response.writeUInt16BE(0x0020,20);response.writeUInt16BE(8,22);response.writeUInt16BE(1,24);
 response.writeUInt16BE(0x1234,26);response.writeUInt32BE(0xdeadbeef,28);
 return response;
};
test('does not accept another STUN transaction or malformed lengths',()=>{
 const {tx,body}=bindingRequest(),response=fakeResponse(body);
 assert.deepEqual(checkBinding(response,tx),{status:'binding-ok',mappedFamily:'ipv4'});
 assert.equal(checkBinding(response,bindingRequest().tx),null);
 assert.deepEqual(checkBinding(response.subarray(0,31),tx),{status:'invalid-response'});
});
test('DNS failure is distinct from UDP timeout',async()=>{
 const result=await probeStun({resolveHost:async()=>{throw Object.assign(Error('not exported'),{code:'EAI_AGAIN'});}});
 assert.deepEqual(result,{status:'dns-error',code:'EAI_AGAIN',udpAttempted:false});
});
test('connected UDP control validates binding and exports only candidate family',async()=>{
 const s=createSocket('udp4');
 s.bind(0,'127.0.0.1');await once(s,'listening');
 try{
  s.on('message',(m,r)=>s.send(fakeResponse(m),r.port,r.address));
  const out=await probeStun({port:s.address().port,resolveHost:async()=>[{address:'127.0.0.1',family:4}]});
  assert.equal(out.status,'binding-ok');assert.equal(out.attempts.length,1);
  assert.equal(out.attempts[0].mappedFamily,'ipv4');assert.ok(!JSON.stringify(out).includes('127.0.0.1'));
 }finally{s.close();}
});
test('silent UDP control yields a bounded timeout rather than STUN success',async()=>{
 const s=createSocket('udp4');
 s.bind(0,'127.0.0.1');await once(s,'listening');
 try{
  const out=await probeStun({timeoutMs:100,port:s.address().port,resolveHost:async()=>[{address:'127.0.0.1',family:4}]});
  assert.equal(out.status,'no-binding');assert.equal(out.attempts[0].status,'udp-timeout');
 }finally{s.close();}
});
test('asynchronous UDP connect error is reported without sending through an unconnected socket',async()=>{
 const socketFactory=()=>({once(){},on(){},close(){},send(){assert.fail('send called after connect error');},
  connect(_port,_address,cb){queueMicrotask(()=>cb(Object.assign(new Error('no route'),{code:'ENETUNREACH'})));}});
 const result=await probeStun({socketFactory,resolveHost:async()=>[{family:6,address:'::1'}]});
 assert.equal(result.attempts[0].status,'udp-error');
 assert.equal(result.attempts[0].code,'ENETUNREACH');
});
