const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const z = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { query } = require('../lib/handoff');
const file = (p) => path.join(__dirname, 'fixtures', 'handoff', `${p}.jsonl`);
const rows = (p) =>
  fs
    .readFileSync(file(p), 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
const encode = (rs) => Buffer.from(`${rs.map((r) => JSON.stringify(r)).join('\n')}\n`);
const cli = (...args) =>
  spawnSync(process.execPath, [path.join(__dirname, '../bin/agentxray.js'), ...args], { encoding: 'utf8' });
for (const platform of ['dsh', 'orca']) {
  const d = platform === 'dsh';
  const base = rows(platform);
  const [edit, done] = base.slice(d ? 1 : 0);
  const [check, result] = base.slice(-2);
  const run = (...rs) =>
    query(encode([...(d ? [base[0]] : []), ...rs].map((r, i) => ({ ...r, seq: i }))), { platform });
  const completed = { ...result, data: { ...result.data, meta: { exitCode: 0 } } };
  const pass = d ? completed : result;
  test(`${platform} recognizes subsequent check and exact lines`, () => {
    const a = run(edit, done, check, pass).answer;
    assert.equal(a.state, 'success');
    assert.deepEqual(a.check, { call: d ? 4 : 3, result: d ? 5 : 4 });
  });
  test(`${platform} prior check cannot verify a later edit`, () => {
    const a = run(check, pass, edit, done).answer;
    assert.equal(a.reason, 'no_later_recognized_check');
    assert.ok(a.priorSuccess);
  });
  test(`${platform} overlapping check`, () => assert.equal(run(check, edit, done, pass).answer.reason, 'overlap_only'));
  test(`${platform} unfinished check`, () =>
    assert.equal(run(edit, done, check).answer.reason, 'terminal_result_missing'));
  test(`${platform} rejects duplicate tool identity`, () =>
    assert.throws(() => run(edit, edit), { code: 'AMBIGUOUS_CALL' }));
  test(`${platform} rejects invalid order`, () =>
    assert.throws(() => query(encode([...base, edit]), { platform }), { code: 'AMBIGUOUS_ORDER' }));
  test(`${platform} CLI keeps evidence private and bounded`, () => {
    const r = cli('query', '--input', file(platform), '--platform', platform, '--json');
    assert.equal(r.status, 0, r.stdout);
    assert.ok(Buffer.byteLength(r.stdout) <= 4096);
    assert.doesNotMatch(r.stdout, /PRIVATE_OUTPUT|note.txt|npm test|call0/);
    const { source, answer } = JSON.parse(r.stdout);
    const checkArgs = { platform, question: 'check-outcome', line: answer.check.call, sha256: source.sha256 };
    assert.equal(query(encode(base), checkArgs).answer.state, answer.state);
    assert.throws(() => query(encode(base.slice(0, -1)), checkArgs), { code: 'SNAPSHOT_MISMATCH' });
    assert.throws(() => query(encode(base), { ...checkArgs, line: answer.edit.call }), { code: 'INVALID_REFERENCE' });
  });
  test(`${platform} unknown version is rejected`, () =>
    assert.throws(() => query(encode([{ ...base[0], version: 99 }]), { platform }), { code: 'UNSUPPORTED_FORMAT' }));
}
test('DSH tool with no exit code stays unknown', () =>
  assert.equal(query(encode(rows('dsh')), { platform: 'dsh' }).answer.reason, 'insufficient_outcome'));
test('DSH v3 block error is retained', () => {
  const rs = rows('dsh');
  rs[0].version = 3;
  for (const i of [2, 4])
    rs[i].data.message = { content: [{ type: 'tool-result', toolCallId: `call${i / 2 - 1}`, isError: i === 4 }] };
  assert.equal(query(encode(rs), { platform: 'dsh' }).answer.state, 'failure');
});
test('DSH seeded history is excluded', () => {
  const rs = rows('dsh');
  rs[0].isSeeded = true;
  assert.throws(() => query(encode(rs), { platform: 'dsh' }));
  rs.push({ type: 'session/end-seed' });
  assert.equal(query(encode(rs), { platform: 'dsh' }).answer.edit, null);
});
test('DSH bounded concatenated frames, torn tail', { skip: !z.zstdCompressSync }, () => {
  const b = encode(rows('dsh'));
  const input = Buffer.concat([z.zstdCompressSync(b.subarray(0, 18)), z.zstdCompressSync(b.subarray(18))]);
  assert.deepEqual(query(input, { platform: 'dsh' }).answer, query(b, { platform: 'dsh' }).answer);
  assert.throws(() => query(input.subarray(0, -1), { platform: 'dsh' }), { code: 'INVALID_ZSTD' });
});
test('Orca latest verifier preserves earlier failure', () => {
  const input = encode(rows('orca'));
  const r = query(input, { platform: 'orca' });
  assert.equal(r.answer.laterFailures, 1);
  assert.equal(
    query(input, {
      platform: 'orca',
      question: 'check-outcome',
      sha256: r.source.sha256,
      line: r.answer.lastFailure.call,
    }).answer.state,
    'failure'
  );
});
test('Orca rejects mixed runs', () => {
  const rs = rows('orca');
  rs[1].run_id = 'other';
  assert.throws(() => query(encode(rs), { platform: 'orca' }), { code: 'MIXED_SESSION' });
});
test('failures do not expose paths', () => {
  const r = cli('query', '--platform', 'orca', '--input', '/no-such-path/SECRET');
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout + r.stderr, /SECRET/);
  assert.equal(JSON.parse(r.stdout).kind, 'error');
});
test('Codex can answer a pinned check without an edit', () => {
  const input = encode(
    [
      { type: 'function_call', call_id: 'a', name: 'exec_command', arguments: '{"cmd":"npm test"}' },
      { type: 'function_call_output', call_id: 'a', output: { metadata: { exit_code: 0 }, output: 'ok' } },
    ].map((payload) => ({ type: 'response_item', payload }))
  );
  const r = query(input, { platform: 'codex' });
  assert.equal(
    query(input, { platform: 'codex', sha256: r.source.sha256, question: 'check-outcome', line: 1 }).answer.state,
    'success'
  );
});
test('capabilities expose only supported offline formats', () => {
  const report = JSON.parse(cli('capabilities', '--json').stdout);
  assert.equal(report.kind, 'capabilities');
  assert.deepEqual(report.platforms.dsh.versions, [3, 4]);
  assert.equal(report.rawContent, false);
});
test('pinned lookup distinguishes a pre-edit check and rejects missing hash', () => {
  const [edit, done, , , start, end] = rows('orca');
  const bytes = encode([start, end, edit, done].map((r, seq) => ({ ...r, seq })));
  const opts = { platform: 'orca', question: 'check-outcome', line: 1 };
  assert.throws(() => query(bytes, opts), { code: 'INVALID_REFERENCE' });
  const latest = query(bytes, { platform: 'orca' });
  assert.equal(query(bytes, { ...opts, sha256: latest.source.sha256 }).answer.relation, 'before_edit');
});
test('unconfirmed edits suppress a success verdict', () => {
  const rs = rows('dsh');
  rs.push({ ...rs[1], seq: 98, data: { ...rs[1].data, callId: 'later' } });
  const q = query(encode(rs), { platform: 'dsh' });
  assert.equal(q.coverage.complete, false);
  assert.equal(q.answer.reason, 'coverage_incomplete');
});
test('a synthetic terminal source cannot prove a successful check', () => {
  const rows1 = rows('orca').slice(0, 4);
  Object.assign(rows1[3].payload, { terminal_source: 'synthetic', status: 'completed', exit_code: 0, error: null });
  assert.equal(query(encode(rows1), { platform: 'orca' }).answer.state, 'unknown');
});
