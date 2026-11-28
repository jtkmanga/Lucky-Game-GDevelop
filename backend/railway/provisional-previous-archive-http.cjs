'use strict';
const {previousPeriod}=require('../storage/score-periods.cjs');
const {createProtectedLeaderboardRead}=require('./leaderboard-http-handler.cjs');
const {readProvisionalArchive,verifyArchiveReaderRole}=require('./provisional-archive-reader.cjs');
const PATH='/api/leaderboard/previous';
// Unmounted, operator-wired candidate. Neither opens a port nor falls back to
// the gameplay connection. Accept a trusted clock and the preceding period only.
async function createProvisionalPreviousArchiveHttp({archivePool,expectedReaderLogin,verifyIdentity,store,clock=Date.now,readerContract={read:readProvisionalArchive,verify:verifyArchiveReaderRole}}){
 if(typeof archivePool?.connect!=='function'||typeof verifyIdentity!=='function'||
    typeof store?.getVipEntitlement!=='function'||typeof clock!=='function')
  throw Error('ARCHIVE_ROUTE_DEPENDENCIES');
 await readerContract.verify(archivePool,expectedReaderLogin);
 const protectedRead=createProtectedLeaderboardRead({verifyIdentity,store,async read(mode){
  const period=previousPeriod(mode,clock());
  const client=await archivePool.connect();
  try{
   if(client.getTransactionStatus()!=='I')throw Error('ARCHIVE_READER_NOT_IDLE');
   const begin=await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   if(begin.command!=='BEGIN'||client.getTransactionStatus()!=='T')throw Error('ARCHIVE_READER_BEGIN');
   // Verify role and policy on the same connection/snapshot as the read.
   await readerContract.verify(client,expectedReaderLogin);
   const result=await readerContract.read(client,period);
   const rolled=await client.query('ROLLBACK');
   if(rolled.command!=='ROLLBACK'||client.getTransactionStatus()!=='I')throw Error('ARCHIVE_READER_END');
   return result;
  }finally{client.release(true);}
 }});
 return async (req,res)=>{
  const raw=req.url;
  if(typeof raw!=='string'||!raw.startsWith(PATH+'?')||
    raw.split('?')[0]!==PATH){
   res.writeHead(404,{'Cache-Control':'private, no-store'});
   res.end();return;
  }
  const params=new URLSearchParams(raw.slice(PATH.length+1));
  if([...params.keys()].some(name=>name!=='mode')){
   res.writeHead(400,{'Cache-Control':'private, no-store','Content-Type':'application/json; charset=utf-8'});
   res.end(JSON.stringify({error:'invalid_archive_query'}));return;
  }
  await protectedRead(req,res);
 };
}
module.exports={createProvisionalPreviousArchiveHttp};
