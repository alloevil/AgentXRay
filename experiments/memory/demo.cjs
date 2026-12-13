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
  if (process.argv.includes('--lessons')) {
    const card = path.join(dir, 'card.json');
    fs.writeFileSync(
      card,
      JSON.stringify({
        tags: ['verification-scope'],
        author: 'demo-agent',
        hypothesis: '两次检查的执行环境可能不同，需要核对工作区和检查范围。',
      })
    );
    const learned = memory(
      'learn',
      '--id',
      second.id,
      '--input',
      input,
      '--prior-input',
      fixture('orca'),
      '--card',
      card
    );
    const request = path.join(dir, 'request.json');
    fs.writeFileSync(request, JSON.stringify({ tags: ['mixed-outcomes', 'verification-scope'] }));
    const search = (...opts) =>
      cli('memory', 'search', '--store', path.join(dir, 'db'), '--task', 'demo/task-2', '--request', request, ...opts);
    const isolated = search();
    assert.equal(isolated.total, 0);
    const related = search('--include', 'demo/task-1');
    assert.equal(related.items[0].id, second.id);
    const graph = memory('graph', '--id', related.items[0].id);
    assert.equal(graph.nodes.find((n) => n.key === 'prior.failureExample').call, 3);
    console.log(JSON.stringify({ synthetic: true, learned, isolated, related, graph, checks }, null, 2));
  } else console.log(JSON.stringify({ synthetic: true, candidates, failures, trace, checks }, null, 2));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
