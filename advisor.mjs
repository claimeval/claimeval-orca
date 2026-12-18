// Dependency-free counterpart to claimeval.analysis.harness. The Python parity
// tests exercise the selection and all measured outcomes on the same inputs.
import { readFile, stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { gunzip as decompress } from 'node:zlib'

const gunzip = promisify(decompress)
const MAX_BYTES = 64 * 1024 * 1024
const METRICS = ['success', 'mean_cost_usd', 'mean_latency_seconds']

export async function readTrialCsv(path) {
  if ((await stat(path)).size > MAX_BYTES) throw new Error('The trial file is larger than 64 MiB. Export the cohort you want to compare.')
  const data = await readFile(path)
  const plain = path.endsWith('.gz') ? await gunzip(data, { maxOutputLength: MAX_BYTES }) : data
  if (plain.length > MAX_BYTES) throw new Error('The trial CSV exceeds 64 MiB.')
  return new TextDecoder('utf-8', { fatal: true }).decode(plain)
}

export function* csvRows(text) {
  let row = []
  let field = ''
  let quoted = false
  let closed = false
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') continue
      field += text.slice(start, i)
      if (text[i + 1] === '"') {
        field += '"'
        start = ++i + 1
      } else {
        quoted = false
        closed = true
      }
      continue
    }
    if (c === '"' && i === start && !closed) {
      quoted = true
      start = i + 1
      continue
    }
    if (c !== ',' && c !== '\n' && c !== '\r') {
      if (closed || c === '"') throw new Error('Invalid CSV quoting.')
      continue
    }
    row.push(closed ? field : text.slice(start, i))
    if (c !== ',') {
      if (row.some(value => value !== '')) yield row
      row = []
      if (c === '\r' && text[i + 1] === '\n') i++
    }
    field = ''
    closed = false
    start = i + 1
  }
  if (quoted) throw new Error('Unterminated quoted CSV field.')
  if (row.length || start < text.length || closed) yield [...row, closed ? field : text.slice(start)]
}

function add(target, values) {
  for (let i = 0; i < 3; i++) target[i] += values[i]
}

function mean(rows) {
  const sum = [0, 0, 0]
  for (const row of rows) add(sum, row)
  return sum.map(x => x / rows.length)
}

function quantile(sorted, p) {
  const index = (sorted.length - 1) * p
  const low = Math.floor(index)
  return sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low)
}

function trialsFromCsv(text, config) {
  const rows = csvRows(text)
  const header = rows.next().value ?? []
  const index = new Map(header.map((name, i) => [name, i]))
  const required = ['model', 'effort', 'benchmark', 'harness', 'task', 'attempt', 'cost_usd']
  if (index.size !== header.length || !required.every(k => index.has(k)) ||
      !(index.has('success') || index.has('verdict')) ||
      !(index.has('latency_seconds') || index.has('trial_s'))) {
    throw new Error('CSV needs unique model, effort, benchmark, harness, task, attempt, cost_usd, verdict or success, and trial_s or latency_seconds columns.')
  }
  const panels = new Map()
  const groups = new Map()
  const excluded = new Map()
  const selected = new Set(config.harnesses)
  let number = 1
  for (const row of rows) {
    number++
    if (row.length !== header.length) throw new Error(`Wrong column count in CSV record ${number}.`)
    const get = name => row[index.get(name)]
    if (get('model') !== config.model || get('effort') !== config.effort || get('benchmark') !== config.benchmark) continue
    const name = get('harness')
    if (selected.size && !selected.has(name)) continue
    const verdict = get('verdict')
    if (verdict === 'infra-excluded') {
      excluded.set(name, (excluded.get(name) ?? 0) + 1)
      continue
    }
    const task = get('task')
    const attempt = get('attempt')
    const group = get('group') || task
    const outcome = verdict ? ({ pass: 1, fail: 0 })[verdict] : get('success')
    const raw = [outcome, get('cost_usd'), get('latency_seconds') || get('trial_s')]
    const values = raw.map(Number)
    if (!name || !task || !attempt || raw.some(x => x === undefined || String(x).trim() === '') ||
        !values.every(x => Number.isFinite(x) && x >= 0) || ![0, 1].includes(values[0])) {
      throw new Error(`Invalid harness, attempt, outcome, cost or latency in CSV record ${number}.`)
    }
    if (groups.has(task) && groups.get(task) !== group) throw new Error(`Conflicting groups for task ${task}.`)
    groups.set(task, group)
    if (!panels.has(name)) panels.set(name, new Map())
    const byTask = panels.get(name)
    if (!byTask.has(task)) byTask.set(task, new Map())
    if (byTask.get(task).has(attempt)) throw new Error(`Duplicate harness/task/attempt in CSV record ${number}.`)
    byTask.get(task).set(attempt, values)
  }
  for (const name of selected) if (!panels.has(name)) throw new Error(`No scored runs for ${name}.`)
  const names = [...panels.keys()].sort()
  if (names.length < 2) throw new Error('Need at least two harnesses with scored runs for this cohort.')
  const tasks = [...panels.get(names[0]).keys()].filter(t => names.every(name => panels.get(name).has(t))).sort()
  if (tasks.length < 2) throw new Error('Need at least two matched tasks.')
  return { panels, groups, excluded, names, tasks }
}

