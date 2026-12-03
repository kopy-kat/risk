import type { PlayerId } from '../../engine/types'
import type { GameBot } from '../types'
import { attackValue, defendValue, engage } from './combat'
import { ACTIVATIONS, activationsUsed, commandFrom, hqReach, inCommand } from './game'
import { STACK_LIMIT, mapOf } from './map'
import type { GameMap, ProvinceId } from './map'
import { exploitReach, reachable, routeTo } from './movement'
import { cutIf, depthMap, reconnectedIf, retreatOptions } from './supply'
import type { Formation, FormationId, KesselState, Move, Order } from './types'

export interface Doctrine {
  key: string
  name: string
  blurb: string
  attackRatio: number
  encirclement: number
  refitBelow: number
  objectivePull: number
  overreach: number
  /** Appetite for attacking enemy formations that have outrun their supply. */
  counterattack: number
  /** Worth per corps of cutting an enemy's route home or reopening one of ours. */
  sever: number
  /** Worth of pulling a corps out of a closing ring; raised by adaptation in `adapt.ts`. */
  caution?: number
}

/** The parameter space `npm run exploit:kessel` searches. */
export const DOCTRINE_RANGE: Record<Exclude<keyof Doctrine, 'key' | 'name' | 'blurb' | 'caution'>, { lo: number; hi: number }> = {
  attackRatio: { lo: 0.8, hi: 2.5 },
  encirclement: { lo: 0, hi: 3 },
  refitBelow: { lo: 0, hi: 80 },
  objectivePull: { lo: 0, hi: 2 },
  overreach: { lo: 0, hi: 1 },
  counterattack: { lo: 0, hi: 3 },
  sever: { lo: 0, hi: 3 },
}

export const DOCTRINES: Doctrine[] = [
  {
    key: 'attrition',
    name: 'Attrition',
    blurb: 'Broad frontal pressure. Attacks where the odds are clearly in its favour and holds what it takes.',
    attackRatio: 1.35,
    encirclement: 0.2,
    refitBelow: 35,
    objectivePull: 0.6,
    overreach: 0.2,
    counterattack: 0.3,
    sever: 0.4,
  },
  {
    key: 'maneuver',
    name: 'Maneuver',
    blurb: 'Concentrates, looks for the flank, and would rather cut a line of retreat than force a front.',
    attackRatio: 1.15,
    encirclement: 1.4,
    refitBelow: 30,
    objectivePull: 1,
    overreach: 0.5,
    counterattack: 0.6,
    sever: 1.2,
  },
  {
    key: 'elastic',
    name: 'Elastic Defence',
    blurb: 'Yields ground to keep formations whole, then counterattacks what has outrun its supply.',
    attackRatio: 1.3,
    encirclement: 0.9,
    refitBelow: 55,
    objectivePull: 0.45,
    overreach: 0,
    counterattack: 1.8,
    sever: 1,
  },
  {
    key: 'depth',
    name: 'Defence in Depth',
    blurb: 'Pulls corps out of closing pockets, refits early, and counterattacks whatever advances.',
    attackRatio: 0.9,
    encirclement: 1,
    refitBelow: 65,
    objectivePull: 0.85,
    overreach: 0.6,
    counterattack: 0.8,
    sever: 1.2,
    caution: 1,
  },
]

const provinceValue = (m: GameMap, p: ProvinceId) => m.province[p].vp * 2 + m.province[p].depot * 3

function distanceTo(m: GameMap, goals: ProvinceId[]): Record<ProvinceId, number> {
  const dist: Record<ProvinceId, number> = {}
  for (const id of m.ids) dist[id] = Infinity
  const queue = [...goals]
  for (const g of goals) dist[g] = 0
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]
    for (const n of m.adjacency[at] ?? []) {
      if (dist[n] !== Infinity) continue
      dist[n] = dist[at] + 1
      queue.push(n)
    }
  }
  return dist
}

