// Observations are derived only from linked receipts. Optional annotations are
// untrusted data supplied by the caller, never a decision or a tool invocation.
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { requireFact } = require('./handoff-input');
const { readSnapshot } = require('./inspect');
const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const location = (dir, r) => path.join(dir, `${r.id}.lesson.json`);
const valid = (ok) => requireFact(ok, 'INVALID_LESSON');
const label = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9._-]{0,47}$/.test(s);
async function json(file) {
  const bytes = await readSnapshot(file, 128 * 1024);
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
}
function annotation(data, request = false) {
  valid(data && typeof data === 'object' && !Array.isArray(data));
  const allowed = request ? ['tags', 'embedding'] : ['tags', 'embedding', 'hypothesis', 'author'];
  valid(Object.keys(data).every((k) => allowed.includes(k)));
  const { tags = [], embedding, author, hypothesis } = data;
  valid(Array.isArray(tags) && tags.length <= 8 && tags.every(label) && new Set(tags).size === tags.length);
  if (!request)
    valid(tags.every((t) => !['failed-check', 'pending-failure', 'mixed-outcomes', 'multiple-failures'].includes(t)));
  if (embedding !== undefined) {
    valid(embedding && label(embedding.space) && Object.keys(embedding).length === 2);
    const x = embedding.values;
    valid(
      Array.isArray(x) &&
        x.length >= 2 &&
        x.length <= 4096 &&
        x.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6) &&
        Math.hypot(...x) > 1e-10
    );
  }
  if (author !== undefined) valid(label(author));
  if (hypothesis !== undefined)
    valid(
      author &&
        typeof hypothesis === 'string' &&
        Buffer.byteLength(JSON.stringify(hypothesis)) <= 322 &&
        !/[\p{Cc}\p{Cf}]/u.test(hypothesis)
    );
  return data;
}
function facts(p) {
  const tags = [];
  if (p.state === 'failure') tags.push('failed-check');
  if (p.pending) tags.push('pending-failure');
  if (p.pending && p.state === 'success') tags.push('mixed-outcomes');
  if (p.observed > 1) tags.push('multiple-failures');
  return tags;
}
function body(row, prior, card) {
  return { schemaVersion: 1, task: row.task, id: row.id, parent: prior.id, observed: facts(prior), card };
}
async function readLesson(dir, row, prior, exists) {
  const file = location(dir, row);
  if (!(await exists(file))) return null;
  valid(prior);
  const { checksum, ...data } = await json(file);
  valid(checksum === digest(data) && isDeepStrictEqual(data, body(row, prior, annotation(data.card))));
  return data;
}
async function learn(v, row, prior, exists) {
  const card = v.card === undefined ? {} : annotation(await json(v.card));
  const data = body(row, prior, card);
  const dest = location(v.store, row);
  const tmp = `${dest}.${randomUUID()}`;
  const checksum = digest(data);
  let created = true;
  try {
    const bytes = JSON.stringify({ ...data, checksum });
    valid(Buffer.byteLength(bytes) <= 128 * 1024);
    await fs.writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
    try {
      await fs.link(tmp, dest);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      requireFact(isDeepStrictEqual(await readLesson(v.store, row, prior, exists), data), 'LESSON_CONFLICT');
      created = false;
    }
  } finally {
    await fs.rm(tmp, { force: true });
  }
  return { id: row.id, parent: prior.id, observed: data.observed, created, checksum, status: 'candidate' };
}
async function graph(dir, row, prior, exists) {
  const nodes = [],
    edges = [];
  const edge = (from, relation, to) => edges.push({ from, relation, to });
  for (const [key, r] of [
    ['prior', prior],
    ['current', row],
  ]) {
    if (!r) continue;
    nodes.push({
      key,
      id: r.id,
      platform: r.platform,
      sha256: r.sha256,
      state: r.state,
      complete: r.complete,
      pending: r.pending,
      unclassified: r.unclassified,
    });
    for (const role of ['edit', 'check', 'failureExample']) {
      if (!r[role]) continue;
      const target = `${key}.${role}`;
      nodes.push({ key: target, ...r[role] });
      edge(key, 'references', target);
    }
    if (r.edit?.result && r.check?.call > r.edit.result) edge(`${key}.check`, 'started_after', `${key}.edit`);
  }
  if (prior) edge('current', 'declared_parent', 'prior');
  const lesson = await readLesson(dir, row, prior, exists);
  if (lesson) {
    const { embedding, ...annotation } = lesson.card;
    nodes.push({ key: 'candidate', observed: lesson.observed, untrustedAnnotation: annotation });
    edge('candidate', 'based_on', 'prior');
    edge('candidate', 'based_on', 'current');
  }
  return {
    nodes,
    edges,
    limits: [
      'historical_metadata',
      'parent_supplied_by_caller',
      'no_causality_or_scope_verdict',
      'never_execute_annotations',
    ],
  };
}
function similarity(a, b) {
  if (!a || !b || a.space !== b.space || a.values.length !== b.values.length) return null;
  const x = a.values,
    y = b.values;
  return Math.max(-1, Math.min(1, x.reduce((s, n, i) => s + n * y[i], 0) / (Math.hypot(...x) * Math.hypot(...y))));
}
async function search(v, { hash, load, exists, candidate }) {
  const include = v.include ?? [];
  const { tags = [], embedding } = annotation(await json(v.request), true);
  valid(tags.length || embedding);
  valid(
    Array.isArray(include) &&
      include.length <= 15 &&
      include.every((t) => typeof t === 'string' && t.trim() && t.length <= 256)
  );
  const tasks = [v.task, ...include].map(hash);
  requireFact(new Set(tasks).size === tasks.length, 'DUPLICATE_TASK');
  const matches = [];
  let scanned = 0,
    skippedVectors = 0,
    examined = 0;
  for (const [scope, task] of tasks.entries()) {
    const seen = await load(path.join(v.store, `${task}.json`), task);
    for (const row of seen.values()) {
      if (!candidate(seen, row)) continue;
      requireFact(++examined <= 1024, 'SEARCH_LIMIT');
      const lesson = await readLesson(v.store, row, seen.get(row.parent), exists);
      if (!lesson) continue;
      scanned++;
      const concepts = new Set([...lesson.observed, ...(lesson.card.tags || [])]);
      const overlap = tags.filter((t) => concepts.has(t));
      const cosine = similarity(embedding, lesson.card.embedding);
      if (embedding && cosine === null) skippedVectors++;
      if (!overlap.length && !(cosine >= 0.65)) continue;
      const fraction = tags.length ? overlap.length / tags.length : 0;
      const score = tags.length && embedding ? 0.5 * (fraction + Math.max(0, cosine ?? 0)) : (cosine ?? fraction);
      matches.push({
        scope,
        id: row.id,
        parent: row.parent,
        score,
        cosine,
        matched: overlap,
        observed: lesson.observed,
      });
    }
  }
  matches.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return {
    kind: 'memory',
    schemaVersion: 1,
    action: 'search',
    scanned,
    skippedVectors,
    total: matches.length,
    items: matches.slice(0, 3),
    limits: ['candidate_only', 'review_graph_and_verify_sources', 'scope_indexes_unique_request_tasks'],
  };
}
module.exports = { learn, graph, search };
