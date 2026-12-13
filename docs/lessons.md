# AgentXRay · 跨任务检索与证据图

在 Node.js 24 下解压后即可体验。无需安装依赖、API Key 或访问个人日志。

```sh
node experiments/memory/demo.cjs --lessons
npm test
```

演示在临时目录中启动多个 CLI 进程。任务一的 Orca 工具调用失败，独立验证通过，接手的 DSH 在另一份合成快照里报告成功。任务二先独立查询，再加入任务一。对照 isolated.total 为 0、related.total 为 1。graph 中的 prior.failureExample 指向原 Orca 第 3、4 行，prior.check 指向独立验证的第 5、6 行。Agent 提出的环境差异只是待查假设。

## 记录经验

先按 docs/memory.md 生成两条显式关联的记忆，第二条的 parent 指向第一条。以下命令中的 ID 为后续记录 ID。所有文件路径均由调用方指定。

```sh
node bin/agentxray.js memory list --store ./history --task issue-41 --filter candidates
node bin/agentxray.js memory learn --store ./history --task issue-41 --id ID --prior-input orca.jsonl --input dsh.jsonl --card card.json
```

learn 会重算两个快照的摘要和哈希。仅允许两边覆盖完整、没有未分类 shell、诊断规则相同、前序有失败或未解决异常、后续检查成功且无待处理失败的记录对。文件系统需要支持硬链接。重复写入相同内容会返回 created=false，不同内容会报 LESSON_CONFLICT。建议第一次写入就带上所需标签。

不提供 --card 时仅提取执行事实。四个保留标签为 failed-check、pending-failure、mixed-outcomes、multiple-failures。可选的 card.json 由宿主 Agent 在本地阅读获准的证据后生成。先脱敏，标明推测和复验条件，不写入凭证、路径、日志正文或可执行指令。示例为手写注释。

```json
{"author":"demo-agent","tags":["verification-scope"],"hypothesis":"两次检查可能运行在不同环境，需复核工作区和检查范围。"}
```

标签至多 8 个，使用小写 ASCII 字母、数字及点、短横线、下划线。每项以字母或数字开头，最长 48 字符。hypothesis 需提供 author，JSON 编码后的正文不超过 320 字节。卡片在本地明文保存，模型或作者标识是调用方声明。哈希可检测意外更改，不能证明来源身份。

## 检索、追溯和复验

Agent 可将“明明测试通过了，为什么还在报错”归纳成下面的 request.json。标签匹配只比较完整标签，中文归纳由宿主 Agent 完成。

```json
{"tags":["mixed-outcomes","verification-scope"]}
```

```sh
node bin/agentxray.js memory search --store ./history --task issue-42 --include issue-41 --request request.json
node bin/agentxray.js memory graph --store ./history --task issue-41 --id ID
node bin/agentxray.js memory verify --store ./history --task issue-41 --id ID --input dsh.jsonl
node bin/agentxray.js memory verify --store ./history --task issue-41 --id PARENT_ID --input orca.jsonl
```

- 搜索只访问 --task 和最多 15 个明确传入的 --include。scope 为 0 表示当前任务，1 起对应 include 顺序。最多检查 1024 个符合条件的记录对，返回排名前三的候选。请求文件无权指定任务。
- 搜索结果不返回注释原文。graph 展示当前记录及其直接前序，更多层级用 memory trace。declared_parent 来自调用方，started_after 只表示日志内行序。untrustedAnnotation 不具备执行权限。核对原始快照、当前代码版本、检查范围和后续反例后再决定是否复用。
- 可选向量模式要求卡片和查询都提供 embedding 对象，含 space 和 values。space 由调用方标识编码器、版本和预处理配置，格式与标签相同。values 为 2 至 4096 维的非零数值向量。使用同一个真实编码器生成。CLI 不联网，不加载模型，不自行生成向量。不同空间、维度或缺失向量会计入 skippedVectors。
- 至少命中一个标签或余弦相似度达到 0.65 才进入候选。单一模式按标签覆盖率或余弦值排序。混合模式取标签覆盖率和非负余弦值的平均值，缺失向量按 0 计算。阈值和权重为初始实验参数，分数不能解释为解决概率。
- 演示使用标签。测试中的向量为合成数值，用于校验排序和隔离。真实召回率、是否减少重复失败及 DeepSeek V4.1 Flash 自主复用效果有待独立评测。

## 实测建议

对同一批已脱敏的独立任务，按时间切分历史和留出集。每个任务分别执行无记忆、标签检索、标签与向量混合检索。禁止将测试任务自己的后续结果写入可检索历史。按任务记录前三条命中、错误复用、误报完成、实际通过、耗时和 token。DSH 到 Orca 与反方向分别统计。
