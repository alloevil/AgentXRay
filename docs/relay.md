# AgentXRay · DSH 与 Orca 双向交接

目标是让接手的 Agent 查到已完成的工作和缺失的证据。模型负责选择下一步，程序保留每次检查的原始状态。模型能力基线为 DeepSeek V4.1 Flash，离线协议不依赖具体模型。

## 一分钟演示

根目录使用 Node 22.15+ 或 24。下列命令只读取随包合成数据，在临时目录生成并验证回执。无需安装依赖。

```sh
node experiments/relay/demo.cjs
npm test
```

输出中的 timelines 按调用行排列，routes 包含两个方向的结果。示例中 DSH 的第 4 行检查缺少可靠退出状态。Orca 的第 3 行调用失败，第 5 行启动的独立验证成功。两个方向都保留两处疑点。演示脚本确认退出码符合预期后返回 0。

## Agent 调用流程

1. 发送方生成完整回执。接收方从可信渠道取得同一份只读快照和回执。执行下列命令时请使用独立输出目录，避免覆盖已有文件。
2. 接收方重算回执。示例的 relay 返回 2，报告仍有效。
3. 根据接收方自己确认的任务和当前代码选择下一步。若已生成第二份日志，用新的摘要固定接收方快照。

```sh
node bin/agentxray.js handoff --platform dsh --input sender.jsonl --json > receipt.json
node bin/agentxray.js relay --platform dsh --input sender.jsonl --verify receipt.json --to orca --json
node bin/agentxray.js handoff --platform orca --input receiver.jsonl --brief --json
node bin/agentxray.js relay --platform dsh --input sender.jsonl --verify receipt.json --to orca --next-input receiver.jsonl --next-sha256 RECEIVER_HASH --json
node bin/agentxray.js timeline --platform dsh --input sender.jsonl --sha256 SENDER_HASH --json
```

HASH 取对应回执的 source.sha256。反向交接交换平台及文件角色，重新生成回执。timeline 每页至多 16 条已识别的修改和检查，行号从 1 开始。nextAfter 非空时加 --after 对应数字并沿用原哈希。只返回状态和行号，缺失的结果为 null。完整仓库原有的 evidence 命令可显式读取原始内容，独立包不提供该命令。

relay 的 blockers[].stage 从 0 开始，0 是发送方，1 是接收方。verified 仅说明重算后与完整回执一致。接收方只校验快照哈希。若同一人同时改写日志和回执，哈希无法证明身份。两个会话的关联及先后由调用方提供，程序不会假定同一工作区、提交或检查范围。

| relay 退出码 | 调用方动作 |
|---|---|
| 1 | 输入无效或覆盖不完整，先查看 error 或 coverage |
| 2 | 检查失败、缺少证据或仍有待核查记录，查看 blockers |
| 0 | 核对工作区和检查范围，仍不可直接宣告任务完成 |

## 路线图

- 已实现执行记录查询、回执重算、失败追踪、按需分页和双向离线对照。合成回归覆盖每个平台 8 种状态的双向组合。
- 下一步用授权的真实任务绑定仓库版本和工作区差异，实测双方接手后是否复查旧证据，记录误报、有效接手率、耗时及 token。保留原始证据引用和模型版本。
- 在此基础上为多轮交接建立可查询的证据关系，区分执行事实与模型解释。仅对已复验、适用范围明确的解决方案进行跨任务复用。用新任务回放衡量复用收益。
