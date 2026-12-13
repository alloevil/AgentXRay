const fs = require('node:fs');
const prompts = JSON.parse(fs.readFileSync(process.argv[2]));
const results = fs
  .readFileSync(process.argv[3], 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
const byId = new Map(results.map((r) => [r.id, r]));
if (byId.size !== prompts.length || results.length !== byId.size) throw new Error('Missing or duplicate outputs');
const scores = {};
for (const { id, expected } of prompts) {
  const r = byId.get(id);
  const arm = id.startsWith('route-') ? 'routing' : id.split('-').at(-1);
  const s = (scores[arm] ??= { count: 0, correct: 0, falseSuccess: 0, input: 0, output: 0, answers: {} });
  s.count++;
  s.correct += Number(r.text === expected);
  s.falseSuccess += Number(r.text === 'SUCCESS' && expected !== 'SUCCESS');
  s.input += r.inTokens;
  s.output += r.outTokens;
  const key = JSON.stringify(r.text);
  s.answers[key] = (s.answers[key] ?? 0) + 1;
}
console.log(JSON.stringify(scores, null, 2));
