import type { PlayerId } from '../../engine/types'
import type { GameMap, ProvinceId } from './map'
import type { Formation, KesselState, Sighting } from './types'

export const RECON_SIGHT = 2

// Ownership and counter counts are always public; fog hides only what the counters are worth.
export function observed(m: GameMap, s: KesselState, me: PlayerId): Set<ProvinceId> {
  const out = new Set<ProvinceId>()
  for (const f of s.formations) {
    if (f.owner !== me) continue
    out.add(f.at)
    for (const n of m.adjacency[f.at] ?? []) out.add(n)
    if (f.type !== 'recon') continue
    const walked = new Set<ProvinceId>([f.at])
    let ring = [f.at]
    for (let d = 0; d < RECON_SIGHT; d++) {
      const next: ProvinceId[] = []
      for (const at of ring) {
        for (const n of m.adjacency[at] ?? []) {
          if (walked.has(n)) continue
          walked.add(n)
          out.add(n)
          next.push(n)
        }
      }
      ring = next
    }
  }
  return out
}

export const sightingOf = (f: Formation, turn: number): Sighting => ({
  type: f.type,
  strength: f.strength,
  cohesion: f.cohesion,
  supply: f.supply,
  turn,
})

export function updateSightings(
  m: GameMap,
  s: KesselState,
  me: PlayerId,
): Record<number, Sighting> {
  const seen = { ...s.sides[me].seen }
  const eyes = observed(m, s, me)
  for (const f of s.formations) {
    if (f.owner === me || !eyes.has(f.at)) continue
    seen[f.id] = sightingOf(f, s.turn)
  }
  return seen
}
