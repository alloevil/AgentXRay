// Paired offline evaluation. No model calls or execution of recorded commands.
const path = require('node:path');
const { snapshot, grade } = require('../../lib/learning');
const { readJson, isText } = require('../../lib/learning-review');
const { requireFact } = require('../../lib/handoff-input');
async function evaluate(file) {
  const pairs = await readJson(file);
  requireFact(Array.isArray(pairs) && pairs.length > 0 && pairs.length <= 200, 'INVALID_BENCHMARK');
  const ids = new Set(),
    hashes = new Set(),
    sessions = new Set();
  const arms = ['baseline', 'memory'];
  const total = () => ({
    checksPassed: 0,
    checksFailed: 0,
    inconclusive: 0,
    claimedWithoutPass: 0,
    tokens: 0,
    elapsedMs: 0,
  });
  const results = { baseline: total(), memory: total() };
  let improved = 0,
    regressed = 0;
  const directions = {};
  for (const pair of pairs) {
    requireFact(isText(pair?.task, 160) && !ids.has(pair.task) && ['dsh', 'orca'].includes(pair.from), 'INVALID_PAIR');
    ids.add(pair.task);
    const platform = pair.from === 'dsh' ? 'orca' : 'dsh';
    const grades = [];
    for (const arm of arms) {
      const r = pair[arm];
      requireFact(
        isText(r?.input, 2048) &&
          isText(r.model, 100) &&
          r.model === pair.baseline.model &&
          typeof r.claimed === 'boolean' &&
          [r.tokens, r.elapsedMs].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e10),
        'INVALID_MEASURES'
      );
      const run = await snapshot({
        task: pair.task,
        project: 'benchmark',
        platform,
        input: path.resolve(path.dirname(file), r.input),
      });
      requireFact(run.facts.session && !hashes.has(run.sha) && !sessions.has(run.facts.session), 'REUSED_EVIDENCE');
      hashes.add(run.sha);
      sessions.add(run.facts.session);
      const g = grade(run);
      grades.push(g);
      const m = results[arm];
      m[g === 1 ? 'checksPassed' : g === 0 ? 'checksFailed' : 'inconclusive']++;
      if (r.claimed && g !== 1) m.claimedWithoutPass++;
      m.tokens += r.tokens;
      m.elapsedMs += r.elapsedMs;
    }
    const d = (directions[pair.from + '-to-' + platform] ??= { pairs: 0, improved: 0, regressed: 0 });
    d.pairs++;
    if (grades[0] !== 1 && grades[1] === 1) {
      d.improved++;
      improved++;
    }
    if (grades[0] === 1 && grades[1] !== 1) {
      d.regressed++;
      regressed++;
    }
  }
  return {
    pairs: pairs.length,
    directions,
    improved,
    regressed,
    results,
    limits: ['observed_check_only', 'model_cost_time_and_claims_caller_supplied'],
  };
}
module.exports = { evaluate };
if (require.main === module)
  evaluate(process.argv[2])
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((e) => {
      console.error(e.code || 'INVALID_BENCHMARK');
      process.exitCode = 1;
    });
