// Fully offline. Synthetic contexts and event streams, no recorded model output.
const { sandbox } = require('./fixtures.cjs');
const assert = require('node:assert/strict');
const { cmd, pair, feedback, cleanup } = sandbox();
const training = [
  ['deps', '插件安装时出现 npm peer dependency 版本冲突', '核对插件和宿主的兼容版本区间', 'Node.js 依赖安装'],
  ['cache', '构建缓存过期导致页面仍显示旧内容', '对照产物哈希并在独立环境重新构建', '静态站点发布'],
  ['paths', 'Windows 文件路径包含空格，参数被拆分', '将路径作为独立参数传递', '跨平台子进程'],
  ['test', '异步测试偶发超时', '用事件完成信号替代固定等待时间', '异步单元测试'],
  ['env', '集成任务缺少环境变量', '核对任务配置与环境变量的注入范围', '持续集成'],
];
const heldOut = [
  ['安装插件时依赖版本冲突', 'deps'],
  ['npm peer dependency', 'deps'],
  ['构建缓存没有刷新', 'cache'],
  ['页面展示旧内容', 'cache'],
  ['Windows 参数含空格', 'paths'],
  ['文件路径拆分', 'paths'],
  ['异步用例超时', 'test'],
  ['测试偶发失败', 'test'],
  ['找不到环境变量', 'env'],
  ['持续集成配置', 'env'],
  ['数据库事务回滚', null],
  ['字体渲染', null],
  ['dependency mismatch', 'deps'],
  ['找不到凭据', 'env'],
];
async function demo() {
  const ids = {};
  for (const [i, [key, problem, change, scope]] of training.entries()) {
    ids[key] = (await cmd('capture', ...pair(key, { problem, change, scope }, i % 2 ? 'dsh' : 'orca'))).lesson;
    assert.ok(ids[key]);
  }
  const samples = [];
  for (const [i, [q, expected]] of heldOut.entries()) {
    const result = await cmd('recall', '--task', 'new-' + i, '--query', q);
    const match = result.items.findIndex((r) => r.id === ids[expected]);
    samples.push({ q, expected, rank: match < 0 ? null : match + 1, returned: result.total });
  }
  for (const [key, grades] of [
    ['deps', [0, 0, 0]],
    ['cache', [0]],
    ['paths', [0, 1]],
    ['test', [1, 1]],
  ]) {
    for (const [i, value] of grades.entries()) await feedback(ids[key], key + '-trial-' + i, value);
  }
  const summary = await cmd('learn-report');
  assert.ok(Object.values(summary.stages).every((n) => n === 1));
  assert.equal((await cmd('recall', '--task', 'last', '--query', 'Windows')).total, 0);
  const positives = samples.filter((s) => s.expected);
  const result = {
    synthetic: true,
    training: training.length,
    positiveQueries: positives.length,
    top1: positives.filter((s) => s.rank === 1).length,
    top3: positives.filter((s) => s.rank).length,
    negativeQueries: samples.length - positives.length,
    falseMatches: samples.filter((s) => !s.expected && s.returned).length,
    summary,
    samples,
  };
  if (process.argv.includes('--html')) {
    const html = await cmd('learn-report', '--html');
    process.stdout.write(
      html
        .replace('按项目统计。', '演示数据 · 全部来自合成日志，未调用真实模型。')
        .replace(
          '<h2>经验记录',
          '<h2>离线检索实验</h2><p>反馈前，' +
            positives.length +
            ' 条有目标的查询中，' +
            result.top1 +
            ' 条首位命中，' +
            result.top3 +
            ' 条在前三位命中。' +
            result.negativeQueries +
            ' 条无关查询中，' +
            result.falseMatches +
            ' 条返回了候选。</p><h2>经验记录'
        )
    );
  } else console.log(JSON.stringify(result, null, 2));
}
demo().finally(cleanup);
