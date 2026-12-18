import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { adviseTrials, readTrialCsv } from './advisor.mjs'
import { makeLeaderboard } from './leaderboard.mjs'

const execute = promisify(execFile)
const launchAdapters = {
  'deepseek-harness': { agent: 'dsh', surface: 'chat', outcome: 'structured' },
  codex: { agent: 'codex', surface: 'terminal', outcome: 'terminal' }
}
const example = {
  source: 'local',
  path: fileURLToPath(new URL('./examples/qwen-deepswe.csv', import.meta.url)),
  model: 'Qwen/Qwen4-35B-A3B-FP8',
  effort: 'high',
  benchmark: 'deep-swe',
  harnesses: '',
  maxLoss: 2,
  maxSeconds: '',
  maxCost: ''
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value)) {
    throw new Error(`Enter a valid ${label}.`)
  }
  return value.trim()
}

function numberSetting(value, label, maximum = Infinity) {
  if (value === '' || value === undefined || value === null) return undefined
  const result = Number(value)
  if (!Number.isFinite(result) || result < 0 || result > maximum) {
    throw new Error(`Enter a valid ${label}.`)
  }
  return result
}

function executable(value, fallback) {
  if (!value) return fallback
  const path = requiredString(value, 'executable path')
  if (!isAbsolute(path)) throw new Error('Executable overrides must use absolute paths.')
  return path
}

async function orcaExecutable(override) {
  if (override) return executable(override, 'orca')
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  // On macOS, the worker runs under Orca Helper inside the desktop bundle.
  if (process.platform === 'darwin') {
    for (let dir = dirname(process.execPath); dir !== dirname(dir); dir = dirname(dir)) {
      if (!dir.endsWith('/Orca.app/Contents')) continue
      const bundled = join(dir, 'Resources', 'bin', 'orca')
      try {
        await access(bundled, constants.X_OK)
        return bundled
      } catch {
        break
      }
    }
  }
  return 'orca'
}

function normalize(input) {
  const source = input.source || 'local'
  if (source !== 'local' && source !== 'leaderboard') throw new Error('Unknown evidence source.')
  const path = source === 'local' ? requiredString(input.path, 'trial CSV path') : undefined
  if (path && !isAbsolute(path)) throw new Error('Use an absolute path to a local trial CSV.')
  const model = requiredString(input.model, 'evaluated model ID')
  const effort = requiredString(input.effort, 'reasoning effort')
  const benchmark = requiredString(input.benchmark, 'benchmark name')
  const harnesses = [...new Set(String(input.harnesses ?? '').split(',').map(h => h.trim()).filter(Boolean))].sort()
  return {
    source, path, model, effort, benchmark, harnesses,
    maxLoss: numberSetting(input.maxLoss, 'success-loss percentage', 100) ?? 2,
    maxSeconds: numberSetting(input.maxSeconds, 'latency cap'),
    maxCost: numberSetting(input.maxCost, 'cost cap')
  }
}

async function evidenceKey(config) {
  const path = await realpath(config.path)
  const file = await stat(path, { bigint: true })
  if (!file.isFile()) throw new Error('The trial CSV path needs to point to a file.')
  return JSON.stringify([config, path, String(file.ino), String(file.size), String(file.mtimeNs), String(file.ctimeNs)])
}

function checkedLaunchModel(report, adapter, provider) {
  if (adapter.agent === 'codex') {
    if (provider) throw new Error('Codex uses the exact evaluated model ID. Leave the provider prefix blank.')
    return report.model
  }
  const prefix = requiredString(provider, 'DeepSeek Harness provider prefix')
  if (!/^[A-Za-z0-9_.-]+$/.test(prefix)) throw new Error('Use a single provider identifier.')
  return `${prefix}/${report.model}`
}

