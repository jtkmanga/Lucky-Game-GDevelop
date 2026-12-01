'use strict';
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {makeResumeLookup}=require('./resume-lookup.cjs');
const pass=process.env.LUCKY_BATCH_TEST_PASSWORD;
assert.match(pass,/^[a-f0-9]{48}$/);
const pool=new Pool({host:'127.0.0.1',port:55845,user:'lease_qa',database:'postgres',password:pass,max:2,
 connectionTimeoutMillis:1200,statement_timeout:1500,application_name:'lucky-resume-native'});
async function main(){
 await pool.query(`CREATE SCHEMA lg_p5p_game;
 CREATE TABLE lg_p5p_game.rooms(room_id uuid PRIMARY KEY, status text NOT NULL, seats jsonb NOT NULL, created_at timestamptz NOT NULL);
 CREATE INDEX on lg_p5p_game.rooms USING gin(seats jsonb_path_ops) WHERE status='playing';`);
 const uids=Array.from({length:4},()=>randomUUID()), rooms=Array.from({length:4},()=>randomUUID());
 const rosters=[[uids[0]],[uids[0],uids[1]],[uids[2]],[uids[0]]];
 for(let i=0;i<4;i++)await pool.query('INSERT INTO lg_p5p_game.rooms VALUES ($1,$2,$3::jsonb,now()+$4*interval \'1 second\')',
  [rooms[i],i>=2?'finished':'playing',JSON.stringify(rosters[i].map(uid=>({uid}))),i]);
 let n=0;
 const lookup=makeResumeLookup({query(...args){n++;return pool.query(...args);}});
 const replica=await Promise.all(uids.map(uid=>lookup.find(uid)));
 const exact=await Promise.all(uids.map(uid=>pool.query(
  "SELECT room_id FROM lg_p5p_game.rooms WHERE status='playing' AND seats @> jsonb_build_array(jsonb_build_object('uid',$1::text)) ORDER BY created_at DESC LIMIT 1",[uid])
  .then(x=>x.rows[0]?.room_id||null)));
 assert.deepEqual(replica,exact);assert.deepEqual(replica,[rooms[1],rooms[1],null,null]);assert.equal(n,1);
 console.log(JSON.stringify({pass:true,exact:uids.length,batchedQueries:n,singleQueries:uids.length}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());
