import {
  ADJACENCY,
  CONTINENTS,
  CONTINENT_IDS,
  CONTINENT_OF,
  TERRITORIES_IN,
} from '../../engine/board'
import type { ContinentId, TerritoryId } from '../../engine/board'
import { reinforcementFor, territoriesOf } from '../../engine/game'
import type { GameState, PlayerId } from '../../engine/types'

export const CONTINENT_BORDERS: Record<ContinentId, TerritoryId[]> = Object.fromEntries(
  CONTINENT_IDS.map((c) => {
    const inside = new Set(TERRITORIES_IN[c])
    return [c, TERRITORIES_IN[c].filter((t) => ADJACENCY[t].some((n) => !inside.has(n)))]
  }),
) as Record<ContinentId, TerritoryId[]>

export const CONTINENT_EFFICIENCY: Record<ContinentId, number> = Object.fromEntries(
  CONTINENT_IDS.map((c) => [c, CONTINENTS[c].bonus / CONTINENT_BORDERS[c].length]),
) as Record<ContinentId, number>

export const enemyNeighbours = (s: GameState, me: PlayerId, t: TerritoryId): TerritoryId[] =>
  ADJACENCY[t].filter((n) => s.owner[n] !== me)

export const isBorder = (s: GameState, me: PlayerId, t: TerritoryId): boolean =>
  ADJACENCY[t].some((n) => s.owner[n] !== me)

// Hot path in review rollouts: loops instead of `enemyNeighbours` to avoid allocating.
export function pressure(s: GameState, me: PlayerId, t: TerritoryId): number {
  let sum = 0
  for (const n of ADJACENCY[t]) if (s.owner[n] !== me) sum += s.troops[n]
  return sum
}

// Above ~1 the territory is likely to fall.
export const borderSecurityRatio = (s: GameState, me: PlayerId, t: TerritoryId): number =>
  pressure(s, me, t) / Math.max(1, s.troops[t])

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

// The review evaluator uses this too, so it prices advances the way the bot plays them.
export function garrisonFor(s: GameState, me: PlayerId, t: TerritoryId): number {
  if (!isBorder(s, me, t)) return 1
  return clamp(Math.ceil(pressure(s, me, t) * 0.55), 2, 12)
}

export interface ContinentStanding {
  id: ContinentId
  size: number
  bonus: number
  efficiency: number
  mine: number
  missing: TerritoryId[]
  held: boolean
  resistance: number
}

export function continentStanding(s: GameState, me: PlayerId, c: ContinentId): ContinentStanding {
  const members = TERRITORIES_IN[c]
  const missing = members.filter((t) => s.owner[t] !== me)
  return {
    id: c,
    size: members.length,
    bonus: CONTINENTS[c].bonus,
    efficiency: CONTINENT_EFFICIENCY[c],
    mine: members.length - missing.length,
    missing,
    held: missing.length === 0,
    resistance: missing.reduce((n, t) => n + s.troops[t], 0),
  }
}

export const allStandings = (s: GameState, me: PlayerId): ContinentStanding[] =>
  CONTINENT_IDS.map((c) => continentStanding(s, me, c))

// Held continents are skipped: returning one stalls expansion, as nothing else is on-plan.
export function chooseGoal(s: GameState, me: PlayerId): ContinentStanding | null {
  const income = Math.max(3, Math.floor(territoriesOf(s, me).length / 3))
  let best: ContinentStanding | null = null
  let bestScore = -Infinity
  for (const st of allStandings(s, me)) {
    if (st.held) continue
    const reachable =
      st.mine > 0 || st.missing.some((t) => ADJACENCY[t].some((n) => s.owner[n] === me))
    if (!reachable) continue
    const progress = st.mine / st.size
    const cost = st.resistance * 1.5 + st.missing.length
    const reach = Math.min(1, (income * 2.5) / Math.max(1, cost))
    const score = st.efficiency * (0.35 + progress) * reach
    if (score > bestScore) {
      bestScore = score
      best = st
    }
  }
  return best
}

export const heldContinents = (s: GameState, me: PlayerId): ContinentStanding[] =>
  allStandings(s, me).filter((st) => st.held)

export function stagingFor(s: GameState, me: PlayerId, wanted: TerritoryId[]): Set<TerritoryId> {
  const out = new Set<TerritoryId>()
  for (const w of wanted)
    for (const n of ADJACENCY[w]) if (s.owner[n] === me) out.add(n)
  return out
}

export function completesContinent(s: GameState, me: PlayerId, t: TerritoryId): ContinentId | null {
  const c = CONTINENT_OF[t]
  const others = TERRITORIES_IN[c].filter((x) => x !== t)
  return others.every((x) => s.owner[x] === me) ? c : null
}

export function breaksContinent(s: GameState, t: TerritoryId): ContinentId | null {
  const c = CONTINENT_OF[t]
  const owner = s.owner[t]
  return TERRITORIES_IN[c].every((x) => s.owner[x] === owner) ? c : null
}

// Read from the log rather than kept as bot state, so agents stay pure.
export function aggressorsAgainst(s: GameState, me: PlayerId, sinceTurns = 2): Map<PlayerId, number> {
  const out = new Map<PlayerId, number>()
  for (const e of s.log) {
    if (e.victim !== me || e.player === null || e.player === me) continue
    if (s.turn - e.turn > sinceTurns) continue
    out.set(e.player, (out.get(e.player) ?? 0) + 1)
  }
  return out
}

export const incomeOf = (s: GameState, p: PlayerId): number => reinforcementFor(s, p)
