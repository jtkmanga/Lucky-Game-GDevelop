'use strict';
// Read-only, isolated archive rehearsal. No game, admin, writer or purchase route.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {readConfig,requirePlayerIdentity}=require('../auth/supabase-access-token.cjs');
const {Pool}=require('pg');
const {poolConnectionOptions}=require('../supabase/pg-tls-config.cjs');
const {readReadPilot,startPilotReader,path:archivePath}=require('./provisional-archive-pilot.cjs');
const env=process.env,profile=readReadPilot(env),auth=readConfig(env);
const authPool=new Pool({...poolConnectionOptions(env.DATABASE_URL,env.PG_SSL_ROOT_CERT_PATH,env),
 max:2,statement_timeout:4000,query_timeout:5000});
async function verifyEntitlementReader(){
 const row=(await authPool.query(`SELECT current_user='lucky_game_server_login' AND session_user=current_user
 AND current_setting('transaction_read_only')='on'
 AND NOT has_table_privilege(current_user,'game.orders','SELECT')
 AND EXISTS (
   SELECT FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
   WHERE n.nspname='lucky_archive_read_pilot' AND t.relname='leaderboard_archives' AND t.relkind='r'
    AND NOT has_schema_privilege(current_user,n.oid,'USAGE')
    AND NOT has_any_column_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE')
    AND NOT has_table_privilege(current_user,t.oid,'DELETE,TRUNCATE')
 ) AS safe`)).rows[0];
 if(row?.safe!==true)throw Error('VIP fixture lookup requires isolated read-only role');
}
async function getVipEntitlement(uid){
 if(!profile.admits(uid))return null;
 const r=await authPool.query(`SELECT uid,status,expires_at FROM game.vip_entitlements
 WHERE uid=$1::uuid AND current_setting('transaction_read_only')='on'`,[uid]);
 const row=r.rows[0];
 return row?{uid:row.uid,tier:'vip',status:row.status,expiresAtMs:new Date(row.expires_at).getTime()}:null;
}
const page=fs.readFileSync(path.join(__dirname,'public','index.html'));
const port=Number(env.PORT||8080);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid port');
let reader,stopping=false;
function reply(res,status,body,type='text/plain; charset=utf-8'){
 res.writeHead(status,{'content-type':type,'cache-control':'private, no-store','x-content-type-options':'nosniff'});
 res.end(body);
}
const server=http.createServer((req,res)=>{
 const target=req.url?.split('?')[0];
 if(target===archivePath&&reader&&!stopping&&Date.now()<profile.cutoff){
  reader.handle(req,res).catch(()=>{if(!res.headersSent)reply(res,503,'Unavailable'); else res.destroy();});
  return;
 }
 if(target==='/health'&&req.method==='GET'){
  const ready=!!reader&&!stopping&&Date.now()<profile.cutoff;
  reply(res,ready?200:503,JSON.stringify({ok:ready,status:ready?'ready':'not_ready',mode:'archive-qa'}),'application/json');return;
 }
 if(Date.now()>=profile.cutoff||stopping||req.method!=='GET'){reply(res,404,'Not Found');return;}
 if(target==='/api/supabase-config'){
  reply(res,200,JSON.stringify({url:auth.origin,publishableKey:auth.key,pilotTabIsolation:true,previousArchive:'qa-provisional'}),'application/json');return;
 }
 if(target==='/'){reply(res,200,page,'text/html; charset=utf-8');return;}
 reply(res,404,'Not Found');
});
server.on('upgrade',(_req,socket)=>socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'));
async function stop(){
 if(stopping)return;stopping=true;
 server.close();server.closeAllConnections?.();
 await Promise.allSettled([authPool.end(),reader?.close()]);
}
process.on('SIGTERM',()=>{void stop();});
let preflight='entitlement-reader';
(async()=>{
 await verifyEntitlementReader();
 preflight='archive-reader';
 reader=await startPilotReader({env,profile,verifyIdentity:requirePlayerIdentity,
  store:{getVipEntitlement}});
 if(stopping||Date.now()>=profile.cutoff)throw Error('Archive QA window ended before listen');
 server.once('error',()=>{process.exitCode=1;void stop();});
 server.listen(port,'0.0.0.0');
})().catch(e=>{console.error('Isolated archive preview preflight refused startup',preflight,e?.code||'STARTUP_CONTRACT');process.exitCode=1;void stop();});
