import type { PlayerId } from '../../engine/types'
import { STACK_LIMIT, SUPPLY_COST } from './map'
import type { GameMap, ProvinceId } from './map'
import type { Formation, FormationId, KesselState } from './types'

export const DRAW = { infantry: 1, armour: 2, recon: 1 } as const

/** Chain depth at which each supply state gives out. */
export const DEPTH_BANDS = [4, 8, 12] as const

export const CAPACITY_PER_DEPOT = 2

const UNREACHABLE = Infinity

/** Supply may not trace through these unless the side has a formation standing there. */
export function enemyZoc(m: GameMap, s: KesselState, me: PlayerId): Set<ProvinceId> {
  const zoc = new Set<ProvinceId>()
  const held = new Set(s.formations.filter((f) => f.owner === me).map((f) => f.at))
  for (const f of s.formations) {
    if (f.owner === me) continue
    zoc.add(f.at)
    for (const n of m.adjacency[f.at] ?? []) if (!held.has(n)) zoc.add(n)
  }
  return zoc
}

export function network(m: GameMap, s: KesselState, me: PlayerId): Set<ProvinceId> {
  const blocked = enemyZoc(m, s, me)
  const open = new Set<ProvinceId>()
  const queue: ProvinceId[] = []
  for (const p of s.sides[me].home) {
    if (s.owner[p] === me && !blocked.has(p)) {
      open.add(p)
      queue.push(p)
    }
  }
  for (let i = 0; i < queue.length; i++) {
    for (const n of m.adjacency[queue[i]] ?? []) {
      if (open.has(n) || s.owner[n] !== me || blocked.has(n)) continue
      open.add(n)
      queue.push(n)
    }
  }
  return open
}

/** A depot cut off from home issues nothing. */
export function liveDepots(
  m: GameMap,
  s: KesselState,
  me: PlayerId,
  net = network(m, s, me),
): ProvinceId[] {
  return m.ids.filter((p) => m.province[p].depot > 0 && net.has(p))
}

export function depthMap(m: GameMap, s: KesselState, me: PlayerId): Record<ProvinceId, number> {
  const blocked = enemyZoc(m, s, me)
  const dist: Record<ProvinceId, number> = {}
  for (const id of m.ids) dist[id] = UNREACHABLE

  const open = new Set<ProvinceId>()
  for (const p of liveDepots(m, s, me)) {
    dist[p] = 0
    open.add(p)
  }

  while (open.size > 0) {
    let at: ProvinceId | null = null
    let best = UNREACHABLE
    for (const p of open) {
      if (dist[p] < best) {
        best = dist[p]
        at = p
      }
    }
    if (at === null) break
    open.delete(at)

    for (const n of m.adjacency[at] ?? []) {
      if (s.owner[n] !== me) continue
      if (blocked.has(n)) continue
      const next = dist[at] + SUPPLY_COST[m.province[n].terrain]
      if (next < dist[n]) {
        dist[n] = next
        open.add(n)
      }
    }
  }
  return dist
}

const bandFor = (depth: number): number => {
  if (depth === UNREACHABLE) return 0
  for (let i = 0; i < DEPTH_BANDS.length; i++) if (depth <= DEPTH_BANDS[i]) return 3 - i
  return 0
}

/**
 * Supply state 0–3 per formation. Depot capacity is served nearest-first, so the end
 * of a long chain goes short; out of capacity caps at 1, it does not mean cut off.
 */
export function supplyStates(
  m: GameMap,
  s: KesselState,
  me: PlayerId,
  dist = depthMap(m, s, me),
): Record<number, number> {
  const capacity: Record<ProvinceId, number> = {}
  for (const p of liveDepots(m, s, me)) capacity[p] = m.province[p].depot * CAPACITY_PER_DEPOT

  const byDepth = s.formations.filter((f) => f.owner === me).sort((a, b) => dist[a.at] - dist[b.at])

  const out: Record<number, number> = {}
  for (const f of byDepth) {
    const depth = dist[f.at]
    if (depth === UNREACHABLE) {
      out[f.id] = 0
      continue
    }
    const source = nearestWithCapacity(m, f.at, capacity, dist)
    if (source === null) {
      out[f.id] = Math.min(1, bandFor(depth))
      continue
    }
    capacity[source] -= DRAW[f.type]
    out[f.id] = bandFor(depth)
  }
  return out
}

