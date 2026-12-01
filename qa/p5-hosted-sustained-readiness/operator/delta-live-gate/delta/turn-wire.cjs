'use strict';
// Unmounted codec spike. Use only after the room/owner/epoch/revision gate.
const {isDeepStrictEqual}=require('node:util');
const LIMIT=4096;
const bytes=x=>Buffer.byteLength(JSON.stringify(x));
function encode(previous,next){
 if(!Array.isArray(previous?.events)||!Array.isArray(next?.events))return null;
 const {events,board,...fields}=next;
 const base=previous.events.length;
 if(previous.map!==next.map||!isDeepStrictEqual(previous.board,board)||events.length<base||
   !previous.events.every((value,i)=>value===events[i]))return null;
 const append=events.slice(base);
 if(append.length>8||!append.every(s=>typeof s==='string'))return null;
 const envelope={base,append,fields};
 return bytes(envelope)<=LIMIT?envelope:null;
}
function decode(previous,envelope){
 const {base,append,fields}=envelope??{};
 if(!Array.isArray(previous?.events)||base!==previous.events.length||!Array.isArray(append)||
   append.length>8||!append.every(s=>typeof s==='string')||
   !fields||Array.isArray(fields)||Object.hasOwn(fields,'events')||Object.hasOwn(fields,'board')||
   fields.map!==previous.map||bytes(envelope)>LIMIT)return null;
 const state={...fields,events:[...previous.events,...append]};
 if(Object.hasOwn(previous,'board'))state.board=previous.board;
 return state;
}
module.exports={encode,decode};
