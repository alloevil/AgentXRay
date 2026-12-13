# Agent handoff · 交接查询预览

在本地用 Node.js 22.15+ 或 24 运行以下命令。仅使用 query 和 capabilities 时无需安装依赖、启动服务或提供模型密钥。仓库中的 inspect 和 evidence 命令继续使用原有平台列表。

```sh
node bin/agentxray.js capabilities --json
node bin/agentxray.js query --platform dsh --input test/fixtures/handoff/dsh.jsonl --json
node bin/agentxray.js query --platform orca --input test/fixtures/handoff/orca.jsonl --json
node --test test/handoff.test.js
```

**预期**　DSH 示例的工具没有报告错误，但日志未记录明确退出码。返回 unknown 和 insufficient_outcome。Orca 示例的独立验证成功，同时保留之前一次失败。两个示例都经过裁剪和脱敏。

## 给接手 Agent 的操作说明

1. 从任务中取得明确授权的单个快照和来源平台。先查询 capabilities。仅在交接、中断或结果有疑问时调用。不要扫描其他会话。
2. 调用 query，默认问题为 latest-verification。检查 kind、schemaVersion、退出码、coverage.complete 和 answer。退出 0 只表示报告已生成且通过当前覆盖检查。**禁止直接用命令退出码判断工作是否完成。**
3. 查看 answer.edit、check、priorSuccess、overlap 和 lastFailure。call/result 是从 1 开始的 JSONL 行号，压缩输入使用解压后的行号。sha256 绑定原始文件字节。相同内容经重新压缩也必须重新查询。
4. 如需核对某次检查，给同一条命令追加 `--question check-outcome --line N --sha256 HASH`。N 取检查调用行号，例如 answer.lastFailure.call。HASH 取 source.sha256。新快照不得沿用旧行号。引用只返回结构化元数据。
5. 报告观察到的检查结果、与修改的时序及尚缺证据。unknown 时按原因核对，不盲目重试。未明确关联的工作区、后续变更和测试覆盖均需另行确认。

## Agent integration contract

Call the CLI on demand with an explicit local snapshot. Validate the [JSON response](handoff.schema.json). Each stdout response is one JSON document up to 4096 bytes. Exit 1 indicates an error envelope or an incomplete report. Logs stay local. No prompt, command body, tool output or source path is returned. No automatic session discovery, network access, writes, model calls or command replay.

| Platform | Accepted source | Limits |
| --- | --- | --- |
| dsh | DeepSeek Harness persisted v3/v4 session JSONL, plain or concatenated Zstandard frames | Excludes inherited records before the final seed boundary. No SQLite, v0–2 or headless stdout support. Shell tool completion alone leaves the exit outcome unknown. |
| orca | @blade-ai/orca exec --output-format jsonl, envelope version "1" | One run per file. Reads tool requests, outcomes and explicit verifier pairs. Excludes local TUI histories, Orca ADE and unrelated orchestrators. |
| codex | response_item JSONL accepted by the existing normalizer | Uses the shared command classifier. Unclassified patches can force incomplete coverage. |

Reads one stable regular file up to 64 MiB. DSH also limits decoded size to 64 MiB. Torn Zstandard tails, ambiguous references and unknown format versions fail closed. Coverage applies to supported projections only. Unrecognized event kinds can be skipped. Shell side effects and arbitrary test scripts are outside the recognized set. Prior failures may concern a different check. No output proves repository correctness.

### Smoke test provenance

Linux, Node 24.24.0. Installed @deepseek-ai/dsh 0.2.2-rc.5 and @blade-ai/orca 0.5.34 in temporary workspaces. A local scripted HTTP endpoint produced deterministic tool requests. DSH invoked query via bash on an Orca stream. An explicitly configured Orca verifier invoked query on a DSH v4 multi-frame snapshot. The verifier succeeded at reading the report, which itself reported an unknown test outcome. The Orca sandbox could not run the earlier shell request on this host. That failed operation is retained in the sample. This exercise checks transport and parsing only. Autonomous tool selection, real-model decision quality, Windows execution and Token savings remain unmeasured.

References: [DSH persistence](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-persistence-jsonl) · [Orca CLI](https://orcaagent.dev/docs/) · [event schema inspected](https://github.com/echoVic/risso/blob/fbdefc4ac6839cd550e693ec18052b549b04ee79/crates/orca-core/src/event_schema.rs).
