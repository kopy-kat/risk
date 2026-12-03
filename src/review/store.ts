// Games are stored as seed + move list, never boards: replay reproduces them exactly.
import type { SeatConfig } from '../engine/game'
import { rulesFor } from '../games'
import type { Move as RiskMove, PlayerId } from '../engine/types'
import type { Tells } from '../games/kessel/adapt'
import type { Move as KesselMove } from '../games/kessel/types'

export type RecordedMove = RiskMove | KesselMove

const KEY = 'risk.games.v1'
const SCHEMA = 1
const MAX_GAMES = 40

export interface GameRecord {
  id: string
  schema: number
  rules: string
  seed: number
  /** Not needed for replay (bot moves are recorded); kept so a game can be re-run with other seats. */
  botSeed: number
  seats: SeatConfig[]
  /** Absent means `'risk'`. */
  game?: string
  scenario?: string
  level?: number
  army?: { type: string; strength: number }[]
  tells?: Tells | null
  moves: RecordedMove[]
  /** Moves the app played on a human's behalf ("auto-place rest"); never reviewed. */
  assisted: number[]
  winner: PlayerId | null
  turns: number
  finished: boolean
  savedAt: number
}

// A rules change makes an old move list desync part way through, so it is refused up front.
export const isReplayable = (r: GameRecord): boolean =>
  r.schema === SCHEMA && r.rules === rulesFor(r.game, r.scenario)

function read(): GameRecord[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as GameRecord[]) : []
  } catch {
    return []
  }
}

function write(games: GameRecord[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(games))
  } catch {
    // over quota: drop the oldest half rather than lose the game in progress
    try {
      localStorage.setItem(KEY, JSON.stringify(games.slice(0, Math.floor(games.length / 2))))
    } catch {
    }
  }
}

export function listGames(): GameRecord[] {
  return read().sort((a, b) => b.savedAt - a.savedAt)
}

export function getGame(id: string): GameRecord | null {
  return read().find((g) => g.id === id) ?? null
}

export function saveGame(record: Omit<GameRecord, 'schema' | 'rules' | 'savedAt'>): void {
  const full: GameRecord = {
    ...record,
    schema: SCHEMA,
    rules: rulesFor(record.game, record.scenario),
    savedAt: Date.now(),
  }
  const rest = read().filter((g) => g.id !== full.id)
  write([full, ...rest].sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_GAMES))
}

export function deleteGame(id: string): void {
  write(read().filter((g) => g.id !== id))
}

export const newGameId = (seed: number): string => `${seed}-${Date.now().toString(36)}`
