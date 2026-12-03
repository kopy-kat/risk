// Moves priced by expectation over the exact combat tables, never rolled, so a review
// grades the decision rather than the dice. No bot imports this.
import { ADJACENCY } from '../engine/board'
import type { TerritoryId } from '../engine/board'
import {
  attackerDice as diceFor,
  defenderDice,
  exchangeOdds,
  expectedDefendersLeft,
  expectedSurvivors,
  winProb,
} from '../engine/combat'
import { applyMove, legalMoves } from '../engine/game'
import type { GameState, Move, PlayerId } from '../engine/types'
import { garrisonFor, isBorder } from '../bots/strategy/board-sense'
import { EXPOSURE_WEIGHT, assess } from '../bots/strategy/evaluate'
import type { Bot } from '../bots/types'

// finite so deltas between positions still work
const WIN_SCORE = 500

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

export const rivalCount = (s: GameState, me: PlayerId): number =>
  Math.max(1, s.players.filter((p) => p.alive && p.id !== me).length)

// Sum of rivals over a `divisor` fixed per decision: the strongest rival alone makes attacking
// a non-leader score negative, and the mean rises when the weakest player is knocked out.
export function objective(s: GameState, me: PlayerId, divisor: number): number {
  if (s.winner === me) return WIN_SCORE
  if (!s.players[me].alive) return -WIN_SCORE
  let rivals = 0
  for (const p of s.players) {
    if (p.alive && p.id !== me) rivals += scoreOf(s, p.id)
  }
  // `assess` ignores armies in hand; without them every partial deploy looks like a loss.
  const inHand = s.phase === 'deploy' && s.current === me ? s.toDeploy : 0
  return scoreOf(s, me) + inHand - rivals / divisor
}

// Per-territory cap on exposure for review only. Uncapped, big stacks make whole-move
// comparisons blow up and misrank the tiers. 12 matches `garrisonFor`'s ceiling.
const MAX_SHORTFALL = 12

// Bots call `assess` without a cap, so they keep the evaluation they were tuned on.
function scoreOf(s: GameState, p: PlayerId): number {
  const a = assess(s, p, MAX_SHORTFALL)
  return a.score + (a.exposure - a.cappedExposure) * EXPOSURE_WEIGHT
}

// Expected and actual outcomes must both be scored after the occupation split, or the
// difference shows up as luck.
export function settle(s: GameState): GameState {
  const occ = s.pendingOccupation
  if (!occ) return s
  const keep = garrisonFor(s, s.current, occ.from)
  const count = clamp(s.troops[occ.from] - keep, occ.min, occ.max)
  return applyMove(s, { type: 'occupy', count })
}

/** copies only what the hypothetical boards below mutate */
function fork(s: GameState): GameState {
  return {
    ...s,
    players: s.players.map((p) => ({ ...p, cards: p.cards.slice() })),
    owner: { ...s.owner },
    troops: { ...s.troops },
  }
}

// `total` is a fractional expectation; the board is only scored, and rounding would bias small stacks.
function capturedBoard(
  s: GameState,
  me: PlayerId,
  from: TerritoryId,
  to: TerritoryId,
  total: number,
): GameState {
  const w = fork(s)
  const loser = w.owner[to]
  w.owner[to] = me
  // same split as `settle`
  w.troops[from] = total
  w.troops[to] = 0
  const keep = garrisonFor(w, me, from)
  const advance = clamp(total - keep, 1, total - 1)
  w.troops[from] = total - advance
  w.troops[to] = advance

  if (loser !== me && !Object.values(w.owner).includes(loser)) {
    const dead = w.players[loser]
    if (dead.alive) {
      w.players[loser] = { ...dead, alive: false, cards: [] }
      w.players[me] = { ...w.players[me], cards: [...w.players[me].cards, ...dead.cards] }
      const alive = w.players.filter((p) => p.alive)
      if (alive.length === 1) w.winner = alive[0].id
    }
  }
  return w
}

