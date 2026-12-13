const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { query } = require('../lib/handoff');
const { memory } = require('../lib/memory');
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-mem-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = path.join(dir, 'store');
  const base = ['--store', store, '--task', 'SECRET_TASK'];
  const run = (action, ...args) => memory([action, ...base, ...args], query);
  function make(p, n = 0, pass = false) {
    const file = path.join(dir, p + n);
    let bytes = fs.readFileSync(path.join(__dirname, 'fixtures', 'handoff', `${p}.jsonl`), 'utf8');
    if (pass) {
      const rows = bytes
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      rows.at(-1).data.meta = { exitCode: 0 };
      bytes = rows.map((r) => JSON.stringify(r)).join('\n');
    }
    fs.writeFileSync(file, bytes + '\n'.repeat(n));
    fs.writeFileSync(`${file}.receipt`, JSON.stringify(query(fs.readFileSync(file), { platform: p }, true)));
    return ['--input', file, '--platform', p, '--verify', `${file}.receipt`];
  }
  return { store, base, run, make };
}
test('memory persists across processes without paths, private text or task labels', (t) => {
  const { store, base, make } = setup(t);
  const cli = (action, ...args) => {
    const r = spawnSync(
      process.execPath,
      [path.join(__dirname, '../bin/agentxray.js'), 'memory', action, ...base, ...args, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(r.status, 0, r.stdout);
    assert.ok(Buffer.byteLength(r.stdout) <= 4096);
    return JSON.parse(r.stdout);
  };
  const args = make('orca');
  const a = cli('record', ...args);
  assert.equal(a.created, true);
  assert.equal(cli('record', ...args).created, false);
  const list = cli('list', '--filter', 'failures');
  assert.equal(list.total, 1);
  assert.equal(list.items[0].pending, 1);
  assert.equal(cli('verify', '--id', a.id, '--input', args[1]).reproduced, true);
  const text = fs.readFileSync(path.join(store, `${a.task}.json`), 'utf8');
  assert.doesNotMatch(text, /SECRET_TASK|PRIVATE_OUTPUT|note.txt|npm test|ax-mem/);
});
test('only explicit links qualify for review and incomplete outcomes do not resolve failures', async (t) => {
  const { run, make, store } = setup(t);
  const a = await run('record', ...make('orca'));
  await run('record', ...make('dsh', 1, true));
  await run('record', ...make('dsh', 2), '--parent', a.id);
  assert.equal((await run('list', '--filter', 'candidates')).total, 0);
  const b = await run('record', ...make('dsh', 3, true), '--parent', a.id);
  assert.deepEqual(
    (await run('list', '--filter', 'candidates')).items.map((r) => r.id),
    [b.id]
  );
  assert.deepEqual(
    (await run('trace', '--id', b.id)).items.map((r) => r.id),
    [b.id, a.id]
  );
  assert.equal((await run('list', '--filter', 'failures')).total, 1);
  assert.equal((await memory(['list', '--store', store, '--task', 'other'], query)).total, 0);
  await assert.rejects(
    memory(['record', '--store', store, '--task', 'other', ...make('orca'), '--parent', a.id], query),
    { code: 'INVALID_PARENT' }
  );
});
test('hash mismatch, altered receipt and modified history are rejected', async (t) => {
  const { run, make, store } = setup(t);
  const args = make('orca');
  const a = await run('record', ...args);
  fs.writeFileSync(args.at(-1), '{}');
  await assert.rejects(run('record', ...args), { code: 'INVALID_RECEIPT' });
  fs.appendFileSync(args[1], '\n');
  await assert.rejects(run('verify', '--id', a.id, '--input', args[1]), { code: 'SNAPSHOT_MISMATCH' });
  const db = path.join(store, `${a.task}.json`);
  const rows = JSON.parse(fs.readFileSync(db));
  rows[0].pending = 0;
  fs.writeFileSync(db, JSON.stringify(rows));
  await assert.rejects(run('list'), { code: 'INVALID_MEMORY' });
});
test('task lock prevents lost writes and release allows retry', async (t) => {
  const { run, make, store } = setup(t);
  const a = await run('record', ...make('orca'));
  const lock = path.join(store, `${a.task}.json.lock`);
  fs.mkdirSync(lock);
  const args = make('dsh');
  await assert.rejects(run('record', ...args), { code: 'STORE_BUSY' });
  assert.equal((await run('list')).total, 1);
  fs.rmdirSync(lock);
  await run('record', ...args);
  assert.equal((await run('list')).total, 2);
});
test('pagination follows stable ids, trace follows parents across branches', async (t) => {
  const { run, make } = setup(t);
  const ids = [];
  for (let i = 0; i < 7; i++) {
    const r = await run('record', ...make('orca', i), ...(i ? ['--parent', ids.at(-1)] : []));
    ids.push(r.id);
  }
  const first = await run('list');
  assert.equal(first.items.length, 5);
  assert.ok(JSON.stringify(first).length < 4096);
  await run('record', ...make('dsh'));
  const rest = await run('list', '--after', first.nextAfter);
  assert.deepEqual(
    rest.items.map((i) => i.id),
    [ids[1], ids[0]]
  );
  const trace = await run('trace', '--id', ids[6]);
  assert.equal(trace.nextId, ids[1]);
  assert.equal((await run('trace', '--id', trace.nextId)).nextId, null);
  await assert.rejects(run('list', '--after', 'bad'), { code: 'INVALID_REFERENCE' });
  await assert.rejects(run('record', ...make('orca', 6)), { code: 'MEMORY_CONFLICT' });
});

test('concurrent writers can retry busy outcomes without losing records', async (t) => {
  const { run, make } = setup(t);
  const entries = Array.from({ length: 8 }, (_, i) => make('orca', i));
  const results = await Promise.allSettled(entries.map((args) => run('record', ...args)));
  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') {
      assert.equal(result.reason.code, 'STORE_BUSY');
      await run('record', ...entries[i]);
    }
  }
  assert.equal((await run('list')).total, 8);
});
