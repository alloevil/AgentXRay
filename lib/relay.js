const { requireFact } = require('./handoff-input');
const { brief } = require('./transfer');

// Call order is local to a snapshot. Never infer order across clients from clocks.
function timelinePage(report, chronology, evidence, after = '0') {
  requireFact(/^(0|[1-9]\d*)$/.test(after), 'INVALID_REFERENCE');
  const rows = [];
  function append(kind, op) {
    const { call, result } = evidence(op);
    const state = ['success', 'failure'].includes(op.state) ? op.state : 'unknown';
    rows.push({ kind, call, result, state });
  }
  for (const m of chronology.modifications) append('edit', m.operation);
  for (const c of chronology.checks) append('check', c);
  rows.sort((a, b) => a.call - b.call);
  requireFact(
    rows.every((r, i) => Number.isSafeInteger(r.call) && (!i || rows[i - 1].call !== r.call)),
    'AMBIGUOUS_ORDER'
  );
  const cursor = Number(after);
  const offset = cursor === 0 ? 0 : rows.findIndex((r) => r.call === cursor) + 1;
  requireFact(!cursor || offset, 'INVALID_REFERENCE');
  const items = rows.slice(offset, offset + 16);
  const nextAfter = offset + items.length < rows.length ? items.at(-1).call : null;
  const { schemaVersion, source, engine, coverage, limits } = report;
  return { kind: 'timeline', schemaVersion, source, engine, coverage, items, nextAfter, total: rows.length, limits };
}

function relay(sender, to, receiver) {
  requireFact(sender.kind === 'verified-handoff', 'INVALID_RECEIPT');
  requireFact(
    ['dsh', 'orca'].includes(to) && ['dsh', 'orca'].includes(sender.source.platform) && sender.source.platform !== to,
    'INVALID_ROUTE'
  );
  const stages = receiver ? [sender, receiver] : [sender];
  const review = stages.map((s) => [
    ...s.review,
    ...(s.coverage.unclassifiedShellCalls ? ['inspect_unclassified_shell'] : []),
  ]);
  const coverage = { complete: stages.every((s) => s.coverage.complete) };
  const blockers = review.flatMap((reasons, i) =>
    reasons.filter((r) => r !== 'confirm_check_scope').map((reason) => ({ stage: i, reason }))
  );
  return {
    kind: 'relay',
    schemaVersion: 1,
    to,
    engine: sender.engine,
    coverage,
    stages: stages.map(brief),
    blockers,
    next: !coverage.complete
      ? 'repair_coverage'
      : blockers.length
        ? 'inspect_evidence'
        : receiver
          ? 'compare_check_scope'
          : 'confirm_workspace',
    limits: [
      'caller_supplied_order',
      'workspace_and_task_identity_unverified',
      'no_cross_session_failure_resolution',
      'no_completion_verdict',
    ],
  };
}
module.exports = { relay, timelinePage };