function repelledBoard(
  s: GameState,
  from: TerritoryId,
  to: TerritoryId,
  attackerLeft: number,
  defendersLeft: number,
): GameState {
  const l = fork(s)
  l.troops[from] = attackerLeft
  l.troops[to] = defendersLeft
  return l
}

// `endAttack`/`endTurn` score the board as it stands; applying them would compare a
// mid-turn position against the next player's.
export function evalMove(s: GameState, move: Move, me: PlayerId, divisor: number): number {
  switch (move.type) {
    case 'endAttack':
    case 'endTurn':
      return objective(settle(s), me, divisor)

    case 'blitz': {
      const a = s.troops[move.from]
      const d = s.troops[move.to]
      const p = winProb(a, d)
      const win = capturedBoard(s, me, move.from, move.to, expectedSurvivors(a, d))
      if (p >= 1) return objective(win, me, divisor)
      // a failed blitz always ends with the attacker on exactly one army
      const lose = repelledBoard(s, move.from, move.to, 1, expectedDefendersLeft(a, d))
      return p * objective(win, me, divisor) + (1 - p) * objective(lose, me, divisor)
    }

    case 'attack': {
      // The UI only blitzes, but recorded games from bots can contain single exchanges.
      const a = s.troops[move.from]
      const d = s.troops[move.to]
      let ev = 0
      for (const e of exchangeOdds(Math.min(move.dice, diceFor(a)), defenderDice(d))) {
        const a2 = a - e.attackerLoss
        const d2 = d - e.defenderLoss
        const board =
          d2 <= 0
            ? capturedBoard(s, me, move.from, move.to, a2)
            : repelledBoard(s, move.from, move.to, a2, d2)
        ev += e.p * objective(board, me, divisor)
      }
      return ev
    }

    default:
      return objective(settle(applyMove(s, move)), me, divisor)
  }
}

// only guards against a policy that stops making progress
const ROLLOUT_BUDGET = 24

const MIN_REACH = 0.05

// Bounds how much a recommendation claims, and the cost of pricing it.
const MAX_CHAIN = 4

export interface Line {
  /** with the rest of the turn played out */
  value: number
  moves: Move[]
}

const canAttack = (s: GameState, me: PlayerId, from: TerritoryId, to: TerritoryId): boolean =>
  s.owner[from] === me && s.owner[to] !== me && s.troops[from] >= 2 && ADJACENCY[from].includes(to)

// Built, not rolled: a max over rolled continuations would reward whichever candidate
// the dice favoured, and the same game would grade differently each time.
function likelyBoard(s: GameState, me: PlayerId, from: TerritoryId, to: TerritoryId): GameState {
  const a = s.troops[from]
  const d = s.troops[to]
  // rounded, unlike `evalMove`'s boards, because this one is played on
  const left = Math.round(expectedSurvivors(a, d))
  // Rounding up to two would invent an army on every marginal attack.
  if (winProb(a, d) < 0.5 || left < 2) {
    return repelledBoard(s, from, to, 1, Math.max(1, Math.round(expectedDefendersLeft(a, d))))
  }
  const w = capturedBoard(s, me, from, to, left)
  w.conqueredThisTurn = true
  return w
}

