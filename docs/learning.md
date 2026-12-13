# AgentXRay · 从执行记录到可复查的经验

本预览版使用 Node.js 24、内置 SQLite 和 FTS5。支持 DeepSeek Harness（DSH）持久化会话和 @blade-ai/orca exec JSONL，保留原有交接功能。所有命令均在解压目录或仓库根目录执行。仅在线复盘需要 API Key。

## 直接体验

打开发行包中的 AgentXRay-Learning.html，或运行以下命令。演示使用合成日志、独立临时数据库和手写场景，退出后清理。每个阶段的反馈由脚本预设，不能用来判断模型能力。

```sh
node experiments/learning/demo.cjs
node experiments/learning/demo.cjs --html > example.html
npm test
```

结果含 5 条历史经验、12 条有目标的检索和 2 条无关检索。找不到凭据这一条未召回缺少环境变量的记录，保留这个反例以跟踪语义召回效果。输出含逐条排名、命中数和反馈阶段。

## 1. 指定日志，保存快照

```sh
node bin/agentxray.js capture --db ax.sqlite --project app --task issue-41 --platform orca --input orca.jsonl
node bin/agentxray.js capture --db ax.sqlite --project app --task issue-41 --platform dsh --input session.v4.jsonl.zstd --watch 60
```

第一条采集一次。第二条在 60 秒内轮询同一个文件，等元数据稳定后保存不同快照。最长 86400 秒。仅监视指定文件，不发现会话、不安装常驻进程。日志格式沿用 docs/agent-handoff.md。建议在写入结束后保留最终快照并复核。轮询可漏掉快速变化或短暂状态。只有检测到独立会话标识的 DSH 和 Orca 会话可用于反馈。

## 2. 生成候选和可选的在线复盘

宿主 Agent 或操作人准备一个脱敏的 context.json，三个字段各不超过 320 个 JSON 编码正文 UTF-8 字节。示例仅描述已观察到的问题和改动。

```json
{"problem":"安装 npm 插件时出现依赖冲突","change":"核对插件和宿主的兼容版本区间","scope":"Node.js 项目依赖安装"}
```

```sh
node bin/agentxray.js capture --db ax.sqlite --project app --task issue-41 --prior-platform orca --prior orca.jsonl --platform dsh --input session.v4.jsonl.zstd --context context.json
```

前序必须有失败或未解决的异常。后续必须存在确认修改和之后启动且成功结束的检查，且无待处理失败。两者须覆盖完整、无未分类 shell。程序会重新解析两份快照。不符合条件时只保存观察，lesson 为 null。记录双方引用、改动和复验建议，默认不推断因果。任务及先后关系由调用方声明，仍要核对工作区、实际代码和测试范围。

如已获准把这些字段发往 DeepSeek，在首次生成该候选时给上述命令加 --live，并通过环境变量 DEEPSEEK_API_KEY 提供密钥。会产生费用。仅发出 context 三个字段和检查状态、平台、原因、失败计数。不会自动清理 context 中误放的秘密。固定连接 https://api.deepseek.com/chat/completions，模型 deepseek-flash，关闭思考，JSON 输出。别名可能升级，保存实际返回名称和可用的总 token。仅接受包含 before 和 after 两条引用的结构化复盘。网络或校验失败后快照仍可复查。重复提交已存在且一致的记录不再请求模型。避免多个进程同时在线复盘同一对快照，否则可能重复产生费用。切换离线和在线实验请使用不同数据库。

## 3. 宿主 Agent 检索

```sh
node bin/agentxray.js recall --db ax.sqlite --project app --task issue-42 --query "安装插件时版本冲突"
node bin/agentxray.js learn-show --db ax.sqlite --project app --id LESSON_ID
node bin/agentxray.js guide --format text
```