// The generator is local to each report so input order and concurrent sessions
// do not alter the bootstrap draws.
function randomGenerator() {
  let state = 6201
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4294967296
  }
}

export function adviseTrials(text, config, bootstrapDraws = 10000) {
  const { panels, groups, excluded, names, tasks } = trialsFromCsv(text, config)
  const grouped = new Map()
  const perHarness = names.map(name => tasks.map(task => mean([...panels.get(name).get(task).values()])))
  const point = perHarness.map(mean)
  const qualityOrder = (a, b) => point[b][0] - point[a][0] || point[a][1] - point[b][1] ||
    point[a][2] - point[b][2] || a - b
  const leader = names.map((_, i) => i).sort(qualityOrder)[0]
  for (let i = 0; i < tasks.length; i++) {
    const group = groups.get(tasks[i])
    if (!grouped.has(group)) grouped.set(group, { count: 0, metrics: names.map(() => [0, 0, 0]) })
    const row = grouped.get(group)
    row.count++
    names.forEach((_, h) => add(row.metrics[h], perHarness[h][i]))
  }
  const clusters = [...grouped.values()]
  if (clusters.length < 2) throw new Error('Need at least two independent task groups.')
  if (clusters.length * names.length * bootstrapDraws > 170_000_000) {
    throw new Error('This cohort is too large for an interactive bootstrap. Restrict the candidate harnesses or use a smaller workload.')
  }
  const random = randomGenerator()
  const draws = names.map(() => [[], [], []])
  const differences = names.map(() => [])
  for (let draw = 0; draw < bootstrapDraws; draw++) {
    const totals = names.map(() => [0, 0, 0])
    let count = 0
    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[Math.floor(random() * clusters.length)]
      count += cluster.count
      for (let h = 0; h < names.length; h++) add(totals[h], cluster.metrics[h])
    }
    for (let h = 0; h < names.length; h++) {
      for (let j = 0; j < 3; j++) draws[h][j].push(totals[h][j] / count)
      differences[h].push((totals[h][0] - totals[leader][0]) / count)
    }
  }
  const sortNumbers = items => items.sort((a, b) => a - b)
  const pairAlpha = 0.05 / (names.length * (names.length - 1))
  const candidates = Object.fromEntries(names.map((name, i) => {
    const [success, cost, latency] = point[i]
    let lower = quantile(sortNumbers(differences[i]), pairAlpha)
    const firstDiff = perHarness[i][0][0] - perHarness[leader][0][0]
    if (i !== leader && perHarness[i].every((v, task) => v[0] - perHarness[leader][task][0] === firstDiff)) {
      const unseen = 1 - pairAlpha ** (1 / clusters.length)
      const sizes = clusters.map(cluster => cluster.count)
      const weight = unseen * Math.max(...sizes) / (unseen * Math.max(...sizes) + (1 - unseen) * Math.min(...sizes))
      lower = firstDiff - weight * (1 + firstDiff)
    }
    const reasons = []
    if (lower < -config.maxLoss / 100) reasons.push('success_margin_unconfirmed')
    if (config.maxSeconds !== undefined && latency > config.maxSeconds) reasons.push('over_mean_latency_limit')
    if (config.maxCost !== undefined && cost > config.maxCost) reasons.push('over_mean_cost_limit')
    return [name, {
      success, mean_cost_usd: cost, mean_latency_seconds: latency,
      success_difference_lower: lower, ineligible_reasons: reasons,
      intervals: Object.fromEntries(METRICS.map((metric, j) => {
        const sorted = sortNumbers(draws[i][j])
        return [metric, [quantile(sorted, .025), quantile(sorted, .975)]]
      })),
      scored_runs: tasks.reduce((sum, task) => sum + panels.get(name).get(task).size, 0),
      tasks_outside_matched_set: panels.get(name).size - tasks.length,
      infra_excluded: excluded.get(name) ?? 0
    }]
  }))
  const eligible = names.map((_, i) => i).filter(i => !candidates[names[i]].ineligible_reasons.length)
  eligible.sort((a, b) => point[a][1] - point[b][1] || point[a][2] - point[b][2] ||
    point[b][0] - point[a][0] || a - b)
  return {
    kind: 'harness_advice', model: config.model, effort: config.effort, benchmark: config.benchmark,
    matched_tasks: tasks.length, independent_groups: clusters.length, confidence: .95,
    bootstrap_draws: bootstrapDraws, max_success_loss: config.maxLoss / 100,
    quality_leader: names[leader], recommended_harness: names[eligible[0]] ?? null,
    infra_only_harnesses: Object.fromEntries([...excluded].filter(([name]) => !panels.has(name))),
    candidates
  }
}
