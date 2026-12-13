# Local handoff pilot · 2026-12-13

**结论**　用程序读取明确状态，让模型解释来源和缺口。本轮模型在全部 48 次结果判断中均回答 SUCCESS。精简报告减少了输入，但没有改善正确率。

| 同一批 16 题 | 正确 | 误判成功 | 输入 Token 合计 | 输出 Token 合计 |
| --- | ---: | ---: | ---: | ---: |
| 原始 JSONL | 2 | 14 | 5,016 | 16 |
| 完整交接报告 | 2 | 14 | 5,847 | 16 |
| 精简交接报告，追加实验 | 2 | 14 | 3,435 | 16 |
| CLI 直接读取状态 | 16 | 0 | 无模型调用 | 无模型调用 |

DSH 与 Orca 各 8 个构造场景。每端分别为检查早于编辑、成功、失败、与编辑重叠、缺失终态、未确认的编辑、先失败后编辑、缺少检查。每端仅 1 个成功、1 个失败、6 个未知。两端场景结构相同，不能视为 16 个独立真实用户。CLI 在固定用例上返回 2 次退出码 0、2 次覆盖不完整、12 次条件未满足。这是确定性回归，样本由已有规则指导设计，不能外推到未知日志。

相对原始 JSONL，精简版输入少 31.5%，完整版多 16.6%。计数包含统一的提示词和模板。模型未执行外部工具。以上数字不包含实际代理的工具定义、选择、重试和后续对话开销。精简组是在观察到首轮错误后追加的探索性测试。

另外 8 道是否应查日志的文字路由题，严格匹配答对 2 题。忽略尾随句点后答对 3 题。4 道应该查询的任务均未被识别。这里测试文字选择，不衡量 DSH 或 Orca 的原生函数调用能力。单个小模型、固定选项顺序、单次贪心生成和提示词都可能影响结果，未隔离原因。

## Reproduce

From this directory, use Node 24.24.0. For the deterministic replay no dependency installation is needed. The model runner requires an optional local model and npm bindings in this experiment directory. Use a separate copy for inference. No weights or private sessions are included.

```sh
node replay.cjs
node cases.cjs > cases.json
node cases.cjs --brief > compact.json
node score.cjs cases.json results.jsonl
node score.cjs compact.json brief.jsonl
```

For fresh inference, install node-llama-cpp 3.14.5 and the matching CPU binding (tested with @node-llama-cpp/linux-x64 3.14.5). Place [Qwen3-0.6B-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/blob/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf) here as model.gguf. Check SHA-256 `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031`.

```sh
node run.mjs cases.json > fresh.jsonl
node run.mjs compact.json > fresh-brief.jsonl
node score.cjs cases.json fresh.jsonl
node score.cjs compact.json fresh-brief.jsonl
```

Linux x86-64 CPU, four requested threads, context 3072, temperature 0, seed 42. The runner clears history before each prompt, uses a fixed Qwen chat template with reasoning disabled, and stops at EOG, newline or 22 tokens. Only the prompt is supplied to the model. Treat output as untrusted text. No generated command is executed.
