import { rngFrom } from '../../engine/rng'
import type { PlayerId, SeatConfig } from '../../engine/types'
import type { GameView } from '../types'
import { applyLoss, engage, resolve } from './combat'
import { updateSightings } from './intel'
import { STACK_LIMIT, mapOf } from './map'
import type { GameMap, ProvinceId } from './map'
import { ASSAULT_COST, allowance, exploitReach, reachable, routeTo } from './movement'
import { depthMap, liveDepots, network, retreatTargets, supplyNext } from './supply'
import { MISSIONS, levelled, missionOf } from './missions'
import type { Mission } from './missions'
import type { Carried, Formation, FormationId, KesselState, Move, Order, Side, UnitType, Verdict } from './types'

export const RULES_VERSION = ['kessel3', 'rear', 'rail6', 'exploit', 'mud10', 'hq2r3', 'battles'].join('|')

/** Provinces, not formations, set in motion per turn, so concentrating a push is cheaper than spreading it. */
export const ACTIVATIONS = 7

/** Out of command, a move or attack order is carried out a turn late. Radius counts own ground only. */
export const HQS_PER_SIDE = 2
export const COMMAND_RADIUS = 3
export const HQ_MOVE = 4

const REFIT_GAIN = 30
const RECOVER_GAIN = 12
const STARVE_COHESION = 15
const STARVE_WEAR = 25

export const STRENGTH: Record<UnitType, number> = { infantry: 3, armour: 3, recon: 1 }

/** Consecutive turns refitting on a live railhead to regain a step. */
export const REPLACEMENT_TURNS = 3

/** Gap between the sides' shares of the objectives for a win to count as more than narrow. */
export const VERDICT_MARGIN: Record<'decisive' | 'clear', number> = { decisive: 0.5, clear: 0.25 }

export interface KesselOptions {
  seats: SeatConfig[]
  seed?: number
  record?: boolean
  scenario?: string
  level?: number
  /** Survivors of the campaign's last battle, filling this mission's slots. */
  army?: Carried[]
}

export function createGame({ seats, seed = 1, record = true, scenario, level = 0, army }: KesselOptions): KesselState {
  if (seats.length !== 2) throw new Error('Kessel is a two-sided game')
  const mission = levelled(missionOf(scenario ?? MISSIONS[0].id), level)
  const m = mapOf(mission.mapId)
  const { owner, home, formations } = fromMission(m, mission, army)

  const sides: Side[] = seats.map((seat, id) => ({
    id,
    name: mission.sides[id],
    color: seat.color ?? id,
    bot: seat.bot,
    alive: true,
    aims: [...mission.aims],
    home: home[id],
    seen: {},
    hqs: [],
  }))
  for (const side of sides) side.hqs = placeHqs(m, owner, formations, side.id)

  const s: KesselState = {
    mapId: m.id,
    sides,
    owner,
    formations,
    orders: {},
    delayed: {},
    hqOrders: {},
    phase: 'orders',
    current: 0,
    turn: 1,
    log: [],
    moves: [],
    record,
    rngState: seed | 0,
    winner: null,
    nextFormationId: mission.formations.length,
    peace: null,
    turnLimit: mission.turns,
    arrivals: mission.arrivals ?? [],
    ...(mission.save && { save: { ...mission.save, side: mission.player } }),
  }

  const states = supplyNext(m, s, 0)
  for (const f of s.formations) if (f.owner === 0) Object.assign(f, states[f.id])
  for (const side of s.sides) side.seen = updateSightings(m, s, side.id)
  return s
}

/**
 * With a carried army, each slot takes the strongest survivor of its type or stays empty;
 * `fresh` slots always arrive. Ids stay the mission-list index so `save` can name them.
 */
function fromMission(m: GameMap, mission: Mission, army?: Carried[]) {
  const held = new Set(mission.held)
  const owner: Record<ProvinceId, PlayerId> = {}
  for (const id of m.ids) owner[id] = held.has(id) ? 0 : 1
  const pool = army ? [...army].sort((a, b) => b.strength - a.strength) : null
  const formations: Formation[] = []
  mission.formations.forEach((f, i) => {
    let strength = f.strength
    if (pool && f.side === mission.player && !f.fresh) {
      const k = pool.findIndex((c) => c.type === f.type)
      if (k === -1) return
      strength = pool.splice(k, 1)[0].strength
    }
    formations.push({ ...raise(i, f.side, f.type, f.at), ...(strength !== undefined && { strength }) })
  })
  return { owner, home: [[...mission.home[0]], [...mission.home[1]]] as [ProvinceId[], ProvinceId[]], formations }
}

