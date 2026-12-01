'use strict';
const { test } = require('node:test'), a = require('node:assert/strict');
const { readFileSync } = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto'), { runInNewContext } = require('node:vm');
const { setImmediate: flush } = require('node:timers/promises');
const runtime = path.resolve(process.env.PINNED_V12_RUNTIME || '');
const html = readFileSync(path.join(runtime, 'backend/railway/public/index.html'), 'utf8');
a.equal(createHash('sha256').update(html).digest('hex'),
  '9efaff4bb75161fdce6401656531f3599ec7faa8fcac00ae2712445ded5bf5b9');
const rules = require(path.join(runtime, 'backend/railway/multi-board-rules.cjs'));
function excerpt(from, to) {
  const start = html.indexOf(from), end = html.indexOf(to, start);
  a.ok(start >= 0 && end > start);
  return html.slice(start, end);
}
const source = excerpt('let resultVisible=false;', 'const movementSleep=') +
  excerpt('let onlineSocket=null,onlineSeat=null', "$('rollDice').addEventListener('click',e=>{");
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
  let timer = 0;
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
  const context = runInNewContext(source + '\n({ room:()=>onlineRoomId, game:()=>localGame })', {
    $, WebSocket, Date, location: { protocol: 'http:', host: 'lucky.invalid' },
    document: { activeElement: null },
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
  return { $, click, toResume, sockets, timers, context, views, rendered };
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
