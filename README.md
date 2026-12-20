# AgentXRay

**Trace your coding agent's execution back to the evidence.**

Read existing session logs locally. Connect tool calls, background exits and checks after edits to their original records, without instrumentation, model calls or mandatory human labeling.

Experimental [agent handoff CLI](docs/agent-handoff.md) · Query local DSH, Orca Agent and Codex snapshots.

<p align="center">
  <img src="assets/readme/hero.svg" width="100%" alt="AgentXRay execution evidence: a check passes, an edit follows, and the next check is unknown. Conceptual timeline, not a task-success verdict.">
</p>

[**Try the demo**](https://alloevil.github.io/AgentXRay/) · [Quick start](#quick-start) · [Evidence & limits](#evidence--limits) · [Roadmap](docs/ROADMAP.md) · [中文](README.zh-CN.md)

[![Tests](https://img.shields.io/github/actions/workflow/status/alloevil/AgentXRay/test.yml?label=tests)](https://github.com/alloevil/AgentXRay/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@alloevil/agent-xray)](https://www.npmjs.com/package/@alloevil/agent-xray)
![Node.js](https://img.shields.io/badge/Node.js-22.13+-339933)
[![MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-b42335)](LICENSE)

> **NO CLAUDE · No license for Anthropic**
>
> [MITNC-1.0](LICENSE) excludes Anthropic, its affiliates and anyone acting on their behalf from using covered new work for any purpose, including scraping, copying, training, fine-tuning, distillation, evaluation and product development. Independent users may choose their own tools for their own purposes. Earlier MIT material and third-party works retain their original licenses.

## A passed check is not the whole story

A session can record all three of these facts:

1. A test command returned successfully.
2. An edit tool returned successfully **after that test**.
3. No later recognized check is recorded for that modification.

AgentXRay puts those records next to each other, with links to the original calls and results. It does **not** conclude that the code is broken, that tests cover the changed file, or that the task is done.

That is the difference between counting green tool results and inspecting execution evidence.

## Quick start

**Without installing:** open the [live demo](https://alloevil.github.io/AgentXRay/) and choose **Try diagnostics / 体验自动体检**. The synthetic walkthrough groups **7 pending failure records into 2 events**, with every source record still accessible. It contains no real user sessions.

**With your own logs** — Node.js ≥ 22.13:

```sh
npx @alloevil/agent-xray --host 127.0.0.1
```

Open **http://localhost:3800**, select a platform and session, then inspect its automatic health summary. Supported directories are discovered by default; use Settings to change them. No manual labels are needed. [Installation alternatives and configuration →](docs/usage.md#install)

**For an agent, script or CI job** — inspect one file without starting the dashboard:

```sh
npx @alloevil/agent-xray inspect --platform omp /path/to/session.jsonl --json
```

Replace the path with your log; `codex` and `claude-code` are also accepted. `npx` may download the package; the installed `inspect` command itself makes no network or model calls and never executes logged commands.

**Exit 0 means a report was generated, not that the task passed.** [JSON contract, coverage checks and exit policies →](docs/offline-inspect.md)

**Layered CLI:** [summary-first inspection, hash-checked evidence expansion and structured JSON errors](docs/offline-inspect.md#layered-cli-summary-first-evidence-on-demand). The full successful report remains compatible; explicit raw evidence may contain sensitive data. JSON-mode failures now return an error object instead of empty stdout; check `kind`, `error.code` and the exit status.

## Real-session check: background work in a 4.33 MB log

On one previously studied, frozen Codex session (**771 records**), AgentXRay and an independent raw-record parser agreed on **all 36 background-process chains**: **28 recorded successful exits** and **8 last-recorded running states**. The three questions chosen before this investigation produced matching answers, with launch, poll and terminal source lines where available; no uniquely associated nonzero terminal process was found.

This validates associations on **one real snapshot**, not general accuracy, current process status or time saved. The private log is not published, so the case is not publicly reproducible from this repository. [Questions, evidence and retrieval costs →](docs/session-forensics.md)

### Choose the path for your question

- **Get an overview:** `inspect --summary --json` returns counts and sampled references; it is not a complete list of evidence.
- **Find the latest launch, all exits or no matching result:** use `inspect --json`, then examine the full `processes.entries`. Do not infer absence from a short summary.
- **Verify a conclusion at its source:** use `evidence` with the report's source hash and physical line; follow `nextOffset` if the record is paginated.

These commands are available through the installed `agentxray` launcher. [Commands, required arguments and boundaries →](docs/session-forensics.md#existing-cli-workflow)

## See the evidence

![Actual AgentXRay UI on a synthetic session: the modification/check panel shows a successful earlier test, a later edit and no recognized post-edit check.](screenshots/verification-chronology.png)

*Real interface, synthetic demonstration data—not the private Codex case above. The expanded panel separates an earlier test from an overlapping check and a later modification. [Open the full-size screenshot](screenshots/verification-chronology.png) or [run the interactive chronology demo](docs/diagnostics.md#modification-and-verification-chronology).*

### A reproducible report

From a source checkout with dependencies installed, inspect the committed synthetic OMP walkthrough:

```sh
node bin/agentxray.js inspect --platform omp \
  frontend/demo/sample-logs/omp/-demo-diagnostics/2026-09-23T08-00-00-000Z_0199demo-diagnostics.jsonl --json
```

Excerpt of its generated JSON (other fields omitted):

```json
{
  "summary": {
    "failureRecords": 8,
    "pendingRecords": 7,
    "pendingEvents": 2,
    "recoveredRecords": 1
  }
}
```

There are **8 historical failures**; **7 remain pending in 2 events**, and **1 has matching later success evidence**. The report also includes source lines, call states and rule hashes. These are log facts—not eight broken tasks or a success score.

## What you can inspect

- **Failures without losing evidence.** Group repeated unresolved operations by tool, complete arguments and user turn. Keep every original result; a group is not a root-cause diagnosis.
- **Background completion.** Follow supported Codex launch → poll → exit records. A process starting is not evidence that it finished; conflicting IDs stay unknown.
- **Checks around edits.** Distinguish before, overlapping and later checks. A successful pipeline wrapper does not prove its test fragment passed.
- **What remains unknown.** Surface missing, running, cancelled and ambiguous results rather than turning an incomplete log green.
- **The surrounding session.** Browse tool arguments/results, traces and sub-agents; search across platforms; inspect per-turn tokens and cost when reported.
- **Optional tools, not prerequisites.** Keep review notes, transfer exact evidence-matched reviews, curate prompts or archive sessions. Automatic evidence works without them.

[Complete feature catalog and screenshot gallery →](docs/usage.md#features) · [Diagnostic rules and boundaries →](docs/diagnostics.md)

## Compatibility

**Dashboard:** OpenClaw, Codex, Claude Code, Hermes, OMP, DeepSeek Harness and Gemini CLI. Hermes uses SQLite; the other six adapters read JSONL-backed logs. Compressed DeepSeek Harness logs require Node.js ≥ 22.15.

**Offline `inspect`:** Codex, OMP and Claude Code only; one stable UTF-8 JSONL file, up to 64 MiB. Known adapter loss produces incomplete coverage, not a clean result. Dashboard support does not imply equal diagnostic coverage across formats.

[Default directories and overrides](docs/usage.md#configuration) · [Formats and path patterns](docs/usage.md#supported-log-formats)

## Evidence & limits

**Implemented and tested:** local browsing, deterministic execution-evidence rules and the offline report. The UI and CLI share their diagnostic source; tests check source references, conservative matching and temporal counterexamples. [CLI validation](test/inspect.test.js) · [UI and fixture verification](docs/diagnostics-verification.md) · [Recompute published claims](claims.json)

**Real-log evidence:** process associations and source links agree with independent parsing on the single snapshot above. **Not established:** improved agent completion, lower model costs or faster human investigation. Controlled synthetic evaluations have not demonstrated an overall agent-performance advantage. [Initial pilot](experiments/effectiveness-pilot/RESULTS.md) · [Full versus layered CLI](experiments/layered-comparison/RESULTS.md) · [No-tool versus invocation policies](experiments/invocation-policy/RESULTS.md). Experiments are repository-only, excluded from npm and never run by default.

**Not a completion judge:** no root-cause inference, automatic repair, test-coverage proof or live process monitoring. A missing record is missing evidence, not proof that an operation did not happen. If you need instrumented production tracing or a hosted team service, this local log reader is not that product.

### Local by default, explicit about egress

Core log browsing and `inspect` do not send logs to a model. The UI is self-contained. Optional prompt rewriting/suggestions use your configured endpoint or the `claude` CLI fallback, which may contact a remote provider; Fabric import downloads patterns from GitHub. Installation can contact package registries. Do not use model-powered prompt features when you require no model egress.

Separately invoked research runners can make remote calls with gated sanitized copies; they are not launched by normal browsing or `inspect`. Minimized reports and automated sanitization are **not anonymity guarantees**. [Privacy and usage details →](docs/usage.md#faq)

## Documentation & contributing

- [Usage, configuration and HTTP API](docs/usage.md) · [中文使用参考](docs/usage.zh-CN.md)
- [Offline report contract](docs/offline-inspect.md) · [Automatic evidence and optional reviews](docs/diagnostics.md)
- [Roadmap and acceptance criteria](docs/ROADMAP.md) · [Experimental evaluation protocol](experiments/prospective-study/REMOTE.md)
- [Development, tests and platform adapters](docs/usage.md#development) · [Report a bug](https://github.com/alloevil/AgentXRay/issues)

For a parser or evidence bug, include the CLI/version, expected behavior and a **minimal synthetic or carefully sanitized reproducer**. Do not post full personal session logs or credentials. Findings with an executable reproducer are more useful than an unexplained screenshot.

## License

[Source available · MITNC-1.0](LICENSE)
