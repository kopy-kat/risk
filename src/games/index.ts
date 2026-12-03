import { kessel } from './kessel'
import { risk } from './risk'
import type { GameDef } from './types'

// First is the default. Register a game only once its rules are complete: an entry here
// makes its records replayable.
const GAMES: GameDef<never, never>[] = [
  risk as unknown as GameDef<never, never>,
  kessel as unknown as GameDef<never, never>,
]

export const GAME_BY_KEY: Record<string, GameDef<never, never>> = Object.fromEntries(
  GAMES.map((g) => [g.key, g]),
)

export const DEFAULT_GAME = risk.key

// Per game, so retuning one cannot quarantine another's saves. An unknown game or
// scenario gets a string that matches nothing rather than a plausible wrong replay.
export const rulesFor = (game = DEFAULT_GAME, scenario?: string): string => {
  const def = GAME_BY_KEY[game]
  if (!def) return `unknown|game:${game}`
  if (scenario === undefined) return def.rulesVersion
  return def.scenarios?.includes(scenario) ? `${def.rulesVersion}|${scenario}` : `unknown|scenario:${scenario}`
}

export type { GameDef, GameView, GameBot, CreateOptions } from './types'
