'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomUUID}=require('node:crypto');
const {EventEmitter}=require('node:events');
const {publish,decision,acceptFromChild}=require('./private-peer-projection.cjs');
const {createBus}=require('./ipc-bus.cjs');
const owner=randomUUID(),roomId=randomUUID();
const cursor={owner,roomId,epoch:2n,revision:4n};
const mk=(revision=5)=>({op:'peerTurn',owner,roomId,epoch:'2',revision,game:{over:false,current:1},deadline:20000,event:{type:'timeout'}});
test('only the next revision of the proven owner, room and epoch applies',()=>{
 assert.equal(decision(mk(),cursor),'apply');
 for(const change of [{owner:randomUUID()},{roomId:randomUUID()},{epoch:'1'},{epoch:'3'},{revision:4},{revision:-1},{revision:Number.MAX_SAFE_INTEGER+1}])
  assert.equal(decision({...mk(),...change},cursor),'ignore');
 assert.equal(decision(mk(6),cursor),'repair');
});
test('rejects out of scope payload, invalid dice and oversize frames',()=>{
 assert.equal(acceptFromChild(mk(),null),false);
 assert.equal(acceptFromChild(mk(),randomUUID()),false);
 assert.equal(acceptFromChild({...mk(),game:{...mk().game,oversized:'x'.repeat(4097)}},owner),false);
 assert.equal(acceptFromChild({...mk(),event:{type:'roll',actor:0,dice:7,outcome:{}}},owner),false);
});
test('publishing halted or VIP room or through disconnected pipe does not throw or send',()=>{
 const room={id:roomId,mode:'free',leaseEpoch:2,revision:5,game:mk().game,deadline:20000};
 const send=()=>{throw Error('not connected');};
 assert.equal(publish(send,room,mk().event,owner),false);
 assert.equal(publish(assert.fail,{...room,halted:true},mk().event,owner),false);
 assert.equal(publish(assert.fail,{...room,mode:'vip'},mk().event,owner),false);
 assert.equal(publish(m=>acceptFromChild(m,owner),room,mk().event,owner),true);
});
test('private bus binds issuer to child and bounded queue recovers after backpressure',()=>{
 const a=new EventEmitter(),b=new EventEmitter(),pending=[];
 a.connected=b.connected=true;
 a.send=()=>assert.fail('must not reflect');
 b.send=(_m,cb)=>pending.push(cb);
 const bus=createBus({enabled:true});bus.register(a,owner);bus.register(b,randomUUID());
 b.emit('message',mk());assert.equal(bus.sample().received,0);
 for(let i=0;i<70;i++)a.emit('message',mk());
 assert.equal(bus.sample().sent,64);assert.equal(bus.sample().stalled,6);
 pending.shift()();a.emit('message',mk());assert.equal(bus.sample().sent,65);
 b.emit('exit');a.emit('message',mk());assert.equal(bus.sample().sent,65);
});
test('fault fixtures can drop a subset or all frames with no write fallback dependency',()=>{
 const a=new EventEmitter(),b=new EventEmitter();a.connected=b.connected=true;b.send=(_m,cb)=>cb();
 const bus=createBus({enabled:true,dropEvery:2});bus.register(a,owner);bus.register(b,randomUUID());
 for(let i=0;i<3;i++)a.emit('message',mk(i+5));
 assert.equal(bus.sample().sent,2);assert.equal(bus.sample().dropped,1);
 const sink=createBus({enabled:true,blackhole:true});sink.register(a,owner);sink.register(b,randomUUID());a.emit('message',mk(8));
 assert.equal(sink.sample().dropped,1);assert.equal(sink.sample().sent,0);
});
