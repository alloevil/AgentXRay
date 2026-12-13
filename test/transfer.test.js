const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { query } = require('../lib/handoff');
const { brief } = require('../lib/transfer');
const fixture = (name) => path.join(__dirname, 'fixtures', 'handoff', `${name}.jsonl`);
const rows = (name) =>
  fs
    .readFileSync(fixture(name), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
// Number each event independently, including inserted turns.
const encode = (rs) => Buffer.from(rs.map((r, seq) => JSON.stringify({ ...r, seq })).join('\n'));
const cli = (...args) =>
  spawnSync(process.execPath, [path.join(__dirname, '../bin/agentxray.js'), ...args], { encoding: 'utf8' });
function paths(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentxray-transfer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return [path.join(root, 'sample.jsonl'), path.join(root, 'receipt.json')];
}
function read(platform, file, ...options) {
  const r = cli('handoff', '--platform', platform, '--input', file, '--json', ...options);
  assert.equal(r.stderr, '');
  assert.ok(Buffer.byteLength(r.stdout) <= 4096);
  assert.doesNotMatch(r.stdout, /PRIVATE_OUTPUT|SECRET|note.txt|npm test|call0/);
  return { status: r.status, data: JSON.parse(r.stdout) };
}
for (const platform of ['dsh', 'orca']) {
  test(`${platform} source and report required for verification`, (t) => {
    const [src, dest] = paths(t);
    fs.copyFileSync(fixture(platform), src);
    const original = read(platform, src);
    assert.equal(original.status, 0);
    const save = (x) => fs.writeFileSync(dest, JSON.stringify(x));
    const verify = (...args) => read(platform, src, '--verify', dest, ...args);
    save(original.data);
    assert.equal(verify().data.kind, 'verified-handoff');
    const brief = verify('--brief');
    assert.equal(brief.data.verified, true);
    assert.equal(brief.data.latestCheck.state, original.data.latestCheck.state);
    assert.ok(JSON.stringify(brief.data).length < JSON.stringify(original.data).length);
    save({ ...original.data, review: ['SECRET'] });
    assert.equal(verify().data.error.code, 'RECEIPT_MISMATCH');
    save({ ...original.data, engine: {} });
    assert.equal(verify().data.error.code, 'ENGINE_MISMATCH');
    save(brief.data);
    assert.equal(verify().data.error.code, 'INVALID_RECEIPT');
    fs.writeFileSync(dest, 'x'.repeat(4097));
    assert.equal(verify().data.error.code, 'INPUT_TOO_LARGE');
    save(original.data);
    fs.appendFileSync(src, '\n');
    assert.equal(verify().data.error.code, 'SNAPSHOT_MISMATCH');
    assert.equal(read(platform, src, '--sha256', original.data.source.sha256).data.error.code, 'SNAPSHOT_MISMATCH');
  });
  test(`${platform} guard distinguishes query success from check success`, () => {
    const r = read(platform, fixture(platform), '--brief', '--require-observed-success');
    assert.equal(r.status, 2);
    assert.equal(r.data.verified, false);
  });
}
const [edit, done, request, failed, started, finished] = rows('orca');
const make = (id, success = false, extra = {}) => [
  { ...request, payload: { ...request.payload, id, raw_arguments: JSON.stringify({ command: 'npm test', ...extra }) } },
  {
    ...failed,
    payload: {
      ...failed.payload,
      id,
      status: success ? 'completed' : 'failed',
      exit_code: success ? 0 : 1,
      error: success ? null : 'SECRET',
      kind: success ? 'success' : 'failed',
    },
  },
];
const hand = (...items) => query(encode([edit, done, ...items]), { platform: 'orca' }, true);
test('two failures and an unresolved retry retain grouped references', () => {
  const r = hand(...make('1'), ...make('2'), make('3')[0]);
  assert.equal(r.failures.repeatedGroups, 1);
  assert.equal(r.failures.pending, 2);
  assert.deepEqual(r.failures.examples[0], {
    count: 2,
    first: { call: 3, result: 4 },
    last: { call: 5, result: 6 },
    reason: 'unconfirmed-retry',
  });
  assert.equal(r.latestCheck.state, 'unknown');
  assert.doesNotMatch(JSON.stringify(r), /SECRET|npm test/);
});
test('same arguments on a later successful call resolve only the exact group', () => {
  const r = hand(...make('1'), ...make('2', false, { cwd: '/other' }), ...make('3', true));
  assert.equal(r.failures.pending, 1);
  assert.equal(r.failures.matchedLaterSuccess, 1);
  assert.equal(r.failures.examples[0].last.call, 5);
});
test('independent verifier and new turns never erase tool failures', () => {
  for (const rest of [
    [started, finished],
    [{ type: 'turn.started', version: '1', run_id: 'demo' }, ...make('2', true)],
  ]) {
    const r = hand(...make('1'), ...rest);
    assert.equal(r.latestCheck.state, 'success');
    assert.equal(r.failures.pending, 1);
    assert.ok(r.review.includes('review_pending_failures'));
  }
});
test('DSH same command after a user turn remains separate', () => {
  const [h, e, d, c, r] = rows('dsh');
  const bytes = encode([
    h,
    e,
    d,
    c,
    { ...r, data: { ...r.data, error: { name: 'Error' } } },
    { type: 'user/message' },
    { ...c, data: { ...c.data, callId: 'x' } },
    { ...r, data: { meta: { exitCode: 0 }, message: { toolCallId: 'x', isError: false } } },
  ]);
  const a = query(bytes, { platform: 'dsh' }, true);
  assert.equal(a.failures.pending, 1);
  assert.equal(a.latestCheck.state, 'success');
});
test('failure samples are bounded and totals preserved', () => {
  const a = hand(...Array.from({ length: 50 }, (_, i) => make(String(i), false, { cwd: `/SECRET${i}` })).flat());
  assert.equal(a.failures.groups, 50);
  assert.equal(a.failures.examples.length, 3);
  assert.ok(a.failures.truncated);
  assert.equal(brief(a).failures.pending, 50);
  assert.ok(JSON.stringify(a).length < 4096);
});
test('only a clean observed check clears the optional guard, incomplete takes priority', (t) => {
  const [file] = paths(t);
  fs.writeFileSync(file, encode([edit, done, started, finished]));
  assert.equal(read('orca', file, '--require-observed-success').status, 0);
  fs.writeFileSync(file, encode([edit, started, finished]));
  const r = read('orca', file, '--require-observed-success');
  assert.equal(r.status, 1);
  assert.equal(r.data.latestCheck.state, 'unknown');
});
test('guide is opt-in and scriptable', () => {
  const r = cli('guide', '--format', 'skill');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^---\nname: check-agent-handoff\ndescription: /);
  assert.match(r.stdout, /--verify/);
  assert.match(r.stdout, /--require-observed-success/);
  assert.equal(cli('guide', '--format', 'other').status, 1);
});
