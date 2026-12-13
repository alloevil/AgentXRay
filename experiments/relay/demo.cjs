// Local fixtures only. No model calls, client installs or user session discovery.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-demo-'));
const fixture = (p) => path.join(root, 'test/fixtures/handoff', p + '.jsonl');
function run(expected, ...args) {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/agentxray.js'), ...args, '--json'], { encoding: 'utf8' });
  if (r.status !== expected) throw Error('Unexpected demo outcome ' + r.stdout);
  return JSON.parse(r.stdout);
}
try {
  const sessions = {};
  const routes = [];
  for (const p of ['dsh', 'orca']) {
    const opts = ['--platform', p, '--input', fixture(p)];
    const report = run(0, 'handoff', ...opts);
    const file = path.join(tmp, p + '.json');
    fs.writeFileSync(file, JSON.stringify(report));
    const hash = report.source.sha256;
    sessions[p] = { opts, file, hash, timeline: run(0, 'timeline', ...opts, '--sha256', hash) };
  }
  for (const [from, to] of [
    ['dsh', 'orca'],
    ['orca', 'dsh'],
  ]) {
    const a = sessions[from];
    routes.push(
      run(
        2,
        'relay',
        ...a.opts,
        '--verify',
        a.file,
        '--to',
        to,
        '--next-input',
        fixture(to),
        '--next-sha256',
        sessions[to].hash
      )
    );
  }
  console.log(
    JSON.stringify({ synthetic: true, timelines: Object.values(sessions).map((s) => s.timeline), routes }, null, 2)
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
