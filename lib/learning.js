const { parseArgs } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs/promises');
const { readSnapshot, InspectError } = require('./inspect');
const { requireFact } = require('./handoff-input');
const { query } = require('./handoff');
const store = require('./learning-store');
const { isText, readJson, safeContext, reflect } = require('./learning-review');
const { digest } = store;
const actions = {
  capture: ['platform', 'input', 'task', 'prior', 'prior-platform', 'context', 'embedding', 'watch'],
  recall: ['task', 'query', 'embedding'],
  feedback: ['id', 'task', 'input', 'platform', 'source-project'],
  'learn-report': [],
  'skill-draft': ['id'],
  'learn-show': ['id'],
};
const help = `agentxray capture --db FILE --project KEY --task KEY --platform dsh|orca|codex --input FILE [--watch SECONDS] [--prior FILE --prior-platform PLATFORM --context FILE [--embedding FILE] [--live]]
agentxray recall --db FILE --project KEY --task KEY --query TEXT [--include PROJECT] [--embedding FILE]
agentxray feedback --db FILE --project KEY --task KEY --platform PLATFORM --input FILE --id LESSON [--source-project KEY]
agentxray learn-show --db FILE --project KEY --id LESSON
agentxray learn-report --db FILE --project KEY [--html]
agentxray skill-draft --db FILE --project KEY --id LESSON
JSON is the default. Only --live sends review context and structured observations to DeepSeek.\n`;
function options(cmd, args) {
  const opts = Object.fromEntries(['db', 'project', ...actions[cmd]].map((k) => [k, { type: 'string' }]));
  opts.json = { type: 'boolean' };
  if (cmd === 'capture') opts.live = { type: 'boolean' };
  if (cmd === 'recall') opts.include = { type: 'string', multiple: true };
  if (cmd === 'learn-report') opts.html = { type: 'boolean' };
  const { values: v, tokens } = parseArgs({ args, options: opts, tokens: true });
  requireFact(
    tokens.length === Object.keys(v).length + (v.include?.length ?? 1) - 1 &&
      v.db &&
      isText(v.project, 160) &&
      !(v.json && v.html),
    'INVALID_ARGUMENTS'
  );
  if (actions[cmd].includes('task')) requireFact(isText(v.task, 160), 'INVALID_TASK');
  if (actions[cmd].includes('id')) requireFact(/^[a-f0-9]{64}$/.test(v.id), 'INVALID_REFERENCE');
  if (actions[cmd].includes('input'))
    requireFact(v.input && ['dsh', 'orca', 'codex'].includes(v.platform), 'INVALID_ARGUMENTS');
  if (v['source-project'] !== undefined) requireFact(isText(v['source-project'], 160), 'INVALID_ARGUMENTS');
  return v;
}
async function snapshot(v, input = v.input, platform = v.platform) {
  const bytes = await readSnapshot(input);
  const { report: r, session } = query(bytes, { platform }, 'capture');
  const {
    source: { sha256: sha },
    coverage,
    latestCheck: c,
    failures: f,
  } = r;
  const project = digest(v.project),
    task = digest(v.task);
  const facts = {
    state: c.state,
    reason: c.reason,
    complete: coverage.complete,
    unclassified: coverage.unclassifiedShellCalls,
    edit: c.edit,
    check: c.check,
    pending: f.pending,
    observed: f.observed,
    example: f.examples[0]?.last ?? null,
    rules: r.engine.rulesSha256,
    session: session ? digest(platform, session) : null,
  };
  return { id: digest(project, task, sha, platform), project, task, sha, platform, facts };
}
function grade(r) {
  const f = r.facts;
  if (!f.complete || f.unclassified || !f.edit?.result || !f.check?.result || f.check.call <= f.edit.result)
    return null;
  if (f.state === 'failure') return 0;
  if (f.state === 'success' && !f.pending) return 1;
  return null;
}
function observation(r) {
  const { state, reason, observed, pending } = r.facts;
  return { platform: r.platform, state, reason, observed, pending };
}
function lessonFor(db, project, id) {
  const row = db.prepare('SELECT * FROM experiences WHERE id=? AND project=?').get(id, project);
  requireFact(row, 'UNKNOWN_LESSON');
  return row;
}
async function capture(db, v, send) {
  const after = await snapshot(v);
  const result = {
    kind: 'capture',
    run: after.id,
    sha256: after.sha,
    ...observation(after),
    complete: after.facts.complete,
    lesson: null,
  };
  if (!v.prior) {
    store.saveRun(db, after);
    return result;
  }
  const before = await snapshot(v, v.prior, v['prior-platform']);
  const context = safeContext(await readJson(v.context));
  const embedding = v.embedding ? store.vector(await readJson(v.embedding)) : null;
  const id = digest(before.id, after.id);
  const prior = before.facts;
  const eligible =
    before.sha !== after.sha &&
    prior.complete &&
    !prior.unclassified &&
    (prior.state === 'failure' || prior.pending > 0) &&
    grade(after) === 1;
  store.transaction(db, () => {
    store.saveRun(db, before);
    store.saveRun(db, after);
  });
  if (!eligible) return { ...result, reason: 'pair_not_eligible' };
  const existing = db.prepare('SELECT * FROM experiences WHERE id=?').get(id);
  if (existing) {
    requireFact(
      existing.context === JSON.stringify(context) &&
        existing.embedding === JSON.stringify(embedding) &&
        !!v.live === (existing.model !== 'local'),
      'LESSON_CONFLICT'
    );
    return { ...result, lesson: id, created: false, model: existing.model };
  }
  const review = v.live
    ? await reflect(
        context,
        { before: observation(before), after: observation(after) },
        process.env.DEEPSEEK_API_KEY,
        send
      )
    : {
        card: {
          hypothesis: '已记录前序异常与后续通过，具体原因待核实。',
          verify: '复核变更、工作区与检查范围，重新执行获准的检查。',
          tags: [prior.pending ? 'pending-failure' : 'failed-check'],
          refs: ['before', 'after'],
        },
        model: 'local',
        tokens: null,
      };
  const created = store.transaction(db, () =>
    store.saveLesson(db, {
      id,
      project: after.project,
      task: after.task,
      before: before.id,
      after: after.id,
      context,
      embedding,
      ...review,
    })
  );
  if (!created) requireFact(false, 'CONCURRENT_REVIEW');
  return { ...result, lesson: id, created, model: review.model, reviewTokens: review.tokens };
}
async function watch(db, v) {
  const end = Date.now() + Number(v.watch) * 1000;
  let pending, committed, last, latestError;
  let count = 0;
  do {
    try {
      const stat = await fs.stat(v.input, { bigint: true });
      requireFact(stat.isFile(), 'NOT_REGULAR_FILE');
      const signature = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('-');
      if (pending === signature && signature !== committed) {
        last = await capture(db, v);
        committed = signature;
        count++;
      }
      pending = signature;
      latestError = null;
    } catch (e) {
      if (e.code === 'NOT_REGULAR_FILE') throw e;
      latestError = e;
    }
    await wait(200);
  } while (Date.now() < end);
  if (latestError) throw latestError;
  requireFact(last && pending === committed, 'UNSTABLE_INPUT');
  return { ...last, observedSnapshots: count };
}
async function feedback(db, v) {
  const source = digest(v['source-project'] ?? v.project);
  const r = await snapshot(v);
  const passed = grade(r);
  requireFact(passed !== null, 'INCONCLUSIVE_CHECK');
  requireFact(r.facts.session, 'SESSION_ID_REQUIRED');
  return store.transaction(db, () => {
    const l = lessonFor(db, source, v.id);
    requireFact(l.task !== r.task, 'TRAINING_TASK');
    const origins = db.prepare('SELECT sha,facts FROM runs WHERE id IN (?,?)').all(l.before_id, l.after_id);
    requireFact(
      !origins.some((o) => o.sha === r.sha || JSON.parse(o.facts).session === r.facts.session),
      'TRAINING_EVIDENCE'
    );
    const prior = db.prepare('SELECT run FROM outcomes WHERE lesson=? AND (task=? OR sha=?)').get(l.id, r.task, r.sha);
    requireFact(!prior || prior.run === r.id, 'DUPLICATE_EVIDENCE');
    if (!prior) {
      requireFact(
        !db
          .prepare(
            "SELECT 1 FROM outcomes o JOIN runs r ON r.id=o.run WHERE o.lesson=? AND json_extract(r.facts,'$.session')=?"
          )
          .get(l.id, r.facts.session),
        'DUPLICATE_EVIDENCE'
      );
      store.saveRun(db, r);
      db.prepare('INSERT INTO outcomes(lesson,project,task,run,sha,passed,recorded) VALUES(?,?,?,?,?,?,?)').run(
        l.id,
        r.project,
        r.task,
        r.id,
        r.sha,
        passed,
        Date.now()
      );
    }
    return {
      kind: 'feedback',
      lesson: l.id,
      created: !prior,
      passed: !!passed,
      run: r.id,
      ...store.status(db, l.id),
      limit: 'caller_declared_reuse_not_causality',
    };
  });
}
async function run(cmd, args, send) {
  const v = options(cmd, args);
  const project = digest(v.project);
  if (cmd === 'capture') {
    const pair =
      v.prior !== undefined ||
      v.context !== undefined ||
      v['prior-platform'] !== undefined ||
      v.live ||
      v.embedding !== undefined;
    requireFact(
      !pair ||
        (v.prior && v.context && ['dsh', 'orca', 'codex'].includes(v['prior-platform']) && v.watch === undefined),
      'INVALID_ARGUMENTS'
    );
    if (v.watch !== undefined) requireFact(/^[1-9]\d*$/.test(v.watch) && Number(v.watch) <= 86400, 'INVALID_DURATION');
  }
  const db = store.open(v.db, ['capture', 'feedback'].includes(cmd));
  try {
    if (cmd === 'capture') return v.watch ? await watch(db, v) : await capture(db, v, send);
    if (cmd === 'feedback') return await feedback(db, v);
    if (cmd === 'recall') {
      const keys = [v.project, ...(v.include ?? [])];
      requireFact(
        keys.length <= 16 &&
          new Set(keys).size === keys.length &&
          keys.every((k) => isText(k, 160)) &&
          isText(v.query, 512),
        'INVALID_ARGUMENTS'
      );
      const embedding = v.embedding ? store.vector(await readJson(v.embedding)) : null;
      return store.recall(
        db,
        keys.map((k) => digest(k)),
        v.query,
        embedding,
        digest(v.task)
      );
    }
    const reports = require('./learning-report');
    if (cmd === 'learn-report') return reports.report(db, project, v.html);
    const l = lessonFor(db, project, v.id);
    if (cmd === 'skill-draft') return reports.draft(db, l);
    return reports.show(db, l);
  } finally {
    db.close();
  }
}
async function main([cmd, ...args]) {
  try {
    if (args.includes('--help')) return process.stdout.write(help);
    const result = await run(cmd, args);
    if (typeof result === 'string') return process.stdout.write(result);
    const output = JSON.stringify({ schemaVersion: 1, ...result });
    requireFact(Buffer.byteLength(output) + 1 <= 4096, 'OUTPUT_TOO_LARGE');
    console.log(output);
  } catch (e) {
    const code =
      e instanceof InspectError
        ? e.code
        : e.code?.startsWith('ERR_PARSE_ARGS')
          ? 'INVALID_ARGUMENTS'
          : 'LEARNING_ERROR';
    process.exitCode = 1;
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'error', error: { code } }));
  }
}
module.exports = { run, main, snapshot, grade };
