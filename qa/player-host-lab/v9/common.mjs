import {createHash} from 'node:crypto';
export const digest=x=>createHash('sha256').update(JSON.stringify([x.deadline,x.game])).digest().subarray(0,16);
export const compact=(view,update)=>{
 if(update.game)return update;
 if(update.room!==view.room||update.rev!==view.rev||update.epoch!==view.epoch+1)throw Error('COMPACT_SEQUENCE');
 return {...view,epoch:update.epoch,host:update.host};
};
export async function batch(items,width,fn){
 let cursor=0;
 const results=await Promise.allSettled(Array.from({length:Math.min(width,items.length)},async()=>{
  while(cursor<items.length){const i=cursor++;await fn(items[i],i);}
 }));
 const failed=results.find(x=>x.status==='rejected');if(failed)throw failed.reason;
}
