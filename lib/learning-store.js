const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { requireFact } = require('./handoff-input');
const { isText } = require('./learning-review');
const digest = (...x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
function open(file, write = false) {
  requireFact(file && file !== ':memory:', 'INVALID_DATABASE');
  const name = path.resolve(file);
  if (!fs.existsSync(name)) {
    requireFact(write, 'DATABASE_NOT_FOUND');
    try {
      fs.closeSync(fs.openSync(name, 'wx', 0o600));
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  requireFact(fs.lstatSync(name).isFile(), 'INVALID_DATABASE');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(name, { readOnly: !write });
  try {
    db.exec('PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
    const app = db.prepare('PRAGMA application_id').get().application_id;
    if (app === 0 && write) {
      requireFact(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get(), 'INVALID_DATABASE');
      db.exec(`BEGIN IMMEDIATE;
   CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, project TEXT, task TEXT, sha TEXT, platform TEXT, facts TEXT, captured INTEGER, UNIQUE(project,task,sha));
   CREATE TABLE IF NOT EXISTS experiences(id TEXT PRIMARY KEY, project TEXT, task TEXT, before_id TEXT REFERENCES runs(id), after_id TEXT REFERENCES runs(id), context TEXT, card TEXT, model TEXT, tokens INTEGER, embedding TEXT, created INTEGER, UNIQUE(project,task,before_id,after_id));
   CREATE VIRTUAL TABLE IF NOT EXISTS concepts USING fts5(terms,tokenize='unicode61');
   CREATE TABLE IF NOT EXISTS outcomes(seq INTEGER PRIMARY KEY, lesson TEXT REFERENCES experiences(id), project TEXT, task TEXT, run TEXT REFERENCES runs(id), sha TEXT, passed INTEGER, recorded INTEGER, UNIQUE(lesson,task), UNIQUE(lesson,sha));
   CREATE INDEX IF NOT EXISTS scope ON experiences(project);
   PRAGMA application_id=1096307265; PRAGMA user_version=1; COMMIT;`);
    } else
      requireFact(app === 1096307265 && db.prepare('PRAGMA user_version').get().user_version === 1, 'INVALID_DATABASE');
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
function saveRun(db, r) {
  const { id, project, task, sha, platform, facts } = r;
  db.prepare('INSERT INTO runs VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING').run(
    id,
    project,
    task,
    sha,
    platform,
    JSON.stringify(facts),
    Date.now()
  );
  requireFact(db.prepare('SELECT facts FROM runs WHERE id=?').get(id)?.facts === JSON.stringify(facts), 'RUN_CONFLICT');
}
// Whitespace-separated tokens for FTS5, including overlapping Han bigrams.
function words(s) {
  const output = [];
  for (const m of s
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu)) {
    const x = m[0];
    if (/^\p{Script=Han}/u.test(x) && x.length > 1) {
      const chars = [...x];
      for (let i = 0; i + 1 < chars.length; i++) output.push(chars[i] + chars[i + 1]);
    } else if (x.length > 1 && !['the', 'of', 'to', 'for', 'is', 'and', 'in', 'on'].includes(x)) output.push(x);
  }
  return [...new Set(output)];
}
function saveLesson(db, l) {
  const { id, project, task, before, after, context, card, model, tokens, embedding } = l;
  const stmt = db.prepare('INSERT INTO experiences VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING');
  const result = stmt.run(
    id,
    project,
    task,
    before,
    after,
    JSON.stringify(context),
    JSON.stringify(card),
    model,
    tokens,
    JSON.stringify(embedding),
    Date.now()
  );
  if (result.changes) {
    const terms = words([...Object.values(context), card.hypothesis, card.verify, ...card.tags].join(' ')).join(' ');
    db.prepare('INSERT INTO concepts(rowid,terms) VALUES(?,?)').run(result.lastInsertRowid, terms);
  }
  return !!result.changes;
}
function status(db, id) {
  const rows = db.prepare('SELECT passed FROM outcomes WHERE lesson=? ORDER BY seq').all(id);
  let wins = 0,
    good = 0,
    bad = 0;
  for (const row of rows) {
    if (row.passed) {
      wins++;
      good++;
      bad = 0;
    } else {
      bad++;
      good = 0;
    }
  }
  const stage = bad >= 2 ? 'archived' : bad ? 'degraded' : good >= 3 ? 'trusted' : good ? 'validated' : 'candidate';
  return { stage, wins, losses: rows.length - wins };
}
function vector(v) {
  requireFact(
    v &&
      Object.keys(v).length === 2 &&
      isText(v.space, 64) &&
      Array.isArray(v.values) &&
      v.values.length >= 2 &&
      v.values.length <= 4096 &&
      v.values.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6) &&
      Math.hypot(...v.values) > 1e-10,
    'INVALID_VECTOR'
  );
  return v;
}
function cosine(a, b) {
  if (!a || !b || a.space !== b.space || a.values.length !== b.values.length) return null;
  return Math.min(
    1,
    Math.max(
      -1,
      a.values.reduce((sum, x, i) => sum + x * b.values[i], 0) / (Math.hypot(...a.values) * Math.hypot(...b.values))
    )
  );
}
function recall(db, projects, q, embedding, exclude) {
  const keys = words(q).slice(0, 32);
  requireFact(keys.length || embedding, 'EMPTY_QUERY');
  const scopes = projects.map(() => '?').join(',');
  const filter = `e.project IN (${scopes}) AND e.task<>?`;
  const hits = new Map();
  if (keys.length) {
    const results = db
      .prepare(
        `SELECT e.id FROM concepts JOIN experiences e ON e.rowid=concepts.rowid WHERE concepts MATCH ? AND ${filter} ORDER BY bm25(concepts),e.id LIMIT 1000`
      )
      .all(keys.map((k) => `"${k}"`).join(' OR '), ...projects, exclude);
    results.forEach((r, i) => hits.set(r.id, 1 / (i + 1)));
  }
  const rows = db
    .prepare(`SELECT * FROM experiences e WHERE ${filter} ORDER BY id LIMIT 1001`)
    .all(...projects, exclude);
  requireFact(rows.length <= 1000, 'SCOPE_TOO_LARGE');
  const items = [];
  for (const r of rows) {
    const text = hits.get(r.id) ?? 0;
    const sim = cosine(embedding, JSON.parse(r.embedding));
    if (!text && !(sim >= 0.65)) continue;
    const state = status(db, r.id);
    if (['archived', 'degraded'].includes(state.stage)) continue;
    const score = text + (sim >= 0.65 ? sim : 0);
    const card = JSON.parse(r.card);
    items.push({
      id: r.id,
      scope: projects.indexOf(r.project),
      ...state,
      score,
      cosine: sim,
      source: r.model,
      untrusted: { change: JSON.parse(r.context).change, hypothesis: card.hypothesis, verify: card.verify },
    });
  }
  items.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const report = {
    kind: 'recall',
    schemaVersion: 1,
    total: items.length,
    items: items.slice(0, 3),
    limits: ['observed_checks_only', 'do_not_execute_suggestions', 'recheck_scope'],
  };
  while (report.items.length > 1 && Buffer.byteLength(JSON.stringify(report)) >= 4096) report.items.pop();
  return report;
}
module.exports = { digest, open, transaction, saveRun, saveLesson, status, recall, vector };
