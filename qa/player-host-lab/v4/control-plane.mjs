// Bounded local fixture only. No auth, game authority, TLS edge or external traffic.
import http from 'node:http';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
const { WebSocket, WebSocketServer } = createRequire(import.meta.url)(process.env.LUCKY_WS_PATH ?? 'ws');
const groups = 30, cap = 10000, batch = 48, reconnect = 1000, intervalMs = 1000;
const pct = (a, p) => +a.sort((x,y) => x-y)[Math.ceil(a.length*p)-1].toFixed(2);
if (process.argv.includes('--server')) {
  const server = http.createServer();
  const wss = new WebSocketServer({server, maxPayload:32, perMessageDeflate:false});
  const slots = Array.from({length:groups}, () => new Set());
  let i = 0, pings = 0, pongs = 0, opened = 0, bucketing = true, timer, cpu, start;
  const lag = monitorEventLoopDelay({resolution:10}); lag.enable();
  const payload = Buffer.alloc(8);
  wss.on('connection', ws => {
    const slot = slots[i++ % groups]; slot.add(ws); opened++;
    ws.on('error', () => {});
    ws.on('pong', b => {if (b.equals(payload)) pongs++;});
    ws.on('close', () => slot.delete(ws));
  });
  process.on('message', async m => {
    if (m === 'counts') return process.send({alive:wss.clients.size});
    if (m === 'start') {
      global.gc?.();
      lag.reset(); pings = pongs = opened = 0;
      cpu = process.cpuUsage(); start = performance.now();
      let tick = 0;
      timer = setInterval(() => {
        if (bucketing || tick % groups === 0) {
          for (const ws of (bucketing ? slots[tick % groups] : wss.clients)) {
            if (ws.readyState === WebSocket.OPEN) { ws.ping(payload); pings++; }
          }
        }
        tick++;
      }, intervalMs);
    }
    if (m === 'sync') bucketing = false;
    if (m === 'finish') {
      clearInterval(timer);
      await sleep(750); // allow final pongs, included in CPU/wall interval
      const use = process.cpuUsage(cpu), ms = performance.now()-start;
      process.send({alive:wss.clients.size,opened,pings,pongs,ms:Math.round(ms),
        peakRssBytes:process.resourceUsage().maxRSS*1024,rssBytes:process.memoryUsage().rss,
        cpuMs: (use.user+use.system)/1000, averageCpuCores: +((use.user+use.system)/1000/ms).toFixed(4),
        eventLoopP99Ms: +(lag.percentile(99)/1e6).toFixed(2), eventLoopMaxMs:+(lag.max/1e6).toFixed(2)});
    }
  });
  server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));
} else {
  const c = fork(new URL(import.meta.url), ['--server'], {execArgv:['--expose-gc']});
  const sockets = new Set(), times = [];
  const ask = async msg => { const r = once(c,'message'); c.send(msg); return (await r)[0]; };
  try {
    const [{port}] = await once(c,'message');
    const add = async n => {
      for (let i=0;i<n;i+=batch) await Promise.all(Array.from({length:Math.min(batch,n-i)},async () => {
        const t=performance.now();
        const ws = new WebSocket('ws://127.0.0.1:'+port,{handshakeTimeout:5000, perMessageDeflate:false});
        ws.on('error',()=>{});
        sockets.add(ws); ws.once('close',()=>sockets.delete(ws));
        await once(ws,'open'); times.push(performance.now()-t);
      }));
    };
    const sync = process.argv.includes('--sync');
    await add(cap); assert.equal((await ask('counts')).alive,cap);
    if (sync) c.send('sync');
    c.send('start'); await sleep(6000);
    for(const ws of [...sockets].slice(0,reconnect)) ws.terminate();
    times.length=0;
    const window=performance.now();
    await add(reconnect);
    const reconnectWallMs=+(performance.now()-window).toFixed(2);
    await sleep(30000);
    const result=await ask('finish');
    assert.equal(result.alive,cap);
    assert.equal(result.opened,reconnect);
    assert.ok(result.pings>=cap);
    // Old sockets can close while pings are in flight. Report, don't hide, any gap.
    assert.ok(result.pongs>=result.pings-reconnect);
    console.log(JSON.stringify({mode:sync?'synchronized':'spread',node:process.version,
      reconnectWallMs, upgradeP95Ms:pct(times,.95), upgradeP99Ms:pct(times,.99), ...result}));
  } finally {
    for(const ws of sockets) ws.terminate();
    c.kill('SIGTERM');
  }
}
