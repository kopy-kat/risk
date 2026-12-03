import type { PlayerId } from '../../engine/types'
import type { ProvinceId } from './map'
import type { Arrival, Save } from './missions'

export type FormationId = number

export type UnitType = 'infantry' | 'armour' | 'recon'

export interface Formation {
  id: FormationId
  owner: PlayerId
  type: UnitType
  at: ProvinceId
  /** steps, 1–4 */
  strength: number
  /** 0–100 */
  cohesion: number
  /** damage since the last step loss; every 100 costs a step, deterministically */
  wear: number
  dug: number
  /** 0–3, set at the start of its side's turn */
  supply: number
  /** consecutive turns started with no supply route */
  cut: number
  /** consecutive turns refitting on a live railhead while under strength */
  rest: number
}

export type Order =
  /** same as giving no order */
  | { type: 'hold' }
  | { type: 'move'; to: ProvinceId }
  /** `onward`: where to move on to if the assault takes `to` */
  | { type: 'attack'; to: ProvinceId; onward?: ProvinceId }
  /** stands until cohesion is full */
  | { type: 'refit' }

export type Phase = 'orders' | 'resolve' | 'gameOver'

/** A corps carried from one campaign battle into the next. */
export interface Carried {
  type: UnitType
  strength: number
}

export interface Sighting {
  type: UnitType
  strength: number
  cohesion: number
  supply: number
  turn: number
}

export interface Side {
  id: PlayerId
  name: string
  color: number
  bot: string | null
  alive: boolean
  /** the same for both sides */
  aims: ProvinceId[]
  /** supply sources; one with no line home through friendly ground issues nothing */
  home: ProvinceId[]
  seen: Record<FormationId, Sighting>
  /** a formation beyond `COMMAND_RADIUS` of every HQ gets move/attack orders a turn late */
  hqs: ProvinceId[]
}

/** Margin of victory. */
export type Verdict = 'decisive' | 'clear' | 'narrow' | 'stalemate'

export interface Peace {
  aims: number[]
  /** breaks a tie on objectives */
  ground: number[]
  verdict: Verdict
  saved?: number
}

export interface KesselState {
  /** looked up rather than imported, so scenarios can ship their own map */
  mapId: string
  sides: Side[]
  owner: Record<ProvinceId, PlayerId>
  formations: Formation[]
  orders: Record<FormationId, Order>
  /** orders to out-of-command formations, executed at the next commit; blocks new orders */
  delayed: Record<FormationId, Order>
  /** keyed by index into the mover's `hqs` */
  hqOrders: Record<number, ProvinceId>
  phase: Phase
  current: PlayerId
  turn: number
  log: LogEntry[]
  moves: Move[]
  record: boolean
  rngState: number
  winner: PlayerId | null
  nextFormationId: FormationId
  peace: Peace | null
  turnLimit: number
  arrivals: Arrival[]
  save?: Save & { side: PlayerId }
}

export interface LogEntry {
  turn: number
  player: PlayerId | null
  text: string
  key?: string
}

export type Move =
  | { type: 'order'; formation: FormationId; order: Order }
  | { type: 'clearOrder'; formation: FormationId }
  /** `to: null` cancels */
  | { type: 'moveHq'; hq: number; to: ProvinceId | null }
  | { type: 'commit' }
