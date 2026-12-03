import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TerritoryId } from '../engine/board'
import { bestTradeIn, createGame, applyMove, territoriesOf } from '../engine/game'
import type { SeatConfig } from '../engine/game'
import { rngFrom, shuffle } from '../engine/rng'
import type { GameState, Move } from '../engine/types'
import { BOT_BY_KEY } from '../bots'
import { easyBot } from '../bots/easy'
import { stepBot } from '../bots/play'
import { MapView } from './MapView'
import { Dock } from './Dock'
import type { PrimaryAction } from './Dock'
import { Setup } from './Setup'
import { Review } from './Review'
import { GameOver } from './GameOver'
import { playerColor } from './colors'
import {
  CLEARS_UNDO, UNDOABLE, amountRange, clickableFor, isHumanTurn, moveForClick, previewFor,
  primaryFor, targetsFor, validDestination, validSelection,
} from './decide'
import { describeRow, recapBetween } from './recap'
import type { RecapRow } from './recap'
import { newGameId, saveGame } from '../review/store'

const BOT_DELAY = { setup: 60, move: 260 }
const SKIP_MOVE_CAP = 100_000

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

// Moving first is the biggest edge in Risk, so order is drawn rather than fixed. Colour travels with the seat.
function drawForTurnOrder(seats: SeatConfig[], seed: number): SeatConfig[] {
  const tagged = seats.map((s, i) => ({ ...s, color: s.color ?? i }))
  return shuffle(tagged, rngFrom(seed ^ 0x517cc1b7))
}