/** Enemy retreat routes with one or two ways out, weighted by what they would trap. */
function chokePoints(m: GameMap, s: KesselState, me: PlayerId): Map<ProvinceId, number> {
  const out = new Map<ProvinceId, number>()
  for (const f of s.formations) {
    if (f.owner === me) continue
    const ways = retreatOptions(m, s, f)
    if (ways.length === 0 || ways.length > 2) continue
    const worth = (f.strength * 3) / ways.length
    for (const w of ways) out.set(w, (out.get(w) ?? 0) + worth)
  }
  return out
}

/**
 * Cached per turn: the board does not change while a side writes orders, and
 * recomputing per order costs a supply trace for every reachable province.
 */
interface Lines {
  raid: Map<ProvinceId, FormationId[]>
  relief(p: ProvinceId): number
}

let cached: { key: string; lines: Lines } | null = null

function linesFor(m: GameMap, s: KesselState, me: PlayerId): Lines {
  const key = `${s.mapId}|${s.turn}|${me}|${m.ids.map((id) => s.owner[id]).join('')}|` +
    s.formations.map((f) => `${f.id}@${f.at}`).join(',')
  if (cached?.key === key) return cached.lines

  const enemy = (1 - me) as PlayerId
  const theirs = depthMap(m, s, enemy)
  const ours = depthMap(m, s, me)
  const enemyAt = new Set(s.formations.filter((f) => f.owner === enemy).map((f) => f.at))
  const raid = new Map<ProvinceId, FormationId[]>()
  for (const p of m.ids) {
    if (enemyAt.has(p)) continue
    const cut = cutIf(m, s, enemy, p, theirs)
    if (cut.length > 0) raid.set(p, cut)
  }

  const relieved = new Map<ProvinceId, number>()
  const lines: Lines = {
    raid,
    relief: (p) => {
      if (!relieved.has(p)) relieved.set(p, reconnectedIf(m, s, me, p, ours).length)
      return relieved.get(p) as number
    },
  }
  cached = { key, lines }
  return lines
}

/**
 * Never into contact, where the next assault overruns it. Staged even when staying put,
 * so it is decided once a turn rather than before every order.
 */
function hqMove(m: GameMap, s: KesselState, me: PlayerId): Move | null {
  const hqs = s.sides[me].hqs
  const hq = hqs.findIndex((_, i) => s.hqOrders[i] === undefined)
  if (hq === -1) return null

  const enemyAt = new Set(s.formations.filter((f) => f.owner !== me).map((f) => f.at))
  const inContact = (p: ProvinceId) => (m.adjacency[p] ?? []).some((n) => enemyAt.has(n))
  const mine = s.formations.filter((f) => f.owner === me)
  const covered = commandFrom(m, s, me, hqs.map((at, i) => s.hqOrders[i] ?? at).filter((_, i) => i !== hq))
  const canGo = hqReach(m, s, me, hq)
  // Staying put is always legal from held ground, so this means the rules cannot move it at all.
  if (!canGo.has(hqs[hq])) return null

  let best = hqs[hq]
  let gain = -1
  for (const at of canGo) {
    if (inContact(at)) continue
    const reach = commandFrom(m, s, me, [at])
    const g = mine.reduce(
      (n, f) => n + (!covered.has(f.at) && reach.has(f.at) ? f.strength * (inContact(f.at) ? 2 : 1) : 0),
      0,
    )
    if (g > gain) {
      gain = g
      best = at
    }
  }
  return { type: 'moveHq', hq, to: best }
}

