import type { ReactNode } from 'react'
import { TERRITORY_NAMES } from '../engine/board'
import type { TerritoryId } from '../engine/board'
import { cashValue } from '../engine/cards'
import { HAND_LIMIT, bestTradeIn } from '../engine/game'
import type { GameState } from '../engine/types'
import { SUIT_GLYPH, playerColor } from './colors'
import { amountRange } from './decide'
import { Settings } from './Settings'

/** Space always presses it. */
export interface PrimaryAction {
  label: string
  run(): void
}

export interface DockProps {
  state: GameState
  selected: TerritoryId | null
  fortifyTo: TerritoryId | null
  amount: number
  primary: PrimaryAction | null
  setAmount(n: number): void
  onTrade(): void
  onShowSettings(): void
  settingsOpen: boolean
  onCloseSettings(): void
  seed: number
}

interface Slots {
  counter?: ReactNode
  hint?: ReactNode
  say: ReactNode
  controls?: ReactNode
}

const nm = (t: TerritoryId) => TERRITORY_NAMES[t]

// Only an elimination that pushes the hand over the limit can deploy mid-turn (see `forceSpoilsTrade`).
const cashingSpoils = (s: GameState) => s.phase === 'deploy' && s.conqueredThisTurn

// Not a text input: a focused field would take Space from the primary action.
function Amount({
  value, min, max, onChange, disabled = false,
}: {
  value: number
  min: number
  max: number
  onChange(n: number): void
  disabled?: boolean
}) {
  const v = Math.min(Math.max(value, min), max)
  return (
    <div className="amount">
      <button className="preset" disabled={disabled || v <= min} onClick={() => onChange(min)}>Min</button>
      <button className="nudge" disabled={disabled || v <= min} onClick={() => onChange(v - 1)}>−</button>
      <span className="n">{v}</span>
      <button className="nudge" disabled={disabled || v >= max} onClick={() => onChange(v + 1)}>+</button>
      <button className="preset" disabled={disabled || v >= max} onClick={() => onChange(max)}>Max</button>
    </div>
  )
}

export function Dock(props: DockProps) {
  const { state, primary, onShowSettings } = props
  const { settingsOpen, onCloseSettings, seed } = props
  const me = state.players[state.current]
  const slots = me.bot ? botSlots(state) : phaseSlots(props)

  return (
    <div className="dock">
      <Identity state={state} />

      <div className="mid">
        <div className="cell num">{slots.counter}</div>
        <div className="prompt">
          <span className="k">{slots.hint}</span>
          <span className="v">{slots.say}</span>
        </div>
        <div className="cell ctrl">{slots.controls}</div>
      </div>

      <div className="tail">
        <span className="slot act">
          {primary && (
            <button className="btn primary" onClick={primary.run}>
              {primary.label} <kbd>Space</kbd>
            </button>
          )}
        </span>
        <button
          className={`btn help ${settingsOpen ? 'on' : ''}`}
          onClick={onShowSettings}
          title="Settings and shortcuts"
          aria-label="Settings"
        >⚙</button>

        {settingsOpen && <Settings seed={seed} onClose={onCloseSettings} />}
      </div>
    </div>
  )
}

function Identity({ state }: { state: GameState }) {
  const me = state.players[state.current]
  return (
    <div className="ident" style={{ ['--c' as string]: playerColor(me.color) }}>
      <span className="swatch" />
      <div className="who">
        <span className="nm">{me.name}</span>
        <span className="meta">{me.bot ? me.bot[0].toUpperCase() + me.bot.slice(1) : 'You'}</span>
      </div>
    </div>
  )
}

function botSlots(s: GameState): Slots {
  return {
    say: describeBotPhase(s),
    controls: s.lastBattle && s.phase !== 'setup' ? <Dice state={s} /> : null,
  }
}

function describeBotPhase(s: GameState) {
  switch (s.phase) {
    case 'setup': return 'Placing'
    case 'deploy': return cashingSpoils(s) ? 'Trading cards' : `Deploying ${s.toDeploy}`
    case 'attack': return 'Attacking'
    case 'occupy': return 'Moving in'
    case 'fortify': return 'Fortifying'
    default: return ''
  }
}

// There is one best set, so the bar marks it rather than asking you to pick.
function Cards({ state, onTrade }: DockProps) {
  const me = state.players[state.current]
  if (!me.cards.length) return null

  const set = bestTradeIn(state, me.id)
  const going = new Set(set?.cards ?? [])

  return (
    <>
      <div className="cardbar">
        <span className="hand">
          {me.cards.map((c) => (
            <span
              key={c.id}
              className={going.has(c.id) ? 'sel' : ''}
              title={c.territory ? TERRITORY_NAMES[c.territory] : 'Wild'}
            >
              {SUIT_GLYPH[c.suit]}
            </span>
          ))}
        </span>
        <button
          className="btn trade"
          disabled={!set}
          onClick={onTrade}
          title={set?.bonusAt ? `2 more go to ${TERRITORY_NAMES[set.bonusAt]}` : undefined}
        >
          Trade for {set?.value ?? cashValue(state.setsTraded)}
          {set?.bonusAt && <span className="bonus">+2 {TERRITORY_NAMES[set.bonusAt]}</span>}
        </button>
      </div>
      <div className="div" />
    </>
  )
}

