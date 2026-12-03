import type { PlayerId } from '../../engine/types'
import type { Doctrine } from './bot'
import type { GameMap } from './map'
import { retreatOptions } from './supply'
import type { Formation, KesselState } from './types'

// The only tell learned is encirclement, because caution is the only answer a holding doctrine has.
export interface Tells {
  /** share of the enemy's front line with at most one retreat; absent counts as 0 */
  rings?: number
}

function lineOf(m: GameMap, s: KesselState, p: PlayerId): Formation[] {
  const enemyAt = new Set(s.formations.filter((f) => f.owner !== p).map((f) => f.at))
  return s.formations.filter((f) => f.owner === p && (m.adjacency[f.at] ?? []).some((n) => enemyAt.has(n)))
}

export function tellsOn(m: GameMap, s: KesselState, p: PlayerId): Tells | null {
  const theirs = lineOf(m, s, (1 - p) as PlayerId)
  if (theirs.length === 0) return null
  return { rings: theirs.filter((f) => retreatOptions(m, s, f).length <= 1).length / theirs.length }
}

export function meanTells(all: Tells[]): Tells | null {
  if (all.length === 0) return null
  return { rings: all.reduce((n, t) => n + (t.rings ?? 0), 0) / all.length }
}

// Above CAUTION_MAX, corps abandon ground they should hold.
const WEIGHT = 6
const CAUTION_MAX = 2

const NOTICED = 0.15

export interface Adapted {
  doctrine: Doctrine
  /** briefing line */
  lesson: string | null
}

export function adapt(base: Doctrine, tells: Tells | null): Adapted {
  const rings = tells?.rings ?? 0
  return {
    doctrine: { ...base, caution: Math.min(CAUTION_MAX, (base.caution ?? 0) + rings * WEIGHT) },
    lesson: rings < NOTICED ? null : 'The enemy has learned that you encircle, and will pull out of pockets before they close.',
  }
}