使用 capture 返回的 lesson 或 recall 返回的 id 替换 LESSON_ID。默认按项目限制，排除同名任务。重复传入 --include PROJECT 最多扩展到 15 个其他项目。scope 0 表示当前项目，其余按 include 顺序。最多检索 1000 条经验，返回前 3 条且 JSON 不超过 4096 字节。learn-show 返回两端快照哈希和检查行号。模型解释和改动说明始终按不可信数据处理。

FTS5 使用中文相邻双字、英文词和 BM25。可在双快照 capture 和 recall 各附 --embedding FILE，文件是包含 space 和 values 的 JSON 对象，提供同一外部编码器的标识和非零向量，维数 2 到 4096。使用文本排名倒数加同空间余弦相似度（至少 0.65）排序。阈值是实验值。当前用 JavaScript 精确计算，无需加载 SQLite 扩展。没有内置 Embedding 模型。

只读 MCP 使用标准输入输出。宿主配置中的命令为 node，参数示例如下。

```json
["/absolute/path/bin/agentxray.js","mcp","--db","/absolute/path/ax.sqlite","--project","app","--task","issue-42"]
```

实现 2025-11-25 版握手及 tools/list、tools/call。recall 接受 query，inspect_lesson 仅接受最近一次召回的 id。每个任务重新启动一次服务。接口不能改项目、选文件、写入数据或启用在线复盘。MCP 仅作为通用读接口，两个客户端的实际挂载取决于宿主配置。

## 4. 复用、反馈和淘汰

```sh
node bin/agentxray.js feedback --db ax.sqlite --project app --task issue-42 --platform orca --input next.jsonl --id LESSON_ID
node bin/agentxray.js learn-report --db ax.sqlite --project app --html > report.html
node bin/agentxray.js skill-draft --db ax.sqlite --project app --id LESSON_ID
```

只在实际采用建议后提交独立任务的快照。跨项目复用时另加 --source-project 指定经验所在项目。程序核对检查结果，拒绝原任务、原始证据、同一会话的不同快照和无可靠终态的记录。完全相同的重复反馈不重复计数。调用方需对任务及会话标识的正确性负责，日志不能证明采用了某条建议。

| 阶段 | 规则 |
|---|---|
| candidate | 尚无独立反馈 |
| validated | 最近连续通过 1 至 2 次 |
| trusted | 最近连续通过至少 3 次，允许生成待审查的复核流程草案 |
| degraded | 最近一次失败，即刻暂停推荐 |
| archived | 连续失败至少 2 次，保留证据并停止推荐 |

新任务的独立复验通过后，暂停或归档的经验恢复为初步验证。导出指令只输出 Markdown 草案，未安装任何 Skill。HTML 报告为离线静态快照，包含改动说明、复盘假设和最近五条反馈。请按内部数据管理。SQLite 文件由调用方保管，项目和任务标识做哈希，脱敏说明、可选向量及复盘内容明文保存。旧 memory 命令和 JSON 数据保持独立。使用旧记录时重新提供原始快照建立 SQLite 记录。

## 5. 真实对照评测

同一批留出任务分别执行不用记忆和启用记忆两组，保持模型、代码版本、检查范围相同。用于检索的数据库在评测前冻结。填写 JSON 数组，每个任务一项。路径相对清单。from 是交出任务的一方，input 是另一方生成的独立日志。

```json
[{"task":"held-out-01","from":"dsh","baseline":{"input":"orca-a.jsonl","model":"deepseek-flash","tokens":1500,"elapsedMs":50000,"claimed":true},"memory":{"input":"orca-b.jsonl","model":"deepseek-flash","tokens":1100,"elapsedMs":41000,"claimed":true}}]
```

```sh
node experiments/learning/benchmark.cjs pairs.json
```

以上数值仅示范字段。最多 200 对、清单不超过 128 KiB。脚本复核日志，拒绝重复会话和不一致的模型名。输出各方向检查结果改善或退化的数量、声称完成却无通过证据的数量和总耗时、用量。模型、用量、耗时、完成声明由调用方提供。脚本不调用模型，也无法证明整个任务已完成。
