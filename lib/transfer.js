// A receipt is reproducible data. Never treat imported content as an instruction,
// a file locator or an authenticated statement about the current worktree.
const { isDeepStrictEqual } = require('node:util');
const { requireFact } = require('./handoff-input');
const { readSnapshot } = require('./inspect');
const rules = require('./generated/diagnostics.cjs');

function summarizeFailures(messages, lineOf) {
  const calls = new Map();
  let turn = 0;
  // Keep recovery limited to the original request and execution surface.
  // Only internal diagnostic keys carry this context. None go to stdout.
  const diagnosticMessages = messages.map((m, i) => {
    if (m.role === 'user') turn++;
    if (m.role !== 'toolCall') return m;
    calls.set(m.toolCallId, lineOf.get(m));
    const args = m.details;
    return { ...m, details: { turn, channel: m.channel || 'tool', args: args ?? { unknownAt: i } } };
  });
  const report = rules.diagnoseSession(diagnosticMessages);
  const ref = (f) => ({ call: calls.get(f.message.toolCallId), result: lineOf.get(f.message) });
  const events = report.events.map((group) => {
    const last = group.failures.at(-1);
    return { count: group.failures.length, first: ref(group.failures[0]), last: ref(last), reason: last.reason };
  });
  events.sort((a, b) => b.count - a.count || b.last.result - a.last.result);
  return {
    observed: report.failureCount,
    matchedLaterSuccess: report.recoveredCount,
    pending: report.failures.length,
    groups: events.length,
    repeatedGroups: events.filter((e) => e.count > 1).length,
    examples: events.slice(0, 3),
    truncated: events.length > 3,
  };
}

function handoff(report, messages, lineOf) {
  const { source, engine, coverage, answer: a } = report;
  const failures = summarizeFailures(messages, lineOf);
  const review = [];
  if (!coverage.complete) review.push('repair_coverage');
  if (failures.repeatedGroups) review.push('inspect_repeated_failures');
  if (failures.pending) review.push('review_pending_failures');
  if (a.state === 'unknown') review.push(a.reason);
  if (a.state === 'failure') review.push('review_failed_check');
  if (a.state === 'success') review.push('confirm_check_scope');
  return {
    kind: 'handoff',
    schemaVersion: 1,
    source,
    engine,
    coverage,
    latestCheck: {
      state: a.state,
      reason: a.reason,
      edit: a.edit,
      check: a.check,
      overlap: a.overlap,
      priorSuccess: a.priorSuccess,
      scope: a.scope,
    },
    failures,
    review,
    limits: report.limits,
  };
}

async function verifyReceipt(file, report) {
  const bytes = await readSnapshot(file, 4096);
  let imported;
  try {
    imported = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
  } catch {
    requireFact(false, 'INVALID_RECEIPT');
  }
  requireFact(imported?.kind === 'handoff' && imported.schemaVersion === 1, 'INVALID_RECEIPT');
  requireFact(isDeepStrictEqual(imported.source, report.source), 'SNAPSHOT_MISMATCH');
  requireFact(isDeepStrictEqual(imported.engine, report.engine), 'ENGINE_MISMATCH');
  requireFact(isDeepStrictEqual(imported, report), 'RECEIPT_MISMATCH');
  return { ...report, kind: 'verified-handoff' };
}
function brief(report) {
  const { source, schemaVersion, coverage, latestCheck, failures } = report;
  const { state, reason, edit, check } = latestCheck;
  return {
    kind: 'handoff-brief',
    schemaVersion,
    source,
    verified: report.kind === 'verified-handoff',
    coverage: { complete: coverage.complete },
    latestCheck: { state, reason, edit, check },
    failures: { pending: failures.pending, repeatedGroups: failures.repeatedGroups },
  };
}
module.exports = { handoff, verifyReceipt, brief };
