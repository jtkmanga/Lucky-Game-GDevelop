'use strict';
const { test } = require('node:test'), a = require('node:assert/strict');
const { readFileSync } = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto'), { runInNewContext } = require('node:vm');
const { setImmediate: flush } = require('node:timers/promises');
const runtime = path.resolve(process.env.PINNED_V12_RUNTIME || '');
const html = readFileSync(path.join(runtime, 'backend/railway/public/index.html'), 'utf8');
a.equal(createHash('sha256').update(html).digest('hex'),
  process.env.EXPECTED_PAGE_SHA);
const rules = require(path.join(runtime, 'backend/railway/multi-board-rules.cjs'));
function excerpt(from, to) {
  const start = html.indexOf(from), end = html.indexOf(to, start);
  a.ok(start >= 0 && end > start);
  return html.slice(start, end);
}
const source = excerpt('let resultVisible=false;', 'const movementSleep=') +
  excerpt('let onlineSocket=null,onlineSeat=null', "$('restartGame').addEventListener('click',e=>{");
const roomId = '00000000-0000-4000-8000-000000000041';
const before = rules.create(['Player A', 'Player B', 'Player C', 'Player D'], 'free', () => 0, 2);
before.players[0].pos = 99;
const after = structuredClone(before), outcome = rules.turn(after, 2, () => 0);

function packet(game, revision, type, seat = 0) {
  return { type: 'state', roomId, revision, seat, game,
    deadline: game.over ? null : Date.now() + 20000,
    event: type === 'roll' ? { type, actor: 0, dice: 2, outcome } : { type } };
}

function fixture() {
  const sockets = [], nodes = new Map(), timers = new Map(), views = [], rendered = [];
  let timer = 0, monotonic=0, device=1000000;
  const document={activeElement:null, hidden:false, callbacks:{},
    addEventListener(k,f){this.callbacks[k]=f;}};
  const setHidden=hidden=>{document.hidden=hidden;document.callbacks.visibilitychange?.();};
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { hidden: true, style: {}, handlers: {},
      addEventListener(k, fn) { this.handlers[k] = fn; }, focus() {} });
    return nodes.get(id);
  };
  class WebSocket {
    static OPEN = 1;
    constructor() { this.readyState = 0; this.sent = []; this.handlers = {}; sockets.push(this); }
    addEventListener(k, fn) { this.handlers[k] = fn; }
    open() { this.readyState = 1; this.handlers.open(); }
    close(code = 1000) { if (this.readyState === 3) return; this.readyState = 3; this.handlers.close({ code }); }
    deliver(message) { this.handlers.message({ data: JSON.stringify(message) }); }
    send(data) { this.sent.push(JSON.parse(data)); }
  }
  const context = runInNewContext(source + '\n({ room:()=>onlineRoomId, game:()=>localGame, tick:onlineClock })', {
    $, WebSocket, Date:{now:()=>device}, performance:{now:()=>monotonic}, location: { protocol: 'http:', host: 'lucky.invalid' },
    document,
    window: { luckySessionUid: 'fixture-user', async luckyGetAccessToken() { return 'fixture-token'; } },
    state: { name: 'A', mode: 'free', character: 0 }, CHARACTERS: [['A']],
    movementRunning: false, localGame: null, luckySeenRoomBoard: null,
    stopClock() {}, refreshLocal() {}, luckyBoardLayout: g => g.board,
    luckyRenderBoardArt: board => rendered.push(board.id),
    renderBoard() {}, resetClock() {}, toast() {}, navigate: view => views.push(view),
    setTimeout(fn, ms) { timers.set(++timer, { fn, ms }); return timer; },
    clearTimeout(id) { timers.delete(id); },
  });
  const click = async (id = 'matchButton') => { $(id).handlers.click({ stopImmediatePropagation() {} }); await flush(); };
  async function toResume(seat = 0) {
    await click();
    const old = sockets[0]; old.open(); old.deliver(packet(before, 41, 'start', seat));
    a.equal(views.at(-1), 'board');
    // The stale board does not make Match replace a still-open socket.
    await click();
    a.equal(sockets.length, 1);
    a.equal(old.sent.length, 1);
    old.close(1013);
    a.equal(views.at(-1), 'lobby');
    await click();
    const replacement = sockets[1]; replacement.open(); await flush();
    a.equal(replacement.sent[0].resumeRoomId, roomId);
    a.deepEqual([...timers.values()].map(t => t.ms), [36000]);
    old.deliver({ ...packet(after, 42, 'resume', seat), roomId: 'stale-room' });
    a.equal(context.game(), null);
    return replacement;
  }
  return { $, click, toResume, sockets, timers, context, views, rendered, setHidden, setTime:(d,m)=>{device=d;monotonic=m;}};
}