function phaseSlots(props: DockProps): Slots {
  switch (props.state.phase) {
    case 'setup': return setupSlots(props)
    case 'deploy': return deploySlots(props)
    case 'attack': return attackSlots(props)
    case 'occupy': return occupySlots(props)
    case 'fortify': return fortifySlots(props)
    default: return { say: null }
  }
}

function setupSlots({ state }: DockProps): Slots {
  return {
    counter: <span className="counter">{state.players[state.current].reserve}</span>,
    hint: 'To place',
    say: 'Click a territory to place one',
  }
}

function deploySlots(props: DockProps): Slots {
  const { state, amount, setAmount } = props
  const me = state.players[state.current]
  const range = amountRange(state, null, null)
  const blocked = me.cards.length >= HAND_LIMIT
  const spoils = cashingSpoils(state)

  return {
    counter: <span className="counter">{state.toDeploy}</span>,
    hint: spoils ? `Over ${HAND_LIMIT} cards` : 'Shift-click places all',
    say: blocked
      ? 'Trade a set first'
      : <>Click a territory to place <b>{range ? clamp(amount, range.min, range.max) : 1}</b></>,
    controls: (
      <>
        <Cards {...props} />
        <Amount
          value={amount}
          min={range?.min ?? 1}
          max={range?.max ?? 1}
          onChange={setAmount}
          disabled={!range}
        />
      </>
    ),
  }
}

function attackSlots({ state, selected }: DockProps): Slots {
  return {
    say: selected
      ? <>{nm(selected)}, <b>{state.troops[selected]}</b>. Pick a target.</>
      : 'Pick a territory with 2 or more armies',
    controls: state.lastBlitz || state.lastBattle ? <Dice state={state} /> : null,
  }
}

function occupySlots({ state, amount, setAmount }: DockProps): Slots {
  const occ = state.pendingOccupation!
  const range = amountRange(state, null, null)
  return {
    hint: `Took ${nm(occ.to)}`,
    say: <><b>{occ.moved}</b> moved in. Send more from {nm(occ.from)}?</>,
    controls: (
      <Amount
        value={amount}
        min={range?.min ?? occ.min}
        max={range?.max ?? occ.max}
        onChange={setAmount}
        disabled={occ.max === 0}
      />
    ),
  }
}

function fortifySlots({ state, selected, fortifyTo, amount, setAmount }: DockProps): Slots {
  const range = amountRange(state, selected, fortifyTo)
  if (range && selected && fortifyTo) {
    return {
      say: <>{nm(selected)} to {nm(fortifyTo)}</>,
      controls: <Amount value={amount} min={range.min} max={range.max} onChange={setAmount} />,
    }
  }
  return {
    say: !state.canFortify
      ? 'Already fortified this turn'
      : selected
        ? <>{nm(selected)}. Pick a connected territory.</>
        : 'Move armies between two territories, or end the turn',
  }
}

function Dice({ state }: { state: GameState }) {
  const b = state.lastBattle!
  const blitz = state.lastBlitz
  const attacker = state.players[state.owner[b.from]]
  const defender = b.captured ? null : state.players[state.owner[b.to]]
  const pairs = Math.min(b.attackerDice.length, b.defenderDice.length)
  const lost = (mine: number[], theirs: number[], i: number, tieLoses: boolean) =>
    i < pairs && (tieLoses ? mine[i] <= theirs[i] : mine[i] < theirs[i])

  return (
    <div className="dice">
      <span className="roll" style={{ ['--c' as string]: playerColor(attacker?.color ?? 0) }}>
        {b.attackerDice.map((d, i) => (
          <span key={i} className={lost(b.attackerDice, b.defenderDice, i, true) ? 'lost' : ''}>{d}</span>
        ))}
      </span>
      <span className="vs">vs</span>
      <span className="roll" style={{ ['--c' as string]: defender ? playerColor(defender.color) : 'var(--soft)' }}>
        {b.defenderDice.map((d, i) => (
          <span key={i} className={lost(b.defenderDice, b.attackerDice, i, false) ? 'lost' : ''}>{d}</span>
        ))}
      </span>
      <span className="verdict">
        {blitz
          ? `${blitz.rounds} ${blitz.rounds === 1 ? 'round' : 'rounds'}, −${blitz.attackerLoss} / −${blitz.defenderLoss}${blitz.captured ? ', taken' : ''}`
          : b.captured ? 'Taken' : `−${b.attackerLoss} / −${b.defenderLoss}`}
      </span>
    </div>
  )
}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)
