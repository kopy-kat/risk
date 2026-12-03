// Scores are in armies; per-turn income converts at INCOME_HORIZON.
import { ADJACENCY, CONTINENTS, TERRITORY_IDS } from '../../engine/board'
import type { TerritoryId } from '../../engine/board'
import { cashValue, findSets } from '../../engine/cards'
import { HAND_LIMIT, continentsHeldBy, territoriesOf } from '../../engine/game'
import type { GameState, PlayerId } from '../../engine/types'
import { incomeOf } from './board-sense'

// Armies one point of per-turn income is worth; sets how greedy expansion looks.
export const INCOME_HORIZON = 6

// Below 1 so trading armies for ground, and the fresh border every capture
// creates, don't score as a loss.
export const ARMY_WEIGHT = 0.5
export const EXPOSURE_WEIGHT = 0.25

// No floor, unlike real income: with floor(n / 3) most single captures score
// zero and a move scorer learns not to attack.
const smoothIncome = (territories: number, bonus: number): number => territories / 3 + bonus

export function handValue(s: GameState, p: PlayerId): number {
  const cards = s.players[p].cards
  if (!cards.length) return 0
  const next = cashValue(s.setsTraded)
  if (findSets(cards).length) return next
  return (cards.length / 3) * next * 0.6
}

export const exposure = (s: GameState, p: PlayerId): number =>
  exposureOver(s, p, territoriesOf(s, p), Infinity).total

interface Exposed {
  total: number
  capped: number
}

function exposureOver(s: GameState, p: PlayerId, mine: TerritoryId[], cap: number): Exposed {
  let total = 0
  let capped = 0
  for (const t of mine) {
    let enemies = 0
    let bearing = 0
    for (const n of ADJACENCY[t]) {
      if (s.owner[n] === p) continue
      enemies++
      bearing += s.troops[n]
    }
    if (!enemies) continue
    const want = bearing * 0.6
    if (want > s.troops[t]) {
      const short = want - s.troops[t]
      total += short
      capped += Math.min(short, cap)
    }
  }
  return { total, capped }
}

export interface Assessment {
  territories: number
  armies: number
  income: number
  cards: number
  handValue: number
  exposure: number
  // only the reviewer sets the cap and reads this; see src/review/price.ts
  cappedExposure: number
  score: number
}

// Innermost call of every review rollout: walk the board once and compute each term once.
export function assess(s: GameState, p: PlayerId, exposureCap = Infinity): Assessment {
  const mine = territoriesOf(s, p)
  let armies = 0
  for (const t of mine) armies += s.troops[t]
  let bonus = 0
  for (const c of continentsHeldBy(s, p)) bonus += CONTINENTS[c].bonus
  const hand = handValue(s, p)
  const exposed = exposureOver(s, p, mine, exposureCap)
  return {
    territories: mine.length,
    armies,
    income: Math.max(3, Math.floor(mine.length / 3)) + bonus,
    cards: s.players[p].cards.length,
    handValue: hand,
    exposure: exposed.total,
    cappedExposure: exposed.capped,
    // exposure is discounted: defending every border is never actually correct
    score:
      smoothIncome(mine.length, bonus) * INCOME_HORIZON +
      armies * ARMY_WEIGHT +
      hand -
      exposed.total * EXPOSURE_WEIGHT,
  }
}

export function tableIncome(s: GameState): number {
  return s.players.filter((p) => p.alive).reduce((n, p) => n + incomeOf(s, p.id), 0)
}

// Past this point the cash-in ladder, not the map, decides who wins.
export const setsDominate = (s: GameState): boolean => cashValue(s.setsTraded) >= tableIncome(s)

export function relativeStanding(s: GameState, me: PlayerId): number {
  let best = 0
  for (const p of s.players) {
    if (p.id === me || !p.alive) continue
    best = Math.max(best, assess(s, p.id).score)
  }
  return assess(s, me).score - best
}

export interface Rival {
  id: PlayerId
  income: number
  cards: number
  score: number
  adjacent: boolean
  cashingSoon: boolean
}

export function rivals(s: GameState, me: PlayerId): Rival[] {
  const mine = new Set<TerritoryId>(territoriesOf(s, me))
  return s.players
    .filter((p) => p.alive && p.id !== me)
    .map((p) => ({
      id: p.id,
      income: incomeOf(s, p.id),
      cards: p.cards.length,
      score: assess(s, p.id).score,
      adjacent: territoriesOf(s, p.id).some((t) => ADJACENCY[t].some((n) => mine.has(n))),
      cashingSoon: p.cards.length >= HAND_LIMIT - 1,
    }))
}

// Deliberately rough: compares total defence with adjacent force; the dice do the real check.
export function killableRival(s: GameState, me: PlayerId, reach = 2.2, extra = 0): Rival | null {
  const mine = territoriesOf(s, me)
  for (const r of rivals(s, me)) {
    const theirs = territoriesOf(s, r.id)
    // a three-card hand is worth crossing more ground for
    const cap = r.cards >= 3 ? 8 : 5
    if (!theirs.length || theirs.length > cap) continue
    const defence = theirs.reduce((n, t) => n + s.troops[t], 0)
    const theirSet = new Set(theirs)
    // `extra` is force not yet on the board (mid-deploy or an uncashed set),
    // so the kill is visible before trading
    const force =
      extra +
      mine
        .filter((t) => ADJACENCY[t].some((n) => theirSet.has(n)))
        .reduce((n, t) => n + Math.max(0, s.troops[t] - 1), 0)
    if (force > defence * reach) return r
  }
  return null
}

