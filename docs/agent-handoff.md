# AgentXRay · 跨 Agent 交接

把一次中断的执行交给另一个 Agent。默认只读单个指定快照，无需模型、服务器、网络或 npm 依赖。建议使用 Node.js 22.15+ 或 24。这里的 Orca 指 @blade-ai/orca 的 exec 事件流。

## 两分钟跑通交接

在解压目录或源码根目录运行。示例使用经过裁剪的 Orca 日志。

```sh
node bin/agentxray.js handoff --platform orca --input test/fixtures/handoff/orca.jsonl --brief
```

最后一次检查在第 5 行启动、第 6 行成功。第 3–4 行的普通工具失败仍需复核。两个操作的命令相同，执行通道不同。接手方应同时读取 `latestCheck.state` 和 `failures.pending`。

**保存与复核**　交出方生成完整报告，接手方用同一快照重算。请使用新文件名，重定向会覆盖同名文件。Windows PowerShell 5.1 可在 cmd.exe 中运行下面的重定向，确保文件为 UTF-8。

```sh
node bin/agentxray.js handoff --platform orca --input test/fixtures/handoff/orca.jsonl --json > orca-receipt.json
node bin/agentxray.js handoff --platform orca --input test/fixtures/handoff/orca.jsonl --verify orca-receipt.json --brief
```

`verified: true` 只表示重算结果和报告一致。双方仍须用可信渠道确认来源和当前代码版本。若输入和报告都被替换，仅比较二者不能验证身份。可额外传入独立取得的 `--sha256 HASH`。只接受完整原始报告作为 --verify 的输入。精简输出用于节省上下文，不能当作完整报告导入。

**在自动化中使用**　让程序先判定证据，模型负责解释。以下示例缺少退出码，启用严格选项后应退出 2。

```sh
node bin/agentxray.js handoff --platform dsh --input test/fixtures/handoff/dsh.jsonl --brief --require-observed-success
```

| 退出码 | 默认模式 | 加 --require-observed-success |
| --- | --- | --- |
| 0 | 成功生成报告，即便结果未知 | 最近一次已识别的修改后检查有明确成功记录，且未匹配到后续成功的失败数为零 |
| 1 | 输入无效、覆盖不完整或复核失败 | 同左，优先于 2 |
| 2 | 不使用 | 没有明确的检查成功记录，或仍有未确认解决的失败 |

任何退出码都不能证明代码正确、所有后台任务结束、检查覆盖全部改动或实际工作区没有变化。严格选项只约束已识别的最后一次检查和未解决失败，其他挂起操作需另查。

## Agent 接入

```sh
node bin/agentxray.js guide
node bin/agentxray.js guide --format skill
```

第一条打印按需调用指引。第二条将含元数据的 Markdown 输出到标准输出，供支持这种格式的宿主导入。不会改写宿主配置或自动安装。脚本集成时传递独立参数，禁止将日志正文拼接进 Shell 命令。

**失败分析**　同一次用户请求、相同工具、参数和执行通道才可能合并。后续成功必须在失败记录之后发起。仅表明后来有匹配成功，不能证明故障原因消失。展示最多三组未解决失败，每组保留首次、末次引用、次数和原因。若有更多，truncated 为 true，计数仍包含全部组。未记录明确命令退出码时，工具返回本身不证明命令成功。

## 定向查询

在本地用 Node.js 22.15+ 或 24 运行以下命令。仅使用 query 和 capabilities 时无需安装依赖、启动服务或提供模型密钥。仓库中的 inspect 和 evidence 命令继续使用原有平台列表。

```sh
node bin/agentxray.js capabilities --json
node bin/agentxray.js query --platform dsh --input test/fixtures/handoff/dsh.jsonl --json
node bin/agentxray.js query --platform orca --input test/fixtures/handoff/orca.jsonl --json
node --test test/handoff.test.js test/transfer.test.js
```

**预期**　DSH 示例的工具没有报告错误，但日志未记录明确退出码。返回 unknown 和 insufficient_outcome。Orca 示例的独立验证成功，同时保留之前一次失败。两个示例都经过裁剪和脱敏。

