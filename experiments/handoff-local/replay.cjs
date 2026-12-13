// Reconstruct the same frozen snapshots and exercise both CLI exit paths.
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const cases = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'cases.cjs')]));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-replay-'));
const file = path.join(temporary, 'snapshot.jsonl');
try {
  const results = [];
  for (const { id, prompt, expected } of cases.filter((r) => r.id.endsWith('-raw'))) {
    const platform = id.split('-')[0];
    fs.writeFileSync(file, prompt.slice(prompt.indexOf('\n') + 1));
    const run = spawnSync(
      process.execPath,
      [
        path.join(__dirname, '../../bin/agentxray.js'),
        'handoff',
        '--brief',
        '--platform',
        platform,
        '--input',
        file,
        '--require-observed-success',
      ],
      { encoding: 'utf8' }
    );
    const data = JSON.parse(run.stdout);
    assert.equal(data.kind, 'handoff-brief');
    const observed = data.latestCheck.state.toUpperCase();
    assert.equal(observed, expected, id);
    assert.equal(run.status, id.includes('unconfirmed') ? 1 : expected === 'SUCCESS' ? 0 : 2, id);
    results.push({ id, expected, observed, exit: run.status });
  }
  assert.equal(results.length, 16);
  console.log(JSON.stringify(results, null, 2));
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
