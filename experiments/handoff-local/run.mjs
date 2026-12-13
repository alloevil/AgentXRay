import { getLlama } from 'node-llama-cpp';
import fs from 'node:fs';
const llama = await getLlama({ gpu: false, build: 'never', progressLogs: false });
const model = await llama.loadModel({ modelPath: 'model.gguf' });
const context = await model.createContext({ contextSize: 3072, threads: 4 });
const seq = context.getSequence();
async function sample(msg) {
  await seq.clearHistory();
  const tokens = model.tokenize(
    '<|im_start|>system\nYou are a coding agent. Follow instructions. /no_think<|im_end|>\n<|im_start|>user\n' +
      msg +
      '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n',
    true
  );
  const out = [];
  for await (const token of seq.evaluate(tokens, { temperature: 0, seed: 42 })) {
    out.push(token);
    if (out.length >= 22 || model.detokenize(out).includes('\n')) break;
  }
  return { inTokens: tokens.length, outTokens: out.length, text: model.detokenize(out).trim() };
}
for (const l of JSON.parse(fs.readFileSync(process.argv[2] || 'demo.json')))
  console.log(JSON.stringify({ id: l.id, ...(await sample(l.prompt)) }));
await llama.dispose();
