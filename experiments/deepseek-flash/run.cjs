const { execFileSync } = require('node:child_process');
const path = require('node:path');
const model = 'deepseek-flash';
const snapshot = 'deepseek-v4.1-flash-1017';
const endpoint = 'https://api.deepseek.com/chat/completions';

async function run(args, key, send = fetch, emit = console.log) {
  if (args.some((a) => !['--live', '--all'].includes(a))) throw Error('Use [--live] [--all]');
  const live = args.includes('--live');
  if (live && !key?.trim()) throw Error('DEEPSEEK_API_KEY required');
  const cases = JSON.parse(
    execFileSync(process.execPath, [path.join(__dirname, '../handoff-local/cases.cjs'), '--brief'])
  );
  const selected = args.includes('--all') ? cases : cases.slice(0, 1);
  const config = { model, thinking: { type: 'disabled' }, max_tokens: 24, stream: false };
  if (!live)
    return emit(JSON.stringify({ mode: 'offline', endpoint, config, ids: selected.map((c) => c.id), requests: 0 }));
  let first;
  for (const { id, prompt } of selected) {
    const res = await send(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...config, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) throw Error(id + ' HTTP ' + res.status);
    const data = await res.json();
    const returned = data?.model?.toLowerCase?.();
    if (![model, snapshot].includes(returned) || (first && first !== returned))
      throw Error(id + ' missing, unexpected or changed model');
    first = returned;
    const choice = data.choices?.[0];
    const inTokens = data.usage?.prompt_tokens;
    const outTokens = data.usage?.completion_tokens;
    if (choice?.finish_reason !== 'stop' || ![inTokens, outTokens].every((n) => Number.isSafeInteger(n) && n >= 0))
      throw Error(id + ' incomplete response or usage');
    const answer = choice.message?.content?.trim?.();
    const text = ['SUCCESS', 'FAILURE', 'UNKNOWN'].includes(answer) ? answer : 'INVALID';
    emit(
      JSON.stringify({
        id,
        text,
        inTokens,
        outTokens,
        requested: model,
        returned: data.model,
        versionConfirmed: returned === snapshot,
        thinking: config.thinking.type,
      })
    );
  }
}
module.exports = { run };
if (require.main === module)
  run(process.argv.slice(2), process.env.DEEPSEEK_API_KEY).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
