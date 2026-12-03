import { ADJACENCY, CONTINENTS, TERRITORIES_IN } from '../../engine/board'
import type { ContinentId, TerritoryId } from '../../engine/board'
import { cashValue } from '../../engine/cards'
import { territoriesOf } from '../../engine/game'
import type { GameState, PlayerId } from '../../engine/types'
import { allStandings, isBorder, pressure, stagingFor } from './board-sense'
import { INCOME_HORIZON, killableRival, rivals } from './evaluate'

export type IntentKind = 'expand' | 'deny' | 'decapitate' | 'consolidate' | 'cycle'

export interface Intent {
  kind: IntentKind
  targets: Set<TerritoryId>
  staging: TerritoryId[]
  label: string
  score: number
}

const EMPTY: Intent = {
  kind: 'consolidate',
  targets: new Set(),
  staging: [],
  label: 'hold',
  score: 0,
}

// Value and cost are both in armies so intents of different kinds compare.
function rate(value: number, cost: number): number {
  return value / Math.max(2, cost)
}

// Recomputed from the position on every call, never stored, so agents stay pure.
export function selectIntent(s: GameState, me: PlayerId, allowed: ReadonlySet<string>): Intent {
  const mine = territoriesOf(s, me)
  if (!mine.length) return EMPTY
  const opponents = Math.max(1, rivals(s, me).length)
  const candidates: Intent[] = []

  const make = (
    kind: IntentKind,
    targets: TerritoryId[],
    label: string,
    value: number,
    cost: number,
  ): Intent | null => {
    const reachable = targets.filter((t) => ADJACENCY[t].some((n) => s.owner[n] === me))
    if (!reachable.length) return null
    return {
      kind,
      targets: new Set(targets),
      staging: [...stagingFor(s, me, reachable)],
      label,
      score: rate(value, cost),
    }
  }

  if (allowed.has('expand')) {
    for (const st of allStandings(s, me)) {
      if (st.held || st.mine === 0) continue
      const value = st.bonus * INCOME_HORIZON + st.missing.length
      const cost = st.resistance * 1.5 + st.missing.length
      const i = make('expand', st.missing, `take ${CONTINENTS[st.id].name}`, value, cost)
      if (i) candidates.push(i)
    }
  }

  if (allowed.has('deny')) {
    for (const r of rivals(s, me)) {
      for (const c of Object.keys(CONTINENTS) as ContinentId[]) {
        const members = TERRITORIES_IN[c]
        if (!members.every((t) => s.owner[t] === r.id)) continue
        // one territory kills the bonus, so cost is the cheapest door
        const cheapest = members
          .filter((t) => ADJACENCY[t].some((n) => s.owner[n] === me))
          .sort((a, b) => s.troops[a] - s.troops[b])[0]
        if (!cheapest) continue
        // every other survivor shares the relief
        const value = (CONTINENTS[c].bonus * INCOME_HORIZON) / opponents
        const i = make('deny', [cheapest], `break ${CONTINENTS[c].name}`, value, s.troops[cheapest] * 1.5)
        if (i) candidates.push(i)
      }
    }
  }

  if (allowed.has('decapitate')) {
    const prey = killableRival(s, me)
    if (prey) {
      const theirs = territoriesOf(s, prey.id)
      const value = 6 + prey.cards * (cashValue(s.setsTraded) / 3) + prey.income * INCOME_HORIZON
      const cost = theirs.reduce((n, t) => n + s.troops[t], 0) * 1.4
      const i = make('decapitate', theirs, `eliminate ${s.players[prey.id].name}`, value, cost)
      if (i) candidates.push(i)
    }
  }

  if (allowed.has('cycle') && !s.conqueredThisTurn) {
    const doors = mine
      .filter((t) => s.troops[t] >= 2)
      .flatMap((t) => ADJACENCY[t].filter((n) => s.owner[n] !== me))
      .sort((a, b) => s.troops[a] - s.troops[b])
    if (doors.length) {
      const cheapest = doors[0]
      const i = make('cycle', [cheapest], 'take a card', cashValue(s.setsTraded) / 3, s.troops[cheapest] * 1.5)
      if (i) candidates.push(i)
    }
  }

  const threatened = mine
    .filter((t) => isBorder(s, me, t) && pressure(s, me, t) > s.troops[t] * 1.2)
    .sort((a, b) => pressure(s, me, b) - pressure(s, me, a))
  if (threatened.length) {
    candidates.push({
      kind: 'consolidate',
      targets: new Set(),
      staging: threatened.slice(0, 3),
      label: 'hold the line',
      // worth roughly the income of what's about to be lost
      score: rate(threatened.length * INCOME_HORIZON * 0.34, 6),
    })
  }

  if (!candidates.length) return EMPTY
  return candidates.reduce((best, c) => (c.score > best.score ? c : best))
}
