// Each decision gets two separate numbers: `loss` (armies given up versus the best
// move, priced before the dice) and `luck` (what the dice did relative to expectation).
import { CONTINENTS, TERRITORY_NAMES } from '../engine/board'
import type { ContinentId, TerritoryId } from '../engine/board'
import { expectedSurvivors, winProb } from '../engine/combat'
import { applyMove } from '../engine/game'
import type { GameState, Move, Phase, PlayerId } from '../engine/types'
import { rngFrom } from '../engine/rng'
import { marshalBot } from '../bots/marshal'
import type { Bot } from '../bots/types'
import {
  candidateMoves,
  evalLine,
  evalMove,
  moveKey,
  objective,
  pressureAfter,
  rivalCount,
  settle,
} from './price'
import { breaksContinent, completesContinent, isBorder, pressure } from '../bots/strategy/board-sense'
import { replay } from './replay'
import type { Replay } from './replay'
import type { GameRecord } from './store'

export type Grade = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder'

export type Fault = 'long-odds' | 'unholdable' | 'stopped-early' | 'interior-deploy' | 'no-fortify'

export const FAULT_LABEL: Record<Fault, string> = {
  'long-odds': 'attacking at long odds',
  unholdable: "taking ground you can't hold",
  'stopped-early': 'stopping with attacks still on the board',
  'interior-deploy': 'deploying away from the fighting',
  'no-fortify': 'ending the turn without fortifying',
}

// In armies: a turn's reinforcement is 3-15, so about ten is a wasted turn. The bottom
// band is wide because the evaluator can't reliably separate near-equal moves.
export const GRADE_CUTS: Array<{ grade: Grade; upTo: number }> = [
  { grade: 'best', upTo: 1 },
  { grade: 'good', upTo: 4 },
  { grade: 'inaccuracy', upTo: 10 },
  { grade: 'mistake', upTo: 25 },
  { grade: 'blunder', upTo: Infinity },
]

export const gradeFor = (loss: number): Grade =>
  (GRADE_CUTS.find((g) => loss < g.upTo) as { grade: Grade }).grade

// Inaccuracies are left out so "next mistake" doesn't stop on a third of the game.
export const isNotable = (g: Grade) => g === 'mistake' || g === 'blunder'

// Roll out only where one ply is blind (deploys). Attacks are already priced exactly over
// their outcomes, so a rollout there only adds the policy's noise.
const DEEP_PHASES = new Set<Phase>(['deploy'])

export interface Judgement {
  /** into `record.moves`, and into `replay.states` for the board before it */
  index: number
  turn: number
  player: PlayerId
  played: Move
  best: Move
  evPlayed: number
  evBest: number
  /** priced before the dice; never negative */
  loss: number
  grade: Grade
  /** attacks only */
  luck: number | null
  /** `best` followed by how the reference bot played out the rest of the turn */
  line: Move[]
  note: string
  fault: Fault | null
}

export interface Habit {
  fault: Fault
  count: number
  armies: number
}

// About a turn's reinforcement, the same anchor as `GRADE_CUTS`.
const HABIT_FLOOR = 10

export interface PlayerReview {
  player: PlayerId
  decisions: number
  meanLoss: number
  totalLoss: number
  luck: number
  grades: Record<Grade, number>
  // No per-phase accuracy split: only deploys are priced a turn deep, so the phases
  // aren't measured on the same scale.
  habits: Habit[]
}

export interface GameReview {
  replay: Replay
  judgements: Judgement[]
  byPlayer: PlayerReview[]
  reviewed: PlayerId[]
  error: string | null
}

// Crosses the worker boundary without `replay.states`, which is cheaper to rebuild than to clone.
export type Verdicts = Pick<GameReview, 'judgements' | 'byPlayer' | 'reviewed'>

export interface ReviewOptions {
  /** defaults to every human seat */
  players?: PlayerId[]
  bot?: Bot
  onProgress?(done: number, total: number): void
}