export function primaryThreat(s: GameState, me: PlayerId): Rival | null {
  const rs = rivals(s, me)
  if (!rs.length) return null
  const weight = (x: Rival) => x.score * (x.adjacent ? 1 : 0.55)
  return rs.reduce((best, r) => (weight(r) > weight(best) ? r : best))
}

// Gated on cards because a camper is concentrated and small too, and shouldn't be attacked.
export function sharkLikeness(s: GameState, p: PlayerId): number {
  const cards = s.players[p].cards.length
  if (cards < 2) return 0
  const theirs = territoriesOf(s, p)
  if (!theirs.length) return 0
  let armies = 0
  let biggest = 0
  for (const t of theirs) {
    armies += s.troops[t]
    biggest = Math.max(biggest, s.troops[t])
  }
  const concentration = biggest / Math.max(1, armies)
  const compact = 1 - Math.min(1, theirs.length / 12)
  const hand = Math.min(1, cards / HAND_LIMIT)
  return concentration * 0.45 + compact * 0.25 + hand * 0.3
}

// Spots a set-racer before `bankLeader` can, which waits until sets outweigh the map.
export function profiledShark(s: GameState, me: PlayerId): { id: PlayerId; likeness: number } | null {
  let best: { id: PlayerId; likeness: number } | null = null
  for (const q of s.players) {
    if (!q.alive || q.id === me) continue
    const likeness = sharkLikeness(s, q.id)
    if (likeness >= 0.6 && (!best || likeness > best.likeness)) best = { id: q.id, likeness }
  }
  return best
}

// Lead over the runner-up, not the field average: eliminations drag the average down,
// so that ratio only climbs and the pile-on becomes permanent.
export const GANG_UP_LEAD = 1.4

// Board share the leader must hold. High on purpose: below it, attacking the leader
// mostly helps the bystanders.
export const GANG_UP_SHARE = 0.45

export interface Coalition {
  target: PlayerId
  lead: number
  againstMe: boolean
  canReach: boolean
  // someone else already hit the leader, or the leader hit us: going first only helps the bystanders
  joined: boolean
  // the target leads the set race, not the map; only this case makes consumers mass armies
  bank: boolean
}

export function coalition(s: GameState, me: PlayerId): Coalition | null {
  const live = s.players.filter((p) => p.alive)
  if (live.length < 3) return null
  const ground = groundLeader(s, live)
  const picked = ground ?? bankLeader(s, live)
  if (!picked) return null
  const { leader, lead } = picked
  const theirs = territoriesOf(s, leader)
  const mine = new Set<TerritoryId>(territoriesOf(s, me))
  const joined = s.log.some(
    (e) =>
      s.turn - e.turn <= 2 &&
      ((e.victim === leader && e.player !== null && e.player !== me && e.player !== leader) ||
        (e.victim === me && e.player === leader)),
  )
  return {
    target: leader,
    lead,
    againstMe: leader === me,
    canReach: leader !== me && theirs.some((t) => ADJACENCY[t].some((n) => mine.has(n))),
    joined,
    bank: !ground,
  }
}

function groundLeader(
  s: GameState,
  live: GameState['players'],
): { leader: PlayerId; lead: number } | null {
  const scored = live
    .map((p) => ({ id: p.id, score: assess(s, p.id).score }))
    .sort((a, b) => b.score - a.score)
  const [leader, runnerUp] = scored
  const lead = leader.score / Math.max(1, runnerUp.score)
  if (lead < GANG_UP_LEAD) return null
  if (territoriesOf(s, leader.id).length / TERRITORY_IDS.length < GANG_UP_SHARE) return null
  return { leader: leader.id, lead }
}

// Once sets outweigh the map, the leader is the biggest armies-plus-hand total, with no
// board-share gate. `cards >= 3` stops this from targeting whoever is nominally ahead.
function bankLeader(
  s: GameState,
  live: GameState['players'],
): { leader: PlayerId; lead: number } | null {
  if (!setsDominate(s)) return null
  const scored = live
    .map((p) => ({
      id: p.id,
      cards: p.cards.length,
      v:
        territoriesOf(s, p.id).reduce((n, t) => n + s.troops[t], 0) +
        handValue(s, p.id) +
        (p.cards.length >= HAND_LIMIT - 1 ? cashValue(s.setsTraded) * 0.5 : 0),
    }))
    .sort((a, b) => b.v - a.v)
  const [leader, runnerUp] = scored
  if (leader.cards < 3) return null
  const lead = leader.v / Math.max(1, runnerUp.v)
  if (lead < GANG_UP_LEAD) return null
  return { leader: leader.id, lead }
}
