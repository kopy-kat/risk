/**
 * Position value from one side's view, in steps of a fully supplied formation.
 * Weights are set by hand, not fitted; `npm run review-check:kessel` tests them.
 */
import type { PlayerId } from '../../engine/types'
import { REPLACEMENT_TURNS, STRENGTH } from './game'
import { mapOf } from './map'
import type { GameMap, ProvinceId } from './map'
import { retreatOptions, supplyNext } from './supply'
import type { KesselState } from './types'

/** Bounded so the turn that decides a battle does not swamp every other turn's cost. */
export const WIN_BONUS = 20

/** Steeper than combat's supply multiplier: a cut-off corps is about to be lost, not just weak. */
const SUPPLY_WORTH = [0.3, 0.6, 0.9, 1] as const

/** Per step, below a step's own worth because cohesion recovers and strength does not. */
const COHESION_VALUE = 0.5

/** Only fully supplied formations can attack, a cliff that scaling strength by supply misses. */
const READY_VALUE = 0.5

/** Above a whole army's steps: aims win the battle, not annihilation. */
const AIM_VALUE = 14

const GROUND_VALUE = 0.8

/**
 * Gradient toward unheld aims, measured from held ground rather than the nearest
 * formation so one recon corps sent ahead does not count as the front advancing.
 */
const AIM_REACH = 1

const AIM_HORIZON = 10

/** Non-zero so ground with no objective value is not free to give away; supply traces through it. */
const PROVINCE_VALUE = 0.4

const DUG_VALUE = 0.3

/** Beyond its steps: one fewer counter on the map and in the campaign's next battle. */
const CORPS_VALUE = 2

/** Below one because the next turn may not be spent resting. */
const REST_VALUE = 0.8

/**
 * Cost of a pressed formation with zero or one line of retreat, as a fraction of its strength.
 * The one-way figure is small because almost every formation on a dense front has one road back.
 */
const TRAP_CREDIT = [0.85, 0.12] as const

/** A fresh corps takes several engagements to break, so a just-closed ring is not yet a kill. */
const TRAP_WHEN_FRESH = 0.25

const trapCost = (strength: number, cohesion: number, ways: number) =>
  TRAP_CREDIT[ways] *
  strength *
  (TRAP_WHEN_FRESH + (1 - TRAP_WHEN_FRESH) * (1 - Math.max(0, Math.min(100, cohesion)) / 100))

export interface Assessment {
  aims: number
  reach: number
  ground: number
  provinces: number
  force: number
  cohesion: number
  ready: number
  dug: number
  corps: number
  trapped: number
  score: number
}

/**
 * `supply` is passed in because the formations' own field is only refreshed for the
 * side about to move, which would hide a culminating point.
 */
export function assess(
  m: GameMap,
  s: KesselState,
  p: PlayerId,
  supply: Record<number, number>,
): Assessment {
  const side = s.sides[p]
  const aims = side.aims.reduce((n, id) => n + (s.owner[id] === p ? m.province[id].vp : 0), 0)
  let ground = 0
  let provinces = 0
  for (const id of m.ids) {
    if (s.owner[id] !== p) continue
    provinces++
    ground += m.province[id].vp
  }

  const away = side.aims.some((id) => s.owner[id] !== p) ? distanceFromHeld(m, s, p) : null
  const reach = away
    ? side.aims.reduce((n, id) => {
        if (s.owner[id] === p) return n
        const closeness = Math.max(0, (AIM_HORIZON - away[id]) / AIM_HORIZON)
        return n + m.province[id].vp * closeness
      }, 0)
    : 0

  const enemyAt = new Set(s.formations.filter((f) => f.owner !== p).map((f) => f.at))
  const pressed = (at: ProvinceId) => (m.adjacency[at] ?? []).some((n) => enemyAt.has(n))

  let force = 0
  let cohesion = 0
  let ready = 0
  let dug = 0
  let trapped = 0
  let corps = 0
  for (const f of s.formations) {
    if (f.owner !== p) continue
    corps++
    const sup = supply[f.id] ?? f.supply
    force += f.strength * SUPPLY_WORTH[sup]
    if (f.strength < STRENGTH[f.type]) force += (f.rest / REPLACEMENT_TURNS) * REST_VALUE
    cohesion += (f.cohesion / 100) * f.strength * COHESION_VALUE
    if (sup >= 3) ready += READY_VALUE
    dug += Math.min(f.dug, 3) * DUG_VALUE
    if (!pressed(f.at)) continue
    const ways = retreatOptions(m, s, f).length
    if (ways < TRAP_CREDIT.length) trapped += trapCost(f.strength, f.cohesion, ways)
  }

  return {
    aims,
    reach,
    ground,
    provinces,
    force,
    cohesion,
    ready,
    dug,
    corps,
    trapped,
    score:
      aims * AIM_VALUE +
      reach * AIM_REACH +
      ground * GROUND_VALUE +
      provinces * PROVINCE_VALUE +
      force +
      cohesion +
      ready +
      dug +
      corps * CORPS_VALUE -
      trapped,
  }
}

function distanceFromHeld(m: GameMap, s: KesselState, p: PlayerId): Record<ProvinceId, number> {
  const dist: Record<ProvinceId, number> = {}
  const queue: ProvinceId[] = []
  for (const id of m.ids) {
    if (s.owner[id] === p) {
      dist[id] = 0
      queue.push(id)
    } else dist[id] = Infinity
  }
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

export function evaluate(s: KesselState, me: PlayerId): number {
  const bonus = s.winner === null ? 0 : s.winner === me ? WIN_BONUS : -WIN_BONUS
  const m = mapOf(s.mapId)
  const them = (1 - me) as PlayerId
  // The side not to move is read at the supply it will start its next turn with.
  const supplyOf = (p: PlayerId): Record<number, number> =>
    p === s.current
      ? {}
      : Object.fromEntries(Object.entries(supplyNext(m, s, p)).map(([id, x]) => [id, x.supply]))
  return assess(m, s, me, supplyOf(me)).score - assess(m, s, them, supplyOf(them)).score + bonus
}
