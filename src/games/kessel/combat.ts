import { TERRAIN_DEFENCE, frontage } from './map'
import type { GameMap, ProvinceId } from './map'
import type { Formation, UnitType } from './types'

export const MAX_ENGAGED = 4

const ATTACK_FACTOR: Record<UnitType, number> = { infantry: 1, armour: 1.4, recon: 0.5 }
const DEFEND_FACTOR: Record<UnitType, number> = { infantry: 1.1, armour: 1, recon: 0.5 }

/** indexed by supply state 0–3 */
const SUPPLY_FACTOR = [0.35, 0.5, 0.9, 1] as const

const cohesionFactor = (cohesion: number) => 0.25 + 0.75 * (cohesion / 100)

const entrench = (dug: number) => 1 + Math.min(dug, 3) * 0.1

export const attackValue = (f: Formation): number =>
  f.strength * cohesionFactor(f.cohesion) * SUPPLY_FACTOR[f.supply] * ATTACK_FACTOR[f.type]

export const defendValue = (m: GameMap, f: Formation, where: ProvinceId): number =>
  f.strength *
  cohesionFactor(f.cohesion) *
  SUPPLY_FACTOR[f.supply] *
  DEFEND_FACTOR[f.type] *
  TERRAIN_DEFENCE[m.province[where].terrain] *
  entrench(f.dug)

// Each border admits its frontage, strongest attackers first.
export function engage(m: GameMap, attackers: Formation[], target: ProvinceId): Formation[] {
  const bySource = new Map<ProvinceId, Formation[]>()
  for (const f of attackers) bySource.set(f.at, [...(bySource.get(f.at) ?? []), f])

  const admitted: Formation[] = []
  for (const [src, all] of bySource) {
    const room = frontage(m, src, target)
    admitted.push(...[...all].sort((a, b) => attackValue(b) - attackValue(a)).slice(0, room))
  }
  return admitted.sort((a, b) => attackValue(b) - attackValue(a)).slice(0, MAX_ENGAGED)
}

const BASE_LOSS = 22

// Without it an even-odds assault is a fair trade, and refitting makes attacking nearly free.
const ASSAULT_PREMIUM = 1.4

const SWING = [0.4, 2.2] as const

// The game's only randomness, kept small (±15%) so combat outcomes stay predictable.
const JITTER = 0.3

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

export interface Engagement {
  ratio: number
  attackerLoss: number
  defenderLoss: number
}

export function resolve(
  m: GameMap,
  attackers: Formation[],
  defenders: Formation[],
  where: ProvinceId,
  rand: () => number,
): Engagement {
  const a = attackers.reduce((n, f) => n + attackValue(f), 0)
  const d = defenders.reduce((n, f) => n + defendValue(m, f, where), 0)
  const ratio = d === 0 ? SWING[1] : a / d

  const jitter = () => 1 - JITTER / 2 + rand() * JITTER
  return {
    ratio,
    attackerLoss: BASE_LOSS * clamp(1 / ratio, ...SWING) * ASSAULT_PREMIUM * jitter(),
    defenderLoss: BASE_LOSS * clamp(ratio, ...SWING) * jitter(),
  }
}

export const WEAR_PER_STEP = 100

export function applyLoss(f: Formation, loss: number): Formation {
  const wear = f.wear + loss
  const steps = Math.floor(wear / WEAR_PER_STEP)
  return {
    ...f,
    cohesion: Math.max(0, f.cohesion - loss),
    wear: wear - steps * WEAR_PER_STEP,
    strength: Math.max(0, f.strength - steps),
    dug: 0,
  }
}
