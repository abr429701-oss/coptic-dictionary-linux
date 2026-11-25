// Unit tests for electron/backgroundMode.js (plain node, no Electron runtime).
// Run: node tests/backgroundMode.test.js
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const realFs = require('node:fs');
const bm = require(path.join(__dirname, '..', 'electron', 'backgroundMode.js'));

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log('ok -', name); })
    .catch((e) => { console.error('FAIL -', name, e); process.exitCode = 1; });
}

const tmpDir = realFs.mkdtempSync(path.join(os.tmpdir(), 'bm-test-'));

(async () => {
  // settings store: defaults + persistence
  await test('settings defaults (background off, startAtLogin off)', () => {
    const s = bm.createSettingsStore(realFs, path.join(tmpDir, 's1.json'));
    assert.deepStrictEqual(s.read(), { backgroundMode: false, startAtLogin: false });
  });
  await test('settings write persists and merges', () => {
    const file = path.join(tmpDir, 's2.json');
    const s = bm.createSettingsStore(realFs, file);
    s.write({ backgroundMode: true });
    const s2 = bm.createSettingsStore(realFs, file);
    assert.strictEqual(s2.read().backgroundMode, true);
    assert.strictEqual(s2.read().startAtLogin, false);
    s2.write({ startAtLogin: true });
    assert.deepStrictEqual(s2.read(), { backgroundMode: true, startAtLogin: true });
  });

  // cursor store: dedup
  await test('cursor store has/mark persists across instances', () => {
    const file = path.join(tmpDir, 'c1.json');
    const c = bm.createCursorStore(realFs, file);
    assert.strictEqual(c.has('abc'), false);
    c.mark('abc');
    const c2 = bm.createCursorStore(realFs, file);
    assert.strictEqual(c2.has('abc'), true);
  });

  // parseGviz: strips wrapper, returns rows
  await test('parseGviz unwraps google wrapper', () => {
    const payload = 'google.visualization.Query.setResponse({"table":{"rows":[{"c":[{"v":"a"}]}]}});';
    const rows = bm.parseGviz(payload);
    assert.strictEqual(rows.length, 1);
  });

  // legacyRowsToMessages: hardware-id targeting + id from row content
  await test('legacyRowsToMessages: broadcast for all, individual only for matching hw id', () => {
    // Cols: A ts, B hardware_id, C/D unused, E individual msg, F broadcast msg; row 0 = header.
    const rows = [
      { c: [{ v: 'ts' }, { v: 'hw' }, null, null, { v: 'ind' }, { v: 'bcast' }] }, // header (skipped)
      { c: [{ v: '2026-11-25' }, { v: 'hw-999' }, null, null, { v: 'other device msg' }, null] },
      { c: [{ v: '2026-11-25' }, { v: 'hw-123' }, null, null, { v: 'my device msg' }, null] },
      { c: [{ v: '2026-11-25' }, { v: '' }, null, null, null, { v: 'everyone msg' }] },
    ];
    const msgs = bm.legacyRowsToMessages(rows, 'hw-123');
    assert.strictEqual(msgs.length, 2);
    assert.strictEqual(msgs[0].body, 'everyone msg', 'newest-first');
    assert.strictEqual(msgs[1].body, 'my device msg');
    assert.ok(msgs[0].id && msgs[1].id && msgs[0].id !== msgs[1].id, 'stable distinct ids');
  });
  await test('legacyRowsToMessages skips malformed/empty rows', () => {
    const msgs = bm.legacyRowsToMessages([{ c: null }, { c: [] }, null], 'hw-123');
    assert.strictEqual(msgs.length, 0);
  });

  // feedRowsToMessages: shape
  await test('feedRowsToMessages maps feed rows (header skipped, newest-first)', () => {
    const rows = [
      { c: [{ v: 'feed_id' }, { v: 'title' }, { v: 'message' }] }, // header (skipped)
      { c: [{ v: '7' }, { v: 'Feed Title' }, { v: 'Feed Body' }] },
    ];
    const msgs = bm.feedRowsToMessages(rows);
    assert.strictEqual(msgs.length, 1);
    assert.strictEqual(msgs[0].id, 'feed_7');
    assert.strictEqual(msgs[0].body, 'Feed Body');
  });

  // ---- v2 poller contract: prime, tri-state presenter, empty-body, newest-unseen-only ----
  await test('poller first tick primes (marks all, presents nothing)', async () => {
    const cursor = bm.createCursorStore(realFs, path.join(tmpDir, 'p1.json'));
    const presented = [];
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'm1', body: 'newest' }, { id: 'm2', body: 'older' }],
      cursorStore: cursor,
      onNotification: (m) => { presented.push(m.id); return true; },
    });
    await poller.tick();
    assert.deepStrictEqual(presented, [], 'priming presents nothing');
    assert.ok(cursor.has('m1') && cursor.has('m2'), 'priming marks all current rows');
    await poller.tick();
    assert.deepStrictEqual(presented, [], 'nothing new after priming');
  });
  await test('poller prime=false presents immediately', async () => {
    const cursor = bm.createCursorStore(realFs, path.join(tmpDir, 'p2.json'));
    const presented = [];
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'm1', body: 'newest' }, { id: 'm2', body: 'older' }],
      cursorStore: cursor,
      onNotification: (m) => { presented.push(m.id); return true; },
      prime: false,
    });
    await poller.tick();
    assert.deepStrictEqual(presented, ['m1'], 'one toast per round: newest unseen');
    await poller.tick();
    assert.deepStrictEqual(presented, ['m1', 'm2'], 'next round toasts the next unseen');
    await poller.tick();
    assert.deepStrictEqual(presented, ['m1', 'm2'], 'shown ids never re-toasted');
  });
  await test('poller failed toast (false) stays unmarked and is retried', async () => {
    const cursor = bm.createCursorStore(realFs, path.join(tmpDir, 'p3.json'));
    let attempts = 0;
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'm1', body: 'x' }],
      cursorStore: cursor,
      onNotification: () => { attempts++; return false; },
      prime: false,
    });
    await poller.tick();
    await poller.tick();
    assert.strictEqual(attempts, 2, 'retried next round');
    assert.strictEqual(cursor.has('m1'), false, 'failed id never cursor-marked');
  });
  await test("poller 'deferred' is session-skipped without cursor-marking", async () => {
    const cursor = bm.createCursorStore(realFs, path.join(tmpDir, 'p4.json'));
    let attempts = 0;
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'm1', body: 'x' }],
      cursorStore: cursor,
      onNotification: () => { attempts++; return 'deferred'; },
      prime: false,
    });
    await poller.tick();
    await poller.tick();
    assert.strictEqual(attempts, 1, 'deferred id not re-attempted this session');
    assert.strictEqual(cursor.has('m1'), false, 'deferred id not marked as toasted');
  });
  await test('poller marks empty-body messages without presentation', async () => {
    const cursor = bm.createCursorStore(realFs, path.join(tmpDir, 'p5.json'));
    let attempts = 0;
    const poller = bm.createPoller({
      fetchText: async () => 'x',
      parse: async () => [{ id: 'm1', body: '' }],
      cursorStore: cursor,
      onNotification: () => { attempts++; return true; },
      prime: false,
    });
    await poller.tick();
    assert.strictEqual(attempts, 0, 'nothing to present');
    assert.ok(cursor.has('m1'), 'marked so it is not retried forever');
  });
  await test('poller swallows fetch errors', async () => {
    const cursor = bm.createCursorStore(realFs, path.join(tmpDir, 'c3.json'));
    const poller = bm.createPoller({
      fetchText: async () => { throw new Error('network down'); },
      parse: async () => [],
      cursorStore: cursor,
      onNotification: () => { throw new Error('must not be called'); },
    });
    await poller.tick(); // must not throw
  });
  await test('poller never double-runs while a tick is in flight', async () => {
    const cursor = bm.createCursorStore(realFs, path.join(tmpDir, 'c4.json'));
    let resolveFetch; const gate = new Promise((r) => { resolveFetch = r; });
    let fetches = 0;
    const poller = bm.createPoller({
      fetchText: () => { fetches++; return gate; },
      parse: async () => [],
      cursorStore: cursor,
      onNotification: () => {},
    });
    const t1 = poller.tick();
    const t2 = poller.tick(); // should bail: inFlight
    resolveFetch('x');
    await Promise.all([t1, t2]);
    assert.strictEqual(fetches, 1);
  });

  // ---- v2 toast backoff (session-scoped permanent-failure guard) ----
  await test('toast backoff: counts consecutive failures, resets on true/deferred', () => {
    const b = bm.createToastBackoff({ threshold: 3 });
    assert.strictEqual(b.shouldSkip(), false);
    b.record(false); b.record(false);
    assert.strictEqual(b.failures, 2);
    assert.strictEqual(b.shouldSkip(), false);
    b.record('deferred');
    assert.strictEqual(b.failures, 0, 'deferred resets');
    b.record(false); b.record(false); b.record(false);
    assert.strictEqual(b.shouldSkip(), true, 'skips at threshold');
    b.record(true);
    assert.strictEqual(b.failures, 0, 'confirmed show resets');
    assert.strictEqual(b.shouldSkip(), false);
  });

  console.log(passed + ' tests passed');
  realFs.rmSync(tmpDir, { recursive: true, force: true });
})();
