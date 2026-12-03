// The recommendation is drawn with the same props the live game uses for a move being lined up.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TerritoryId } from '../engine/board'
import type { GameState, Move, PlayerId } from '../engine/types'
import { FAULT_LABEL, describeContinuation, describeMove, isNotable } from '../review/review'
import type { GameReview, Grade } from '../review/review'
import { replay } from '../review/replay'
import type { FromReviewWorker } from '../review/review.worker'
import { getGame } from '../review/store'
import { MapView } from './MapView'
import { playerColor } from './colors'

interface Props {
  id: string
  onExit(): void
}

const GRADE_LABEL: Record<Grade, string> = {
  best: 'Best',
  good: 'Good',
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
}


export function Review({ id, onExit }: Props) {
  const record = useMemo(() => getGame(id), [id])
  const [review, setReview] = useState<GameReview | null>(null)
  const [cursor, setCursor] = useState(0)
  const [showing, setShowing] = useState<'played' | 'better'>('better')
  const [hover, setHover] = useState<TerritoryId | null>(null)
  const [progress, setProgress] = useState<number | null>(0)

  // Judging runs in a worker: it can take a minute with nothing to yield on.
  useEffect(() => {
    if (!record) return
    let live = true
    setProgress(0)
    const worker = new Worker(new URL('../review/review.worker.ts', import.meta.url), {
      type: 'module',
    })
    worker.onmessage = ({ data }: MessageEvent<FromReviewWorker>) => {
      if (!live) return
      if (data.kind === 'progress') {
        setProgress(data.total ? data.done / data.total : 1)
        return
      }
      const r = replay(record)
      const first = data.verdicts.reviewed[0] ?? null
      setReview({ ...data.verdicts, replay: r, error: r.error })
      setSubject(first)
      setCursor(data.verdicts.judgements.find((j) => j.player === first)?.index ?? 0)
    }
    worker.onerror = () => {
      if (live) setProgress(null)
    }
    worker.postMessage(record)
    return () => {
      live = false
      worker.terminate()
    }
  }, [record])

  // One human seat at a time, so a hotseat game doesn't merge two people's tapes.
  const [subject, setSubject] = useState<PlayerId | null>(null)
  const judgements = useMemo(
    () => (review?.judgements ?? []).filter((j) => subject === null || j.player === subject),
    [review, subject],
  )
  const here = useMemo(
    () => judgements.find((j) => j.index === cursor) ?? null,
    [judgements, cursor],
  )
  const notable = useMemo(() => judgements.filter((j) => isNotable(j.grade)), [judgements])

  const states = review?.replay.states ?? []
  const state: GameState | null = states[Math.min(cursor, states.length - 1)] ?? null

  const step = (d: number) => setCursor((c) => clamp(c + d, 0, Math.max(0, states.length - 1)))
  const jump = (d: number) => {
    if (!notable.length) return
    const next =
      d > 0
        ? notable.find((j) => j.index > cursor) ?? notable[0]
        : [...notable].reverse().find((j) => j.index < cursor) ?? notable[notable.length - 1]
    setCursor(next.index)
  }

  // Most steps land between your decisions, so the tape marks the nearest one.
  const nearest = useMemo(() => {
    let at = -1
    let near = Infinity
    judgements.forEach((j, i) => {
      const d = Math.abs(j.index - cursor)
      if (d < near) { near = d; at = i }
    })
    return at
  }, [judgements, cursor])

  // Scrolls only when the tick nears an edge.
  const tape = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = tape.current
    if (!el) return
    const tick = el.children[nearest] as HTMLElement | undefined
    if (!tick) return
    const box = el.getBoundingClientRect()
    const t = tick.getBoundingClientRect()
    const pad = 26
    const left = t.left - box.left
    const right = left + t.width
    let to = el.scrollLeft
    if (left < pad) to = el.scrollLeft + left - pad
    else if (right > box.width - pad) to = el.scrollLeft + right - box.width + pad
    if (Math.abs(to - el.scrollLeft) > 1) el.scrollTo({ left: to, behavior: 'smooth' })
  }, [nearest])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onExit() }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); jump(-1) }
      else if (e.key === 'ArrowDown') { e.preventDefault(); jump(1) }
      else if (e.key === ' ') {
        e.preventDefault()
        setShowing((v) => (v === 'better' ? 'played' : 'better'))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const shown: Move | null = here ? (showing === 'better' ? here.best : here.played) : null
  const overlay = useMemo(() => paint(state, shown), [state, shown])
  const ahead = here ? describeContinuation(here.line) : ''

  if (!record) return <Shell onExit={onExit}><Empty>This game is no longer saved.</Empty></Shell>
  if (!review) {
    return (
      <Shell onExit={onExit}>
        {progress === null ? (
          <Empty>Analysis failed.</Empty>
        ) : (
          <Empty>
            Analysing… {Math.round(progress * 100)}%
            <div className="bar"><i style={{ width: `${progress * 100}%` }} /></div>
          </Empty>
        )}
      </Shell>
    )
  }
  if (!state) {
    return (
      <Shell onExit={onExit}>
        <Empty>{review.error ?? 'Nothing to replay'}</Empty>
      </Shell>
    )
  }

  const summary = review.byPlayer.find((b) => b.player === subject) ?? review.byPlayer[0]

  return (
    <div className={`app review ${review.reviewed.length ? '' : 'bots'}`}>
      <div className="topbar">
        <div className="wordmark">{review.reviewed.length ? 'Review' : 'Replay'}</div>
        <div className="mono-label">
          {state.phase === 'setup' ? 'Initial deployment' : `Turn ${state.turn}`}
          {' · '}move {cursor} / {states.length - 1}
        </div>
        <div className="spacer" />

        {review.reviewed.length > 1 && (
          <div className="seatpick">
            <span className="mono-label">Reviewing</span>
            <div className="toggle">
              {review.reviewed.map((p) => (
                <button
                  key={p}
                  className={p === subject ? 'on' : ''}
                  onClick={() => {
                    setSubject(p)
                    setCursor(
                      review.judgements.find((j) => j.player === p)?.index ?? 0,
                    )
                  }}
                >
                  {record.seats[p].name}
                </button>
              ))}
            </div>
          </div>
        )}

        {summary && (
          <div className="verdict">
            <div className="stat">
              <span className="k">Lost</span>
              <span className="v">{summary.meanLoss.toFixed(1)}</span>
              <span className="u">a move</span>
            </div>
            <div className="stat">
              <span className="k">Luck</span>
              <span className={`v ${summary.luck >= 0 ? 'up' : 'down'}`}>
                {summary.luck >= 0 ? '+' : ''}{summary.luck.toFixed(0)}
              </span>
              <span className="u">armies</span>
            </div>
          </div>
        )}
        <button className="btn ghost" onClick={onExit}>Done <kbd>Esc</kbd></button>
      </div>

      <main className="stage">
        <MapView
          state={state}
          selected={overlay.selected}
          targets={overlay.targets}
          clickable={EMPTY}
          focus={null}
          flash={null}
          preview={overlay.preview}
          hover={hover}
          onPick={noop}
          onHover={setHover}
        />

        {review.error && <div className="replay-warn mono-label">{review.error}</div>}

        {summary && summary.decisions > 0 && (
          <div className="rev-habits">
            <div className="mono-label">Repeated mistakes</div>
            {summary.habits.slice(0, 3).map((h) => (
              <div className="habit" key={h.fault}>
                <span className="v">{FAULT_LABEL[h.fault]}</span>
                <span className="n">
                  {h.count}× · −{h.armies.toFixed(0)}
                </span>
              </div>
            ))}
            {!summary.habits.length && (
              <div className="habit">
                <span className="v">None</span>
              </div>
            )}
          </div>
        )}

        {review.reviewed.length > 0 && <div className="rev-panel">
          {here ? (
            <>
              <div className={`grade ${here.grade}`}>
                {GRADE_LABEL[here.grade]}
                {here.loss >= 0.75 && <em>−{here.loss.toFixed(1)}</em>}
              </div>

              <button
                className={`line ${showing === 'played' ? 'on' : ''}`}
                onClick={() => setShowing('played')}
              >
                <span className="k">You played</span>
                <span className="v">{describeMove(state, here.played)}</span>
              </button>

              {here.grade !== 'best' && (
                <button
                  className={`line better ${showing === 'better' ? 'on' : ''}`}
                  onClick={() => setShowing('better')}
                >
                  <span className="k">Better</span>
                  <span className="v">
                    {describeMove(state, here.best)}
                    {ahead && <em>{ahead}</em>}
                  </span>
                </button>
              )}

              <p className="note">{here.note}</p>

              {here.luck !== null && Math.abs(here.luck) > 1 && (
                <p className={`luck ${here.luck >= 0 ? 'up' : 'down'}`}>
                  {here.luck >= 0
                    ? `Lucky dice: +${here.luck.toFixed(1)} armies`
                    : `Unlucky dice: −${Math.abs(here.luck).toFixed(1)} armies`}
                </p>
              )}
            </>
          ) : (
            <p className="note idle">Not your move. ↑ ↓ jumps between mistakes.</p>
          )}
        </div>}

        <div className="rev-bar">
          <button className="nav" onClick={() => step(-1)} aria-label="Previous move">←</button>
          {!review.reviewed.length && (
            <div
              className="scrub"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect()
                setCursor(Math.round(((e.clientX - box.left) / box.width) * (states.length - 1)))
              }}
            >
              <i style={{ width: `${(cursor / Math.max(1, states.length - 1)) * 100}%` }} />
            </div>
          )}
          <div className="tape" ref={tape}>
            {judgements.map((j, i) => (
              <button
                key={j.index}
                className={`tick ${j.grade} ${
                  j.index === cursor ? 'on' : i === nearest ? 'near' : ''
                }`}
                style={{ ['--c' as string]: playerColor(record.seats[j.player].color ?? j.player) }}
                onClick={() => setCursor(j.index)}
                title={`Turn ${j.turn} · ${GRADE_LABEL[j.grade]}`}
                aria-label={`Turn ${j.turn}, ${GRADE_LABEL[j.grade]}`}
              />
            ))}
          </div>
          <button className="nav" onClick={() => step(1)} aria-label="Next move">→</button>
          {review.reviewed.length > 0 && (
            <button className="btn ghost" onClick={() => jump(1)} disabled={!notable.length}>
              Next mistake ↓
            </button>
          )}
        </div>
      </main>
    </div>
  )
}