export const survivors = (s: KesselState, p: PlayerId): Carried[] =>
  s.formations.filter((f) => f.owner === p).map((f) => ({ type: f.type, strength: f.strength }))

const raise = (id: number, owner: PlayerId, type: UnitType, at: ProvinceId): Formation => ({
  id,
  owner,
  type,
  at,
  strength: STRENGTH[type],
  cohesion: 100,
  wear: 0,
  dug: 0,
  supply: 3,
  cut: 0,
  rest: 0,
})

/** Never on the contact line, where the first assault would overrun it. */
function placeHqs(
  m: GameMap,
  owner: Record<ProvinceId, PlayerId>,
  formations: Formation[],
  p: PlayerId,
): ProvinceId[] {
  const own = m.ids.filter((id) => owner[id] === p)
  const onLine = (id: ProvinceId) => (m.adjacency[id] ?? []).some((n) => owner[n] !== p)
  const mine = formations.filter((f) => f.owner === p)
  const reach = new Map(own.map((id) => [id, groundWithin(m, owner, p, [id], COMMAND_RADIUS)]))
  const picked: ProvinceId[] = []
  const covered = new Set<FormationId>()
  for (let i = 0; i < HQS_PER_SIDE; i++) {
    let best: ProvinceId | null = null
    let gain = -1
    for (const id of own) {
      if (onLine(id) || picked.includes(id)) continue
      const near = reach.get(id) as Set<ProvinceId>
      const g = mine.reduce((n, f) => n + (!covered.has(f.id) && near.has(f.at) ? (onLine(f.at) ? 2 : 1) : 0), 0)
      if (g > gain) {
        gain = g
        best = id
      }
    }
    if (best === null) break
    picked.push(best)
    for (const f of mine) if ((reach.get(best) as Set<ProvinceId>).has(f.at)) covered.add(f.id)
  }
  return picked
}

function groundWithin(
  m: GameMap,
  owner: Record<ProvinceId, PlayerId>,
  p: PlayerId,
  from: ProvinceId[],
  radius: number,
): Set<ProvinceId> {
  let ring = from.filter((id) => owner[id] === p)
  const seen = new Set<ProvinceId>(ring)
  for (let d = 0; d < radius && ring.length > 0; d++) {
    const next: ProvinceId[] = []
    for (const at of ring) {
      for (const n of m.adjacency[at] ?? []) {
        if (seen.has(n) || owner[n] !== p) continue
        seen.add(n)
        next.push(n)
      }
    }
    ring = next
  }
  return seen
}

export const commandFrom = (m: GameMap, s: KesselState, p: PlayerId, from: ProvinceId[]): Set<ProvinceId> =>
  groundWithin(m, s.owner, p, from, COMMAND_RADIUS)

/** A side with no headquarters commands everything, for scenarios and tests that place none. */
export function inCommand(m: GameMap, s: KesselState, p: PlayerId): Set<FormationId> {
  const mine = s.formations.filter((f) => f.owner === p)
  if (s.sides[p].hqs.length === 0) return new Set(mine.map((f) => f.id))
  const reach = commandFrom(m, s, p, s.sides[p].hqs)
  return new Set(mine.filter((f) => reach.has(f.at)).map((f) => f.id))
}

export function hqReach(m: GameMap, s: KesselState, p: PlayerId, hq: number): Set<ProvinceId> {
  const at = s.sides[p].hqs[hq]
  return at === undefined ? new Set() : groundWithin(m, s.owner, p, [at], HQ_MOVE)
}

const clone = (s: KesselState): KesselState => ({
  ...s,
  sides: s.sides.map((x) => ({ ...x, aims: [...x.aims], hqs: [...x.hqs] })),
  owner: { ...s.owner },
  formations: s.formations.map((f) => ({ ...f })),
  orders: { ...s.orders },
  delayed: { ...s.delayed },
  hqOrders: { ...s.hqOrders },
  log: [...s.log],
  moves: s.record ? [...s.moves] : s.moves,
})

const log = (s: KesselState, player: PlayerId | null, text: string) => {
  s.log.push({ turn: s.turn, player, text })
}

const need = (cond: boolean, why: string) => {
  if (!cond) throw new Error(why)
}

const at = (s: KesselState, where: ProvinceId) => s.formations.filter((f) => f.at === where)

