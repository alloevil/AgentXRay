const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { sandbox } = require('../experiments/learning/fixtures.cjs');
const { run } = require('../lib/learning');
const { reflect } = require('../lib/learning-review');
const context = { problem: '安装 npm 依赖冲突', change: '核对插件兼容版本', scope: '隔离环境' };
function setup(t) {
  const s = sandbox();
  t.after(s.cleanup);
  return s;
}
test('cross-process offline flow, FTS, scoped retrieval and no self recall', async (t) => {
  const { common, pair, db } = setup(t);
  const cli = (cmd, ...args) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '../bin/agentxray.js'), cmd, '--db', db, ...args], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(Buffer.byteLength(r.stdout) <= 4096);
    return JSON.parse(r.stdout);
  };
  const opts = pair('learn', context);
  const a = cli('capture', '--project', 'demo', ...opts);
  assert.ok(a.lesson);
  assert.equal(cli('capture', '--project', 'demo', ...opts).created, false);
  const find = (p, task, q, ...extra) => cli('recall', '--project', p, '--task', task, '--query', q, ...extra);
  assert.equal(find('demo', 'learn', 'npm').total, 0);
  assert.equal(find('hidden', 'new', '依赖冲突').total, 0);
  assert.equal(find('hidden', 'new', '依赖冲突', '--include', 'demo').items[0].scope, 1);
  assert.equal(find('demo', 'new', 'npm " OR *').items[0].id, a.lesson);
  assert.equal(find('demo', 'new', '水电费').total, 0);
  assert.equal(fs.readFileSync(db).includes('PRIVATE_OUTPUT'), false);
  assert.equal(common.length, 4);
});
test('feedback requires independent conclusive runs, retires and rechecks', async (t) => {
  const { cmd, pair, feedback, log } = setup(t);
  const opt = pair('origin', context);
  const id = (await cmd('capture', ...opt)).lesson;
  await assert.rejects(feedback(id, 'origin', 0), { code: 'TRAINING_TASK' });
  await assert.rejects(feedback(id, 'origin-after', 0), { code: 'TRAINING_EVIDENCE' });
  await assert.rejects(feedback(id, 'missing', null), { code: 'INCONCLUSIVE_CHECK' });
  assert.equal((await feedback(id, 'a', 0)).stage, 'validated');
  assert.equal((await feedback(id, 'a', 0)).created, false);
  await assert.rejects(feedback(id, 'a', 1), { code: 'DUPLICATE_EVIDENCE' });
  await assert.rejects(
    cmd('feedback', '--id', id, '--task', 'alias', '--platform', 'dsh', '--input', log('dsh', 'a', 0)),
    { code: 'DUPLICATE_EVIDENCE' }
  );
  await feedback(id, 'b', 0);
  assert.equal((await feedback(id, 'c', 0)).stage, 'trusted');
  assert.match(await cmd('skill-draft', '--id', id), /Draft only/);
  assert.equal((await feedback(id, 'd', 1)).stage, 'degraded');
  assert.equal((await cmd('recall', '--task', 'new', '--query', 'npm')).total, 0);
  await assert.rejects(cmd('skill-draft', '--id', id), { code: 'NOT_TRUSTED' });
  assert.equal((await feedback(id, 'e', 1)).stage, 'archived');
  assert.equal((await feedback(id, 'f', 0)).stage, 'validated');
  const stats = await cmd('learn-report');
  assert.equal(stats.wins, 4);
  assert.equal(stats.losses, 2);
});
test('review sends only supplied context and bounded observations, rejects fabricated citations', async (t) => {
  const { pair, common, cmd } = setup(t);
  const old = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'fake';
  t.after(() => {
    if (old === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = old;
  });
  let calls = 0;
  const send = async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    assert.equal(options.redirect, 'error');
    assert.doesNotMatch(options.body, /PRIVATE_OUTPUT|note2.txt|fake|jsonl|sha256/);
    const data = JSON.parse(options.body);
    assert.equal(data.model, 'deepseek-flash');
    assert.equal(JSON.parse(data.messages[1].content).observations.before.state, 'failure');
    return {
      ok: true,
      json: async () => ({
        model: data.model,
        usage: { total_tokens: 250 },
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                hypothesis: '版本冲突',
                verify: '核对版本',
                tags: ['npm'],
                refs: ['before', 'after'],
              }),
            },
          },
        ],
      }),
    };
  };
  const args = [...common, ...pair('api', context, 'dsh'), '--live'];
  const a = await run('capture', args, send);
  assert.equal(a.reviewTokens, 250);
  await run('capture', args, send);
  assert.equal(calls, 1);
  assert.equal((await cmd('learn-show', '--id', a.lesson)).untrusted.review.hypothesis, '版本冲突');
  const stub = (model) => async () => ({
    ok: true,
    json: async () => ({ model, choices: [{ finish_reason: 'stop', message: { content: '{"refs":["fake"]}' } }] }),
  });
  await assert.rejects(reflect(context, {}, 'fake', stub('other')), { code: 'UNEXPECTED_MODEL' });
  await assert.rejects(reflect(context, {}, 'fake', stub('deepseek-flash')), { code: 'INVALID_REVIEW' });
});
test('vector isolation, escaped report and read-only report without a database', async (t) => {
  const { pair, write, cmd } = setup(t);
  await assert.rejects(cmd('learn-report'), { code: 'DATABASE_NOT_FOUND' });
  const embedding = write('vector', { space: 'test', values: [0, 1] });
  await cmd('capture', ...pair('abc', { ...context, problem: '<SCRIPT>alert(1)</SCRIPT>' }), '--embedding', embedding);
  const find = (file) => cmd('recall', '--task', 'new', '--query', 'unrelated', '--embedding', file);
  assert.equal((await find(embedding)).total, 1);
  assert.equal((await find(write('different', { space: 'other', values: [0, 1] }))).total, 0);
  const html = await cmd('learn-report', '--html');
  assert.doesNotMatch(html, /<script\b/i);
  assert.ok(html.includes('&lt;SCRIPT&gt;alert(1)&lt;/SCRIPT&gt;'));
});
test('stable watcher captures updates and no speculative review runs on incomplete evidence', async (t) => {
  const { cmd, log, pair } = setup(t);
  const input = log('dsh', 'watch', null);
  const watcher = cmd('capture', '--platform', 'dsh', '--input', input, '--task', 'watch', '--watch', '2');
  await new Promise((r) => setTimeout(r, 750));
  log('dsh', 'watch', 0);
  const result = await watcher;
  assert.equal(result.observedSnapshots, 2);
  assert.equal(result.state, 'success');
  const args = pair('incomplete', context);
  args[5] = log('dsh', 'open', null);
  assert.equal((await cmd('capture', ...args, '--live')).lesson, null);
});

