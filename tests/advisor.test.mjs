import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { adviseTrials, csvRows, readTrialCsv } from '../advisor.mjs'

const config = {
  model: 'Qwen/Qwen4-35B-A3B-FP8', effort: 'high', benchmark: 'deep-swe', harnesses: [], maxLoss: 2
}
const example = fileURLToPath(new URL('../examples/qwen-deepswe.csv', import.meta.url))
const expected = [0.6080246913580245, 0.08243107098765436, 2355.3263333333325]

test('CSV supports quoting, escaped quotes, CRLF, BOM and embedded newlines', () => {
  assert.deepEqual([...csvRows('\ufeffa,b\r\n"x,\ny","a""b"\r\n,,\r\n1,2')],
    [['a', 'b'], ['x,\ny', 'a"b'], ['1', '2']])
  assert.throws(() => [...csvRows('"unfinished')], /Unterminated/)
  assert.throws(() => [...csvRows('"x"bad,2')], /quoting/)
})

test('bundled trial example agrees with the independent Python advisor', async () => {
  const text = await readTrialCsv(example)
  const report = adviseTrials(text, config)
  assert.equal(report.matched_tasks, 108)
  assert.equal(report.recommended_harness, 'deepseek-harness')
  assert.equal(Object.keys(report.candidates).length, 4)
  const result = report.candidates['deepseek-harness']
  for (const [i, key] of ['success', 'mean_cost_usd', 'mean_latency_seconds'].entries()) {
    assert.ok(Math.abs(result[key] - expected[i]) < 1e-9)
  }
  assert.equal(adviseTrials(text, { ...config, maxSeconds: 1800 }).recommended_harness, null)
  assert.throws(() => adviseTrials(text, { ...config, effort: 'unrelated' }), /two harnesses/)
  const trial = text.split('\n')[1]
  assert.throws(() => adviseTrials(text + trial + '\n', config), /Duplicate/)
})

test('identical outcomes require enough groups to qualify cheaper alternatives', () => {
  const header = 'model,effort,benchmark,harness,task,attempt,verdict,cost_usd,trial_s,group\n'
  const trials = []
  for (let i = 0; i < 80; i++) {
    trials.push(`m,high,b,cheap,${i},1,pass,0.1,60,repo-${i}`)
    trials.push(`m,high,b,fast,${i},1,pass,0.3,10,repo-${i}`)
  }
  const task = { ...config, model: 'm', benchmark: 'b' }
  const report = adviseTrials(header + trials.join('\n'), task, 100)
  assert.equal(report.recommended_harness, 'cheap')
  assert.deepEqual(report.candidates.fast.ineligible_reasons, ['success_margin_unconfirmed'])
  assert.equal(adviseTrials(header + trials.join('\n'), { ...task, maxLoss: 10, maxSeconds: 15 }, 100).recommended_harness, 'fast')
})