// One ply can't price a deploy, since armies in hand already count. A move with no
// continuation prices exactly as `evalMove` does, so the grade bands still apply.
export function evalLine(
  s: GameState,
  first: Move,
  me: PlayerId,
  divisor: number,
  bot: Bot,
  rand: () => number,
  budget: number = ROLLOUT_BUDGET,
): Line {
  if (first.type === 'endTurn') return { value: objective(settle(s), me, divisor), moves: [first] }

  const moves: Move[] = []
  let cur = s
  let at = objective(settle(s), me, divisor)
  let value = at
  let reach = 1
  let next: Move | null = first
  const standing = alive(s)
  let chain = 0

  for (let i = 0; i < budget && next && reach > MIN_REACH; i++) {
    const m = next
    if (m.type === 'blitz') {
      if (chain++ > MAX_CHAIN) break
      if (!canAttack(cur, me, m.from, m.to)) {
        if (i === 0) return { value: -Infinity, moves: [] }
        break
      }
      value += reach * (evalMove(cur, m, me, divisor) - at)
      const p = winProb(cur.troops[m.from], cur.troops[m.to])
      cur = likelyBoard(cur, me, m.from, m.to)
      reach *= p < 0.5 ? 1 - p : p
      at = objective(cur, me, divisor)
    } else {
      let after: GameState
      try {
        after = applyMove(cur, m)
      } catch {
        // An illegal first move must never win; deeper, keep what the line is worth so far.
        if (i === 0) return { value: -Infinity, moves: [] }
        break
      }
      const to = objective(settle(after), me, divisor)
      value += reach * (to - at)
      at = to
      cur = after
    }
    moves.push(m)
    // Stop at the first elimination: `likelyBoard` wins every above-even attack, so long
    // chains would report forced wins. The attack that eliminates is still priced exactly.
    if (cur.winner !== null || alive(cur) < standing) break
    next = follow(cur, me, bot, rand)
  }

  return { value, moves }
}

const alive = (s: GameState): number => s.players.filter((p) => p.alive).length

function follow(s: GameState, me: PlayerId, bot: Bot, rand: () => number): Move | null {
  if (s.phase === 'gameOver' || s.current !== me) return null
  let m: Move
  try {
    m = bot.decide(s, me, rand)
  } catch {
    return null
  }
  return m.type === 'endTurn' ? null : m
}

// Single-roll attacks are dropped because the UI only blitzes. Deploys gain part-pool
// splits, since `legalMoves` offers only one army or all of them.
export function candidateMoves(s: GameState): Move[] {
  const all = legalMoves(s)
  if (s.phase === 'deploy') return [...all, ...splitDeploys(s, all)]
  if (s.phase !== 'attack') return all
  return all.filter((m) => m.type !== 'attack')
}

// A third and a half of the pool only: each one costs a rollout. Borders only, since an
// interior split is no better than the interior whole-pool deploy already listed.
function splitDeploys(s: GameState, all: Move[]): Move[] {
  if (s.toDeploy < 3) return []
  const parts = [...new Set([Math.floor(s.toDeploy / 3), Math.floor(s.toDeploy / 2)])].filter(
    (n) => n >= 1 && n < s.toDeploy,
  )
  const out: Move[] = []
  const seen = new Set(all.map(moveKey))
  for (const m of all) {
    if (m.type !== 'deploy' || !isBorder(s, s.current, m.territory)) continue
    for (const count of parts) {
      const split: Move = { type: 'deploy', territory: m.territory, count }
      const key = moveKey(split)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(split)
    }
  }
  return out
}

export function moveKey(m: Move): string {
  switch (m.type) {
    case 'placeInitial':
      return `place:${m.territory}`
    case 'tradeCards':
      return `trade:${[...m.cards].sort((a, b) => a - b).join(',')}`
    case 'deploy':
      return `deploy:${m.territory}:${m.count}`
    case 'attack':
      return `attack:${m.from}>${m.to}:${m.dice}`
    case 'blitz':
      return `blitz:${m.from}>${m.to}`
    case 'occupy':
      return `occupy:${m.count}`
    case 'fortify':
      return `fortify:${m.from}>${m.to}:${m.count}`
    default:
      return m.type
  }
}

/** Enemy strength that would bear on `t` if we held it, ignoring `from`. */
export const pressureAfter = (
  s: GameState,
  me: PlayerId,
  from: TerritoryId,
  to: TerritoryId,
): number =>
  ADJACENCY[to]
    .filter((n) => n !== from && s.owner[n] !== me)
    .reduce((sum, n) => sum + s.troops[n], 0)
