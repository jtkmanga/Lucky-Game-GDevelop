'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),{randomBytes,randomUUID}=require('node:crypto');
const path=require('node:path'),fs=require('node:fs');
const root=['../private-sgsoak-dist','../../../private-sgsoak-dist'].map(x=>path.resolve(__dirname,x)).find(x=>fs.existsSync(x));
const {tickets}=require(path.join(root,'private-qa-contract.cjs'));
test('same-side reseating is bound to one synthetic account and the exact room',()=>{
 const uid=randomUUID(),room=randomUUID(),at=2000;
 const t=tickets({roster:[uid],run:randomUUID(),environment:randomUUID(),armedAt:1000,intake:3000,expiry:4000},randomBytes(32).toString('hex'),()=>at);
 const base={type:'join',mode:'free'};
 const msg={...base,resumeRoomId:room,accessToken:t.issue(uid,'a',room)};
 a.deepEqual(t.identify(msg,'a'),{uid});
 a.throws(()=>t.identify({...msg,resumeRoomId:randomUUID()},'a'));
 a.throws(()=>t.identify(msg,'b'));
 a.throws(()=>t.identify({...base,accessToken:msg.accessToken},'a'));
 a.throws(()=>t.identify({...msg,accessToken:t.issue(uid,'a')},'a'));
});
