'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {readProvisionalArchive}=require('../../backend/railway/provisional-archive-reader.cjs');
const {getPeriod}=require('../../backend/storage/score-periods.cjs');
const p=getPeriod('vip',Date.parse('2026-11-28T20:00:00Z'));
const row={mode:p.mode,period_start_ms:String(p.startMs),period_end_ms:String(p.endMs),
 snapshot:[['🥇','👤','ผู้เล่น','9223372036854775807'],['🥈','👤','ผู้เล่น','9']]};
test('reads only the archive by exact mode/period, without numeric precision loss',async()=>{
 let calls=0;
 const fixture={async query(sql,args){
  calls++;assert.match(sql,/FROM game\.leaderboard_archives/);
  assert.deepEqual(args,[p.mode,p.startMs]);return {rows:[row]};
 }};
 assert.deepEqual(await readProvisionalArchive(fixture,p),
  {status:'available',provisional:true,period:p,rows:row.snapshot});
 assert.equal(calls,1);
});
test('missing is distinct from an empty archived result; no ledger fallback',async()=>{
 const missing=await readProvisionalArchive({query:async()=>({rows:[]})},p);
 assert.deepEqual(missing,{status:'missing',provisional:true,period:p,rows:[]});
 const empty=await readProvisionalArchive({query:async()=>({rows:[{...row,snapshot:[]}]})},p);
 assert.deepEqual(empty,{status:'available',provisional:true,period:p,rows:[]});
});
test('rejects old sensitive or malformed snapshots rather than rendering any fragment',async()=>{
 const read=fixture=>readProvisionalArchive({query:async()=>({rows:fixture})},p);
 for(const fixture of [
  [{...row,snapshot:[['🥇','👤','fixture-name','10']]}],
  [{...row,snapshot:[['🥇','👤','ผู้เล่น','9','extra']]}],
  [{...row,snapshot:[['🥇','👤','ผู้เล่น','9'],['🥈','👤','ผู้เล่น','10']]}],
  [{...row,period_end_ms:String(p.endMs+1)}],[{...row,mode:'free'}],[row,row]
 ]) await assert.rejects(read(fixture),/ARCHIVE_READER_RESULT/);
 await assert.rejects(readProvisionalArchive({query:()=>{throw Error('must not query');}},
  {...p,startMs:p.startMs+1}),/ARCHIVE_READER_SCOPE/);
});