for (const tag of ['roll', 'terminal']) {
  test('a recovered winning state tagged ' + tag + ' does not clear the resume gate as success', async () => {
    const f = fixture(), replacement = await f.toResume();
    replacement.deliver(packet(after, 42, tag));
    a.equal(replacement.readyState, 3);
    a.equal(f.context.game(), null);
    a.equal(f.$('gameResultOverlay').hidden, true);
    a.equal(f.timers.size, 0);
    a.equal(f.views.at(-1), 'lobby');
  });
}

for (const seat of [0, 3]) {
  test('same-room terminal resume renders the committed game and allows one fresh join, seat ' + seat, async () => {
    const f = fixture(), replacement = await f.toResume(seat);
    replacement.deliver(packet(after, 42, 'resume', seat));
    a.equal(f.context.room(), roomId);
    a.deepEqual([f.context.game().over, f.context.game().players[0].pos, f.context.game().players[0].score], [true, 100, 10]);
    a.deepEqual(f.rendered, [2, 2]);
    a.equal(f.views.at(-1), 'board');
    a.equal(f.timers.size, 0);
    a.equal(f.$('rollDice').disabled, true);
    a.equal(f.$('gameResultOverlay').hidden, seat !== 0);
    if (seat === 0) {
      a.match(f.$('resultMessage').textContent, /Player A.*\+10/);
      await f.click('resultClose');
      a.equal(f.$('gameResultOverlay').hidden, true);
    }
    await f.click();
    a.equal(f.sockets.length, 3);
    f.sockets[2].open();
    a.equal(f.sockets[2].sent.length, 1);
    a.equal(f.sockets[2].sent[0].type, 'join');
    a.equal(Object.hasOwn(f.sockets[2].sent[0], 'resumeRoomId'), false);
    a.equal(f.sockets.flatMap(s => s.sent).filter(m => m.type === 'roll').length, 0);
  });
}

const candidate=process.env.V12_CANDIDATE==='1';
const syncPacket=(kind='start',revision=41,seat=0,ms=20000)=>
 ({...packet(before,revision,kind,seat),deadline:1020000,turnRemainingMs:ms,rollReadyMs:20000});
