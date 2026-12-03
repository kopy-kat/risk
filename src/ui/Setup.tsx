import { useMemo, useState } from 'react'
import type { SeatConfig } from '../engine/game'
import { risk } from '../games/risk'
import { deleteGame, isReplayable, listGames } from '../review/store'

import type { GameRecord } from '../review/store'
import { PALETTE_NAMES, playerColor } from './colors'

interface Props {
  onStart(seats: SeatConfig[]): void
  onReview(id: string): void
}

interface Seat {
  name: string
  isBot: boolean
}

const COUNTS = [2, 3, 4, 5, 6]

export function Setup({ onStart, onReview }: Props) {
  const [count, setCount] = useState(4)
  const [saved, setPast] = useState<GameRecord[]>(() => listGames())
  const [difficulty, setDifficulty] = useState(risk.bots[1].key)
  const [seats, setSeats] = useState<Seat[]>(
    PALETTE_NAMES.map((name, i) => ({ name, isBot: i > 0 })),
  )
  const past = useMemo(() => saved.filter((g) => (g.game ?? 'risk') === 'risk'), [saved])

  const update = (i: number, patch: Partial<Seat>) =>
    setSeats((prev) => prev.map((s, j) => (j === i ? { ...s, ...patch } : s)))

  const active = seats.slice(0, count)
  const humans = active.filter((s) => !s.isBot).length
  const bots = active.length - humans

  return (
    <div className="page">
      <main>
        <h1>Risk</h1>

        <h2>Players</h2>
        <div className="count">
          {COUNTS.map((n) => (
            <button key={n} className={n === count ? 'on' : ''} onClick={() => setCount(n)}>{n}</button>
          ))}
        </div>
        <div className="rows seats">
          {active.map((s, i) => (
            <div className="seat" key={i} style={{ ['--c' as string]: playerColor(i) }}>
              <span className="dot" />
              <input
                value={s.name}
                onChange={(e) => update(i, { name: e.target.value })}
                aria-label={`Seat ${i + 1} name`}
              />
              <span className="toggle">
                <button className={!s.isBot ? 'on' : ''} onClick={() => update(i, { isBot: false })}>Human</button>
                <button className={s.isBot ? 'on' : ''} onClick={() => update(i, { isBot: true })}>Bot</button>
              </span>
            </div>
          ))}
        </div>

        {bots > 0 && (
          <>
            <h2>Bots</h2>
            <div className="rows tiers">
              {risk.bots.map((b) => (
                <button
                  key={b.key}
                  className={b.key === difficulty ? 'on' : ''}
                  onClick={() => setDifficulty(b.key)}
                >
                  <span>{b.name}</span>
                  <span>{b.blurb}</span>
                </button>
              ))}
            </div>
          </>
        )}

        <button
          className="go"
          onClick={() =>
            onStart(
              active.map((s, i) => ({
                name: s.name.trim() || 'Player',
                bot: s.isBot ? difficulty : null,
                color: i,
              })),
            )
          }
        >
          {humans === 0 ? 'Watch' : 'Start'}
        </button>

        {past.length > 0 && (
          <>
            <h2>
              Past games
              <button className="export" onClick={() => downloadGames(past)}>Export</button>
            </h2>
            <div className="rows games">
              {past.map((g) => (
                <PastGame
                  key={g.id}
                  game={g}
                  onOpen={() => onReview(g.id)}
                  onDelete={() => {
                    deleteGame(g.id)
                    setPast(listGames())
                  }}
                />
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  )
}

function PastGame({
  game, onOpen, onDelete,
}: {
  game: GameRecord
  onOpen(): void
  onDelete(): void
}) {
  const stale = !isReplayable(game)
  const outcome =
    game.winner !== null ? `${game.seats[game.winner].name} won` : game.finished ? 'finished' : 'unfinished'

  return (
    <div className={`game ${stale ? 'stale' : ''}`}>
      <button className="open" onClick={onOpen} disabled={stale}>
        <span className="dots">
          {game.seats.map((s, i) => (
            <span
              key={i}
              className={`dot ${s.bot ? 'bot' : ''}`}
              style={{ ['--c' as string]: playerColor(s.color ?? i) }}
              title={s.bot ? `${s.name} · ${s.bot}` : `${s.name} · you`}
            />
          ))}
        </span>
        <span className="what">
          {stale
            ? 'Old rules'
            : `${outcome} · ${game.turns} turns`}
        </span>
        <span className="when">{ago(game.savedAt)}</span>
      </button>
      <button className="del" onClick={onDelete} aria-label="Delete this game" title="Delete">
        ×
      </button>
    </div>
  )
}

// `npm run study <file>` reads what this writes.
function downloadGames(games: GameRecord[]): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(games, null, 2)], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = `risk-games-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
}

function ago(ts: number): string {
  const mins = Math.floor((Date.now() - ts) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
