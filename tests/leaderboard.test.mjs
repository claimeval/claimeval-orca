import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

import { makeLeaderboard, parseCatalog } from '../leaderboard.mjs'

function fixture() {
  const bodies = new Map()
  const index = { release: '0.1.19', cells: [], files: {}, setups: [{ model: 'owner/model', model_display: 'Model' }] }
  for (const [effort, benchmark] of [['high', 'coding'], ['low', 'shell']]) {
    for (const harness of ['pi', 'codex']) {
      const path = `results/${harness}/model_${effort}/${benchmark}/`
      const file = path + 'trials.csv'
      const csv = `model,effort,benchmark,harness\nowner/model,${effort},${benchmark},${harness}\n`
      index.cells.push({ path, model: 'owner/model', effort, benchmark, harness, n_scored: 2 })
      index.files[file] = { bytes: Buffer.byteLength(csv), sha256: createHash('sha256').update(csv).digest('hex') }
      bodies.set(file, csv)
    }
  }
  const calls = []
  const fetcher = async url => {
    const name = url.pathname.split('/resolve/')[1]
    calls.push(name)
    return new Response(name === 'results/index.json' ? JSON.stringify(index) : bodies.get(name))
  }
  return { index, bodies, calls, fetcher }
}

test('picker exposes only board cohorts, downloads selected files, and reuses its index', async () => {
  const { calls, fetcher } = fixture()
  const board = makeLeaderboard(fetcher)
  const list = await board.list()
  assert.equal(list.release, '0.1.19')
  assert.equal(list.cohorts.length, 2)
  assert.equal(list.cohorts[0].label, 'Model')
  assert.deepEqual(list.cohorts[1].harnesses, ['codex', 'pi'])
  assert.deepEqual(calls, ['results/index.json'])
  const selection = await board.select({ ...list.cohorts[0], harnesses: [] })
  const csv = await board.trials(selection)
  assert.equal(csv.split('\n').length, 3)
  assert.ok(calls.slice(1).every(path => path.includes('high/coding')))
  await assert.rejects(board.select({ ...list.cohorts[0], effort: 'low' }), /unavailable/)
  await assert.rejects(board.select({ ...list.cohorts[0], harnesses: ['pi'] }), /two harnesses/)
  await board.list(true)
  assert.equal(calls.filter(path => path.endsWith('index.json')).length, 2)
})

test('picker rejects tampered trial bytes and unsafe catalog paths', async () => {
  const { index, bodies, fetcher } = fixture()
  const board = makeLeaderboard(fetcher)
  const list = await board.list()
  const selection = await board.select({ ...list.cohorts[0], harnesses: [] })
  const file = selection.files[0].path
  bodies.set(file, bodies.get(file).replace('owner', 'other'))
  await assert.rejects(board.trials(selection), /changed while loading/)
  index.cells[0].path = 'results/../outside/model/'
  assert.throws(() => parseCatalog(index), /invalid trial file reference/)
})
