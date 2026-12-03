import { DEFAULT_GAME, GAME_BY_KEY } from '../games'
import type { GameState } from '../engine/types'
import { isReplayable } from './store'
import type { GameRecord } from './store'

export interface Replay<S = GameState> {
  record: GameRecord
  /** `states[i]` is the board before `record.moves[i]`; the extra last state is the final board. */
  states: S[]
  /** Set when the move list stopped applying; the states before that point are still valid. */
  error: string | null
}

export function replay<S = GameState>(record: GameRecord): Replay<S> {
  if (!isReplayable(record)) {
    return {
      record,
      states: [],
      error: 'Played under different rules; the move list no longer applies.',
    }
  }

  const def = GAME_BY_KEY[record.game ?? DEFAULT_GAME]
  if (!def) {
    return { record, states: [], error: `This build has no game called "${record.game}".` }
  }

  const states: S[] = []
  let s: S
  try {
    s = def.create({
      seats: record.seats, seed: record.seed, scenario: record.scenario, level: record.level, army: record.army,
    }) as S
  } catch (e) {
    return { record, states: [], error: message(e) }
  }

  for (const move of record.moves) {
    states.push(s)
    try {
      s = def.apply(s as never, move as never) as S
    } catch (e) {
      return { record, states, error: `Replay stopped at move ${states.length}: ${message(e)}` }
    }
  }
  states.push(s)
  return { record, states, error: null }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
