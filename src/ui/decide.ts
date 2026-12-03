// What the player can do now, as pure functions so `scripts/test.ts` can check them against the engine.
import { ADJACENCY } from '../engine/board'
import type { TerritoryId } from '../engine/board'
import { findSets } from '../engine/cards'
import { HAND_LIMIT, attackableFrom, connectedOwn, territoriesOf } from '../engine/game'
import type { GameState, Move } from '../engine/types'

export const UNDOABLE = new Set<Move['type']>(['deploy', 'tradeCards', 'fortify', 'endAttack'])
// Ending the turn draws a card, so it closes the undo window like a roll does.
export const CLEARS_UNDO = new Set<Move['type']>(['attack', 'blitz', 'endTurn'])

export const isHumanTurn = (s: GameState): boolean => !s.players[s.current].bot

export const mustTrade = (s: GameState): boolean => {
  const me = s.players[s.current]
  return s.phase === 'deploy' && me.cards.length >= HAND_LIMIT && findSets(me.cards).length > 0
}

// Derived rather than cleared in an effect: a blitz or a spent fortify changes neither phase nor player.
export function validSelection(s: GameState, selected: TerritoryId | null): TerritoryId | null {
  if (!selected || !isHumanTurn(s)) return null
  if (s.owner[selected] !== s.current) return null
  if (s.troops[selected] < 2) return null
  if (s.phase === 'attack') return attackableFrom(s, selected).length ? selected : null
  if (s.phase === 'fortify') return s.canFortify && connectedOwn(s, s.current, selected).size ? selected : null
  return null
}

export function targetsFor(s: GameState, sel: TerritoryId | null): Set<TerritoryId> {
  if (!sel) return new Set()
  if (s.phase === 'attack') return new Set(attackableFrom(s, sel))
  if (s.phase === 'fortify') return connectedOwn(s, s.current, sel)
  return new Set()
}

export const validDestination = (
  sel: TerritoryId | null,
  fortifyTo: TerritoryId | null,
  targets: Set<TerritoryId>,
): TerritoryId | null => (sel && fortifyTo && targets.has(fortifyTo) ? fortifyTo : null)

export function clickableFor(
  s: GameState,
  targets: Set<TerritoryId>,
  autoSetup = false,
): Set<TerritoryId> {
  const out = new Set<TerritoryId>()
  if (!isHumanTurn(s)) return out
  const me = s.players[s.current]
  const mine = territoriesOf(s, s.current)
  switch (s.phase) {
    case 'setup':
      if (me.reserve > 0 && !autoSetup) mine.forEach((t) => out.add(t))
      break
    case 'deploy':
      if (s.toDeploy > 0 && !mustTrade(s)) mine.forEach((t) => out.add(t))
      break
    case 'attack':
      mine.forEach((t) => { if (attackableFrom(s, t).length) out.add(t) })
      targets.forEach((t) => out.add(t))
      break
    case 'fortify':
      if (s.canFortify) {
        mine.forEach((t) => { if (s.troops[t] > 1 && connectedOwn(s, s.current, t).size) out.add(t) })
        targets.forEach((t) => out.add(t))
      }
      break
  }
  return out
}

export function amountRange(
  s: GameState,
  sel: TerritoryId | null,
  dest: TerritoryId | null,
): { min: number; max: number } | null {
  if (!isHumanTurn(s)) return null
  if (s.phase === 'deploy') return mustTrade(s) ? null : { min: 1, max: Math.max(1, s.toDeploy) }
  if (s.phase === 'occupy' && s.pendingOccupation) {
    const occ = s.pendingOccupation
    return { min: occ.min, max: occ.max }
  }
  if (s.phase === 'fortify' && s.canFortify && sel && dest) return { min: 1, max: s.troops[sel] - 1 }
  return null
}

// No preview for attacks: the dice decide. Clamped exactly as in `primaryFor`.
export function previewFor(
  s: GameState,
  amount: number,
  sel: TerritoryId | null,
  dest: TerritoryId | null,
): Record<TerritoryId, number> | null {
  if (!isHumanTurn(s)) return null
  if (s.phase === 'occupy' && s.pendingOccupation) {
    const occ = s.pendingOccupation
    const n = clamp(amount, occ.min, occ.max)
    return { [occ.from]: s.troops[occ.from] - n, [occ.to]: s.troops[occ.to] + n }
  }
  if (s.phase === 'fortify' && sel && dest) {
    const n = clamp(amount, 1, s.troops[sel] - 1)
    return { [sel]: s.troops[sel] - n, [dest]: s.troops[dest] + n }
  }
  return null
}

// `move` stays data, not a closure, so tests can check it against `legalMoves`.
export interface Primary {
  label: string
  kind: 'move' | 'skipBots' | 'autoSetup'
  move: Move | null
}

export function primaryFor(
  s: GameState,
  amount: number,
  sel: TerritoryId | null,
  dest: TerritoryId | null,
): Primary | null {
  if (s.phase === 'gameOver') return null
  if (s.players[s.current].bot) {
    const nextHuman = s.players.find((p) => p.alive && !p.bot)
    return {
      label: nextHuman ? `Skip to ${nextHuman.name}` : 'Skip to end',
      kind: 'skipBots',
      move: null,
    }
  }
  switch (s.phase) {
    case 'setup':
      return { label: 'Auto-place rest', kind: 'autoSetup', move: null }
    case 'attack':
      return { label: 'End attack', kind: 'move', move: { type: 'endAttack' } }
    case 'occupy': {
      const occ = s.pendingOccupation!
      return {
        label: 'Confirm',
        kind: 'move',
        move: { type: 'occupy', count: clamp(amount, occ.min, occ.max) },
      }
    }
    case 'fortify':
      if (sel && dest) {
        return {
          label: 'Confirm · end turn',
          kind: 'move',
          move: { type: 'fortify', from: sel, to: dest, count: clamp(amount, 1, s.troops[sel] - 1) },
        }
      }
      return { label: 'End turn', kind: 'move', move: { type: 'endTurn' } }
    default:
      return null
  }
}

// Mirrors `pick` in App.
export function moveForClick(
  s: GameState,
  t: TerritoryId,
  shift: boolean,
  amount: number,
  sel: TerritoryId | null,
): Move | null {
  switch (s.phase) {
    case 'setup':
      return { type: 'placeInitial', territory: t }
    case 'deploy':
      return { type: 'deploy', territory: t, count: shift ? s.toDeploy : clamp(amount, 1, s.toDeploy) }
    case 'attack':
      if (s.owner[t] === s.current) return null
      return sel && ADJACENCY[sel].includes(t) ? { type: 'blitz', from: sel, to: t } : null
    default:
      return null
  }
}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)
