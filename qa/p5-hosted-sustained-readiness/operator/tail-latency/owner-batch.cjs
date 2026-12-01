'use strict';
// Independent rooms may use the existing two checkout slots. Never
// process two commands for one room concurrently and never auto-replay.
async function drainOwnerBatch(commands,apply){
 const groups=new Map();
 for(const c of commands){
  if(!groups.has(c.room_id))groups.set(c.room_id,[]);
  groups.get(c.room_id).push(c);
 }
 const pending=[...groups.values()];
 let next=0,firstError;
 const worker=async()=>{
  while(!firstError&&next<pending.length){
   const group=pending[next++];
   for(const command of group){
    if(firstError)break;
    try{await apply(command);}catch(e){firstError??=e;}
   }
  }
 };
 await Promise.all([worker(),worker()]);
 if(firstError)throw firstError;
}
module.exports={drainOwnerBatch};