/** `victim`'s formations that would lose every route home if the other side stood a corps in `p`. */
export function cutIf(
  m: GameMap,
  s: KesselState,
  victim: PlayerId,
  p: ProvinceId,
  before = depthMap(m, s, victim),
): FormationId[] {
  const enemy = (1 - victim) as PlayerId
  const ghost: Formation = {
    id: -1, owner: enemy, type: 'infantry', at: p, strength: 1, cohesion: 100, wear: 0, dug: 0, supply: 3, cut: 0, rest: 0,
  }
  const after = depthMap(m, {
    ...s,
    owner: { ...s.owner, [p]: enemy },
    formations: [...s.formations.filter((f) => !(f.at === p && f.owner === victim)), ghost],
  }, victim)
  return s.formations
    .filter((f) => f.owner === victim && f.at !== p && before[f.at] !== UNREACHABLE && after[f.at] === UNREACHABLE)
    .map((f) => f.id)
}

export function reconnectedIf(
  m: GameMap,
  s: KesselState,
  side: PlayerId,
  p: ProvinceId,
  before = depthMap(m, s, side),
): FormationId[] {
  const after = depthMap(m, {
    ...s,
    owner: { ...s.owner, [p]: side },
    formations: s.formations.filter((f) => !(f.at === p && f.owner !== side)),
  }, side)
  return s.formations
    .filter((f) => f.owner === side && before[f.at] === UNREACHABLE && after[f.at] !== UNREACHABLE)
    .map((f) => f.id)
}

/**
 * A cut-off corps keeps its supply the first turn and loses one a turn after, so a
 * single raid through the rear does not stop a pocket from attacking its way out.
 */
export function supplyNext(
  m: GameMap,
  s: KesselState,
  me: PlayerId,
): Record<FormationId, { supply: number; cut: number }> {
  const dist = depthMap(m, s, me)
  const line = supplyStates(m, s, me, dist)
  const out: Record<FormationId, { supply: number; cut: number }> = {}
  for (const f of s.formations) {
    if (f.owner !== me) continue
    out[f.id] = dist[f.at] === UNREACHABLE
      ? { supply: f.cut === 0 ? f.supply : Math.max(0, f.supply - 1), cut: f.cut + 1 }
      : { supply: line[f.id], cut: 0 }
  }
  return out
}

/** Approximated by depth rather than solving the assignment; they differ only on equal-length chains. */
function nearestWithCapacity(
  m: GameMap,
  from: ProvinceId,
  capacity: Record<ProvinceId, number>,
  dist: Record<ProvinceId, number>,
): ProvinceId | null {
  if (dist[from] === UNREACHABLE) return null
  let best: ProvinceId | null = null
  let bestDepth = UNREACHABLE
  for (const p of m.ids) {
    if (!(p in capacity) || capacity[p] <= 0) continue
    const d = dist[p] + dist[from]
    if (d < bestDepth) {
      bestDepth = d
      best = p
    }
  }
  return best
}

/** Empty means a beaten formation surrenders. Kept cheap and unordered: it is called many times a turn. */
export function retreatOptions(m: GameMap, s: KesselState, f: Formation): ProvinceId[] {
  const enemyAt = new Set(s.formations.filter((x) => x.owner !== f.owner).map((x) => x.at))
  return (m.adjacency[f.at] ?? []).filter(
    (n) =>
      !enemyAt.has(n) &&
      s.owner[n] === f.owner &&
      s.formations.filter((x) => x.at === n && x.id !== f.id).length <
        STACK_LIMIT[m.province[n].terrain],
  )
}

export function retreatTargets(
  m: GameMap,
  s: KesselState,
  f: Formation,
  dist = depthMap(m, s, f.owner),
): ProvinceId[] {
  return retreatOptions(m, s, f).sort((a, b) => dist[a] - dist[b])
}
