'use strict';
const { test } = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const dir = path.resolve(process.env.PINNED_RAILWAY_DIR || '');
const source = fs.readFileSync(path.join(dir, 'secure-server.cjs'), 'utf8');
const candidate = createHash('sha256').update(source).digest('hex');
a.ok([
  'd655c800bc899063d76e9859637ed746a412cd8ebc616ed5c727657e68112366',
  '276500523a170773a30b60c9de2c94871ef19bba32fad8e241dca04ad697cdde',
].includes(candidate));
const Rules = require(path.join(dir, 'multi-board-rules.cjs'));

function section(from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  a.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
function fixture() {
  const receipts = [], rooms = new Map(), sessions = new Map(), observers = new Map();
  const game = Rules.create(['Player A', 'Player B', 'Player C', 'Player D'], 'free', () => 0, 2);
  game.players[0].pos = 99;
  const room = { id: 'fixture-room', mode: 'free', game, revision: 41, leaseEpoch: 2,
    deadline: Date.now() + 20_000, seats: [] };
  const state = (game, revision, status) => ({
    room_id: room.id, game_state: game, revision: String(revision), seat: 3,
    lease_epoch: '2', status, deadline_ms: status === 'finished' ? null : room.deadline,
    event_type: 'roll', actor_index: 0, roll: 2,
    outcome: receipts.at(-1)?.receipt.outcome,
  });
  let feedRow = state(game, 41, 'playing'), releases = 0;
  const store = {
    async commitFencedTurn(receipt) {
      a.equal(receipt.expectedRevision, 41);
      receipts.push(receipt);
      feedRow = state(receipt.game, 42, 'finished');
      return 42;
    },
    readRemoteRoomFeed: { one: async () => feedRow },
  };
  const expose = vm.runInNewContext([
    section('const send=(ws,obj)=>{', 'function capacity('),
    section('function verifiedRoomSnapshot(', 'function prepareStartSocket('),
    section('function retireFinishedSharedFreeRoom(', 'async function refreshRoomStarts('),
    section('async function attachRemoteRoom(', 'async function bindRollSocket('),
    section('function schedule(room)', 'async function handle(ws,msg)'),
    '({ advance, attachRemoteRoom })',
  ].join('\n'), {
    WebSocket: { OPEN: 1 }, hosted: true, joinPhase: null, Rules,
    requireRuleTransition: require(path.join(dir, 'rule-transition-guard.cjs')).requireRuleTransition,
    store, rooms, sessions, observers, sharedQueue: true, pilot: null,
    OWNER_ID: 'fixture-listener', TURN_MS: 20000, shuttingDown: false,
    scopeExpired: () => false, crypto: require('node:crypto'),
    setTimeout, clearTimeout, structuredClone, setImmediate, console,
    leaseBarrier: require(path.join(dir, 'lease-renewal-barrier.cjs')),
    observerSlots: { acquire: () => () => releases++ },
    retireOtherObserver() {}, scheduleObservation() {},
    haltRoom(_room, why) { throw Error(why); },
  });
  function socket(bufferedAmount = 0) {
    return { readyState: 1, bufferedAmount, frames: [], closes: [],
      send(data) { this.frames.push(JSON.parse(data)); },
      close(code) { this.closes.push(code); this.readyState = 2; } };
  }
  function seats(slow, remote = false, realSocket = null) {
    for (let i = 0; i < 4; i++) {
      const ws = i === 3 ? remote ? null : realSocket || socket(slow) : socket();
      const seat = { uid: 'fixture-seat-' + i, ws };
      if (ws) {
        ws.session = seat;
        ws.rollBinding = { roomId: room.id, dispose() {} };
      }
      sessions.set(seat.uid, seat);
      room.seats.push(seat);
    }
    rooms.set(room.id, room);
    return room.seats.map(s => s.ws);
  }
  async function win() {
    await expose.advance(room, 2);
    await expose.advance(room, 2); // replay at the retired in-memory room
    a.equal(receipts.length, 1);
    const committed = receipts[0];
    a.equal(committed.game.over, true);
    a.equal(committed.game.players[0].pos, 100);
    a.equal(committed.receipt.dice, 2);
    a.equal(committed.awards.length, 1);
    a.equal(committed.awards[0].eventId, room.id + ':win');
    a.equal(committed.awards[0].uid, room.seats[0].uid);
    a.equal(committed.awards[0].points, 10);
    a.equal(rooms.size, 0);
    a.equal(sessions.size, 0);
  }
  return { ...expose, room, socket, seats, win, feed: () => feedRow, releases: () => releases };
}
function terminal(ws) { return ws.frames.filter(x => x.revision === 42 && x.game.over && x.qaListener === 'fixture-list'); }

test('owner seats: threshold minus one sends the terminal frame to all four', async () => {
  const f = fixture(), all = f.seats(262143);
  await f.win();
  a.deepEqual(all.map(ws => terminal(ws).length), [1, 1, 1, 1]);
  a.ok(all.every(ws => ws.session === null && ws.rollBinding === null));
});

test('owner seats: at threshold one misses result despite one commit and complete retirement', async () => {
  const f = fixture(), all = f.seats(262144);
  await f.win();
  a.deepEqual(all.map(ws => terminal(ws).length), [1, 1, 1, 0]);
  a.equal(all[3].readyState, 1);
  a.equal(all[3].session, null);
  a.equal(all[3].rollBinding, null);
  all[3].bufferedAmount = 0;
  await new Promise(setImmediate);
  a.equal(terminal(all[3]).length, 0);
});

for (const blockedReads of [2, 4]) {
  test('remote seat: ' + blockedReads + ' blocked reads before drain', async () => {
    const f = fixture(), all = f.seats(0, true), peer = f.socket();
    a.equal(await f.attachRemoteRoom(peer, 'fixture-seat-3', f.room.id), true);
    a.equal(peer.frames[0].revision, 41);
    const observer = peer.observer;
    await f.win();
    a.deepEqual(all.slice(0, 3).map(ws => terminal(ws).length), [1, 1, 1]);
    peer.bufferedAmount = 262144;
    for (let i = 0; i < blockedReads; i++) observer.deliver(f.feed());
    peer.bufferedAmount = 0;
    if (peer.observer) peer.observer.deliver(f.feed());
    a.equal(terminal(peer).length, blockedReads === 2 ? 1 : 0);
    a.deepEqual(peer.closes, blockedReads === 2 ? [] : [1013]);
    a.equal(peer.observer, null);
    a.equal(f.releases(), 1);
    a.equal(await f.attachRemoteRoom(f.socket(), 'fixture-seat-3', f.room.id), false);
    a.equal(f.releases(), 2);
  });
}

test('loopback ws: queued bytes cross the guard and drain without a terminal frame', { timeout: 4000 }, async t => {
  const { once } = require('node:events');
  const { WebSocket, WebSocketServer } = require('ws');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  let sender, receiver;
  t.after(async () => {
    sender?.terminate();
    receiver?.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  const pair = once(server, 'connection');
  receiver = new WebSocket('ws://127.0.0.1:' + server.address().port, { perMessageDeflate: false });
  const opened = once(receiver, 'open');
  [sender] = await pair;
  await opened;
  const received = [];
  receiver.on('message', (message, binary) => received.push({ message, binary }));
  const f = fixture(), all = f.seats(0, false, sender);
  a.equal(sender.bufferedAmount, 0);
  // Test-only stream cork creates a real local ws outbound queue deterministically,
  // without making assumptions about the kernel buffers of a slow mobile peer.
  sender._socket.cork();
  try {
    sender.send(Buffer.alloc(262144));
    a.ok(sender.bufferedAmount >= 262144);
    t.diagnostic('queued bytes before winning turn: ' + sender.bufferedAmount);
    await f.win();
    a.deepEqual(all.slice(0, 3).map(ws => terminal(ws).length), [1, 1, 1]);
    a.equal(sender.session, null);
  } finally {
    sender._socket.uncork();
  }
  const { on } = require('node:events');
  const messages = on(receiver, 'message', { signal: AbortSignal.timeout(2000) });
  // Wait for a marker queued behind the buffered data; the putative terminal
  // frame would be ordered before it, not dependent on an arbitrary sleep.
  sender.send('fixture-drained');
  for await (const [data, binary] of messages) {
    if (!binary && data.toString() === 'fixture-drained') break;
  }
  a.equal(sender.bufferedAmount, 0);
  a.deepEqual(received.map(x => x.binary ? x.message.length : x.message.toString()), [262144, 'fixture-drained']);
  a.equal(sender.readyState, WebSocket.OPEN);
});
