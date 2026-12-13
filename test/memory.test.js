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

async function pair(t) {
  const env = setup(t);
  const { run, make, store } = env;
  const p = make('orca');
  const c = make('dsh', 1, true);
  const first = await run('record', ...p);
  const second = await run('record', ...c, '--parent', first.id);
  const learn = ['learn', '--id', second.id, '--prior-input', p[1], '--input', c[1]];
  function json(data) {
    const file = path.join(path.dirname(store), 'annotation.json');
    fs.writeFileSync(file, JSON.stringify(data));
    return file;
  }
  const search = (request, ...opts) => run('search', '--request', json(request), ...opts);
  return { ...env, first, second, learn, search, json };
}

test('graph preserves mixed results separately from the untrusted hypothesis', async (t) => {
  const { run, learn, json, second } = await pair(t);
  const args = [
    ...learn,
    '--card',
    json({ author: 'agent', hypothesis: 'An unsupported theory', tags: ['check-scope'] }),
  ];
  assert.equal((await run(...args)).created, true);
  assert.equal((await run(...args)).created, false);
  const g = await run('graph', '--id', second.id);
  assert.equal(g.nodes.find((n) => n.key === 'prior').pending, 1);
  assert.equal(g.nodes.find((n) => n.key === 'prior.failureExample').call, 3);
  assert.equal(g.nodes.find((n) => n.key === 'candidate').untrustedAnnotation.hypothesis, 'An unsupported theory');
  assert.equal(g.edges.filter((e) => e.relation === 'started_after').length, 2);
  assert.ok(g.edges.some((e) => e.relation === 'declared_parent'));
  assert.doesNotMatch(JSON.stringify(g), /PRIVATE_OUTPUT|npm test|SECRET_TASK/);
  assert.ok(Buffer.byteLength(JSON.stringify(g)) < 4096);
  await assert.rejects(run(...learn), { code: 'LESSON_CONFLICT' });
});
test('automatic lesson facts require both unchanged snapshots and an eligible pair', async (t) => {
  const { run, first, learn, search, make } = await pair(t);
  await assert.rejects(run('learn', '--id', first.id), { code: 'INELIGIBLE_PAIR' });
  await assert.rejects(run(...learn.slice(0, -1), make('dsh', 3, true)[1]), { code: 'SNAPSHOT_MISMATCH' });
  assert.equal((await search({ tags: ['mixed-outcomes'] })).total, 0);
  const facts = await run(...learn);
  assert.deepEqual(facts.observed, ['pending-failure', 'mixed-outcomes']);
  assert.equal((await search({ tags: ['mixed-outcomes'] })).total, 1);
  assert.equal((await search({ tags: ['failed-check'] })).total, 0);
});
test('cross task retrieval is opt-in, restricts vector space and omits note text', async (t) => {
  const { run, store, learn, json, second } = await pair(t);
  const embed = (space, values) => ({ space, values });
  await run(
    ...learn,
    '--card',
    json({
      author: 'example',
      hypothesis: 'PRIVATE_NOTE',
      tags: ['time-limit'],
      embedding: embed('encoder-v1', [1, 0]),
    })
  );
  const cross = (request, ...keys) =>
    memory(['search', '--store', store, '--task', 'OTHER', '--request', json(request), ...keys], query);
  const opts = ['--include', 'empty', '--include', 'SECRET_TASK'];
  const req = { embedding: embed('encoder-v1', [0.8, 0.6]) };
  assert.equal((await cross(req)).total, 0);
  const found = await cross(req, ...opts);
  assert.equal(found.items[0].scope, 2);
  assert.equal(found.items[0].id, second.id);
  assert.equal(found.items[0].cosine, 0.8);
  assert.doesNotMatch(JSON.stringify(found), /PRIVATE_NOTE|SECRET_TASK/);
  for (const vector of [embed('different', [1, 0]), embed('encoder-v1', [1, 0, 0]), embed('encoder-v1', [-1, 0])]) {
    assert.equal((await cross({ embedding: vector }, ...opts)).total, 0);
  }
  await assert.rejects(cross({ ...req, include: ['SECRET_TASK'] }), { code: 'INVALID_LESSON' });
  await assert.rejects(cross(req, '--include', 'OTHER'), { code: 'DUPLICATE_TASK' });
});
test('annotation validation rejects control fields, invalid vectors and tampering', async (t) => {
  const { run, store, second, learn, json, search } = await pair(t);
  for (const card of [
    { state: 'success' },
    { tags: ['failed-check'] },
    { author: 'a', hypothesis: 'bad\nvalue' },
    { embedding: { space: 'x', values: [0, 0] } },
    { tags: ['a', 'a'] },
  ]) {
    await assert.rejects(run(...learn, '--card', json(card)), { code: 'INVALID_LESSON' });
  }
  await run(...learn);
  const dest = path.join(store, `${second.id}.lesson.json`);
  const lesson = JSON.parse(fs.readFileSync(dest));
  lesson.card.tags = ['injected'];
  fs.writeFileSync(dest, JSON.stringify(lesson));
  await assert.rejects(search({ tags: ['injected'] }), { code: 'INVALID_LESSON' });
});
test('hybrid retrieval ranks matching concepts and vectors, returns at most three', async (t) => {
  const { run, first, make, json, search } = await pair(t);
  const tags = ['package-resolution'];
  const vector = (values) => ({ space: 'demo-v1', values });
  const ids = [];
  for (const [index, x] of [
    [2, 0.8],
    [3, 1],
    [4, 0.9],
    [5, 0.7],
  ]) {
    const source = make('dsh', index, true);
    const r = await run('record', ...source, '--parent', first.id);
    ids.push(r.id);
    const card = json({ tags, embedding: vector([x, Math.sqrt(1 - x * x)]) });
    await run('learn', '--id', r.id, '--input', source[1], '--prior-input', make('orca')[1], '--card', card);
  }
  const report = await search({ tags, embedding: vector([1, 0]) });
  assert.equal(report.total, 4);
  assert.deepEqual(
    report.items.map((r) => r.id),
    [ids[1], ids[2], ids[0]]
  );
  assert.equal(report.items[0].score, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(report)) <= 4096);
});