export function applyMove(s0: KesselState, move: Move): KesselState {
  const s = clone(s0)
  const m = mapOf(s.mapId)
  if (s.record) s.moves.push(move)
  const me = s.current

  switch (move.type) {
    case 'order': {
      need(s.phase === 'orders', 'not the order phase')
      const f = s.formations.find((x) => x.id === move.formation)
      need(!!f && f.owner === me, 'not your formation')
      need(!s.delayed[move.formation], "still carrying out last turn's order")
      need(legalOrder(m, s, f as Formation, move.order), 'illegal order')
      need(
        activationsAfter(s, me, (f as Formation).at, move.order) <= ACTIVATIONS,
        'no activations left this turn',
      )
      s.orders[move.formation] = move.order
      break
    }
    case 'clearOrder': {
      need(s.phase === 'orders', 'not the order phase')
      delete s.orders[move.formation]
      break
    }
    case 'moveHq': {
      need(s.phase === 'orders', 'not the order phase')
      need(move.hq >= 0 && move.hq < s.sides[me].hqs.length, 'no such headquarters')
      if (move.to === null) {
        delete s.hqOrders[move.hq]
        break
      }
      need(hqReach(m, s, me, move.hq).has(move.to), 'the headquarters cannot get there this turn')
      s.hqOrders[move.hq] = move.to
      break
    }
    case 'commit': {
      need(s.phase === 'orders', 'not the order phase')
      return endTurn(m, resolveTurn(m, s))
    }
  }
  return s
}

/** Holding and refitting are free. */
export function activationsUsed(s: KesselState, p: PlayerId): Set<ProvinceId> {
  const out = new Set<ProvinceId>()
  for (const f of s.formations) {
    if (f.owner !== p) continue
    const o = s.orders[f.id]
    if (o && (o.type === 'move' || o.type === 'attack')) out.add(f.at)
  }
  return out
}

const activationsAfter = (s: KesselState, p: PlayerId, from: ProvinceId, order: Order): number => {
  if (order.type !== 'move' && order.type !== 'attack') return activationsUsed(s, p).size
  const after = activationsUsed(s, p)
  after.add(from)
  return after.size
}

function legalOrder(m: GameMap, s: KesselState, f: Formation, order: Order): boolean {
  switch (order.type) {
    case 'hold':
    case 'refit':
      return true
    case 'move':
      return reachable(m, s, f).cost[order.to] !== undefined
    case 'attack':
      // Anything short of full supply can hold but not attack.
      return (
        f.supply >= 3 &&
        (m.adjacency[f.at] ?? []).includes(order.to) &&
        at(s, order.to).some((x) => x.owner !== f.owner) &&
        (order.onward === undefined || exploitReach(m, s, f, order.to).cost[order.onward] !== undefined)
      )
  }
}

export function legalMoves(s: KesselState, p: PlayerId): Move[] {
  if (p !== s.current) return []
  const m = mapOf(s.mapId)

  if (s.phase !== 'orders') return []

  const out: Move[] = [{ type: 'commit' }]

  for (let hq = 0; hq < s.sides[p].hqs.length; hq++) {
    for (const to of hqReach(m, s, p, hq)) out.push({ type: 'moveHq', hq, to })
  }

  const spent = activationsUsed(s, p)
  const depth = depthMap(m, s, p)
  for (const f of s.formations) {
    if (f.owner !== p || s.delayed[f.id]) continue
    const orders: Order[] = [{ type: 'hold' }, { type: 'refit' }]
    if (spent.size < ACTIVATIONS || spent.has(f.at)) {
      for (const n of Object.keys(reachable(m, s, f, { depth }).cost)) orders.push({ type: 'move', to: n })
      for (const n of m.adjacency[f.at] ?? []) orders.push({ type: 'attack', to: n })
    }
    for (const order of orders) {
      if (legalOrder(m, s, f, order)) out.push({ type: 'order', formation: f.id, order })
    }
  }
  return out
}

