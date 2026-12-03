import { ADJACENCY, CONTINENT_IDS, TERRITORIES_IN } from '../engine/board'
import type { ContinentId, TerritoryId } from '../engine/board'
import { winProb } from '../engine/combat'
import { HAND_LIMIT, attackableFrom, bestTradeIn, connectedOwn, legalMoves, territoriesOf } from '../engine/game'
import type { GameState, Move, PlayerId } from '../engine/types'
import { CONTINENT_BORDERS, CONTINENT_EFFICIENCY } from './strategy/board-sense'
import type { Bot } from './types'

// One parameterised policy so `npm run exploit` can search the space the named points sit in.
export interface Policy {
  /** armies per border tile before any surplus reaches the stack */
  garrison: number
  /** stop expanding once this many territories are held */
  expandTo: number
  /** captures per turn while not sweeping */
  perTurn: number
  safeOdds: number
  /** cash a set once it pays this much, or when the hand limit forces it */
  cashAt: number
  /** the stack fires once it outnumbers enemy armies by this ratio */
  sweepRatio: number
  /**
   * 0 ignores continents; 1 garrisons only home's chokepoints. It hurts every point
   * that uses it; kept so the exploit search can rule the axis out.
   */
  homeFocus: number
  /** 0 or 1. At 1, sets are held until forced (`cashAt` is ignored) and a tradeable set counts toward the sweep. */
  bankSets: number
  /** 0 picks the cheapest target; toward 1 prefers tiles of nearly dead, card-holding owners. */
  preyFocus: number
  /** What the strike must outweigh: every enemy army at 0, only the cheapest rival at 1. */
  strikeScope: number
}

export const POLICIES: Record<string, Policy> = {
  banker: { garrison: 3, expandTo: 10, perTurn: 2, safeOdds: 0.8, cashAt: 20, sweepRatio: 1.5, homeFocus: 0.9, bankSets: 0, preyFocus: 0, strikeScope: 0 },
  blitzer: { garrison: 1, expandTo: 42, perTurn: 42, safeOdds: 0.5, cashAt: 4, sweepRatio: 99, homeFocus: 0, bankSets: 0, preyFocus: 0, strikeScope: 0 },
  camper: { garrison: 5, expandTo: 7, perTurn: 1, safeOdds: 0.95, cashAt: 8, sweepRatio: 2.5, homeFocus: 1, bankSets: 0, preyFocus: 0, strikeScope: 0 },
  farmer: { garrison: 2, expandTo: 42, perTurn: 1, safeOdds: 0.85, cashAt: 4, sweepRatio: 99, homeFocus: 0, bankSets: 0, preyFocus: 0, strikeScope: 0 },
  // `cashAt` is inert under `bankSets`; set high to make that explicit.
  cardShark: { garrison: 1, expandTo: 42, perTurn: 1, safeOdds: 0.8, cashAt: 99, sweepRatio: 1.0, homeFocus: 0, bankSets: 1, preyFocus: 0.8, strikeScope: 0 },
}

const enemyNeighbours = (s: GameState, me: PlayerId, t: TerritoryId) =>
  ADJACENCY[t].filter((n) => s.owner[n] !== me)

const isBorder = (s: GameState, me: PlayerId, t: TerritoryId) =>
  enemyNeighbours(s, me, t).length > 0

// Foothold times efficiency, so a continent it holds nothing in scores zero however cheap it is.
function homeOf(s: GameState, me: PlayerId): ContinentId {
  const score = (c: ContinentId) => {
    const inside = TERRITORIES_IN[c]
    return CONTINENT_EFFICIENCY[c] * (inside.filter((t) => s.owner[t] === me).length / inside.length)
  }
  return CONTINENT_IDS.reduce((best, c) => (score(c) > score(best) ? c : best), CONTINENT_IDS[0])
}

const homebound = (p: Policy) => p.homeFocus >= 0.5

const doorsOf = (s: GameState, me: PlayerId): TerritoryId[] =>
  CONTINENT_BORDERS[homeOf(s, me)].filter((t) => s.owner[t] === me)