async function invoke(program, argv, timeout, signal) {
  try {
    const { stdout } = await execute(program, argv, { timeout, maxBuffer: 2 * 1024 * 1024, signal })
    return JSON.parse(stdout)
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Executable not found: ${program}`)
    if (error.killed || signal?.aborted) throw new Error('The command was interrupted or timed out. Check Orca before trying a launch again.')
    let detail = String(error.stderr || '').trim().split('\n').at(-1)
    try { detail = JSON.parse(error.stdout).error?.message || detail } catch {}
    throw new Error(detail || error.message)
  }
}

export default function activate(orca) {
  const leaderboard = makeLeaderboard()
  let current
  let analyzing = false
  let launching = false
  orca.panels.handle('advisor.restore', async () => ({
    inputs: await orca.storage.get('inputs'),
    evidence: current?.summary ?? null
  }))

  orca.panels.handle('advisor.catalog', (input, context) => leaderboard.list(Boolean(input?.refresh), context?.signal))

  async function analyze(input, context) {
    if (analyzing || launching) throw new Error('Wait for the current operation to finish.')
    analyzing = true
    try {
      const start = performance.now()
      const config = normalize(input)
      const selection = config.source === 'leaderboard' ? await leaderboard.select(config, context?.signal) : null
      const key = selection ? JSON.stringify([config, selection.fingerprint]) : await evidenceKey(config)
      if (current?.key === key && !input.refresh) return { ...current.summary, cached: true }
      current = undefined
      const csv = selection ? await leaderboard.trials(selection, context?.signal) : await readTrialCsv(config.path)
      context?.signal?.throwIfAborted()
      const report = adviseTrials(csv, config)
      if (report.kind !== 'harness_advice' || report.model !== config.model ||
          report.effort !== config.effort || report.benchmark !== config.benchmark) {
        throw new Error('The advisor returned evidence for a different cohort.')
      }
      if (!selection && key !== await evidenceKey(config)) throw new Error('The trial CSV changed during analysis. Run the advisor again.')
      const summary = {
        report, ticket: randomUUID(), analysisMs: Math.round(performance.now() - start),
        source: selection ? { kind: 'leaderboard', release: selection.release } : { kind: 'local' },
        cached: false, launchSupported: Object.hasOwn(launchAdapters, report.recommended_harness)
      }
      await orca.storage.set('inputs', Object.fromEntries(
        ['source', 'path', 'model', 'effort', 'benchmark', 'harnesses', 'orca', 'provider',
          'workspace', 'maxLoss', 'maxSeconds', 'maxCost'].map(k => [k, input[k] ?? ''])
      ))
      current = { key, config, summary }
      return summary
    } finally {
      analyzing = false
    }
  }
  orca.panels.handle('advisor.analyze', analyze)
  orca.panels.handle('advisor.example', async (_, context) => {
    const inputs = { ...(await orca.storage.get('inputs')), ...example }
    return { inputs, evidence: await analyze(inputs, context) }
  })

  orca.panels.handle('advisor.launch', async (input, context) => {
    if (launching || analyzing) throw new Error('Wait for the current operation to finish.')
    launching = true
    try {
      if (!current || current.summary.ticket !== input.ticket) {
        throw new Error('Run the advisor and review the current report before launching.')
      }
      const start = performance.now()
      const { report } = current.summary
      if (!report.recommended_harness) throw new Error('No harness cleared the configured limits.')
      if (!Object.hasOwn(launchAdapters, report.recommended_harness)) {
        throw new Error('This harness has no verified Orca launch adapter.')
      }
      if (current.config.source === 'local' && current.key !== await evidenceKey(current.config)) {
        current = undefined
        throw new Error('The trial CSV changed. Recompute and review the evidence.')
      }
      const adapter = launchAdapters[report.recommended_harness]
      const model = checkedLaunchModel(report, adapter, input.provider)
      const target = input.workspace || (await orca.host.call('workspace.readContext', {}))?.workspaceId
      const { workspaces } = await orca.host.call('workspace.list', {})
      const workspace = workspaces.find(w => w.id === target || w.path === target)
      if (!workspace || workspace.hostId !== 'local' || workspace.kind !== 'worktree') {
        throw new Error('Select a local Orca Git worktree before launching.')
      }
      const command = await orcaExecutable(input.orca)
      const args = ['agent', 'launch', '--environment', 'local', '--agent', adapter.agent,
        '--surface', adapter.surface, '--worktree', `path:${workspace.path}`, '--model', model, '--effort',
        report.effort, '--json']
      const prompt = String(input.prompt ?? '').trim()
      if (prompt) args.push('--prompt', prompt)
      if (adapter.surface === 'chat' && !prompt) {
        throw new Error('Enter an initial task prompt so the chat applies the pinned model and effort.')
      }
      const decisionMs = Math.round(performance.now() - start)
      const receipt = await invoke(command, args, 20_000, context?.signal)
      if (!receipt.ok || receipt.result?.outcome?.kind !== adapter.outcome) {
        throw new Error('Orca did not return the requested launch surface. Inspect the workspace before trying again.')
      }
      return {
        harness: report.recommended_harness, model, effort: report.effort, decisionMs,
        launchMs: Math.round(performance.now() - start - decisionMs), receipt: receipt.result
      }
    } finally {
      launching = false
    }
  })
}
