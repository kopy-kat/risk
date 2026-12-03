// Compares two boards rather than parsing the log: who grew, who shrank, who is gone.
import { TERRITORY_IDS } from '../engine/board'
import type { GameState, PlayerId } from '../engine/types'

export interface RecapRow {
  player: PlayerId
  armies: number
  territories: number
  killed: PlayerId[]
}

function holdings(s: GameState) {
  const armies = s.players.map(() => 0)
  const territories = s.players.map(() => 0)
  for (const t of TERRITORY_IDS) {
    armies[s.owner[t]] += s.troops[t]
    territories[s.owner[t]]++
  }
  return { armies, territories }
}

// The last log entry that cost `p` ground is the elimination.
function killerOf(s: GameState, p: PlayerId): PlayerId | null {
  for (let i = s.log.length - 1; i >= 0; i--) {
    const e = s.log[i]
    if (e.victim === p && e.player !== null) return e.player
  }
  return null
}

export function recapBetween(before: GameState, after: GameState): RecapRow[] {
  const was = holdings(before)
  const now = holdings(after)
  const rows: RecapRow[] = []
  for (const p of after.players) {
    // An eliminated player appears on their killer's row, not their own.
    if (before.players[p.id].alive && !p.alive) continue
    const killed = after.players
      .filter((q) => before.players[q.id].alive && !q.alive && killerOf(after, q.id) === p.id)
      .map((q) => q.id)
    const armies = now.armies[p.id] - was.armies[p.id]
    const territories = now.territories[p.id] - was.territories[p.id]
    if (armies || territories || killed.length)
      rows.push({ player: p.id, armies, territories, killed })
  }
  return rows
}

const signed = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)}`
const plural = (n: number, one: string, many: string) => (Math.abs(n) === 1 ? one : many)

export function describeRow(row: RecapRow, name: (p: PlayerId) => string): string {
  const bits: string[] = []
  if (row.territories) bits.push(`${signed(row.territories)} ${plural(row.territories, 'territory', 'territories')}`)
  if (row.armies) bits.push(`${signed(row.armies)} ${plural(row.armies, 'army', 'armies')}`)
  if (row.killed.length) bits.push(`eliminated ${row.killed.map(name).join(', ')}`)
  return bits.join(' · ')
}
