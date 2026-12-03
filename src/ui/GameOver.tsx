import { useMemo } from 'react'
import { TERRITORY_IDS } from '../engine/board'
import { applyMove, createGame, territoriesOf } from '../engine/game'
import type { GameState } from '../engine/types'
import { playerColor } from './colors'

interface Props {
  game: GameState
  seed: number
  onReview(): void
  reviewLabel: string
  onNew(): void
}

const W = 544
const H = 220

export function GameOver({ game, seed, onReview, reviewLabel, onNew }: Props) {
  const winner = game.players[game.winner!]

  // Territories held at the start of every round, replayed from the seed and the move list.
  const history = useMemo(() => {
    const seats = game.players.map((p) => ({ name: p.name, bot: p.bot, color: p.color }))
    let s = createGame({ seats, seed, record: false })
    const counts = (st: GameState) => st.players.map((p) => territoriesOf(st, p.id).length)
    const rows: number[][] = []
    let turn = -1
    for (const m of game.moves) {
      if (s.phase !== 'setup' && s.turn !== turn && s.current === s.players.find((p) => p.alive)!.id) {
        turn = s.turn
        rows.push(counts(s))
      }
      s = applyMove(s, m)
    }
    rows.push(counts(s))
    return rows
  }, [game, seed])

  const x = (i: number) => (i / Math.max(1, history.length - 1)) * W
  const y = (n: number) => H - (n / TERRITORY_IDS.length) * H

  return (
    <div className="page overlay">
      <main>
        <h1 className="winner" style={{ ['--c' as string]: playerColor(winner.color) }}>
          <span className="dot" />
          {winner.name} wins
        </h1>
        <p className="soft">{game.turn} turns</p>

        <svg
          className="history"
          viewBox={`0 0 ${W} ${H + 24}`}
          role="img"
          aria-label="Territories held by each player, turn by turn"
        >
          <line className="axis" x1={0} x2={W} y1={H} y2={H} />
          <line className="axis" x1={0} x2={W} y1={y(TERRITORY_IDS.length)} y2={y(TERRITORY_IDS.length)} />
          <text x={W} y={y(TERRITORY_IDS.length) - 6} textAnchor="end">{TERRITORY_IDS.length} territories</text>
          <text x={0} y={H + 18}>Turn 1</text>
          <text x={W} y={H + 18} textAnchor="end">{game.turn}</text>
          {game.players.map((p, pi) => {
            const last = history.reduce((at, row, i) => (row[pi] > 0 ? i : at), 0)
            const end = last === history.length - 1
            return (
              <g key={p.id} style={{ ['--c' as string]: playerColor(p.color) }}>
                <polyline className="run" points={history.map((row, i) => `${x(i)},${y(row[pi])}`).join(' ')} />
                {p.id !== winner.id && (
                  <text className="name" x={end ? x(last) : x(last) + 4} y={y(history[last][pi]) - 6} textAnchor={end ? 'end' : 'start'}>
                    {p.name}
                  </text>
                )}
              </g>
            )
          })}
        </svg>

        <div className="endgame-actions">
          <button className="go" onClick={onReview}>{reviewLabel}</button>
          <button className="btn ghost" onClick={onNew}>New game</button>
        </div>
      </main>
    </div>
  )
}