test('appending to the same DSH session does not generate independent votes', async (t) => {
  const { cmd, pair, feedback, log } = setup(t);
  const id = (await cmd('capture', ...pair('case', context))).lesson;
  await feedback(id, 'new', 0);
  const input = log('dsh', 'new', 0);
  fs.appendFileSync(input, '\n');
  await assert.rejects(cmd('feedback', '--id', id, '--task', 'renamed', '--platform', 'dsh', '--input', input), {
    code: 'DUPLICATE_EVIDENCE',
  });
  assert.equal((await cmd('learn-report')).wins, 1);
});
test('stdio MCP restricts inspection to the latest recall and disallows input path overrides', async (t) => {
  const { cmd, common, pair } = setup(t);
  const id = (await cmd('capture', ...pair('origin', context))).lesson;
  const calls = [
    ['initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }],
    ['notifications/initialized', {}],
    ['tools/list', {}],
    ['tools/call', { name: 'inspect_lesson', arguments: { id } }],
    ['tools/call', { name: 'recall', arguments: { query: 'npm', db: '/private' } }],
    ['tools/call', { name: 'recall', arguments: { query: 'npm' } }],
    ['tools/call', { name: 'inspect_lesson', arguments: { id } }],
  ];
  const input = `${calls.map(([method, params], i) => JSON.stringify({ jsonrpc: '2.0', id: i === 1 ? undefined : i, method, params })).join('\n')}\n`;
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, '../bin/agentxray.js'), 'mcp', ...common, '--task', 'next'],
    { encoding: 'utf8', input, timeout: 5000 }
  );
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
  assert.equal(replies.length, 6);
  assert.equal(replies[1].result.tools.length, 2);
  assert.ok(replies[2].result.isError);
  assert.equal(replies[3].error.code, -32602);
  assert.equal(replies[4].result.structuredContent.items[0].id, id);
  assert.equal(replies[5].result.structuredContent.before.state, 'failure');
});
test('paired benchmark grades actual check records and rejects shared sessions', async (t) => {
  const { log, write } = setup(t);
  const { evaluate } = require('../experiments/learning/benchmark.cjs');
  const arm = (p, id, exit) => ({
    input: log(p, id, exit),
    model: 'fixture',
    claimed: true,
    tokens: 100,
    elapsedMs: 200,
  });
  const pairs = [
    { task: 'a', from: 'dsh', baseline: arm('orca', 'left', 1), memory: arm('orca', 'right', 0) },
    { task: 'b', from: 'orca', baseline: arm('dsh', 'a', 0), memory: arm('dsh', 'b', null) },
  ];
  const report = await evaluate(write('cases.json', pairs));
  assert.equal(report.improved, 1);
  assert.equal(report.regressed, 1);
  assert.equal(report.results.memory.inconclusive, 1);
  assert.equal(report.results.baseline.claimedWithoutPass, 1);
  pairs[0].memory.input = pairs[0].baseline.input;
  await assert.rejects(evaluate(write('reused.json', pairs)), { code: 'REUSED_EVIDENCE' });
});