function garrisonTarget(s: GameState, me: PlayerId, t: TerritoryId, p: Policy): number {
  if (!isBorder(s, me, t)) return 1
  if (!homebound(p)) return p.garrison
  const door = CONTINENT_BORDERS[homeOf(s, me)].includes(t)
  return door ? p.garrison : Math.max(1, Math.round(p.garrison * (1 - p.homeFocus)))
}

// A border tile, or the stack can neither attack nor defend.
function stackOf(s: GameState, me: PlayerId, p: Policy): TerritoryId {
  const mine = territoriesOf(s, me)
  const front = mine.filter((t) => isBorder(s, me, t))
  const doors = homebound(p) ? doorsOf(s, me).filter((t) => front.includes(t)) : []
  const pool = doors.length ? doors : front.length ? front : mine
  return pool.reduce((best, t) => (s.troops[t] > s.troops[best] ? t : best), pool[0])
}

const enemyTroops = (s: GameState, me: PlayerId): number => {
  let sum = 0
  for (const t of Object.keys(s.troops) as TerritoryId[])
    if (s.owner[t] !== me) sum += s.troops[t]
  return sum
}

const banking = (p: Policy) => p.bankSets >= 0.5

const bankOf = (s: GameState, me: PlayerId, p: Policy): number =>
  banking(p) ? (bestTradeIn(s, me)?.value ?? 0) : 0

function cheapestRival(s: GameState, me: PlayerId): number {
  let least = Infinity
  for (const q of s.players) {
    if (!q.alive || q.id === me) continue
    let sum = 0
    for (const t of territoriesOf(s, q.id)) sum += s.troops[t]
    least = Math.min(least, sum)
  }
  return least === Infinity ? 0 : least
}

// Re-derived each call rather than latched: once a sweep starts the ratio only climbs.
function sweeping(s: GameState, me: PlayerId, p: Policy): boolean {
  const all = enemyTroops(s, me)
  const need = all + p.strikeScope * (cheapestRival(s, me) - all)
  return s.troops[stackOf(s, me, p)] - 1 + bankOf(s, me, p) >= p.sweepRatio * need
}

// Read from the log so the policy stays a pure function.
const capturesThisTurn = (s: GameState, me: PlayerId): number =>
  s.log.filter((e) => e.turn === s.turn && e.player === me && e.victim !== undefined).length

function targets(s: GameState, me: PlayerId) {
  const out: Array<{ from: TerritoryId; to: TerritoryId; odds: number }> = []
  for (const from of territoriesOf(s, me))
    for (const to of attackableFrom(s, from))
      out.push({ from, to, odds: winProb(s.troops[from] - 1, s.troops[to]) })
  return out.sort((a, b) => b.odds - a.odds)
}

// Same 0..~1 range as `odds`, so `preyFocus` weighs the two directly.
function preyScore(s: GameState, t: TerritoryId): number {
  const owner = s.players[s.owner[t]]
  const held = territoriesOf(s, owner.id).length
  return (owner.cards.length / HAND_LIMIT) * 0.6 + Math.min(1, 3 / Math.max(1, held)) * 0.4
}

function pickTarget(
  s: GameState,
  p: Policy,
  options: Array<{ from: TerritoryId; to: TerritoryId; odds: number }>,
): { from: TerritoryId; to: TerritoryId; odds: number } | null {
  if (!options.length) return null
  if (p.preyFocus <= 0) return options[0]
  return options.reduce((best, o) =>
    o.odds + p.preyFocus * preyScore(s, o.to) > best.odds + p.preyFocus * preyScore(s, best.to) ? o : best,
  )
}

