import type { GameState, Move, PlayerId } from '../engine/types'

// `rand` keeps decisions reproducible per seed; never use Math.random in a bot.
export interface Bot {
  key: string
  name: string
  blurb: string
  decide(state: GameState, me: PlayerId, rand: () => number): Move
}
