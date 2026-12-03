import type { PlayerId } from '../../engine/types'
import type { GameMap, ProvinceId, Terrain } from './map'
import { STACK_LIMIT, SUPPLY_COST } from './map'
import { depthMap } from './supply'
import type { KesselState, UnitType } from './types'

// These must differ by type: equal allowances remove exploitation and outrunning supply.
export const ALLOWANCE: Record<UnitType, number> = {
  infantry: 2,
  armour: 4,
  recon: 5,
}

// A formation that takes a province by assault may move on with the remainder.
export const ASSAULT_COST = 2

export const RAIL_ALLOWANCE = 6

// Mud halves marching allowances; rail is unaffected.
export const MUD_CYCLE = 10
export const MUD_TURNS = 2
export const isMud = (turn: number) =>
  turn % MUD_CYCLE === 0 || turn % MUD_CYCLE > MUD_CYCLE - MUD_TURNS

export const allowance = (type: UnitType, turn: number): number =>
  isMud(turn) ? Math.floor(ALLOWANCE[type] / 2) : ALLOWANCE[type]

const MOVE_COST: Record<Terrain, number> = {
  plain: 1,
  urban: 1,
  hill: 1,
  forest: 2,
  marsh: 2,
  mountain: 2,
}

// Zone of control: movement ends on entering one, so fast units can't lap the front.
function watched(m: GameMap, s: KesselState, me: PlayerId): Set<ProvinceId> {
  const zoc = new Set<ProvinceId>()
  for (const f of s.formations) {
    if (f.owner === me) continue
    zoc.add(f.at)
    for (const n of m.adjacency[f.at] ?? []) zoc.add(n)
  }
  return zoc
}

export interface Reach {
  cost: Record<ProvinceId, number>
  from: Record<ProvinceId, ProvinceId>
  rail: Set<ProvinceId>
}

export interface Mover {
  id?: number
  at: ProvinceId
  owner: PlayerId
  type: UnitType
  supply?: number
}

export interface ReachOptions {
  /** set for the exploitation move after an assault */
  from?: ProvinceId
  budget?: number
  depth?: Record<ProvinceId, number>
}

// Enemy-held provinces are never entered (that is an attack); full stacks are excluded.
export function reachable(m: GameMap, s: KesselState, f: Mover, opts: ReachOptions = {}): Reach {
  const origin = opts.from ?? f.at
  const budget = opts.budget ?? allowance(f.type, s.turn)
  const zoc = watched(m, s, f.owner)
  const enemyAt = new Set(s.formations.filter((x) => x.owner !== f.owner).map((x) => x.at))
  const occupancy: Record<ProvinceId, number> = {}
  for (const x of s.formations) if (x.id !== f.id) occupancy[x.at] = (occupancy[x.at] ?? 0) + 1
  const full = (p: ProvinceId) => (occupancy[p] ?? 0) >= STACK_LIMIT[m.province[p].terrain]

  const cost: Record<ProvinceId, number> = { [origin]: 0 }
  const from: Record<ProvinceId, ProvinceId> = {}
  const open = [origin]

  while (open.length > 0) {
    let best = 0
    for (let i = 1; i < open.length; i++) if (cost[open[i]] < cost[open[best]]) best = i
    const at = open.splice(best, 1)[0]

    if (at !== origin && zoc.has(at)) continue

    for (const n of m.adjacency[at] ?? []) {
      if (enemyAt.has(n)) continue
      const next = cost[at] + MOVE_COST[m.province[n].terrain]
      if (next > budget) continue
      if (cost[n] !== undefined && cost[n] <= next) continue
      cost[n] = next
      from[n] = at
      open.push(n)
    }
  }

  const rail = new Set<ProvinceId>()
  // Rail: only in full supply, starting and ending out of contact.
  if (opts.from === undefined && opts.budget === undefined && f.supply === 3 && !zoc.has(origin)) {
    const depth = opts.depth ?? depthMap(m, s, f.owner)
    const rcost: Record<ProvinceId, number> = { [origin]: 0 }
    const rfrom: Record<ProvinceId, ProvinceId> = {}
    const queue = [origin]
    while (queue.length > 0) {
      let best = 0
      for (let i = 1; i < queue.length; i++) if (rcost[queue[i]] < rcost[queue[best]]) best = i
      const at = queue.splice(best, 1)[0]
      for (const n of m.adjacency[at] ?? []) {
        if (depth[n] === Infinity) continue
        const next = rcost[at] + SUPPLY_COST[m.province[n].terrain]
        if (next > RAIL_ALLOWANCE) continue
        if (rcost[n] !== undefined && rcost[n] <= next) continue
        rcost[n] = next
        rfrom[n] = at
        queue.push(n)
      }
    }
    for (const p of Object.keys(rcost)) {
      if (p === origin || cost[p] !== undefined || zoc.has(p)) continue
      cost[p] = rcost[p]
      rail.add(p)
      for (let at = p; at !== origin && from[at] === undefined; at = rfrom[at]) from[at] = rfrom[at]
    }
  }

  delete cost[origin]
  for (const p of Object.keys(cost)) {
    if (full(p)) {
      delete cost[p]
      rail.delete(p)
    }
  }
  return { cost, from, rail }
}

export function exploitReach(m: GameMap, s: KesselState, f: Mover, target: ProvinceId): Reach {
  const budget = allowance(f.type, s.turn) - ASSAULT_COST
  if (budget <= 0) return { cost: {}, from: {}, rail: new Set() }
  const after: KesselState = {
    ...s,
    owner: { ...s.owner, [target]: f.owner },
    formations: s.formations.filter((x) => !(x.at === target && x.owner !== f.owner)),
  }
  const reach = reachable(m, after, f, { from: target, budget })
  delete reach.cost[f.at]
  return reach
}

// Callers claim every province on the route so a deep ride can cut a supply line.
export function routeTo(reach: Reach, to: ProvinceId): ProvinceId[] {
  if (reach.cost[to] === undefined) return []
  const route: ProvinceId[] = []
  for (let at: ProvinceId | undefined = to; at !== undefined; at = reach.from[at]) route.unshift(at)
  return route.slice(1)
}

export const canReach = (m: GameMap, s: KesselState, f: Mover, to: ProvinceId): boolean =>
  reachable(m, s, f).cost[to] !== undefined
