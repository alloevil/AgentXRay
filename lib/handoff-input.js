// Only project execution metadata into the shared chronology engine. Never infer
// tool status from arbitrary model text, command output or stream completion.
const zlib = require('node:zlib');
const { InspectError, MAX_BYTES, normalizeRecords } = require('./inspect');
const { scanZstdFrames } = require('./platforms/dsh');

function requireFact(ok, code = 'UNSUPPORTED_RECORD') {
  if (!ok) throw new InspectError(code, code);
}
function unpack(bytes, platform) {
  if (platform !== 'dsh' || bytes.length < 4 || bytes.readUInt32LE(0) !== 0xfd2fb528) return bytes;
  requireFact(zlib.zstdDecompressSync, 'ZSTD_UNAVAILABLE');
  const { frames, tornStart } = scanZstdFrames(bytes);
  requireFact(tornStart === null && frames.length <= 16384, 'INVALID_ZSTD');
  let budget = MAX_BYTES;
  const parts = [];
  for (const { start, end } of frames) {
    requireFact(budget > 0, 'INPUT_TOO_LARGE');
    try {
      const part = zlib.zstdDecompressSync(bytes.subarray(start, end), { maxOutputLength: budget });
      budget -= part.length;
      parts.push(part);
    } catch {
      throw new InspectError('Cannot decode bounded frame', 'INVALID_ZSTD');
    }
  }
  return Buffer.concat(parts);
}

