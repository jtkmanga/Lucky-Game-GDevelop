'use strict';
// Operator-only command; status is safe for logs. Never fall back to the
// gameplay DATABASE_URL. No raw errors, DSNs, tokens or roster are printed.
const {Client}=require('pg');
const gate=require('./staging-free4-preflight.cjs');
(async()=>{
 const cfg=gate.parse(process.env);
 if(!cfg){console.log(JSON.stringify({status:'disabled',writes:false}));return;}
 const client=new Client(gate.connectionOptions(cfg));
 try{
  await client.connect();
  // The role's default_transaction_read_only is also independently verified.
  console.log(JSON.stringify(await gate.check(client,cfg,Date.now())));
 }finally{await client.end().catch(()=>{});}
})().catch(e=>{
 console.error(JSON.stringify({status:'refused',code:/^P5_[A-Z_]+$/.test(e?.code??'')?e.code:'P5_READ_FAILED',writes:false}));
 process.exitCode=1;
});
