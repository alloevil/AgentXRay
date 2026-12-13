# AgentXRay · 跨会话执行记忆

Agent 可在本机按任务检索历史失败，沿明确的交接关系追查原始证据。支持 DSH、Orca 和 Codex 的离线快照。无需 API Key。

## 快速体验

在根目录用 Node.js 24 运行。演示创建临时目录，跨进程写入、筛选、追溯和复核两份合成记录，完成后自动清理。

```sh
node experiments/memory/demo.cjs
npm test
```

示例中 Orca 有一次未解决的工具失败，随后验证器通过。DSH 在另一会话中报告检查通过。程序将 DSH 列为可复查的后续记录，同时保留 Orca 的失败。由接手者核对是否为同一工作区、相同检查和相同问题。原始日志正文、命令、文件路径和模型回答均不进入记忆。

## 接入

选择受信任的本地专用目录和稳定任务键，例如项目名加 issue 编号。下面的演练会写入当前目录，建议在新的解压目录执行。

```sh
node bin/agentxray.js handoff --platform orca --input test/fixtures/handoff/orca.jsonl --json > orca-receipt.json
node bin/agentxray.js memory record --store ./history --task demo-42 --platform orca --input test/fixtures/handoff/orca.jsonl --verify orca-receipt.json
node bin/agentxray.js memory list --store ./history --task demo-42 --filter failures
```

用上一条返回的记录 id 替换 ID。下一次记录可传 --parent ID 指定前序，支持从同一节点分支。每个快照在同一任务内仅收录一次，不能通过重复导入改变前序。

```sh
node bin/agentxray.js memory trace --store ./history --task demo-42 --id ID
node bin/agentxray.js memory verify --store ./history --task demo-42 --id ID --input test/fixtures/handoff/orca.jsonl
node bin/agentxray.js memory list --store ./history --task demo-42 --filter candidates
```

- list 按写入顺序倒序，每页 5 条，续页加 --after nextAfter。failures 查最近检查失败或仍有未解决失败的会话。candidates 只看显式相连的两条记录，要求前一条有失败、后一条检查成功且无待处理失败，两者规则摘要相同、覆盖完整且无未分类 shell 调用。
- trace 从指定节点沿 parent 回溯，每页最多 5 条。用 nextId 作为下一次的 --id。edit、check 和 failureExample 指向对应快照中的调用行及结果行，从 1 开始。failureExample 只提供代表性示例。用 timeline 加 --sha256 查看更多。
- verify 需要调用方重新提供原始快照。reproduced 只说明摘要可以复现。memory 退出码 0 仅代表命令执行成功。complete 为 false 时优先调查覆盖缺口。
- 每任务 4 MiB 上限，文件名为任务键的 SHA-256。并发写入遇到 STORE_BUSY 请稍后重试。若进程异常终止，确认该任务已无写入进程后再清理残留的 .json.lock 目录。每次写入会重写该任务文件。
- 哈希链可检测普通修改，无法防止完整重写或尾部回滚。任务键的哈希不提供加密保护。目录应由调用方控制，避免使用公共可写目录。原始快照和回执由调用方保管。候选记录不能证明因果，也不能自动授权重跑命令。

## 后续验收

优先绑定工作区版本、未提交差异和检查范围，再评测历史经验是否能减少重复失败。使用 DeepSeek V4.1 Flash 或更强模型做真实双向接力，分别记录误报、接手完成率和成本。跨任务候选检索、外部向量接口和证据图见 docs/lessons.md。因果归因仍需独立验证。
