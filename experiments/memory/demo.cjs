// Offline, synthetic cross-process demo. Existing user histories are never opened.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-demo-'));
const fixture = (p) => path.join(root, 'test/fixtures/handoff', p + '.jsonl');
const cli = (...args) =>
  JSON.parse(execFileSync(process.execPath, [path.join(root, 'bin/agentxray.js'), ...args, '--json']));
const memory = (action, ...args) =>
  cli('memory', action, '--store', path.join(dir, 'db'), '--task', 'demo/task-1', ...args);
function record(p, input, ...args) {
  const opts = ['--platform', p, '--input', input];
  const receipt = path.join(dir, p + '.json');
  fs.writeFileSync(receipt, JSON.stringify(cli('handoff', ...opts)));
  return memory('record', ...opts, '--verify', receipt, ...args);
}
try {
  const first = record('orca', fixture('orca'));
  // Add an explicit simulated exit status to the public test fixture.
  const rows = fs
    .readFileSync(fixture('dsh'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  rows.at(-1).data.meta = { exitCode: 0 };
  const input = path.join(dir, 'demo.jsonl');
  fs.writeFileSync(input, rows.map((r) => JSON.stringify(r)).join('\n'));
  const second = record('dsh', input, '--parent', first.id);
  const candidates = memory('list', '--filter', 'candidates');
  const failures = memory('list', '--filter', 'failures');
  const trace = memory('trace', '--id', second.id);
  const checks = [
    memory('verify', '--id', second.id, '--input', input),
    memory('verify', '--id', first.id, '--input', fixture('orca')),
  ];
  assert.equal(candidates.items[0].id, second.id);
  assert.equal(failures.items[0].id, first.id);
  assert.deepEqual(
    trace.items.map((x) => x.platform),
    ['dsh', 'orca']
  );
  console.log(JSON.stringify({ synthetic: true, candidates, failures, trace, checks }, null, 2));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
