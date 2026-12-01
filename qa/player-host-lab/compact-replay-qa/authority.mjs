import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';
import {starting} from '../protocol.mjs';
import {encodeAction,applyAction,frame} from './codec.mjs';
const require=createRequire(import.meta.url);
const {WebSocketServer}=require(process.env.LUCKY_WS_MODULE || 'ws');
const {Client}=require(process.env.LUCKY_PG_MODULE || 'pg');
const rules=require(process.env.LUCKY_RULES_PATH);
const port=Number(process.env.LUCKY_WIRE_PORT),password=process.env.LUCKY_WIRE_PW;
assert.ok(process.send && port>=55000 && port<56000 && /^[a-f0-9]{48}$/.test(password));
assert.ok(!process.env.RAILWAY_ENVIRONMENT_ID);
const mode=process.env.LUCKY_ARM;
assert.ok(['snapshot','compact'].includes(mode));
const db=new Client({host:'127.0.0.1',port,database:'lucky_wire_lab',user:'lucky_wire_lab',password,connectionTimeoutMillis:2000});
await db.connect();
const bytes=()=>[db.connection.stream.bytesWritten,db.connection.stream.bytesRead];
const now=1800000000000;
const initial=starting(rules,now,8023);
const q=(name,text,values)=>db.query({name,text,values});
const version=+(await db.query("SHOW server_version_num")).rows[0].server_version_num;
assert.ok(version>=170000&&version<180000);
const recoveryBefore=bytes();
const loaded=(await q('load','SELECT rev, cp, state FROM replay.room WHERE arm=$1',[mode])).rows[0];
let state=loaded?.state??initial;
if(!loaded) await q('init','INSERT INTO replay.room (arm,rev,cp,state) VALUES($1,0,0,$2)',[mode,initial]);
else if(loaded.rev!==loaded.cp){
  const rows=(await q('tail','SELECT rev,action FROM replay.action WHERE arm=$1 AND rev>$2 ORDER BY rev',[mode,loaded.cp])).rows;
  assert.equal(rows.length,loaded.rev-loaded.cp);
  for(const row of rows)state=applyAction(rules,state,row.rev,row.action);
  assert.equal(state.rev,loaded.rev);
}
const recoveryBytes=bytes().map((n,i)=>n-recoveryBefore[i]);
const server=new WebSocketServer({host:'127.0.0.1',port:0,perMessageDeflate:false,maxPayload:128});
await new Promise(r=>server.once('listening',r));
const peers=new Map(); let active=false, tx=0, out=0, up=0, down=0, calls=0, reads=0;
const dbPhases={steady:{turns:0,up:0,down:0},checkpoint:{turns:0,up:0,down:0},settle:{turns:0,up:0,down:0}};
const send=(ws,body)=>{out+=Buffer.byteLength(body);ws.send(body);};
server.on('connection',(w,req)=>{
  const seat=Number(req.url.match(/^\/seat\/([0-3])$/)?.[1]??-1);
  if(seat<0||peers.has(seat)){w.close();return;}
  peers.set(seat,w);
  send(w,JSON.stringify({state}));
  w.on('close',()=>{if(peers.get(seat)===w)peers.delete(seat);});
  w.on('message',async raw=>{
    try {
      const req=JSON.parse(raw.toString());
      assert.deepEqual(Object.keys(req).sort(),['roll']);
      assert.ok(!active&&peers.size===4&&seat===state.game.current&&req.roll===state.rev&&!state.game.over);
      active=true;
      const rev=state.rev+1;
      const salt=(Math.imul(rev,2654435761)>>>0); // matched synthetic trace only
      const action=encodeAction({dice:rev===5?0:1+(salt>>>16)%6,salt,deadline:now+rev*10000+(rev>=5?10000:0)+20000});
      const next=applyAction(rules,state,rev,action);
      const checkpoint=mode==='snapshot'||rev%16===0||next.game.over;
      const start=bytes();
      await q('append','CALL replay.append($1,$2,$3,$4,$5)',[mode,rev,action,checkpoint?next:null,next.game.over?next.game.players.map(p=>p.score):null]);
      calls++;
      let payload;
      if(mode==='snapshot'){
        const row=(await q('read_snapshot','SELECT state FROM replay.room WHERE arm=$1',[mode])).rows[0];
        assert.equal(row.state.rev,rev);
        reads++;
        payload=JSON.stringify({state:row.state});
      } else payload=frame(rev,action);
      const [u,d]=bytes().map((n,i)=>n-start[i]); up+=u; down+=d; tx++;
      const phase=dbPhases[next.game.over?"settle":checkpoint?"checkpoint":"steady"];
      phase.turns++; phase.up+=u; phase.down+=d;
      if(process.env.LUCKY_CRASH_REV===String(rev)){
        // Acknowledge test instrumentation to parent, never to game clients.
        process.send({crashReady:rev},()=>process.kill(process.pid,'SIGKILL'));
        return;
      }
      state=next; active=false;
      for(const p of peers.values())if(p.readyState===1)send(p,payload);
    } catch(e){process.send({failure:e.message});}
  });
});
const usage=process.cpuUsage(), begin=performance.now();
process.send({port:server.address().port,recoveryBytes,revision:state.rev});
process.on('message',async msg=>{
  if(msg!=='stats')return;
  const cpu=process.cpuUsage(usage);
  process.send({stats:{version,dbPhases,calls,reads,tx,up,down,out,cpuUs:cpu.user+cpu.system,rssBytes:process.memoryUsage().rss,elapsedMs:performance.now()-begin,revision:state.rev}});
  for(const p of peers.values())p.terminate();
  await new Promise(r=>server.close(r)); await db.end(); process.disconnect();
});