export function makePolicyBot(key: string, name: string, blurb: string, p: Policy): Bot {
  return {
    key,
    name,
    blurb,

    decide(s, me, rand): Move {
      switch (s.phase) {
        // Level the border: a tower placed in setup has nothing around it and the line gets eaten.
        case 'setup': {
          const mine = territoriesOf(s, me)
          // Home and its neighbours: home tiles alone tower when the deal gave only one.
          const inside = homebound(p) ? new Set(TERRITORIES_IN[homeOf(s, me)]) : new Set<TerritoryId>()
          const home = mine.filter((t) => inside.has(t) || ADJACENCY[t].some((n) => inside.has(n)))
          const front = mine.filter((t) => isBorder(s, me, t))
          const pool = home.length ? home : front.length ? front : mine
          return {
            type: 'placeInitial',
            territory: pool.reduce((best, t) => (s.troops[t] < s.troops[best] ? t : best), pool[0]),
          }
        }

        case 'deploy': {
          const trade = bestTradeIn(s, me)
          const forced = s.players[me].cards.length >= HAND_LIMIT
          const willing = banking(p) ? sweeping(s, me, p) : trade !== null && (trade.value >= p.cashAt || sweeping(s, me, p))
          if (trade && (forced || willing))
            return { type: 'tradeCards', cards: trade.cards }

          const thin = territoriesOf(s, me)
            .filter((t) => s.troops[t] < garrisonTarget(s, me, t, p))
            .sort((a, b) => s.troops[a] - s.troops[b])
          if (thin.length) return { type: 'deploy', territory: thin[0], count: 1 }
          return { type: 'deploy', territory: stackOf(s, me, p), count: s.toDeploy }
        }

        // Home is a filter, not a bonus: any odds weighting leaks out of the continent once outside is cheaper.
        case 'attack': {
          const options = targets(s, me)
          if (!options.length) return { type: 'endAttack' }

          if (sweeping(s, me, p)) {
            const stack = stackOf(s, me, p)
            const fromStack = options.filter((o) => o.from === stack)
            const pick = pickTarget(s, p, fromStack.length ? fromStack : options)!
            return { type: 'blitz', from: pick.from, to: pick.to }
          }

          if (territoriesOf(s, me).length >= p.expandTo) return { type: 'endAttack' }
          if (capturesThisTurn(s, me) >= p.perTurn) return { type: 'endAttack' }

          const inside = TERRITORIES_IN[homeOf(s, me)]
          const athome = homebound(p) ? options.filter((o) => inside.includes(o.to)) : []
          const pick = pickTarget(s, p, (athome.length ? athome : options).filter((o) => o.odds >= p.safeOdds))
          return pick ? { type: 'blitz', from: pick.from, to: pick.to } : { type: 'endAttack' }
        }

        // Leave the garrison unless sweeping: a tile left at one army is retaken, card and all.
        case 'occupy': {
          const occ = s.pendingOccupation!
          if (sweeping(s, me, p)) return { type: 'occupy', count: occ.max }
          const keep = Math.max(0, p.garrison - 1)
          return { type: 'occupy', count: Math.min(occ.max, Math.max(occ.min, occ.max - keep)) }
        }

        case 'fortify': {
          if (!s.canFortify) return { type: 'endTurn' }
          const stack = stackOf(s, me, p)
          const reachable = connectedOwn(s, me, stack)
          const donor = territoriesOf(s, me)
            .filter((t) => t !== stack && reachable.has(t))
            .filter((t) => s.troops[t] > garrisonTarget(s, me, t, p))
            .sort((a, b) => s.troops[b] - s.troops[a])[0]
          if (!donor) return { type: 'endTurn' }
          return {
            type: 'fortify',
            from: donor,
            to: stack,
            count: s.troops[donor] - garrisonTarget(s, me, donor, p),
          }
        }

        default: {
          const moves = legalMoves(s)
          return moves[Math.floor(rand() * moves.length)]
        }
      }
    },
  }
}

export const bankerBot = makePolicyBot(
  'banker',
  'Quartermaster',
  'Banks every spare army in one stack, then cashes it into one sweep',
  POLICIES.banker,
)

export const blitzerBot = makePolicyBot(
  'blitzer',
  'Hussar',
  'Attacks anything better than a coin flip and never stops',
  POLICIES.blitzer,
)

export const camperBot = makePolicyBot(
  'camper',
  'Castellan',
  'Holds a small patch very hard and refuses to leave it',
  POLICIES.camper,
)

export const farmerBot = makePolicyBot(
  'farmer',
  'Reeve',
  'Takes one territory a turn for the card and cashes on sight',
  POLICIES.farmer,
)

export const cardSharkBot = makePolicyBot(
  'cardShark',
  'Cartomancer',
  'Farms a card a turn from one walking stack, banks sets, then cashes into a chain of eliminations',
  POLICIES.cardShark,
)

export const POOL: Bot[] = [bankerBot, blitzerBot, camperBot, farmerBot, cardSharkBot]
