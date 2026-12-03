// As in Risk, `loss` (priced before the jitter, in steps) and `luck` are kept apart.
// A judgement covers a whole turn's order set.
import type { PlayerId } from '../../engine/types'
import { evaluate } from '../../games/kessel/evaluate'
import { mapOf } from '../../games/kessel/map'
import type { GameMap } from '../../games/kessel/map'
import type { KesselState, Move, Order } from '../../games/kessel/types'
import { replay } from '../replay'
import type { Replay } from '../replay'
import type { Grade } from '../review'
import type { GameRecord } from '../store'
import { KESSEL_FAULT_LABEL, assaultsIn, priceTurn } from './price'
import type { Candidate, KesselFault, OrderSet } from './price'

export { KESSEL_FAULT_LABEL }
export type { KesselFault, OrderSet }

// In steps: a corps is three. Percentiles of real play from `npm run review-check:kessel`.
export const KESSEL_GRADE_CUTS: Array<{ grade: Grade; upTo: number }> = [
  { grade: 'best', upTo: 1 },
  { grade: 'good', upTo: 3 },
  { grade: 'inaccuracy', upTo: 8 },
  { grade: 'mistake', upTo: 20 },
  { grade: 'blunder', upTo: Infinity },
]

export const kesselGrade = (loss: number): Grade =>
  (KESSEL_GRADE_CUTS.find((g) => loss < g.upTo) as { grade: Grade }).grade

export const isNotableTurn = (g: Grade) => g === 'mistake' || g === 'blunder'

// Tied to the bottom band so a turn graded "as good as anything" never lists findings.
const FINDING_FLOOR = KESSEL_GRADE_CUTS[0].upTo

const HABIT_FLOOR = 6

export interface Finding {
  fault: KesselFault
  /** never negative */
  cost: number
  advice: string
}

export interface KesselJudgement {
  /** into `replay.states`: the board the orders were written on */
  index: number
  /** into `record.moves` */
  commit: number
  turn: number
  player: PlayerId
  orders: OrderSet
  best: OrderSet
  bestLabel: string
  evPlayed: number
  evBest: number
  /** never negative */
  loss: number
  grade: Grade
  luck: number
  note: string
  findings: Finding[]
}

export interface KesselHabit {
  fault: KesselFault
  count: number
  cost: number
}

export interface KesselPlayerReview {
  player: PlayerId
  decisions: number
  meanLoss: number
  totalLoss: number
  luck: number
  grades: Record<Grade, number>
  habits: KesselHabit[]
}

export interface KesselGameReview {
  replay: Replay<KesselState>
  judgements: KesselJudgement[]
  byPlayer: KesselPlayerReview[]
  reviewed: PlayerId[]
  error: string | null
}

export type KesselVerdicts = Pick<KesselGameReview, 'judgements' | 'byPlayer' | 'reviewed'>

export interface KesselReviewOptions {
  /** defaults to every human seat */
  players?: PlayerId[]
  onProgress?(done: number, total: number): void
}

interface Decision {
  at: number
  commit: number
  turn: number
  player: PlayerId
  orders: OrderSet
}

// A turn is a run of `order` moves ended by a `commit`. Terms moves end a run without
// being a decision.
function decisionsOf(r: Replay<KesselState>, record: GameRecord): Decision[] {
  const out: Decision[] = []
  let start = 0
  for (let i = 0; i < record.moves.length && i + 1 < r.states.length; i++) {
    const mv = record.moves[i] as Move
    if (mv.type === 'order' || mv.type === 'clearOrder' || mv.type === 'moveHq') continue
    if (mv.type === 'commit') {
      const s = r.states[start]
      if (s && s.phase === 'orders' && s.current === r.states[i].current) {
        out.push({
          at: start,
          commit: i,
          turn: s.turn,
          player: s.current,
          orders: r.states[i].orders,
        })
      }
    }
    start = i + 1
  }
  return out
}

