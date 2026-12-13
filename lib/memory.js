// Explicitly scoped local history. Records contain no prompts, paths or tool arguments.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { parseArgs, isDeepStrictEqual } = require('node:util');
const { readSnapshot } = require('./inspect');
const { requireFact } = require('./handoff-input');
const { verifyReceipt } = require('./transfer');
const hash = (x) => createHash('sha256').update(x).digest('hex');
const digest = (x) => hash(JSON.stringify(x));
const upper = 4 * 1024 * 1024;
const actions = {
  record: ['input', 'platform', 'verify', 'parent'],
  trace: ['id'],
  graph: ['id'],
  learn: ['id', 'input', 'prior-input', 'card'],
  search: ['request'],
  list: ['filter', 'after'],
  verify: ['id', 'input'],
};
const platforms = ['dsh', 'orca', 'codex'];
const validHash = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const line = (n) => count(n) && n > 0;
const ref = (r) =>
  r === null || (r && line(r.call) && (r.result === null || line(r.result)) && Object.keys(r).length === 2);
function project(r) {
  const { source, engine, coverage, failures, latestCheck: c } = r;
  return {
    platform: source.platform,
    sha256: source.sha256,
    rules: engine.rulesSha256,
    complete: coverage.complete,
    state: c.state,
    edit: c.edit,
    check: c.check,
    pending: failures.pending,
    observed: failures.observed,
    unclassified: coverage.unclassifiedShellCalls,
    failureExample: failures.examples[0]?.last ?? null,
  };
}
function validate(rows, task) {
  requireFact(Array.isArray(rows), 'INVALID_MEMORY');
  const seen = new Map(),
    sources = new Set();
  let previous = null;
  for (const row of rows) {
    const { id, ...body } = row;
    const {
      parent,
      platform,
      sha256,
      rules,
      complete,
      state,
      edit,
      check,
      pending,
      observed,
      unclassified,
      failureExample,
    } = body;
    requireFact(
      body.task === task &&
        body.previous === previous &&
        (parent === null || seen.has(parent)) &&
        id === digest(body) &&
        platforms.includes(platform) &&
        validHash(sha256) &&
        !sources.has(sha256) &&
        validHash(rules) &&
        typeof complete === 'boolean' &&
        ['success', 'failure', 'unknown'].includes(state) &&
        [edit, check, failureExample].every(ref) &&
        [pending, observed, unclassified].every(count) &&
        Object.keys(body).length === 14,
      'INVALID_MEMORY'
    );
    previous = id;
    seen.set(id, row);
    sources.add(sha256);
  }
  return seen;
}
async function exists(p, directory = false) {
  try {
    const stat = await fs.lstat(p);
    requireFact(directory ? stat.isDirectory() : stat.isFile(), 'INVALID_STORE');
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
async function load(file, task) {
  const rows = (await exists(file)) ? JSON.parse(await readSnapshot(file, upper)) : [];
  return validate(rows, task);
}
async function append(file, task, parent, facts) {
  const lock = `${file}.lock`,
    tmp = `${file}.${randomUUID()}`;
  try {
    await fs.mkdir(lock, { mode: 0o700 });
  } catch (e) {
    requireFact(false, e.code === 'EEXIST' ? 'STORE_BUSY' : 'STORE_UNAVAILABLE');
  }
  try {
    const seen = await load(file, task);
    const rows = [...seen.values()];
    requireFact(parent === null || seen.has(parent), 'INVALID_PARENT');
    const prior = rows.find((r) => r.sha256 === facts.sha256);
    if (prior) {
      requireFact(prior.parent === parent && same(prior, facts), 'MEMORY_CONFLICT');
      return { id: prior.id, created: false };
    }
    const body = { task, previous: rows.at(-1)?.id ?? null, parent, ...facts };
    const id = digest(body);
    rows.push({ id, ...body });
    validate(rows, task);
    const bytes = JSON.stringify(rows);
    requireFact(Buffer.byteLength(bytes) <= upper, 'STORE_FULL');
    await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
    await fs.rename(tmp, file);
    return { id, created: true };
  } finally {
    try {
      await fs.rm(tmp, { force: true });
    } finally {
      await fs.rmdir(lock);
    }
  }
}
function same({ id, task, previous, parent, ...stored }, facts) {
  return isDeepStrictEqual(stored, facts);
}
function failed(r) {
  return r.state === 'failure' || r.pending > 0;
}
function candidate(seen, r) {
  const p = seen.get(r.parent);
  return (
    p &&
    failed(p) &&
    p.complete &&
    !p.unclassified &&
    p.rules === r.rules &&
    r.complete &&
    !r.unclassified &&
    !r.pending &&
    r.state === 'success'
  );
}
function list(seen, filter = 'all', after) {
  requireFact(['all', 'failures', 'candidates'].includes(filter), 'INVALID_FILTER');
  const rows = [...seen.values()].reverse().filter((r) => {
    if (filter === 'failures') return failed(r);
    if (filter === 'all') return true;
    return candidate(seen, r);
  });
  const offset = after === undefined ? 0 : rows.findIndex((r) => r.id === after) + 1;
  requireFact(after === undefined || offset > 0, 'INVALID_REFERENCE');
  const items = rows.slice(offset, offset + 5).map(({ task, previous, rules, ...item }) => item);
  return { filter, items, total: rows.length, nextAfter: offset + items.length < rows.length ? items.at(-1).id : null };
}
async function memory([action, ...args], query) {
  requireFact(Object.hasOwn(actions, action), 'INVALID_ARGUMENTS');
  const options = Object.fromEntries(['store', 'task', ...actions[action]].map((k) => [k, { type: 'string' }]));
  if (action === 'search') options.include = { type: 'string', multiple: true };
  const { values: v, tokens } = parseArgs({ args, tokens: true, options: { ...options, json: { type: 'boolean' } } });
  requireFact(
    tokens.length === Object.keys(v).length + (v.include?.length ?? 1) - 1 &&
      v.store &&
      v.task?.trim() &&
      v.task.length <= 256,
    'INVALID_ARGUMENTS'
  );
  const task = hash(v.task);
  if (action === 'search') {
    requireFact(v.request && (await exists(v.store, true)), 'INVALID_ARGUMENTS');
    return require('./lessons').search(v, { hash, load, exists, candidate });
  }
  const file = path.join(v.store, `${task}.json`);
  const base = { kind: 'memory', schemaVersion: 1, action, task };
  if (action === 'record') {
    requireFact(v.input && v.verify && platforms.includes(v.platform), 'INVALID_ARGUMENTS');
    const report = query(await readSnapshot(v.input), { platform: v.platform }, true);
    await verifyReceipt(v.verify, report);
    if (!(await exists(v.store, true))) await fs.mkdir(v.store, { recursive: true, mode: 0o700 });
    return {
      ...base,
      ...(await append(file, task, v.parent ?? null, project(report))),
      complete: report.coverage.complete,
    };
  }
  requireFact(await exists(v.store, true), 'STORE_UNAVAILABLE');
  const seen = await load(file, task);
  if (action === 'graph' || action === 'learn') {
    const row = seen.get(v.id);
    requireFact(row, 'INVALID_REFERENCE');
    const prior = seen.get(row.parent);
    const lessons = require('./lessons');
    if (action === 'graph') return { ...base, ...(await lessons.graph(v.store, row, prior, exists)) };
    requireFact(v.input && v['prior-input'] && candidate(seen, row), 'INELIGIBLE_PAIR');
    for (const [r, input] of [
      [prior, v['prior-input']],
      [row, v.input],
    ]) {
      const report = query(await readSnapshot(input), { platform: r.platform, sha256: r.sha256 }, true);
      requireFact(same(r, project(report)), 'MEMORY_MISMATCH');
    }
    return { ...base, ...(await lessons.learn(v, row, prior, exists)) };
  }
  if (action === 'list')
    return {
      ...base,
      ...list(seen, v.filter, v.after),
      limits: ['explicit_parent_only', 'historical_metadata', 'recheck_scope_and_workspace'],
    };
  if (action === 'trace') {
    const items = [];
    let cursor = v.id;
    requireFact(seen.has(cursor), 'INVALID_REFERENCE');
    while (cursor && items.length < 5) {
      const { task, previous, rules, ...item } = seen.get(cursor);
      items.push(item);
      cursor = item.parent;
    }
    return { ...base, items, nextId: cursor, limits: ['explicit_parent_only', 'no_causality_or_resolution_claim'] };
  }
  const row = seen.get(v.id);
  requireFact(row && v.input, 'INVALID_REFERENCE');
  const report = query(await readSnapshot(v.input), { platform: row.platform, sha256: row.sha256 }, true);
  requireFact(same(row, project(report)), 'MEMORY_MISMATCH');
  return { ...base, id: row.id, reproduced: true, complete: row.complete, state: row.state };
}
module.exports = { memory };