export function App() {
  const [game, setGame] = useState<GameState | null>(null)
  const [selected, setSelected] = useState<TerritoryId | null>(null)
  const [fortifyTo, setFortifyTo] = useState<TerritoryId | null>(null)
  const [amount, setAmount] = useState(1)
  const [hover, setHover] = useState<TerritoryId | null>(null)
  const [autoSetup, setAutoSetup] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Only moves without dice are undoable; anything else would allow re-rolling.
  const [history, setHistory] = useState<GameState[]>([])
  const [seed, setSeed] = useState(0)
  const [recap, setRecap] = useState<RecapRow[] | null>(null)
  const wasBot = useRef(false)
  const rng = useRef(rngFrom(12345))
  // The board and bot generator when the last human handed over. Restoring both replays the bots' turns exactly.
  const checkpoint = useRef<GameState | null>(null)
  const checkpointRng = useRef(0)
  const recordId = useRef('')
  const botSeed = useRef(0)
  // Moves played for a human by "Auto-place rest", which the review skips.
  const assisted = useRef<number[]>([])
  const savedTurn = useRef(-1)
  const [reviewing, setReviewing] = useState<string | null>(null)
  const [seatHover, setSeatHover] = useState<number | null>(null)

  const start = useCallback((seats: SeatConfig[]) => {
    const s = Math.floor(Math.random() * 1e9)
    botSeed.current = s ^ 0x9e3779b9
    rng.current = rngFrom(botSeed.current)
    recordId.current = newGameId(s)
    assisted.current = []
    savedTurn.current = -1
    setSeed(s)
    setGame(createGame({ seats: drawForTurnOrder(seats, s), seed: s }))
    setSelected(null)
    setFortifyTo(null)
    setAutoSetup(false)
    setRecap(null)
    setReviewing(null)
    wasBot.current = false
    checkpoint.current = null
  }, [])

  // Updaters stay pure: React runs them twice in dev, which would burn RNG draws.
  const play = useCallback(
    (move: Move) => {
      if (!game) return
      try {
        const next = applyMove(game, move)
        setError(null)
        setRecap(null)
        setGame(next)
        if (UNDOABLE.has(move.type)) setHistory((h) => [...h, game])
        else if (CLEARS_UNDO.has(move.type)) setHistory([])
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
    },
    [game],
  )

  const undo = useCallback(() => {
    if (!history.length) return
    setGame(history[history.length - 1])
    setHistory((h) => h.slice(0, -1))
    setSelected(null)
    setFortifyTo(null)
    setError(null)
  }, [history])

  const skipBots = useCallback(() => {
    if (!game || game.phase === 'gameOver') return
    let s = game
    let moves = 0
    try {
      while (s.phase !== 'gameOver' && moves++ < SKIP_MOVE_CAP) {
        const cur = s.players[s.current]
        if (!cur.bot) break
        s = stepBot(s, BOT_BY_KEY[cur.bot], () => rng.current.next())
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setGame(s)
  }, [game])

  useEffect(() => {
    if (!game || game.phase === 'gameOver') return
    const me = game.players[game.current]
    const driving = me.bot ? BOT_BY_KEY[me.bot] : autoSetup && game.phase === 'setup' ? easyBot : null
    if (!driving) return
    const delay = game.phase === 'setup' ? BOT_DELAY.setup : BOT_DELAY.move
    const id = setTimeout(() => {
      if (!me.bot) assisted.current.push(game.moves.length)
      setGame(stepBot(game, driving, () => rng.current.next()))
    }, delay)
    return () => clearTimeout(id)
  }, [game, autoSetup])

  // Saved once a turn: the record is rewritten whole each time.
  useEffect(() => {
    if (!game || !recordId.current || !game.moves.length) return
    const over = game.phase === 'gameOver'
    // A bots-only game is saved once, at the end, so it can be replayed.
    if (!over && !game.players.some((p) => !p.bot)) return
    if (!over && game.turn === savedTurn.current) return
    savedTurn.current = game.turn
    saveGame({
      id: recordId.current,
      seed,
      botSeed: botSeed.current,
      seats: game.players.map((p) => ({ name: p.name, bot: p.bot, color: p.color })),
      moves: game.moves,
      assisted: assisted.current,
      winner: game.winner,
      turns: game.turn,
      finished: over,
    })
  }, [game, seed])

  // canFortify is a dependency because spending the fortify changes neither phase nor player.
  const phase = game?.phase
  const current = game?.current
  const canFortify = game?.canFortify
  useEffect(() => {
    setSelected(null)
    setFortifyTo(null)
    if (phase === 'occupy' && game?.pendingOccupation) setAmount(game.pendingOccupation.max)
    else setAmount(1)
    if (phase !== 'setup') setAutoSetup(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, current, canFortify])

  // Undo survives phase changes, so deploys stay undoable until the first roll.
  useEffect(() => { setHistory([]) }, [current])

  // Watches human-to-bot handovers, not player changes, so the recap covers every bot's turn.
  useEffect(() => {
    if (!game) return
    const botNow = !!game.players[game.current].bot
    if (botNow && !wasBot.current) {
      checkpoint.current = game
      checkpointRng.current = rng.current.state
    }
    if (!botNow && wasBot.current) {
      const from = checkpoint.current
      const rows = from && from.phase !== 'setup' ? recapBetween(from, game) : []
      setRecap(rows.length ? rows : null)
    }
    wasBot.current = botNow
  }, [game])

  // Only offered on the recap, which clears on your first move, so it never throws away a decision.
  const replayBots = useCallback(() => {
    const from = checkpoint.current
    if (!from) return
    rng.current = rngFrom(checkpointRng.current)
    setGame(from)
    setRecap(null)
    setHistory([])
    setSelected(null)
    setFortifyTo(null)
    setError(null)
  }, [])

  const me = game ? game.players[game.current] : null
  const isHuman = !!game && isHumanTurn(game)

  const sel = useMemo<TerritoryId | null>(
    () => (game ? validSelection(game, selected) : null),
    [game, selected],
  )

  const targets = useMemo<Set<TerritoryId>>(
    () => (game ? targetsFor(game, sel) : new Set()),
    [game, sel],
  )

  const dest = validDestination(sel, fortifyTo, targets)

  const preview = useMemo<Record<TerritoryId, number> | null>(
    () => (game ? previewFor(game, amount, sel, dest) : null),
    [game, amount, sel, dest],
  )

  const range = useMemo(() => (game ? amountRange(game, sel, dest) : null), [game, sel, dest])

  const clickable = useMemo<Set<TerritoryId>>(
    () => (game ? clickableFor(game, targets, autoSetup) : new Set()),
    [game, targets, autoSetup],
  )

  const cancel = useCallback(() => { setSelected(null); setFortifyTo(null) }, [])

  const pick = useCallback(
    (t: TerritoryId, shift: boolean) => {
      if (!game || !me) return
      const move = moveForClick(game, t, shift, amount, sel)
      if (move) {
        play(move)
        return
      }
      if (t === sel) { cancel(); return }
      if (game.phase === 'attack' && game.owner[t] === me.id) setSelected(t)
      else if (game.phase === 'fortify') {
        if (sel && targets.has(t)) {
          setFortifyTo(t)
          setAmount(game.troops[sel] - 1)
        } else if (game.owner[t] === me.id && game.troops[t] > 1) {
          setSelected(t)
          setFortifyTo(null)
        }
      }
    },
    [game, me, amount, sel, targets, play, cancel],
  )

  // Keeps the captured territory selected after a capture. Keyed on move count: `lastBattle` is cloned forward each move.
  const spearheadAt = useRef(-1)
  useEffect(() => {
    if (!game || game.phase !== 'attack') return
    if (game.moves.length === spearheadAt.current) return
    spearheadAt.current = game.moves.length
    const b = game.lastBattle
    if (b?.captured && game.owner[b.to] === game.current && game.troops[b.to] > 1) setSelected(b.to)
  }, [game])

  const primary = useMemo<PrimaryAction | null>(() => {
    if (!game) return null
    const p = primaryFor(game, amount, sel, dest)
    if (!p) return null
    const run =
      p.kind === 'skipBots' ? skipBots
        : p.kind === 'autoSetup' ? () => setAutoSetup(true)
          : () => play(p.move!)
    return { label: p.label, run }
  }, [game, amount, sel, dest, play, skipBots])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const isTextEntry =
        !!el &&
        (el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable ||
          (el.tagName === 'INPUT' &&
            !['range', 'checkbox', 'radio', 'button', 'submit'].includes((el as HTMLInputElement).type)))
      if (isTextEntry) return

      if (e.key === 'Escape') {
        e.preventDefault()
        if (showSettings) setShowSettings(false)
        else cancel()
        return
      }
      if (showSettings || !game || game.phase === 'gameOver') return

      if (e.key === ' ') {
        e.preventDefault()
        primary?.run()
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        e.preventDefault()
        if (isHuman) undo()
        return
      }
      if (!range) return

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const up = e.key === 'ArrowRight'
        setAmount((a) =>
          e.shiftKey
            ? (up ? range.max : range.min)
            : clamp(clamp(a, range.min, range.max) + (up ? 1 : -1), range.min, range.max),
        )
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [game, primary, cancel, showSettings, undo, isHuman, range])

  if (reviewing) return <Review id={reviewing} onExit={() => setReviewing(null)} />
  if (!game)
    return (
      <Setup onStart={start} onReview={setReviewing} />
    )

  const phaseIndex = { deploy: 0, attack: 1, occupy: 1, fortify: 2, setup: 0, gameOver: 2 }[game.phase]
  const focus = seatHover ?? (game.phase === 'setup' ? game.current : null)

  return (
    <div className="app">
      <div className="topbar">
        <div className="wordmark">Risk</div>
        <div className="mono-label">
          {game.phase === 'setup' ? 'Initial deployment' : `Turn ${game.turn}`}
        </div>
        <div className="spacer" />
        {error && <div className="mono-label err">{error}</div>}

        <div className="scoreboard">
          {game.players.map((p) => (
            <div
              key={p.id}
              className={`seatline ${p.id === game.current ? 'on' : ''} ${p.alive ? '' : 'out'}`}
              style={{ ['--c' as string]: playerColor(p.color) }}
              title={p.bot ? `${p.name}, ${p.bot}` : `${p.name}, you`}
              onMouseEnter={() => setSeatHover(p.id)}
              onMouseLeave={() => setSeatHover(null)}
            >
              <span className="dot" />
              <span className="nm">{p.name}</span>
              <span className="n">{territoriesOf(game, p.id).length}</span>
              <span className="cards" title={`${p.cards.length} cards`}>{p.cards.length} {p.cards.length === 1 ? 'card' : 'cards'}</span>
            </div>
          ))}
        </div>

        <div className="phases">
          {['Deploy', 'Attack', 'Fortify'].map((p, i) => (
            <span key={p} className={`phase ${i === phaseIndex ? 'active' : i < phaseIndex ? 'done' : ''}`}>{p}</span>
          ))}
        </div>
      </div>

      <main className="stage">
        <MapView
          state={game}
          selected={sel}
          targets={targets}
          clickable={clickable}
          focus={focus}
          flash={game.pendingOccupation?.to ?? null}
          preview={preview}
          hover={hover}
          onPick={pick}
          onHover={setHover}
        />
        {recap && (
          <div className="recap" onClick={() => setRecap(null)}>
            <span className="mono-label">While you were away</span>
            <div className="lines">
              {recap.map((r) => (
                <div
                  className="line"
                  key={r.player}
                  style={{ ['--c' as string]: playerColor(game.players[r.player].color) }}
                >
                  <span className="who">{game.players[r.player].name}</span>
                  <span className="what">{describeRow(r, (p) => game.players[p].name)}</span>
                </div>
              ))}
            </div>
            <button
              className="btn ghost"
              onClick={(e) => { e.stopPropagation(); replayBots() }}
            >
              Watch again
            </button>
          </div>
        )}

        <Dock
          state={game}
          selected={sel}
          fortifyTo={dest}
          amount={amount}
          primary={primary}
          setAmount={setAmount}
          onTrade={() => {
            const set = bestTradeIn(game, game.current)
            if (set) play({ type: 'tradeCards', cards: set.cards })
          }}
          onShowSettings={() => setShowSettings((v) => !v)}
          settingsOpen={showSettings}
          seed={seed}
          onCloseSettings={() => setShowSettings(false)}
        />
      </main>

      {game.phase === 'gameOver' && game.winner !== null && (
        <GameOver
          game={game}
          seed={seed}
          onReview={() => setReviewing(recordId.current)}
          reviewLabel={game.players.some((p) => !p.bot) ? 'Review' : 'Replay'}
          onNew={() => setGame(null)}
        />
      )}
    </div>
  )
}
