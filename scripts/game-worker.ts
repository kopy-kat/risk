// A worker thread does not inherit tsx's module hooks, so project files must be
// imported dynamically after register(); static imports of them fail.
import { parentPort } from 'node:worker_threads'
import { register } from 'tsx/esm/api'

register()

const { playMatch } = await import('./match')
const { fallbacks, resetFallbacks } = await import('../src/bots/play')
const kessel = await import('../src/games/kessel/play')

export interface Batch {
  at: number[]
  jobs: import('./match').Job[]
}

parentPort!.on('message', (batch: Batch) => {
  resetFallbacks()
  kessel.resetFallbacks()
  const outcomes = batch.jobs.map(playMatch)
  parentPort!.postMessage({
    at: batch.at,
    outcomes,
    fallbacks: { ...fallbacks, ...kessel.fallbacks },
  })
})
