const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../experiments/deepseek-flash/run.cjs');
function reply(model, content = 'UNKNOWN', finish_reason = 'stop') {
  return {
    ok: true,
    json: async () => ({
      model,
      choices: [{ message: { content }, finish_reason }],
      usage: { prompt_tokens: 55, completion_tokens: 2 },
    }),
  };
}
test('offline preview and missing credential never send', async () => {
  const send = () => assert.fail();
  await run(['--all'], 'fake', send, (line) => assert.equal(JSON.parse(line).ids.length, 16));
  await assert.rejects(run(['--live'], '', send), /KEY required/);
  await assert.rejects(run(['--live', '--file'], 'fake', send), /Use/);
});
test('one synthetic prompt by default, distinguish alias and snapshot', async () => {
  for (const model of ['deepseek-flash', 'DeepSeek-V4.1-Flash-1017']) {
    const rows = [];
    await run(
      ['--live'],
      'fake',
      (url, opts) => {
        assert.equal(url, 'https://api.deepseek.com/chat/completions');
        assert.equal(opts.redirect, 'error');
        const body = JSON.parse(opts.body);
        assert.equal(body.model, 'deepseek-flash');
        assert.equal(body.messages.length, 1);
        assert.deepEqual(Object.keys(body.messages[0]), ['role', 'content']);
        assert.ok(body.messages[0].content.startsWith('Classify'));
        return reply(model, 'untrusted output');
      },
      (line) => rows.push(JSON.parse(line))
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].text, 'INVALID');
    assert.equal(rows[0].versionConfirmed, model !== 'deepseek-flash');
  }
});
test('reject missing, wrong, mixed or truncated responses', async () => {
  for (const model of [undefined, 'deepseek-pro']) {
    await assert.rejects(
      run(['--live'], 'fake', () => reply(model)),
      /model/
    );
  }
  await assert.rejects(
    run(['--live'], 'fake', () => reply('deepseek-flash', 'SUCCESS', 'length')),
    /incomplete/
  );
  let count = 0;
  await assert.rejects(
    run(
      ['--live', '--all'],
      'fake',
      () => reply(count++ ? 'DeepSeek-V4.1-Flash-1017' : 'deepseek-flash'),
      () => {}
    ),
    /changed model/
  );
});