## 给接手 Agent 的操作说明

1. 从任务中取得明确授权的单个快照和来源平台。先查询 capabilities。仅在交接、中断或结果有疑问时调用。不要扫描其他会话。
2. 调用 query，默认问题为 latest-verification。检查 kind、schemaVersion、退出码、coverage.complete 和 answer。退出 0 只表示报告已生成且通过当前覆盖检查。**禁止直接用命令退出码判断工作是否完成。**
3. 查看 answer.edit、check、priorSuccess、overlap 和 lastFailure。call/result 是从 1 开始的 JSONL 行号，压缩输入使用解压后的行号。sha256 绑定原始文件字节。相同内容经重新压缩也必须重新查询。
4. 如需核对某次检查，给同一条命令追加 `--question check-outcome --line N --sha256 HASH`。N 取检查调用行号，例如 answer.lastFailure.call。HASH 取 source.sha256。新快照不得沿用旧行号。引用只返回结构化元数据。
5. 报告观察到的检查结果、与修改的时序及尚缺证据。unknown 时按原因核对，不盲目重试。未明确关联的工作区、后续变更和测试覆盖均需另行确认。

## Agent integration contract

Call the CLI on demand with an explicit local snapshot. Validate the [JSON response](handoff.schema.json). Each query, capabilities or handoff stdout response is one JSON document up to 4096 bytes. Exit 1 indicates an error envelope or an incomplete report. Logs stay local. No prompt, command body, tool output or source path is returned. No automatic session discovery, network access, writes, model calls or command replay.

| Platform | Accepted source | Limits |
| --- | --- | --- |
| dsh | DeepSeek Harness persisted v3/v4 session JSONL, plain or concatenated Zstandard frames | Excludes inherited records before the final seed boundary. No SQLite, v0–2 or headless stdout support. Shell tool completion alone leaves the exit outcome unknown. |
| orca | @blade-ai/orca exec --output-format jsonl, envelope version "1" | One run per file. Reads tool requests, outcomes and explicit verifier pairs. Excludes local TUI histories, Orca ADE and unrelated orchestrators. |
| codex | response_item JSONL accepted by the existing normalizer | Uses the shared command classifier. Unclassified patches can force incomplete coverage. |

Reads one stable regular file up to 64 MiB. DSH also limits decoded size to 64 MiB. Torn Zstandard tails, ambiguous references and unknown format versions fail closed. Coverage applies to supported projections only. Unrecognized event kinds can be skipped. Shell side effects and arbitrary test scripts are outside the recognized set. Prior failures may concern a different check. No output proves repository correctness.

### Smoke test provenance

Linux, Node 24.24.0. Installed @deepseek-ai/dsh 0.2.2-rc.5 and @blade-ai/orca 0.5.34 in temporary workspaces. A local scripted HTTP endpoint produced deterministic tool requests. DSH invoked query via bash on an Orca stream. An explicitly configured Orca verifier invoked query on a DSH v4 multi-frame snapshot. The verifier succeeded at reading the report, which itself reported an unknown test outcome. The Orca sandbox could not run the earlier shell request on this host. That failed operation is retained in the sample. This exercise checks transport and parsing only. Autonomous tool selection, real-model decision quality, Windows execution and Token savings remain unmeasured.

References: [DSH persistence](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-persistence-jsonl) · [Orca CLI](https://orcaagent.dev/docs/) · [event schema inspected](https://github.com/echoVic/risso/blob/fbdefc4ac6839cd550e693ec18052b549b04ee79/crates/orca-core/src/event_schema.rs).

### Verified transfer smoke test

A second run used the same source snapshots and two newly generated receipts. DSH called handoff via Bash with the Orca receipt and observed verified=true, a successful final check and one pending failure. The Orca verifier recomputed the DSH receipt with --require-observed-success, observed verified=true and unknown, and returned 2. The check remained unconfirmed as intended. CLI orchestration used scripted model responses. A separate [local model pilot](../experiments/handoff-local/README.md) checks how a small model interprets these facts.