function normalize(bytes, platform) {
  requireFact(bytes.length <= MAX_BYTES, 'INPUT_TOO_LARGE');
  if (platform === 'codex') {
    const normalized = normalizeRecords(bytes, platform);
    const ids = new Map();
    for (const m of normalized.messages) {
      if (m.role === 'toolCall') {
        requireFact(m.toolCallId && !ids.has(m.toolCallId), 'AMBIGUOUS_CALL');
        ids.set(m.toolCallId, true);
      }
      if (m.role === 'toolResult') {
        requireFact(ids.get(m.toolCallId), 'AMBIGUOUS_RESULT');
        ids.set(m.toolCallId, false);
      }
    }
    return normalized;
  }
  const lines = new TextDecoder('utf8', { fatal: true }).decode(unpack(bytes, platform)).split('\n');
  const messages = [],
    lineOf = new Map(),
    calls = new Map(),
    issues = new Set();
  let line = 0,
    header,
    seed = false,
    seq = -1,
    verifier = null;
  function push(m) {
    messages.push(m);
    lineOf.set(m, line);
  }
  function call(id, name, args, channel = 'tool') {
    requireFact(typeof id === 'string' && id && typeof name === 'string' && name);
    requireFact(!calls.has(id), 'AMBIGUOUS_CALL');
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        args = null;
      }
    }
    if (name === 'write_file') name = 'write';
    if (name === 'bash' && !args?.command && !args?.cmd) issues.add('missing_command');
    if (name === 'apply_patch' || name === 'apply_diff') issues.add('unsupported_edit');
    calls.set(id, { name, done: false });
    push({ role: 'toolCall', channel, toolCallId: id, toolName: name, details: args, content: [] });
  }
  function result(id, error, code, status, name) {
    const c = calls.get(id);
    requireFact(c && !c.done && (!name || name === c.name), 'AMBIGUOUS_RESULT');
    c.done = true;
    push({
      role: 'toolResult',
      toolCallId: id,
      toolName: c.name,
      isError: error,
      content: [],
      details: { status, exitCode: code },
    });
  }
  function dsh(r) {
    if (!header) {
      requireFact(
        r.type === 'session' && [3, 4].includes(r.version) && typeof r.isSeeded === 'boolean',
        'UNSUPPORTED_FORMAT'
      );
      header = r;
      seed = r.isSeeded;
      return;
    }
    requireFact(r.type !== 'session', 'MIXED_SESSION');
    if (r.type === 'session/end-seed') {
      requireFact(header.isSeeded, 'AMBIGUOUS_SEED');
      messages.length = 0;
      lineOf.clear();
      calls.clear();
      issues.clear();
      seed = false;
      return;
    }
    if (seed) return;
    if (r.seq !== undefined) {
      requireFact(Number.isSafeInteger(r.seq) && r.seq > seq, 'AMBIGUOUS_ORDER');
      seq = r.seq;
    }
    const d = r.data;
    if (r.type === 'user/message') push({ role: 'user', content: [] });
    if (r.type === 'tool/call') call(d.callId, d.name, d.arguments);
    else if (r.type === 'tool/result') {
      const m = d.message;
      const blocks = (m.content || []).filter((b) => b.type === 'tool-result');
      const ids = [m.source?.callId, m.toolCallId, ...blocks.map((b) => b.toolCallId)].filter(Boolean);
      requireFact(new Set(ids).size === 1, 'AMBIGUOUS_RESULT');
      const flag = header.version === 4 ? m.isError : blocks[0]?.isError;
      const failed = !!d.error || m.isError === true || blocks.some((b) => b.isError === true);
      const code = d.meta?.exitCode;
      if (d.meta?.timedOut || d.meta?.aborted || d.meta?.signal) issues.add('interrupted_result');
      result(
        ids[0],
        failed ? true : flag === false ? false : undefined,
        Number.isSafeInteger(code) ? code : null,
        failed ? 'failed' : flag === false ? 'completed' : 'unknown'
      );
    }
  }
  function orca(r) {
    requireFact(r.version === '1' && typeof r.run_id === 'string' && r.run_id, 'UNSUPPORTED_FORMAT');
    if (!header) header = r;
    requireFact(header.run_id === r.run_id, 'MIXED_SESSION');
    requireFact(Number.isSafeInteger(r.seq) && r.seq > seq, 'AMBIGUOUS_ORDER');
    seq = r.seq;
    const p = r.payload;
    if (r.type === 'turn.started') push({ role: 'user', content: [] });
    if (r.type === 'tool.call.requested') call(p.id, p.name, p.raw_arguments);
    if (r.type === 'tool.call.completed') {
      requireFact(typeof p.name === 'string' && p.name && typeof p.status === 'string');
      if (p.status === 'completed' && p.error) issues.add('conflicting_status');
      const known = p.terminal_source == null || p.terminal_source === 'observed';
      const failed = ['failed', 'denied', 'not_implemented'].includes(p.status) || !!p.error;
      const done = known && p.status === 'completed';
      result(
        p.id,
        failed ? true : done ? false : undefined,
        done && Number.isInteger(p.exit_code) ? p.exit_code : null,
        known ? p.status : 'unknown',
        p.name === 'write_file' ? 'write' : p.name
      );
    }
    if (r.type === 'verification.started') {
      requireFact(!verifier && typeof p.command === 'string', 'AMBIGUOUS_VERIFIER');
      verifier = { id: `verifier:${line}`, command: p.command };
      call(verifier.id, 'bash', { command: p.command }, 'verifier');
    }
    if (r.type === 'verification.completed') {
      requireFact(verifier && verifier.command === p.command, 'AMBIGUOUS_VERIFIER');
      requireFact(typeof p.success === 'boolean' && (!p.success || p.exit_code === 0), 'CONFLICTING_VERIFIER');
      result(verifier.id, !p.success, p.exit_code, 'completed');
      verifier = null;
    }
  }
  for (const raw of lines) {
    line++;
    if (!raw.trim()) continue;
    const r = JSON.parse(raw);
    requireFact(typeof r?.type === 'string');
    if (platform === 'dsh') dsh(r);
    else orca(r);
  }
  requireFact(header && !seed, 'UNSUPPORTED_FORMAT');
  const session = platform === 'dsh' ? header.id : header.run_id;
  return {
    messages,
    lineOf,
    session: typeof session === 'string' && session.trim() ? session : null,
    coverage: { issues: [...issues] },
  };
}
module.exports = { normalize, requireFact };
