import type { PlayerId } from '../../engine/types'
import { CAMPAIGNS } from './campaigns'
import type { ProvinceId } from './map'
import type { KesselState, UnitType } from './types'

// Both sides share `aims`, so their objective shares sum to one.
export interface Mission {
  /** `name@version`: bump the version when an edit would desync saved move lists */
  id: string
  name: string
  date: string
  briefing: string
  mapId: string
  sides: [string, string]
  /** side 0's starting provinces; side 1 holds the rest */
  held: ProvinceId[]
  home: [ProvinceId[], ProvinceId[]]
  /** in a campaign the player's entries are slots for the carried army, except `fresh` ones */
  formations: { side: PlayerId; type: UnitType; at: ProvinceId; strength?: number; fresh?: boolean }[]
  aims: ProvinceId[]
  turns: number
  arrivals?: Arrival[]
  /** enemy corps to destroy for two and three stars; only for missions where the player starts holding every objective */
  destroy?: [number, number]
  /** saving `stars[0]` corps wins regardless of objectives */
  save?: Save
  player: PlayerId
  /** the enemy's starting doctrine */
  enemy: string
}

export interface Arrival {
  turn: number
  side: PlayerId
  type: UnitType
  /** falls back to the railhead if not held by its side or full */
  at?: ProvinceId
}

export interface Save {
  /** indices into `Mission.formations` */
  pocket: number[]
  stars: [number, number, number]
}

// Levels apply to the campaign, not the individual battle.
export interface Campaign {
  id: string
  name: string
  side: string
  blurb: string
  missions: Mission[]
}

export const MISSIONS: Mission[] = CAMPAIGNS.flatMap((c) => c.missions)

export const campaignOf = (missionId: string): Campaign =>
  CAMPAIGNS.find((c) => c.missions.some((x) => x.id === missionId)) as Campaign

// A defence starts holding every objective, so margin would give three stars for
// standing still; it is scored by corps destroyed or by ending the battle early.
export function starsFor(s: KesselState, side: PlayerId, mission: Mission): number {
  if (s.winner !== side || !s.peace) return 0
  if (mission.save) {
    const saved = s.peace.saved ?? 0
    return saved >= mission.save.stars[2] ? 3 : saved >= mission.save.stars[1] ? 2 : 1
  }
  if (!mission.destroy) return { decisive: 3, clear: 2, narrow: 1, stalemate: 0 }[s.peace.verdict]
  if (s.turnLimit !== undefined && s.turn <= s.turnLimit) return 3
  const destroyed = corpsLost(s, (1 - side) as PlayerId)
  return destroyed >= mission.destroy[1] ? 3 : destroyed >= mission.destroy[0] ? 2 : 1
}

export const corpsLost = (s: KesselState, p: PlayerId) =>
  s.log.filter((l) => l.player === p && /is destroyed|surrenders|starves/.test(l.text)).length

export const starLine = (n: number) => '★'.repeat(n) + '☆'.repeat(3 - n)

export const MAX_LEVEL = 3

// A defence gets longer, not shorter, because holding out longer is harder.
export function levelled(mission: Mission, level: number): Mission {
  if (level <= 0) return mission
  const enemy = (1 - mission.player) as PlayerId
  return {
    ...mission,
    turns: mission.turns + (mission.destroy ? level : -level),
    arrivals: [
      ...(mission.arrivals ?? []),
      ...Array.from({ length: level }, () => ({ turn: 2, side: enemy, type: 'infantry' as const })),
    ],
  }
}

/** Progress is keyed by mission name without version. */
export const missionKey = (id: string) => id.split('@')[0]

export const MISSION_BY_ID: Record<string, Mission> = Object.fromEntries(MISSIONS.map((m) => [m.id, m]))

export function missionOf(id: string): Mission {
  const mission = MISSION_BY_ID[id]
  if (!mission) throw new Error(`unknown mission: ${id}`)
  return mission
}

