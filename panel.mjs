const el = (id) => document.getElementById(id)
const analysis = el('analyze')
const launch = el('launch')
let evidence
let busy = false
const issueLabels = {
  success_margin_unconfirmed: 'Quality margin unconfirmed',
  over_mean_latency_limit: 'Over latency limit',
  over_mean_cost_limit: 'Over cost limit'
}
const params = () => ({ ...Object.fromEntries(new FormData(analysis)), ...Object.fromEntries(new FormData(launch)) })
function showStatus(text) { el('status').textContent = text }
function setBusy(value) {
  busy = value
  for (const button of document.querySelectorAll('button')) button.disabled = value
}
function render(value) {
  evidence = value
  el('evidence').hidden = !value
  el('refresh').hidden = !value
  if (!value) return
  const { report, launchSupported } = value
  const selected = report.recommended_harness
  el('recommendation').textContent = selected ? `Recommended harness · ${selected}` : 'No harness clears the limits'
  el('coverage').textContent = `${report.model} · ${report.effort} effort · ${report.benchmark} · ${report.matched_tasks} matched tasks. Success leader: ${report.quality_leader}.`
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
  if (busy || !analysis.reportValidity()) return
  const input = params()
  setBusy(true)
  showStatus('Analyzing saved trials…')
  try {
    const value = await window.orca.plugin.request('advisor.analyze', { ...input, refresh }, { timeoutMs: 65000 })
    for (const [key, original] of Object.entries(input)) {
      if (key in analysis.elements && key !== 'orca' && analysis.elements[key].value !== original) {
        render(null)
        showStatus('Settings changed during analysis. Analyze trials again.')
        return
      }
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
  render(restored.evidence)
} catch (error) { showStatus(error.message ?? String(error)) }
