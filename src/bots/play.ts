import { applyMove, legalMoves } from '../engine/game'
import type { GameState } from '../engine/types'
import type { Bot } from './types'

export const fallbacks: Record<string, number> = {}

// An illegal move falls back to a random legal one. That hides bugs, so fallbacks
// are counted and `strict` throws instead.
export function stepBot(
  state: GameState,
  bot: Bot,
  rand: () => number,
  opts: { strict?: boolean } = {},
): GameState {
  try {
    return applyMove(state, bot.decide(state, state.current, rand))
  } catch (e) {
    fallbacks[bot.key] = (fallbacks[bot.key] ?? 0) + 1
    if (opts.strict) {
      throw new Error(
        `${bot.key} produced an illegal move in phase ${state.phase}: ${
          e instanceof Error ? e.message : String(e)
        }`,
      )
    }
    const moves = legalMoves(state)
    if (!moves.length) throw new Error(`no legal moves in phase ${state.phase}`)
    return applyMove(state, moves[Math.floor(rand() * moves.length)])
  }
}

export const resetFallbacks = () => {
  for (const k of Object.keys(fallbacks)) delete fallbacks[k]
}