function resolveTurn(m: GameMap, s: KesselState): KesselState {
  const me = s.current
  const rng = rngFrom(s.rngState)
  const rand = () => rng.next()

  const mine = s.formations.filter((f) => f.owner === me)

  // Command is measured on the board the orders were written on, before anything moves.
  const command = inCommand(m, s, me)
  const sent: Record<FormationId, Order> = {}
  for (const f of mine) {
    const late = s.delayed[f.id]
    const order = s.orders[f.id]
    delete s.delayed[f.id]
    if (late) {
      s.orders[f.id] = late
    } else if (order && (order.type === 'move' || order.type === 'attack') && !command.has(f.id)) {
      sent[f.id] = order
      delete s.orders[f.id]
    }
  }

  const ordered = (type: Order['type']) => mine.filter((f) => s.orders[f.id]?.type === type)

  for (const f of mine) {
    const o = s.orders[f.id]
    if (!o || o.type === 'hold') f.dug = Math.min(3, f.dug + 1)
  }

  const railheads = new Set(liveDepots(m, s, me))
  for (const f of mine) {
    if (s.orders[f.id]?.type !== 'refit') {
      f.rest = 0
      continue
    }
    f.cohesion = Math.min(100, f.cohesion + (f.supply >= 2 ? REFIT_GAIN : RECOVER_GAIN))
    f.dug = 0
    if (f.supply >= 3 && railheads.has(f.at) && f.strength < STRENGTH[f.type]) {
      f.rest += 1
      if (f.rest >= REPLACEMENT_TURNS) {
        f.strength += 1
        f.rest = 0
        log(s, me, `${m.province[f.at].name}: ${CORPS[f.type]} is brought back up to strength`)
      }
    } else f.rest = 0
  }

  for (const f of ordered('move')) {
    const order = s.orders[f.id] as { type: 'move'; to: ProvinceId }
    const reach = reachable(m, s, f)
    if (reach.cost[order.to] === undefined) continue
    for (const p of routeTo(reach, order.to)) s.owner[p] = me
    f.at = order.to
    f.dug = 0
  }

  const attacks = new Map<ProvinceId, Formation[]>()
  for (const f of ordered('attack')) {
    const order = s.orders[f.id] as { type: 'attack'; to: ProvinceId }
    if (!legalOrder(m, s, f, { type: 'attack', to: order.to })) continue
    attacks.set(order.to, [...(attacks.get(order.to) ?? []), f])
  }

  for (const [target, all] of attacks) {
    const defenders = at(s, target).filter((f) => f.owner !== me)
    if (defenders.length === 0) continue

    // Frontage caps what reaches the fight, so converging from several borders beats stacking on one.
    const committed = engage(m, all, target)

    const engagement = resolve(m, committed, defenders, target, rand)
    for (const f of committed) Object.assign(f, applyLoss(f, engagement.attackerLoss))
    for (const f of defenders) Object.assign(f, applyLoss(f, engagement.defenderLoss))

    const fallback = depthMap(m, s, defenders[0].owner)
    for (const f of defenders) {
      if (f.strength <= 0) {
        // Destroyed in the open a formation leaves a remnant; in a pocket it leaves nothing.
        const rear = retreatTargets(m, s, f, fallback)
        remove(m, s, f, 'is destroyed')
        if (rear.length > 0) cadre(s, f, rear[0])
        continue
      }
      if (f.cohesion > 0) continue
      const where = retreatTargets(m, s, f, fallback)
      if (where.length === 0) {
        remove(m, s, f, 'is encircled and surrenders')
        continue
      }
      f.at = where[0]
      f.dug = 0
      f.cohesion = 5
    }
    for (const f of committed) if (f.strength <= 0) remove(m, s, f, 'is destroyed')

    if (at(s, target).length === 0 || at(s, target).every((f) => f.owner === me)) {
      s.owner[target] = me
      const room = STACK_LIMIT[m.province[target].terrain] - at(s, target).length
      const advancing = committed
        .filter((f) => f.strength > 0 && f.at !== target)
        .sort((a, b) => b.cohesion - a.cohesion)
        .slice(0, Math.max(0, room))
      for (const f of advancing) {
        f.at = target
        f.dug = 0
      }
      log(s, me, `takes ${m.province[target].name}`)

      for (const f of advancing) {
        const onward = (s.orders[f.id] as { onward?: ProvinceId }).onward
        if (!onward || onward === target) continue
        const reach = reachable(m, s, f, { from: target, budget: allowance(f.type, s.turn) - ASSAULT_COST })
        if (reach.cost[onward] === undefined) continue
        for (const p of routeTo(reach, onward)) s.owner[p] = me
        f.at = onward
        f.dug = 0
        log(s, me, `rides on to ${m.province[onward].name}`)
      }
    } else {
      log(s, me, `is repulsed at ${m.province[target].name}`)
    }
  }

  const standing: Record<number, Order> = {}
  for (const f of s.formations) {
    const o = s.orders[f.id]
    if (!o) continue
    if (f.owner !== me || o.type === 'refit') standing[f.id] = o
  }
  s.orders = standing

  // Headquarters move last so a relocation only affects next turn's command.
  for (const [hq, to] of Object.entries(s.hqOrders)) {
    if (s.owner[to] === me) s.sides[me].hqs[Number(hq)] = to
  }
  s.hqOrders = {}
  displaceOverrun(m, s)
  Object.assign(s.delayed, sent)

  s.rngState = rng.state
  return s
}