export function reviewKesselGame(
  record: GameRecord,
  opts: KesselReviewOptions = {},
): KesselGameReview {
  if (record.game !== 'kessel') throw new Error(`not a Kessel game: ${record.game}`)
  const r = replay<KesselState>(record)
  const reviewed =
    opts.players ??
    record.seats.map((seat, id) => (seat.bot === null ? id : -1)).filter((id) => id >= 0)
  const wanted = new Set(reviewed)

  const decisions = decisionsOf(r, record).filter((d) => wanted.has(d.player))
  const judgements: KesselJudgement[] = []
  let done = 0

  for (const d of decisions) {
    opts.onProgress?.(++done, decisions.length)
    const s = r.states[d.at]
    const m = mapOf(s.mapId)
    // Seeded so a war reviews the same every time it is opened.
    const base = (Math.imul(record.seed ^ 0x1eaf, 2246822519) + d.commit) | 0
    const { played, candidates } = priceTurn(s, d.orders, d.player, base)

    let best = played
    for (const c of candidates) if (c.value > best.value) best = c
    const loss = Math.max(0, best.value - played.value)
    const grade = kesselGrade(loss)

    // The only place the real outcome is read.
    const luck = evaluate(r.states[d.commit + 1], d.player) - played.value

    const findings = findingsFrom(candidates, played.value)
    judgements.push({
      index: d.at,
      commit: d.commit,
      turn: d.turn,
      player: d.player,
      orders: d.orders,
      best: best.orders,
      bestLabel: best.key === 'played' ? 'your orders' : best.label,
      evPlayed: played.value,
      evBest: best.value,
      loss,
      grade,
      luck,
      note: explain(m, s, d.player, best, loss),
      findings,
    })
  }

  return {
    replay: r,
    judgements,
    byPlayer: reviewed.map((p) => summarise(p, judgements)),
    reviewed,
    error: r.error,
  }
}

// Independent counterfactuals, so the costs need not sum to the turn's loss.
function findingsFrom(candidates: Candidate[], played: number): Finding[] {
  const best = new Map<KesselFault, Finding>()
  for (const c of candidates) {
    if (!c.fault) continue
    const cost = Math.max(0, c.value - played)
    if (cost < FINDING_FLOOR) continue
    const had = best.get(c.fault)
    if (!had || cost > had.cost) best.set(c.fault, { fault: c.fault, cost, advice: c.advice })
  }
  return [...best.values()].sort((a, b) => b.cost - a.cost)
}

function summarise(player: PlayerId, all: KesselJudgement[]): KesselPlayerReview {
  const mine = all.filter((j) => j.player === player)
  const grades: Record<Grade, number> = {
    best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0,
  }
  let totalLoss = 0
  let luck = 0
  const habits = new Map<KesselFault, KesselHabit>()
  for (const j of mine) {
    grades[j.grade]++
    totalLoss += j.loss
    luck += j.luck
    for (const f of j.findings) {
      const h = habits.get(f.fault) ?? { fault: f.fault, count: 0, cost: 0 }
      h.count++
      h.cost += f.cost
      habits.set(f.fault, h)
    }
  }
  return {
    player,
    decisions: mine.length,
    totalLoss,
    meanLoss: mine.length ? totalLoss / mine.length : 0,
    luck,
    grades,
    habits: [...habits.values()]
      .filter((h) => h.count > 1 && h.cost >= HABIT_FLOOR)
      .sort((a, b) => b.cost - a.cost),
  }
}

// A summary only; the map draws the orders themselves.
export function describeOrders(
  m: GameMap,
  s: KesselState,
  orders: OrderSet,
  me: PlayerId,
): string {
  const mine = s.formations.filter((f) => f.owner === me)
  const count = (t: Order['type']) => mine.filter((f) => orders[f.id]?.type === t).length
  const assaults = assaultsIn(m, s, orders, me)
  const bits: string[] = []

  if (assaults.length > 0) {
    const weight = [...assaults].sort((a, b) => b.committed.length - a.committed.length)[0]
    bits.push(
      assaults.length === 1
        ? `attack ${m.province[weight.to].name} at ${odds(weight.ratio)}`
        : `${assaults.length} attacks, the weight on ${m.province[weight.to].name} at ${odds(weight.ratio)}`,
    )
  }
  const moves = count('move')
  if (moves > 0) bits.push(`${moves} advancing`)
  const refits = count('refit')
  if (refits > 0) bits.push(`${refits} refitting`)
  const held = mine.length - moves - refits - count('attack')
  if (held > 0) bits.push(`${held} digging in`)
  return bits.length ? bits.join(', ') : 'nothing ordered'
}

const odds = (r: number) => (r === Infinity ? 'no defence' : `${r.toFixed(2)}:1`)

// Plan-level only: the advice lives in the findings, each with its own price.
function explain(
  m: GameMap,
  s: KesselState,
  me: PlayerId,
  best: Candidate,
  loss: number,
): string {
  if (loss < KESSEL_GRADE_CUTS[0].upTo) return 'As good as anything else on offer this turn.'
  return `${cap(best.label)} (${describeOrders(m, s, best.orders, me)}) were worth ${loss.toFixed(
    1,
  )} steps more.`
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
