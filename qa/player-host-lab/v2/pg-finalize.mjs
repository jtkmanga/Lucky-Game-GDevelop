import { createHash } from 'node:crypto';
import {requireThat} from '../protocol.mjs';
function ordered(x){
 if(Array.isArray(x))return x.map(ordered);
 if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])]));
 return x;
}
export function postgresResult(client){
 return {async persist(record,{injectRollback=false}={}){
  let inserted;
  const hash=createHash('sha256').update(JSON.stringify(ordered(record))).digest();
  await client.query('BEGIN');
  try{
   const result=await client.query(`INSERT INTO lab_rank.result(match_id,record,digest) VALUES($1,$2,$3)
   ON CONFLICT DO NOTHING RETURNING match_id`,[record.room,record,hash]);
   inserted=result.rowCount===1;
   if(inserted){
    if(injectRollback)throw Error('LAB_ROLLBACK');
    const payload=JSON.stringify(record.awards.filter(e=>e.points>0));
    await client.query(`INSERT INTO lab_rank.award(match_id,uid,points)
     SELECT $1, uid, points FROM jsonb_to_recordset($2) AS a(uid text,points int)`,[record.room,payload]);
   }else{
    const {rows:[row]}=await client.query('SELECT digest FROM lab_rank.result WHERE match_id=$1',[record.room]);
    requireThat(Buffer.isBuffer(row?.digest)&&row.digest.equals(hash),'SETTLEMENT_CONFLICT');
   }
   await client.query('COMMIT');
   return inserted;
  }catch(e){
   await client.query('ROLLBACK').catch(()=>{});
   throw e;
  }
 },async get(id){
  return (await client.query('SELECT record FROM lab_rank.result WHERE match_id=$1',[id])).rows[0]?.record;
 }};
}