export function reviewGame(record: GameRecord, opts: ReviewOptions = {}): GameReview {
  if ((record.game ?? 'risk') !== 'risk') throw new Error(`not a Risk game: ${record.game}`)
  const r = replay(record)
  const bot = opts.bot ?? marshalBot
  const reviewed =
    opts.players ??
    record.seats.map((seat, id) => (seat.bot === null ? id : -1)).filter((id) => id >= 0)
  const wanted = new Set(reviewed)
  const assisted = new Set(record.assisted)

  const judgements: Judgement[] = []
  // Seeded so a game reviews the same every time it is opened.
  const rng = rngFrom((record.seed ^ 0x1eaf) >>> 0)
  const rand = () => rng.next()

  let total = 0
  for (let i = 0; i < r.states.length - 1; i++) {
    if (wanted.has(r.states[i].current) && !assisted.has(i)) total++
  }
  let done = 0

  for (let i = 0; i < r.states.length - 1; i++) {
    const s = r.states[i]
    const played = record.moves[i] as Move
    const me = s.current
    if (!wanted.has(me) || assisted.has(i)) continue
    opts.onProgress?.(++done, total)

    const divisor = rivalCount(s, me)
    const options = candidatesWith(s, bot, me, rand)
    if (options.length < 2) continue

    const price = DEEP_PHASES.has(s.phase)
      ? (m: Move) => evalLine(s, m, me, divisor, bot, rand)
      : (m: Move) => ({ value: evalMove(s, m, me, divisor), moves: [m] })

    const playedKey = moveKey(played)
    let best = options[0]
    let evBest = -Infinity
    let line: Move[] = [best]
    let evPlayed: number | null = null
    for (const m of options) {
      const priced = price(m)
      if (moveKey(m) === playedKey) evPlayed = priced.value
      if (priced.value > evBest) {
        evBest = priced.value
        best = m
        line = priced.moves
      }
    }
    // e.g. a fortify size `spread` doesn't sample
    if (evPlayed === null) evPlayed = price(played).value

    // Floating point and the single-roll trim can price the played move a hair above the best.
    const loss = Math.max(0, evBest - evPlayed)
    const grade = gradeFor(loss)

    // One ply whatever the loss is priced at; `settle` applies the same modelled split the
    // expectation used, so both sides are scored at the same point in the turn.
    const luck =
      played.type === 'attack' || played.type === 'blitz'
        ? objective(settle(r.states[i + 1]), me, divisor) - evalMove(s, played, me, divisor)
        : null

    judgements.push({
      index: i,
      turn: s.turn,
      player: me,
      played,
      best,
      evPlayed,
      evBest,
      loss,
      grade,
      luck,
      line,
      ...explain(s, me, played, best, loss),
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

// `legalMoves` deliberately offers a coarse menu of deploy and fortify sizes; the review
// needs the finer `candidateMoves` set plus the bot's own pick.
function candidatesWith(s: GameState, bot: Bot, me: PlayerId, rand: () => number): Move[] {
  const out = candidateMoves(s)
  const seen = new Set(out.map(moveKey))
  try {
    const pick = bot.decide(s, me, rand)
    // The game loop tolerates illegal bot moves; `applyMove` throws on one so it is never priced.
    if (!seen.has(moveKey(pick))) {
      applyMove(s, pick)
      out.push(pick)
    }
  } catch {
  }
  return out
}

function summarise(player: PlayerId, all: Judgement[]): PlayerReview {
  const mine = all.filter((j) => j.player === player)
  const grades: Record<Grade, number> = {
    best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0,
  }
  let totalLoss = 0
  let luck = 0
  const habits = new Map<Fault, Habit>()
  for (const j of mine) {
    grades[j.grade]++
    totalLoss += j.loss
    if (j.luck !== null) luck += j.luck
    if (j.fault) {
      const h = habits.get(j.fault) ?? { fault: j.fault, count: 0, armies: 0 }
      h.count++
      h.armies += j.loss
      habits.set(j.fault, h)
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
      .filter((h) => h.count > 1 && h.armies >= HABIT_FLOOR)
      .sort((a, b) => b.armies - a.armies),
  }
}

const name = (t: TerritoryId) => TERRITORY_NAMES[t] ?? t
const continent = (c: ContinentId) => CONTINENTS[c].name
const pct = (p: number) => `${Math.round(p * 100)}%`

export function describeMove(s: GameState, m: Move): string {
  switch (m.type) {
    case 'placeInitial':
      return `reinforce ${name(m.territory)}`
    case 'tradeCards':
      return 'cash a set'
    case 'deploy':
      return `deploy ${m.count} to ${name(m.territory)}`
    case 'attack':
      return `attack ${name(m.to)} from ${name(m.from)}`
    case 'blitz':
      return `attack ${name(m.to)} from ${name(m.from)} (${pct(
        winProb(s.troops[m.from], s.troops[m.to]),
      )})`
    case 'occupy':
      return `advance ${m.count}`
    case 'endAttack':
      return 'stop attacking'
    case 'fortify':
      return `move ${m.count} from ${name(m.from)} to ${name(m.to)}`
    case 'endTurn':
      return 'end the turn'
  }
}

// No odds: each step of a continuation happens on a board that doesn't exist yet.
function intent(m: Move): string {
  switch (m.type) {
    case 'attack':
    case 'blitz':
      return `take ${name(m.to)}`
    case 'deploy':
      return `${m.count} more to ${name(m.territory)}`
    case 'tradeCards':
      return 'cash a set'
    case 'fortify':
      return `move ${m.count} up to ${name(m.to)}`
    case 'placeInitial':
      return `reinforce ${name(m.territory)}`
    case 'occupy':
      return `advance ${m.count}`
    case 'endAttack':
      return 'stop attacking'
    case 'endTurn':
      return 'end the turn'
  }
}

export function describeContinuation(line: Move[]): string {
  const rest = line
    .slice(1)
    .filter((m) => m.type !== 'occupy' && m.type !== 'endAttack' && m.type !== 'endTurn')
  if (!rest.length) return ''
  const shown = rest.slice(0, 3)
  // A deploy of one is often followed by the rest to the same place; don't name it twice.
  const here = line[0].type === 'deploy' ? line[0].territory : null
  const phrases = shown.map((m) =>
    m.type === 'deploy' && m.territory === here ? `${m.count} more there` : intent(m),
  )
  return `then ${phrases.join(', ')}${rest.length > shown.length ? '…' : ''}`
}

// Built only from signals the bot itself uses, so the explanation matches the number.
function explain(
  s: GameState,
  me: PlayerId,
  played: Move,
  best: Move,
  loss: number,
): { note: string; fault: Fault | null } {
  if (loss < GRADE_CUTS[0].upTo) {
    return { note: 'As good as anything else available.', fault: null }
  }
  const why = merit(s, me, best)
  const wrong = critique(s, me, played, best)
  return {
    note: [why ? `${cap(why)}.` : '', wrong.text].filter(Boolean).join(' '),
    fault: wrong.fault,
  }
}

const oddsOf = (s: GameState, m: Move): number | null =>
  m.type === 'blitz' || m.type === 'attack' ? winProb(s.troops[m.from], s.troops[m.to]) : null

function merit(s: GameState, me: PlayerId, m: Move): string {
  if (m.type === 'blitz' || m.type === 'attack') {
    const to = m.to
    const bits: string[] = []
    const completes = completesContinent(s, me, to)
    if (completes) bits.push(`it completes ${continent(completes)}`)
    const breaks = breaksContinent(s, to)
    if (breaks && s.owner[to] !== me) bits.push(`it breaks ${continent(breaks)}`)
    const defender = s.players[s.owner[to]]
    if (defender && defender.id !== me) {
      const theirs = Object.values(s.owner).filter((o) => o === defender.id).length
      if (theirs === 1) bits.push(`it eliminates ${defender.name} and takes their hand`)
    }
    if (!bits.length) {
      const p = winProb(s.troops[m.from], s.troops[to])
      const left = Math.round(expectedSurvivors(s.troops[m.from], s.troops[to]))
      bits.push(
        p > 0.8
          ? `it's ${pct(p)} and should leave ${left} armies across the pair`
          : 'it is the best value on the board',
      )
    }
    return bits.join(', and ')
  }
  if (m.type === 'deploy') {
    if (!isBorder(s, me, m.territory)) return 'it builds up the stack that does the attacking'
    const short = Math.round(pressure(s, me, m.territory) * 0.6) - s.troops[m.territory]
    return short > 0
      ? `${name(m.territory)} faces ${pressure(s, me, m.territory)} enemy armies and is ${short} short`
      : 'those armies would be in contact with the enemy'
  }
  if (m.type === 'tradeCards') return 'the set is worth more cashed now than held'
  if (m.type === 'endAttack') return 'no attack left was worth the armies'
  if (m.type === 'fortify') return 'it puts the armies where the pressure is'
  if (m.type === 'placeInitial') return 'it strengthens ground you want to hold'
  return ''
}

function critique(
  s: GameState,
  me: PlayerId,
  m: Move,
  best: Move,
): { text: string; fault: Fault | null } {
  const theirs = oddsOf(s, best)
  if (m.type === 'blitz' || m.type === 'attack') {
    const a = s.troops[m.from]
    const p = winProb(a, s.troops[m.to])
    if (theirs !== null && theirs - p > 0.15)
      return { text: `Yours was ${pct(p)} against ${pct(theirs)}.`, fault: 'long-odds' }
    if (p < 0.4) return { text: `Yours was only ${pct(p)}.`, fault: 'long-odds' }
    const after = pressureAfter(s, me, m.from, m.to)
    if (after > a * 1.4)
      return {
        text: `You'd have taken ${name(m.to)} into ${after} enemy armies.`,
        fault: 'unholdable',
      }
    return { text: '', fault: null }
  }
  if (m.type === 'endAttack') {
    return {
      text:
        theirs !== null
          ? `You stopped with ${pct(theirs)} on the board.`
          : 'You stopped with armies still in contact.',
      fault: 'stopped-early',
    }
  }
  if (m.type === 'deploy' && !isBorder(s, me, m.territory))
    return {
      text: `${name(m.territory)} is interior, so those armies can't reach the fighting.`,
      fault: 'interior-deploy',
    }
  if (m.type === 'endTurn' && s.canFortify)
    return { text: 'You left your fortify unused.', fault: 'no-fortify' }
  return { text: '', fault: null }
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
