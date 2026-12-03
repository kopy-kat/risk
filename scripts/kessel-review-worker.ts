// A worker thread does not inherit tsx's module hooks, so project files must be
// imported dynamically after register(); static imports of them fail.
import { parentPort } from 'node:worker_threads'
import { register } from 'tsx/esm/api'

register()

const { runOne } = await import('./kessel-review-job')

parentPort!.on('message', (batch: import('./kessel-review-job').Batch) => {
  parentPort!.postMessage({ at: batch.at, results: batch.jobs.map(runOne) })
})
