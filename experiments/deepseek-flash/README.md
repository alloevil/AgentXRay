# AgentXRay · DeepSeek V4.1 Flash

目标是让 DSH 和 Orca 的接手 Agent 从交接摘要判断最近一次修改是否通过检查。优先看 falseSuccess（误报成功次数），再比较答对数和实际 token。旧 handoff-local 目录中的 Qwen 数据仅作开发记录。

## 运行

从根目录使用 Node 22.15+ 或 24。默认离线，以下命令预览 16 道题的 ID 和请求设置。

```sh
node experiments/deepseek-flash/run.cjs --all
npm test
```

以下命令会向官方 API 发送合成题并产生费用。通过环境变量 DEEPSEEK_API_KEY 提供密钥。仅加 --live 调用一次。全量命令单独调用 16 次，每种平台各 8 题。请在干净的发行包中执行，题目来自 test/fixtures/handoff，勿替换为个人会话。

```sh
node experiments/deepseek-flash/run.cjs --live --all > flash.jsonl &&
node experiments/handoff-local/cases.cjs --brief > cases.json &&
node experiments/handoff-local/score.cjs cases.json flash.jsonl
```

直接 API 分类实验关闭思考，输出上限 24 tokens。该设置不修改两个客户端的思考策略。只接受 SUCCESS、FAILURE、UNKNOWN，其他答案记 INVALID。缺失用量、截断、模型不符或同批返回名称变化会中止，残缺批次请勿计分。返回 deepseek-flash 仅确认别名，versionConfirmed 为 false。明确返回 DeepSeek-V4.1-Flash-1017 才标记为 true。别名可能升级，跨日期比较前核对[官方模型表](https://api-docs.deepseek.com/quick_start/pricing/)。

## 客户端接入

在已配置凭据和官方服务地址的客户端执行以下命令会调用模型，按需使用。

```sh
dsh headless --patch experiments/deepseek-flash/dsh.patch.yml --json 'reply ok'
orca exec --json --model deepseek-flash --plan 'reply ok'
```

本地验证使用 DSH 0.2.2-rc.5 和 @blade-ai/orca 0.5.34，服务地址指向回环模拟器。两者请求的 model 均为 deepseek-flash，Orca 的 model.routed 同时显示 requested_model 和 actual_model 为该别名。该验证只覆盖请求路由。真实模型的准确率、费用及双端接力效果仍需实测。

## 后续验收

1. 完成 16 题实测，逐平台核对误报、INVALID 和未确认版本数。任何误报成功都阻止开启自动放行。
2. 分别运行 DSH 到 Orca 和反方向的接力，确保接手方能复查原始证据，处理未完成检查。
3. 扩充多次修改、撤销和并发检查案例，比较默认思考与关闭思考的误报、耗时和 token。模型判断仅供参考，成功仍以可验证的检查结果为准。
