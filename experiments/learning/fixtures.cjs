const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { run } = require('../../lib/learning');
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-learning-'));
  const db = path.join(dir, 'demo.sqlite');
  const write = (name, data) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return file;
  };
  function log(platform, name, exit) {
    const src = path.join(__dirname, '../../test/fixtures/handoff', platform + '.jsonl');
    let rows = fs
      .readFileSync(src, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    if (platform === 'dsh') {
      rows[0].id = name;
      rows.at(-1).data.meta = { exitCode: exit };
      rows.at(-1).data.message.isError = exit !== 0;
    } else {
      rows.splice(2, 2);
      for (const r of rows) r.run_id = name;
      Object.assign(rows.at(-1).payload, { success: exit === 0, exit_code: exit });
    }
    if (exit === null) rows.pop();
    return write(name + '.jsonl', rows.map((r) => JSON.stringify(r)).join('\n'));
  }
  const common = ['--db', db, '--project', 'demo'];
  const cmd = (command, ...args) => run(command, [...common, ...args]);
  function pair(name, context, from = 'orca') {
    const to = from === 'orca' ? 'dsh' : 'orca';
    return [
      '--task',
      name,
      '--platform',
      to,
      '--input',
      log(to, name + '-after', 0),
      '--prior',
      log(from, name + '-before', 1),
      '--prior-platform',
      from,
      '--context',
      write(name + '.json', context),
    ];
  }
  const feedback = (id, name, exit) =>
    cmd('feedback', '--id', id, '--task', name, '--platform', 'dsh', '--input', log('dsh', name, exit));
  return {
    cmd,
    pair,
    feedback,
    log,
    common,
    write,
    db,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
module.exports = { sandbox };