async function connect(f){
 await f.click();const ws=f.sockets[0];ws.open();return ws;
}
function snapshot(f){
 return [f.$('turnSeconds').textContent, f.$('turnProgressFill').style.width, f.$('rollDice').disabled];
}
for(const offset of [-7000,7000]){
 test('device wall offset '+offset+' vs authority',async()=>{
   const f=fixture(),ws=await connect(f);
   f.setTime(1000000+offset,0);ws.deliver(syncPacket());
   const starting=snapshot(f);
   f.setTime(1015000+offset,15000);f.context.tick();
   const untilFive=snapshot(f);
   f.setTime(1020000+offset,20000);f.context.tick();
   const expired=snapshot(f);
   if(candidate){
    a.deepEqual([starting,untilFive,expired],[[20,'100%',false],[5,'25%',false],[0,'0%',true]]);
    await f.click('rollDice');
    a.equal(ws.sent.filter(x=>x.type==='roll').length,0);
   }else if(offset<0)a.deepEqual([starting,expired],[[27,'135%',false],[7,'35%',false]]);
   else a.deepEqual([starting,untilFive],[[13,'65%',false],[0,'0%',true]]);
 });
}
if(candidate){
 test('resume gets fresh authority sample; nonactor and malformed sample cannot roll',async()=>{
   const f=fixture(),ws=await f.toResume(1);
   f.setTime(1050000,100);ws.deliver(syncPacket('resume',43,1,7500));
   a.deepEqual(snapshot(f),[8,'37.5%',true]);await f.click('rollDice');
   a.equal(ws.sent.filter(x=>x.type==='roll').length,0);
   ws.deliver(syncPacket('timeout',44,0,20001));
   a.deepEqual(snapshot(f),[0,'0%',true]);
 });
 test('foreground after paused monotonic clock ignores wrong/stale response then uses current sample',async()=>{
   const f=fixture(),ws=await connect(f);
   f.setTime(1000000,100);ws.deliver(syncPacket());
   f.setHidden(true);
   f.setTime(1090000,100);f.setHidden(false);
   a.deepEqual(snapshot(f),[0,'0%',true]);await f.click('rollDice');
   const probe=ws.sent.at(-1);a.equal(probe.type,'turn_clock');
   a.deepEqual(Object.keys(probe),['type','nonce']);
   ws.deliver({type:'turn_clock',nonce:probe.nonce,roomId,revision:40,turnRemainingMs:10000});
   a.deepEqual(snapshot(f),[0,'0%',true]);
   f.setTime(910000,140);
   ws.deliver({type:'turn_clock',nonce:probe.nonce,roomId,revision:41,turnRemainingMs:6020,rollReadyMs:10000});
   a.deepEqual(snapshot(f),[6,'30%',false]);await f.click('rollDice');
   a.equal(ws.sent.filter(x=>x.type==='roll').length,1);
   f.setTime(900000,6140);f.context.tick();
   a.deepEqual(snapshot(f),[0,'0%',true]);
 });
 test('new state supersedes pending foreground refresh; late clock cannot replace it',async()=>{
   const f=fixture(),ws=await connect(f);
   f.setTime(1000000,0);ws.deliver(syncPacket());
   f.setHidden(true);f.setHidden(false);
   const probe=ws.sent.at(-1);
   ws.deliver(syncPacket('timeout',42,0,12000));
   ws.deliver({type:'turn_clock',nonce:probe.nonce,roomId,revision:41,turnRemainingMs:1000});
   a.deepEqual(snapshot(f),[12,'60%',false]);
 });
}

test('same-seat resume without owner proof disables Roll; matching live proof enables then expires', async()=>{
 const f=fixture(),ws=await f.toResume();
 f.setTime(1000000,0);
 ws.deliver({...syncPacket('resume',42,0,15000),rollReadyMs:0});
 a.deepEqual(snapshot(f),[15,'75%',true]);
 await f.click('rollDice');a.equal(ws.sent.filter(x=>x.type==='roll').length,0);
 ws.deliver({type:'roll_ready',roomId,revision:41,rollReadyMs:1400});
 ws.deliver({type:'roll_ready',roomId:'wrong-room',revision:42,rollReadyMs:1400});
 a.equal(f.$('rollDice').disabled,true);
 ws.deliver({type:'roll_ready',roomId,revision:42,rollReadyMs:1400});
 a.equal(f.$('rollDice').disabled,false);
 f.setTime(1080000,1401);f.context.tick();
 a.equal(f.$('rollDice').disabled,true);
 ws.deliver({type:'roll_ready',roomId,revision:42,rollReadyMs:1400});
 ws.deliver({type:'roll_ready',roomId,revision:42,rollReadyMs:0});
 a.equal(f.$('rollDice').disabled,true);
 a.equal(f.views.at(-1),'board');
});
