const el = (id) => document.getElementById(id)
const analysis = el('analyze')
const launch = el('launch')
let evidence
let busy = false
let board
const model = el('board-model')
const effort = el('board-effort')
const benchmark = el('board-benchmark')
const publicSource = () => analysis.elements.source.value === 'leaderboard'
const boardSelection = () => ({ model: model.value, effort: effort.value, benchmark: benchmark.value })
const issueLabels = {
  success_margin_unconfirmed: 'Quality margin unconfirmed',
  over_mean_latency_limit: 'Over latency limit',
  over_mean_cost_limit: 'Over cost limit'
}
const params = () => ({
  ...Object.fromEntries(new FormData(analysis)),
  ...(publicSource() ? boardSelection() : {}),
  ...Object.fromEntries(new FormData(launch))
})
function showStatus(text) { el('status').textContent = text }
function setBusy(value) {
  busy = value
  for (const button of document.querySelectorAll('button')) button.disabled = value
  analysis.querySelector('button[type=submit]').disabled = value || (publicSource() && !board)
}

function options(select, choices, selected) {
  select.replaceChildren(...choices.map(([id, label]) => new Option(label, id)))
  if (choices.some(([id]) => id === selected)) select.value = selected
}

function updatePicker(preferred = boardSelection()) {
  if (!board) return
  const models = new Map(board.cohorts.map(c => [c.model, c.label]))
  options(model, [...models].sort((a, b) => a[1].localeCompare(b[1])), preferred.model)
  const matchingModel = board.cohorts.filter(c => c.model === model.value)
  const levels = [...new Set(matchingModel.map(c => c.effort))].sort()
  options(effort, levels.map(value => [value, value]), preferred.effort)
  const matchingEffort = matchingModel.filter(c => c.effort === effort.value)
  options(benchmark, matchingEffort.map(c => [c.benchmark, c.benchmark]).sort(), preferred.benchmark)
  const selected = matchingEffort.find(c => c.benchmark === benchmark.value)
  const note = model.value.includes('/Ripple-65B-Preview') ? ' The board marks Ripple deprecated.' : ''
  el('board-detail').textContent = selected
    ? `Leaderboard v${board.release} · ${selected.harnesses.length} harnesses with scored trials.${note}` : 'No matching public trials.'
}

async function loadBoard(refresh = false, preferred = boardSelection()) {
  setBusy(true)
  el('board-detail').textContent = 'Loading the public leaderboard…'
  try {
    board = await window.orca.plugin.request('advisor.catalog', { refresh }, { timeoutMs: 20000 })
    updatePicker(preferred)
  } catch (error) {
    board = undefined
    for (const select of [model, effort, benchmark]) options(select, [])
    el('board-detail').textContent = 'Leaderboard unavailable. Retry, try the built-in Qwen example, or use a local file.'
    showStatus(error.message ?? String(error))
  } finally { setBusy(false) }
}