export function decideFor(
  doctrine: Doctrine,
  s: KesselState,
  me: PlayerId,
  rand: () => number,
): Move {
  const m = mapOf(s.mapId)
  const mine = s.formations.filter((f) => f.owner === me)

  // A refit order persists across turns; clear it once the formation recovers or is in contact.
  const stale = mine.find(
    (f) =>
      s.orders[f.id]?.type === 'refit' &&
      (f.cohesion >= doctrine.refitBelow ||
        (m.adjacency[f.at] ?? []).some((n) => s.formations.some((x) => x.at === n && x.owner !== me))),
  )
  if (stale) return { type: 'clearOrder', formation: stale.id }

  const relocate = hqMove(m, s, me)
  if (relocate) return relocate

  const pending = mine.filter((f) => !s.orders[f.id] && !s.delayed[f.id])
  if (pending.length === 0) return { type: 'commit' }

  const spent = activationsUsed(s, me)
  const command = inCommand(m, s, me)

  // Activations are limited, so order the formations that need them most first:
  // cornered, guarding empty threatened ground, in command, then in contact.
  const enemyAt = (p: ProvinceId) => s.formations.some((x) => x.at === p && x.owner !== me)
  const within2 = (p: ProvinceId, test: (q: ProvinceId) => boolean) =>
    (m.adjacency[p] ?? []).some((n) => test(n) || (m.adjacency[n] ?? []).some(test))
  const threatened = new Set(
    m.ids.filter(
      (p) =>
        s.owner[p] === me &&
        provinceValue(m, p) > 0 &&
        !s.formations.some((x) => x.at === p) &&
        within2(p, enemyAt),
    ),
  )
  const guardian = (f: Formation) => threatened.size > 0 && within2(f.at, (q) => threatened.has(q))
  const inContact = (f: Formation) => (m.adjacency[f.at] ?? []).some(enemyAt)
  const cornered = (x: Formation) => (doctrine.caution ?? 0) > 0 && isCornered(m, s, x)
  const f = [...pending].sort(
    (a, b) =>
      Number(cornered(b)) - Number(cornered(a)) ||
      Number(guardian(b)) - Number(guardian(a)) ||
      Number(command.has(b.id)) - Number(command.has(a.id)) ||
      Number(inContact(b)) - Number(inContact(a)) ||
      b.strength - a.strength,
  )[0]

  const afford = spent.size < ACTIVATIONS || spent.has(f.at)

  return {
    type: 'order',
    formation: f.id,
    order: orderFor(doctrine, m, s, me, f, rand, afford, command.has(f.id)),
  }
}

