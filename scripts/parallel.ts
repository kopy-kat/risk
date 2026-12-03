import { cpus } from 'node:os'
import { Worker } from 'node:worker_threads'
import { fallbacks, resetFallbacks } from '../src/bots/play'
import { fallbacks as kesselFallbacks, resetFallbacks as resetKessel } from '../src/games/kessel/play'
import { playMatch } from './match'
import type { Job, Outcome } from './match'

export const defaultWorkers = (): number => Math.max(1, Math.min(16, cpus().length - 2))

export interface PlayResult {
  outcomes: Outcome[]
  fallbacks: Record<string, number>
}

export async function playGames(jobs: Job[], workers = defaultWorkers()): Promise<PlayResult> {
  // Each worker re-imports the module graph on start, so small runs stay in-process.
  if (workers <= 1 || jobs.length < workers * 2) {
    resetFallbacks()
    resetKessel()
    const outcomes = jobs.map(playMatch)
    return { outcomes, fallbacks: { ...fallbacks, ...kesselFallbacks } }
  }

  const outcomes: Outcome[] = Array.from({ length: jobs.length })
  const tally: Record<string, number> = {}
  // Several small batches per worker: game length varies widely, so even shares leave cores idle.
  const batchSize = Math.max(1, Math.ceil(jobs.length / (workers * 4)))
  let next = 0

  const pool = Array.from(
    { length: Math.min(workers, Math.ceil(jobs.length / batchSize)) },
    () => new Worker(new URL('./game-worker.ts', import.meta.url)),
  )

  try {
    await Promise.all(
      pool.map(
        (w) =>
          new Promise<void>((resolve, reject) => {
            const feed = () => {
              if (next >= jobs.length) return resolve()
              const at = []
              for (let i = 0; i < batchSize && next < jobs.length; i++, next++) at.push(next)
              w.postMessage({ at, jobs: at.map((i) => jobs[i]) })
            }
            w.on('message', (m: { at: number[]; outcomes: Outcome[]; fallbacks: Record<string, number> }) => {
              m.at.forEach((i, k) => (outcomes[i] = m.outcomes[k]))
              for (const [k, n] of Object.entries(m.fallbacks)) tally[k] = (tally[k] ?? 0) + n
              feed()
            })
            w.on('error', reject)
            feed()
          }),
      ),
    )
  } finally {
    await Promise.all(pool.map((w) => w.terminate()))
  }

  return { outcomes, fallbacks: tally }
}
