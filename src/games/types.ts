import type { PlayerId, SeatConfig } from '../engine/types'

// All the harness (store, replay, bench, workers, exploit search) reads of a game's state.
export interface GameView {
  current: PlayerId
  turn: number
  winner: PlayerId | null
  over: boolean
  players: { id: PlayerId; name: string; bot: string | null; alive: boolean }[]
  /** each seat's share of the win condition, 0–1, summing to 1 */
  standing: number[]
}

export interface GameBot<S, M> {
  key: string
  name: string
  blurb: string
  /** `rand` keeps decisions reproducible; never use Math.random. */
  decide(state: S, me: PlayerId, rand: () => number): M
}

export interface CreateOptions {
  seats: SeatConfig[]
  seed?: number
  record?: boolean
  scenario?: string
  level?: number
  /** Kessel: the army carried over from the campaign's last battle */
  army?: { type: string; strength: number }[]
}

// `create` plus a move list must reproduce a game exactly, generator state included:
// saving, undo, replay and review all rely on it.
export interface GameDef<S, M> {
  key: string
  name: string
  blurb: string
  /** Change it when a rules change would desync an existing move list. */
  rulesVersion: string
  create(opts: CreateOptions): S
  apply(s: S, m: M): S
  legalMoves(s: S, p: PlayerId): M[]
  view(s: S): GameView
  bots: GameBot<S, M>[]
  /** a record of a scenario no longer listed cannot be replayed */
  scenarios?: string[]
}