interface Overlay {
  selected: TerritoryId | null
  targets: Set<TerritoryId>
  preview: Record<TerritoryId, number> | null
}

const EMPTY: Set<TerritoryId> = new Set()
const noop = () => {}
const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

function paint(s: GameState | null, m: Move | null): Overlay {
  const none: Overlay = { selected: null, targets: EMPTY, preview: null }
  if (!s || !m) return none
  switch (m.type) {
    case 'attack':
    case 'blitz':
      return { selected: m.from, targets: new Set([m.to]), preview: null }
    case 'fortify':
      return {
        selected: m.from,
        targets: new Set([m.to]),
        preview: { [m.from]: s.troops[m.from] - m.count, [m.to]: s.troops[m.to] + m.count },
      }
    case 'deploy':
      return { ...none, preview: { [m.territory]: s.troops[m.territory] + m.count } }
    case 'placeInitial':
      return { ...none, preview: { [m.territory]: s.troops[m.territory] + 1 } }
    case 'occupy': {
      const occ = s.pendingOccupation
      if (!occ) return none
      return {
        selected: occ.from,
        targets: new Set([occ.to]),
        preview: {
          [occ.from]: s.troops[occ.from] - m.count,
          [occ.to]: s.troops[occ.to] + m.count,
        },
      }
    }
    default:
      return none
  }
}

function Shell({ children, onExit }: { children: React.ReactNode; onExit(): void }) {
  return (
    <div className="app review">
      <div className="topbar">
        <div className="wordmark">Review</div>
        <div className="spacer" />
        <button className="btn ghost" onClick={onExit}>Done <kbd>Esc</kbd></button>
      </div>
      <main className="stage">{children}</main>
    </div>
  )
}

const Empty = ({ children }: { children: React.ReactNode }) => (
  <div className="rev-empty">{children}</div>
)