function orderFor(
  d: Doctrine,
  m: GameMap,
  s: KesselState,
  me: PlayerId,
  f: Formation,
  rand: () => number,
  afford: boolean,
  commanded: boolean,
): Order {
  const neighbours = m.adjacency[f.at] ?? []
  const enemyAt = (p: ProvinceId) => s.formations.filter((x) => x.at === p && x.owner !== me)
  const friendlyAt = (p: ProvinceId) => s.formations.filter((x) => x.at === p && x.owner === me)
  const chokes = chokePoints(m, s, me)
  const lines = linesFor(m, s, me)
  const raidWorth = (route: ProvinceId[]) =>
    new Set(route.flatMap((p) => lines.raid.get(p) ?? [])).size * d.sever

  if (f.cohesion < d.refitBelow && !neighbours.some((n) => enemyAt(n).length > 0)) {
    return { type: 'refit' }
  }

  const enemyNear = (p: ProvinceId) =>
    (m.adjacency[p] ?? []).some(
      (n) => enemyAt(n).length > 0 || (m.adjacency[n] ?? []).some((nn) => enemyAt(nn).length > 0),
    )
  const guardWorth = (n: ProvinceId, standing: number) =>
    s.owner[n] === me && provinceValue(m, n) > 0 && standing === 0 && enemyNear(n)
      ? provinceValue(m, n) * 0.6
      : 0

  const alone = friendlyAt(f.at).length === 1
  const caution = d.caution ?? 0
  const cornered = caution > 0 && isCornered(m, s, f)
  const openAt = (p: ProvinceId) =>
    (m.adjacency[p] ?? []).filter((n) => s.owner[n] === me && enemyAt(n).length === 0).length >= 2
  let best: { order: Order; score: number } = {
    order: { type: 'hold' },
    score: dugInWorth(f) + (alone ? guardWorth(f.at, 0) : 0) - (cornered ? caution : 0),
  }
  if (!afford) return best.order

  // With every aim held, pull back onto them rather than toward nothing.
  const goals = s.sides[me].aims.filter((p) => s.owner[p] !== me)
  const pull = distanceTo(m, goals.length > 0 ? goals : s.sides[me].aims)

  // The route counts because a march takes the ground it crosses, cutting lines on the way.
  const groundWorth = (from: ProvinceId, n: ProvinceId, route: ProvinceId[]) => {
    const closing = (chokes.get(n) ?? 0) * d.encirclement
    const advance = (pull[from] - pull[n]) * d.objectivePull
    const strain = s.owner[n] === me ? 0 : (1 - d.overreach) * 0.5
    return closing + advance + provinceValue(m, n) * 0.2 - strain + guardWorth(n, friendlyAt(n).length) +
      raidWorth(route)
  }

  // Out of command an assault goes in a turn late, against whatever is there by then.
  if (commanded && f.supply >= 3) {
    for (const n of neighbours) {
      const defenders = enemyAt(n)
      if (defenders.length === 0) continue

      // Count everyone who could join; weighed alone, a formation rarely finds the odds.
      const help = s.formations.filter(
        (x) =>
          x.owner === me &&
          x.id !== f.id &&
          (m.adjacency[x.at] ?? []).includes(n) &&
          x.supply >= 3 &&
          (!s.orders[x.id] || sameTarget(s.orders[x.id], n)),
      )
      const committed = engage(m, [f, ...help], n)
      if (!committed.some((x) => x.id === f.id)) continue
      const ours = committed.reduce((t, x) => t + attackValue(x), 0)
      const theirs = defenders.reduce((t, x) => t + defendValue(m, x, n), 0)
      const ratio = theirs === 0 ? Infinity : ours / theirs
      if (ratio < d.attackRatio) continue

      const trapped = defenders.filter((x) => retreatOptions(m, s, x).length === 0).length
      const overextended = defenders.reduce((t, x) => t + (3 - x.supply), 0)
      const score =
        ratio +
        provinceValue(m, n) * 0.4 +
        trapped * 4 * d.encirclement +
        overextended * d.counterattack +
        lines.relief(n) * d.sever +
        raidWorth([n])
      if (score <= best.score) continue

      let onward: ProvinceId | undefined
      let worth = 0
      const ride = exploitReach(m, s, f, n)
      for (const p of Object.keys(ride.cost)) {
        const w = groundWorth(n, p, [n, ...routeTo(ride, p)])
        if (w > worth) {
          worth = w
          onward = p
        }
      }
      best = { order: onward ? { type: 'attack', to: n, onward } : { type: 'attack', to: n }, score }
    }
  }

  const reach = reachable(m, s, f)
  for (const n of Object.keys(reach.cost)) {
    if (enemyAt(n).length > 0) continue
    if (friendlyAt(n).length >= STACK_LIMIT[m.province[n].terrain]) continue
    const escape = cornered && openAt(n) ? caution : 0
    const score = groundWorth(f.at, n, routeTo(reach, n)) + escape + rand() * 0.1
    if (score > best.score) best = { order: { type: 'move', to: n }, score }
  }

  return best.order
}

const sameTarget = (o: Order, n: ProvinceId) => o.type === 'attack' && o.to === n

// A garrison on its own aim is never cornered: the aim counts at the peace even inside a ring.
const isCornered = (m: GameMap, s: KesselState, f: Formation) =>
  !s.sides[f.owner].aims.includes(f.at) &&
  (m.adjacency[f.at] ?? []).some((n) => s.formations.some((x) => x.at === n && x.owner !== f.owner)) &&
  retreatOptions(m, s, f).length <= 1

const dugInWorth = (f: Formation) => 0.5 + f.dug * 0.3

export const KESSEL_BOTS: GameBot<KesselState, Move>[] = DOCTRINES.map((d) => ({
  key: `kessel-${d.key}`,
  name: d.name,
  blurb: d.blurb,
  decide: (state, me, rand) => decideFor(d, state, me, rand),
}))