async function selectSource(preferred) {
  const live = publicSource()
  el('leaderboard-fields').hidden = el('leaderboard-fields').disabled = !live
  el('local-fields').hidden = el('local-fields').disabled = live
  if (live && !board) await loadBoard(false, preferred)
  else if (live) updatePicker(preferred)
  setBusy(busy)
}
function render(value) {
  evidence = value
  el('evidence').hidden = !value
  el('refresh').hidden = !value
  if (!value) return
  const { report, launchSupported } = value
  const selected = report.recommended_harness
  el('recommendation').textContent = selected ? `Recommended harness · ${selected}` : 'No harness clears the limits'
  el('coverage').textContent = `${report.model} · ${report.effort} effort · ${report.benchmark} · ${report.matched_tasks} matched tasks. Success leader: ${report.quality_leader}.${value.source?.kind === 'leaderboard' ? ` Leaderboard v${value.source.release}.` : ''}`
  el('candidates').replaceChildren(...Object.entries(report.candidates).map(([name, row]) => {
    const line = document.createElement('tr')
    if (name === selected) line.dataset.selected = ''
    const fields = [name, `${(row.success * 100).toFixed(2)}%`, `$${row.mean_cost_usd.toFixed(4)}`,
      `${(row.mean_latency_seconds / 60).toFixed(1)} min`,
      row.ineligible_reasons.map(reason => issueLabels[reason] ?? reason).join(', ') || 'Eligible']
    for (const field of fields) {
      const cell = document.createElement('td')
      cell.textContent = field
      line.append(cell)
    }
    return line
  }))
  launch.hidden = !launchSupported
  const needsProvider = selected === 'deepseek-harness'
  el('provider-label').hidden = !needsProvider
  launch.elements.provider.required = needsProvider
  launch.elements.prompt.required = needsProvider
  el('unavailable').textContent = selected && !launchSupported ? 'This recommendation has no verified Orca launch adapter.' : ''
}
async function analyze(refresh = false) {
  if (busy || (publicSource() && !board) || !analysis.reportValidity()) return
  const input = params()
  setBusy(true)
  showStatus('Analyzing saved trials…')
  try {
    const value = await window.orca.plugin.request('advisor.analyze', { ...input, refresh }, { timeoutMs: 65000 })
    const now = params()
    if (['source', 'path', 'model', 'effort', 'benchmark', 'harnesses', 'maxLoss', 'maxSeconds', 'maxCost']
      .some(key => now[key] !== input[key])) {
      render(null)
      showStatus('Settings changed during analysis. Analyze trials again.')
      return
    }
    render(value)
    showStatus(value.cached ? 'Reused the current recommendation.' : `Analyzed in ${(value.analysisMs / 1000).toFixed(2)} seconds.`)
  } catch (error) {
    render(null)
    showStatus(error.message ?? String(error))
  } finally { setBusy(false) }
}
analysis.addEventListener('submit', (event) => { event.preventDefault(); void analyze() })
analysis.addEventListener('input', (event) => {
  if (event.target.name !== 'orca' && evidence) {
    render(null)
    showStatus('Settings changed. Analyze trials before launching.')
  }
})
analysis.elements.source.addEventListener('change', () => {
  analysis.elements.harnesses.value = ''
  render(null)
  void selectSource()
})
for (const select of [model, effort, benchmark]) {
  select.addEventListener('change', () => updatePicker())
}
el('reload-board').addEventListener('click', async () => {
  if (busy) return
  render(null)
  await loadBoard(true)
  if (board) showStatus('Leaderboard refreshed. Analyze the selected cohort to update the recommendation.')
})
el('refresh').addEventListener('click', () => void analyze(true))
launch.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (busy || !evidence) return
  const input = params()
  if (evidence.report.recommended_harness === 'codex') input.provider = ''
  setBusy(true)
  try {
    const value = await window.orca.plugin.request('advisor.launch', { ...input, ticket: evidence.ticket })
    showStatus(`Orca started ${value.harness} with ${value.model} and ${value.effort} effort. Launch request took ${value.launchMs} ms.`)
  } catch (error) { showStatus(error.message ?? String(error)) }
  finally { setBusy(false) }
})
function populate(inputs) {
  for (const [key, value] of Object.entries(inputs ?? {})) {
    const input = analysis.elements.namedItem(key) ?? launch.elements.namedItem(key)
    if (input) input.value = value
  }
}

el('example').addEventListener('click', async () => {
  if (busy) return
  setBusy(true)
  showStatus('Analyzing public Qwen DeepSWE trials…')
  try {
    const value = await window.orca.plugin.request('advisor.example')
    populate(value.inputs)
    await selectSource(value.inputs)
    render(value.evidence)
    showStatus(`Public example ready in ${(value.evidence.analysisMs / 1000).toFixed(2)} seconds.`)
  } catch (error) {
    render(null)
    showStatus(error.message ?? String(error))
  } finally { setBusy(false) }
})

try {
  const restored = await window.orca.plugin.request('advisor.restore')
  populate(restored.inputs)
  await selectSource(restored.inputs)
  render(restored.evidence)
} catch (error) { showStatus(error.message ?? String(error)); await selectSource() }
