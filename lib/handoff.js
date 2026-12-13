const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const { readSnapshot, InspectError } = require('./inspect');
const { normalize, requireFact } = require('./handoff-input');
const rules = require('./generated/diagnostics.cjs');
const { handoff, verifyReceipt, brief } = require('./transfer');
const capabilities = {
  commands: [
    'query',
    'handoff',
    'guide',
    'timeline',
    'relay',
    'memory',
    'capture',
    'recall',
    'feedback',
    'learn-show',
    'learn-report',
    'skill-draft',
    'mcp',
  ],
  learning: {
    storage: 'sqlite',
    network: 'opt_in_live_review',
    model: 'deepseek-flash',
    textOutputs: ['skill-draft', 'learn-report --html'],
  },
  memoryActions: ['record', 'list', 'trace', 'verify', 'graph', 'learn', 'search'],
  timelinePageSize: 16,
  relayRoutes: [
    ['dsh', 'orca'],
    ['orca', 'dsh'],
  ],
  handoffOptions: ['--brief', '--verify', '--sha256', '--require-observed-success'],
  kind: 'capabilities',
  schemaVersion: 1,
  platforms: {
    dsh: { versions: [3, 4], format: 'session.jsonl', zstd: !!require('node:zlib').zstdDecompressSync },
    orca: { versions: ['1'], format: '@blade-ai/orca exec JSONL' },
    codex: { format: 'response_item JSONL' },
  },
  questions: ['latest-verification', 'check-outcome'],
  maxResponseBytes: 4096,
  rawContent: false,
};
function query(bytes, { platform, question = 'latest-verification', line, sha256, after }, transfer = false) {
  requireFact(Object.hasOwn(capabilities.platforms, platform), 'UNSUPPORTED_PLATFORM');
  requireFact(capabilities.questions.includes(question), 'UNKNOWN_QUESTION');
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== undefined) requireFact(sha256 === hash, 'SNAPSHOT_MISMATCH');
  const specific = question === 'check-outcome';
  requireFact(specific ? sha256 && /^[1-9]\d*$/.test(String(line)) : line === undefined, 'INVALID_REFERENCE');
  const { messages, lineOf, coverage, session } = normalize(bytes, platform);
  const c = rules.analyzeVerificationChronology(messages);
  const latest = c.modifications.reduce(
    (prev, row) => (!prev || row.operation.resultIndex > prev.operation.resultIndex ? row : prev),
    null
  );
  const at = (op) => lineOf.get(op?.callMessage);
  const evidence = (op) => (op ? { call: at(op), result: lineOf.get(op.resultMessage) ?? null } : null);
  let check = latest?.latestLater?.operation;
  if (specific) {
    const matches = c.checks.filter((o) => at(o) === Number(line));
    requireFact(matches.length === 1, 'INVALID_REFERENCE');
    check = matches[0];
  }
  const issues = new Set(coverage.issues.map((i) => (typeof i === 'string' ? i : i.kind)));
  if (c.unclassifiedModificationCalls) issues.add('unclassified_edit');
  if (c.unconfirmedModifications) issues.add('unconfirmed_edit');
  if (latest?.latestOrderAmbiguous) issues.add('ambiguous_order');
  const later = latest?.laterChecks || [];
  const failures = later.filter((x) => x.operation.state === 'failure');
  const reasons = {
    'no-result': 'terminal_result_missing',
    running: 'last_observed_running',
    unknown: 'insufficient_outcome',
    cancelled: 'cancelled',
  };
  let state = 'unknown',
    reason;
  if (issues.size) reason = 'coverage_incomplete';
  else if (!specific && !latest) reason = 'no_recognized_edit';
  else if (!check) reason = latest.overlappingChecks.length ? 'overlap_only' : 'no_later_recognized_check';
  else if (['success', 'failure'].includes(check.state)) {
    state = check.state;
    reason = 'recorded_check_outcome';
  } else reason = reasons[check.state] || 'insufficient_outcome';
  const answer = {
    state,
    reason,
    edit: evidence(latest?.operation),
    check: evidence(check),
    relation:
      !check || !latest
        ? 'unknown'
        : later.some((x) => x.operation === check)
          ? 'started_after_edit'
          : latest.overlappingChecks.some((x) => x.operation === check)
            ? 'overlap'
            : check.resultIndex !== null && check.resultIndex < latest.operation.callIndex
              ? 'before_edit'
              : 'unknown',
    toolReportedError: typeof check?.resultMessage?.isError === 'boolean' ? check.resultMessage.isError : null,
    priorSuccess: evidence(latest?.priorSuccess?.operation),
    overlap: evidence(latest?.overlappingChecks.at(-1)?.operation),
    laterChecks: later.length,
    laterFailures: failures.length,
    lastFailure: evidence(failures.at(-1)?.operation),
    scope: later.find((x) => x.operation === check)?.scope ?? 'unknown',
  };
  const report = {
    kind: 'query',
    schemaVersion: 1,
    question,
    source: { platform, sha256: hash },
    engine: { version: require('../package.json').version, rulesSha256: rules.rulesSha256 },
    coverage: { complete: issues.size === 0, issues: [...issues], unclassifiedShellCalls: c.unclassifiedShellCalls },
    answer,
    limits: ['recognized_operations_only', 'no_task_or_file_coverage_verdict'],
  };
  if (transfer === 'timeline') {
    requireFact(sha256, 'INVALID_REFERENCE');
    return require('./relay').timelinePage(report, c, evidence, after);
  }
  if (transfer === 'capture') return { report: handoff(report, messages, lineOf), session };
  return transfer ? handoff(report, messages, lineOf) : report;
}
async function main([cmd, ...args]) {
  try {
    if (args.includes('--help')) {
      console.log(
        'agentxray capabilities --json\nagentxray memory record --store DIR --task KEY --platform PLATFORM --input FILE --verify RECEIPT [--parent ID]\nagentxray memory list --store DIR --task KEY [--filter all|failures|candidates] [--after ID]\nagentxray memory graph --store DIR --task KEY --id ID\nagentxray memory learn --store DIR --task KEY --id ID --input FILE --prior-input FILE [--card JSON_FILE]\nagentxray memory search --store DIR --task KEY --request JSON_FILE [--include KEY ...]\nagentxray memory trace --store DIR --task KEY --id ID\nagentxray memory verify --store DIR --task KEY --id ID --input FILE\nagentxray timeline --platform PLATFORM --input FILE --sha256 HASH [--after CALL] --json\nagentxray relay --platform dsh|orca --input FILE --verify RECEIPT --to orca|dsh [--next-input FILE --next-sha256 HASH] --json\nagentxray handoff --platform dsh|orca|codex --input FILE [--verify RECEIPT] [--sha256 HASH] [--brief] [--require-observed-success] --json\nagentxray query --platform dsh|orca|codex --input FILE [--question latest-verification | --question check-outcome --line N --sha256 HASH] --json'
      );
      return;
    }
    if (cmd === 'memory') {
      const result = await require('./memory').memory(args, query);
      const output = JSON.stringify(result);
      requireFact(Buffer.byteLength(output) + 1 <= 4096, 'OUTPUT_TOO_LARGE');
      console.log(output);
      return;
    }
    if (cmd === 'guide') {
      const { values } = parseArgs({ args, options: { format: { type: 'string', default: 'text' } } });
      requireFact(['text', 'skill'].includes(values.format), 'INVALID_ARGUMENTS');
      process.stdout.write(require('./agent-guide').guide(values.format));
      return;
    }
    const { values: v, tokens } = parseArgs({
      args,
      tokens: true,
      options: {
        json: { type: 'boolean' },
        ...(cmd === 'handoff' ? { brief: { type: 'boolean' }, 'require-observed-success': { type: 'boolean' } } : {}),
        ...(cmd !== 'capabilities'
          ? Object.fromEntries(
              (cmd === 'relay'
                ? ['platform', 'input', 'verify', 'to', 'next-input', 'next-sha256']
                : cmd === 'timeline'
                  ? ['platform', 'input', 'sha256', 'after']
                  : cmd === 'handoff'
                    ? ['platform', 'input', 'verify', 'sha256']
                    : ['platform', 'question', 'input', 'line', 'sha256']
              ).map((k) => [k, { type: 'string' }])
            )
          : {}),
      },
    });
    requireFact(tokens.length === Object.keys(v).length, 'INVALID_ARGUMENTS');
    let report = capabilities;
    if (cmd !== 'capabilities') {
      requireFact(v.input && v.platform, 'INVALID_ARGUMENTS');
      requireFact(Object.hasOwn(capabilities.platforms, v.platform), 'UNSUPPORTED_PLATFORM');
      if (cmd === 'relay') {
        requireFact(
          v.verify &&
            v.to &&
            Boolean(v['next-input']) === Boolean(v['next-sha256']) &&
            v['next-input'] !== '' &&
            v['next-sha256'] !== '',
          'INVALID_ARGUMENTS'
        );
        requireFact(
          capabilities.relayRoutes.some(([a, b]) => a === v.platform && b === v.to),
          'INVALID_ROUTE'
        );
      }
      report = query(
        await readSnapshot(v.input),
        v,
        cmd === 'timeline' ? 'timeline' : cmd === 'handoff' || cmd === 'relay'
      );
      if (v.verify !== undefined) report = await verifyReceipt(v.verify, report);
      if (cmd === 'relay') {
        const next = v['next-input']
          ? query(await readSnapshot(v['next-input']), { platform: v.to, sha256: v['next-sha256'] }, true)
          : null;
        report = require('./relay').relay(report, v.to, next);
        if (report.blockers.length) process.exitCode = 2;
      }
      if (!report.coverage.complete) process.exitCode = 1;
      else if (v['require-observed-success'] && (report.latestCheck.state !== 'success' || report.failures.pending > 0))
        process.exitCode = 2;
      if (v.brief) report = brief(report);
    }
    const output = JSON.stringify(report);
    requireFact(Buffer.byteLength(output) + 1 <= 4096, 'OUTPUT_TOO_LARGE');
    console.log(output);
  } catch (e) {
    const code =
      e instanceof InspectError
        ? e.code
        : e.code?.startsWith('ERR_PARSE_ARGS')
          ? 'INVALID_ARGUMENTS'
          : 'INVALID_RECORD';
    process.exitCode = 1;
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'error', error: { code } }));
  }
}
module.exports = { query, main };
