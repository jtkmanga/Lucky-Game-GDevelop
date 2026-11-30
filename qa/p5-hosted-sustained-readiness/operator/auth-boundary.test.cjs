'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { runInNewContext } = require('node:vm');
const { setTimeout: delay } = require('node:timers/promises');

const pin = 'fad7a3657e37175f63551bc0c20ac6b3f01ef825810dfa29b4224f7f8dac6b24';
const token = 'fixture_' + 'a'.repeat(40);
const uid = '00000000-0000-4000-8000-000000000001';

function adapter(mock, timeout = AbortSignal.timeout) {
  const source = readFileSync(process.env.PINNED_ADAPTER || '', 'utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'), pin);
  const origin = 'https://' + source.match(/match\[1\]!=='([a-z0-9]+)'/)[1] + '.supabase.co';
  const module = { exports: {} };
  const metrics = { calls: 0, peak: 0, active: 0 };
  runInNewContext(source, {
    module, URL, AbortSignal: { timeout: ms => { assert.equal(ms, 5000); return timeout(ms); } },
    process: { env: { SUPABASE_URL: origin, SUPABASE_PUBLISHABLE_KEY: 'fixture-not-a-key' } },
    fetch: async (url, options) => {
      assert.equal(url, origin + '/auth/v1/user');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.authorization, 'Bearer ' + token);
      assert.equal(options.headers.apikey, 'fixture-not-a-key');
      metrics.calls++;
      metrics.peak = Math.max(metrics.peak, ++metrics.active);
      try { return await mock(options.signal); }
      finally { metrics.active--; }
    },
  });
  return { verify: () => module.exports.requirePlayerIdentity({ accessToken: token }), metrics };
}

function okay() {
  return { ok: true, json: async () => ({ id: uid, aud: 'authenticated' }) };
}

test('cold auth burst, four-seat rematch and paced reconnect issue separate GETs', async () => {
  const a = adapter(async () => { await delay(5); return okay(); });
  const cold = await Promise.all(Array.from({ length: 100 }, () => a.verify()));
  assert(cold.every(x => x.uid === uid));
  assert.equal(a.metrics.peak, 100);
  a.metrics.peak = 0;
  const again = await Promise.all(Array.from({ length: 4 }, () => a.verify()));
  assert(again.every(x => x.uid === uid));
  assert.equal(a.metrics.peak, 4);
  a.metrics.peak = 0;
  for (let i = 0; i < 25; i++) assert.equal((await a.verify()).uid, uid);
  assert.deepEqual(a.metrics, { calls: 129, peak: 1, active: 0 });
});

test('401, 429, 503 and invalid authenticated identity fail closed; next valid check recovers', async () => {
  const results = [401, 429, 503].map(status => ({ ok: false, status }));
  results.push({ ok: true, json: async () => ({ id: uid, aud: 'anon' }) }, okay());
  const a = adapter(async () => results.shift());
  for (let i = 0; i < 4; i++) await assert.rejects(a.verify(), { message: 'UNAUTHENTICATED' });
  assert.equal((await a.verify()).uid, uid);
  assert.equal(a.metrics.calls, 5);
});

test('adapter requests a five-second timeout and rejects when its signal aborts', async () => {
  // Inject a deterministic abort after the deadline argument is checked.
  const ctl = new AbortController();
  const a = adapter(signal => delay(60_000, null, { signal }).then(okay), () => ctl.signal);
  const pending = a.verify();
  ctl.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(a.metrics, { calls: 1, peak: 1, active: 0 });
});