/** An overrun headquarters falls back rather than being destroyed. */
function displaceOverrun(m: GameMap, s: KesselState) {
  for (const side of s.sides) {
    side.hqs = side.hqs.map((hq) => {
      if (s.owner[hq] === side.id) return hq
      const to = nearestQuietGround(m, s, side.id, hq)
      if (to !== hq) log(s, side.id, `${m.province[hq].name}: headquarters overrun, falls back to ${m.province[to].name}`)
      return to
    })
  }
}

function nearestQuietGround(m: GameMap, s: KesselState, p: PlayerId, from: ProvinceId): ProvinceId {
  const enemyAt = new Set(s.formations.filter((f) => f.owner !== p).map((f) => f.at))
  const quiet = (id: ProvinceId) => !(m.adjacency[id] ?? []).some((n) => enemyAt.has(n))
  const seen = new Set<ProvinceId>([from])
  const queue = [from]
  let fallback: ProvinceId | null = null
  for (let i = 0; i < queue.length; i++) {
    const here = queue[i]
    if (s.owner[here] === p) {
      if (quiet(here)) return here
      fallback ??= here
    }
    for (const n of m.adjacency[here] ?? []) {
      if (seen.has(n)) continue
      seen.add(n)
      queue.push(n)
    }
  }
  return fallback ?? from
}

const CORPS: Record<UnitType, string> = {
  infantry: 'an infantry corps',
  armour: 'an armoured corps',
  recon: 'a reconnaissance corps',
}

const CADRE_COHESION = 30

function cadre(s: KesselState, f: Formation, at: ProvinceId) {
  s.formations.push({
    ...raise(s.nextFormationId++, f.owner, f.type, at),
    strength: 1,
    cohesion: CADRE_COHESION,
    supply: f.supply,
    cut: f.cut,
  })
}

function remove(m: GameMap, s: KesselState, f: Formation, why: string) {
  s.formations = s.formations.filter((x) => x.id !== f.id)
  log(s, f.owner, `${m.province[f.at].name}: ${CORPS[f.type]} ${why}`)
}

const objectivesHeld = (m: GameMap, s: KesselState, p: PlayerId): number =>
  s.sides[p].aims.reduce((n, id) => n + (s.owner[id] === p ? m.province[id].vp : 0), 0)

/** Largest railhead first: the one nearest home can be a backwater at the end of a sea link. */
export function rearmostRailhead(m: GameMap, s: KesselState, p: PlayerId): ProvinceId | null {
  const net = network(m, s, p)
  const hops: Record<ProvinceId, number> = {}
  const queue: ProvinceId[] = []
  for (const h of s.sides[p].home) {
    if (!net.has(h)) continue
    hops[h] = 0
    queue.push(h)
  }
  for (let i = 0; i < queue.length; i++) {
    for (const n of m.adjacency[queue[i]] ?? []) {
      if (hops[n] !== undefined || !net.has(n)) continue
      hops[n] = hops[queue[i]] + 1
      queue.push(n)
    }
  }
  return (
    liveDepots(m, s, p, net)
      .filter((d) => at(s, d).length < STACK_LIMIT[m.province[d].terrain])
      .sort(
        (a, b) =>
          m.province[b].depot - m.province[a].depot || hops[a] - hops[b] || (a < b ? -1 : 1),
      )[0] ?? null
  )
}

