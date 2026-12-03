import type { TerritoryId } from './board'

export type PlayerId = number

export type Phase =
  /** one army at a time, in turn order */
  | 'setup'
  | 'deploy'
  | 'attack'
  /** after a capture: the attacker picks how many armies advance */
  | 'occupy'
  | 'fortify'
  | 'gameOver'

export type CardSuit = 'infantry' | 'cavalry' | 'artillery' | 'wild'

export interface Card {
  id: number
  suit: CardSuit
  /** null for the two wilds */
  territory: TerritoryId | null
}

export interface SeatConfig {
  name: string
  /** bot registry key, or null for a human seat */
  bot: string | null
  /** Turn order shuffles seats, so the colour has to travel with the player. */
  color?: number
}

export interface Player {
  id: PlayerId
  name: string
  color: number
  /** bot registry key, or null for a human seat */
  bot: string | null
  alive: boolean
  cards: Card[]
  /** armies still to place during initial setup */
  reserve: number
}

export interface BattleResult {
  from: TerritoryId
  to: TerritoryId
  attackerDice: number[]
  defenderDice: number[]
  attackerLoss: number
  defenderLoss: number
  captured: boolean
}

export interface BlitzResult {
  from: TerritoryId
  to: TerritoryId
  rounds: number
  attackerLoss: number
  defenderLoss: number
  captured: boolean
}

// The dice count has already advanced into the captured territory; min/max bound the armies that follow.
export interface PendingOccupation {
  from: TerritoryId
  to: TerritoryId
  moved: number
  min: number
  max: number
}

export interface LogEntry {
  turn: number
  player: PlayerId | null
  text: string
  /** consecutive entries sharing a key collapse into one line */
  key?: string
  /** running totals, so a collapsed line can be rewritten as it grows */
  tally?: { rounds: number; attackerLoss: number; defenderLoss: number }
  /** lets an agent see who hit it without parsing text */
  victim?: PlayerId
}

export interface GameState {
  players: Player[]
  owner: Record<TerritoryId, PlayerId>
  troops: Record<TerritoryId, number>
  phase: Phase
  current: PlayerId
  turn: number
  toDeploy: number
  deck: Card[]
  discard: Card[]
  setsTraded: number
  /** drives the end-of-turn card award */
  conqueredThisTurn: boolean
  canFortify: boolean
  pendingOccupation: PendingOccupation | null
  lastBattle: BattleResult | null
  /** set with lastBattle for a blitz, cleared otherwise */
  lastBlitz: BlitzResult | null
  log: LogEntry[]
  /**
   * With the seed, replays the game exactly. Kept in the state so undo rewinds it
   * for free; `clone` copies it, so `applyMove` is O(moves so far).
   */
  moves: Move[]
  /** Off skips appending to and copying `moves`. Anything saved, undone or reviewed needs it on. */
  record: boolean
  rngState: number
  winner: PlayerId | null
}

export type Move =
  | { type: 'placeInitial'; territory: TerritoryId }
  | { type: 'tradeCards'; cards: number[] }
  | { type: 'deploy'; territory: TerritoryId; count: number }
  | { type: 'attack'; from: TerritoryId; to: TerritoryId; dice: number }
  /** roll repeatedly at full odds until the territory falls or the attack runs dry */
  | { type: 'blitz'; from: TerritoryId; to: TerritoryId }
  | { type: 'occupy'; count: number }
  | { type: 'endAttack' }
  | { type: 'fortify'; from: TerritoryId; to: TerritoryId; count: number }
  | { type: 'endTurn' }
