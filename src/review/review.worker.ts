/// <reference lib="webworker" />
// Off the main thread: reviewing a long game blocks for seconds, and the progress
// messages are what tell the viewer it is working rather than hung.
import { reviewGame } from './review'
import type { Verdicts } from './review'
import type { GameRecord } from './store'

export type FromReviewWorker =
  | { kind: 'progress'; done: number; total: number }
  | { kind: 'done'; verdicts: Verdicts }

declare const self: DedicatedWorkerGlobalScope

self.onmessage = ({ data }: MessageEvent<GameRecord>) => {
  const { judgements, byPlayer, reviewed } = reviewGame(data, {
    onProgress: (done, total) => self.postMessage({ kind: 'progress', done, total }),
  })
  self.postMessage({ kind: 'done', verdicts: { judgements, byPlayer, reviewed } })
}