function endTurn(m: GameMap, s: KesselState): KesselState {
  const next = (1 - s.current) as PlayerId

  const states = supplyNext(m, s, next)
  for (const f of s.formations) {
    if (f.owner !== next) continue
    Object.assign(f, states[f.id])
    // A pocket only starves while an enemy is adjacent, so cutting a line and walking away does not kill.
    const pressed = (m.adjacency[f.at] ?? []).some((n) =>
      s.formations.some((x) => x.at === n && x.owner !== next && x.supply >= 2),
    )
    if (f.supply === 0 && pressed) {
      Object.assign(f, applyLoss(f, STARVE_WEAR))
      f.cohesion = Math.max(0, f.cohesion - STARVE_COHESION)
    } else if (f.supply >= 2) {
      f.cohesion = Math.min(100, f.cohesion + RECOVER_GAIN)
    }
  }

  for (const f of s.formations.filter((x) => x.owner === next && x.strength <= 0)) {
    remove(m, s, f, 'starves in the pocket')
  }

  s.current = next
  if (next === 0) s.turn += 1
  s.phase = 'orders'

  if (next === 0) {
    for (const a of s.arrivals.filter((x) => x.turn === s.turn)) {
      const there = a.at !== undefined && s.owner[a.at] === a.side &&
        at(s, a.at).length < STACK_LIMIT[m.province[a.at].terrain]
      const where = there ? (a.at as ProvinceId) : rearmostRailhead(m, s, a.side)
      if (where === null) continue
      s.formations.push(raise(s.nextFormationId++, a.side, a.type, where))
      log(s, a.side, `${m.province[where].name}: ${CORPS[a.type]} arrives by rail`)
    }
  }

  for (const side of s.sides) side.seen = updateSightings(m, s, side.id)

  // Drop a finished refit so the formation digs in instead of wasting a turn.
  for (const id of Object.keys(s.orders)) {
    const o = s.orders[Number(id)]
    const f = s.formations.find((x) => x.id === Number(id))
    if (!f) {
      delete s.orders[Number(id)]
      continue
    }
    if (o.type !== 'refit') continue
    const railheads = liveDepots(m, s, f.owner)
    const rebuilding = f.strength < STRENGTH[f.type] && railheads.includes(f.at)
    if (f.cohesion >= 100 && !rebuilding) delete s.orders[Number(id)]
  }
  for (const id of Object.keys(s.delayed)) {
    if (!s.formations.some((f) => f.id === Number(id))) delete s.delayed[Number(id)]
  }

  if (!s.formations.some((f) => f.owner === next)) return settle(m, s)
  if (s.turn > s.turnLimit) return settle(m, s)
  return s
}

const aimScore = (m: GameMap, s: KesselState, p: PlayerId): number => {
  const total = s.sides[p].aims.reduce((n, id) => n + m.province[id].vp, 0)
  return total === 0 ? 0 : objectivesHeld(m, s, p) / total
}

const groundHeld = (m: GameMap, s: KesselState, p: PlayerId): number =>
  m.ids.reduce((n, id) => n + (s.owner[id] === p ? m.province[id].vp : 0), 0)

/** Total value held breaks ties, so two sides that both missed their aims do not always draw. */
function settle(m: GameMap, s: KesselState): KesselState {
  const aims = s.sides.map((side) => aimScore(m, s, side.id))
  const ground = s.sides.map((side) => groundHeld(m, s, side.id))
  const score = aims[0] === aims[1] ? ground : aims
  s.winner = score[0] === score[1] ? null : score[0] > score[1] ? 0 : 1
  let saved: number | undefined
  if (s.save) {
    const home = depthMap(m, s, s.save.side)
    const pocket = new Set(s.save.pocket)
    saved = s.formations.filter((f) => pocket.has(f.id) && home[f.at] !== Infinity).length
    s.winner = saved >= s.save.stars[0] ? s.save.side : ((1 - s.save.side) as PlayerId)
  }
  const verdict = verdictOf(aims, s.winner)
  s.peace = { aims, ground, verdict, ...(saved !== undefined && { saved }) }
  s.phase = 'gameOver'
  log(s, s.winner, s.winner === null ? 'the battle ends in stalemate' : `wins the battle — a ${verdict} result`)
  return s
}

function verdictOf(aims: number[], winner: PlayerId | null): Verdict {
  if (winner === null) return 'stalemate'
  const margin = aims[winner] - aims[1 - winner]
  return margin >= VERDICT_MARGIN.decisive ? 'decisive' : margin >= VERDICT_MARGIN.clear ? 'clear' : 'narrow'
}

export function view(s: KesselState): GameView {
  const m = mapOf(s.mapId)
  const score = s.sides.map((side) => aimScore(m, s, side.id))
  const sum = score.reduce((a, b) => a + b, 0)
  return {
    current: s.current,
    turn: s.turn,
    winner: s.winner,
    over: s.phase === 'gameOver',
    players: s.sides.map((x) => ({ id: x.id, name: x.name, bot: x.bot, alive: x.alive })),
    standing: sum === 0 ? score.map(() => 1 / score.length) : score.map((n) => n / sum),
  }
}
