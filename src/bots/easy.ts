import { ADJACENCY } from '../engine/board'
import type { TerritoryId } from '../engine/board'
import { attackableFrom, connectedOwn, legalMoves, territoriesOf } from '../engine/game'
import type { GameState, Move, PlayerId } from '../engine/types'
import { findSets } from '../engine/cards'
import type { Bot } from './types'

const enemyNeighbours = (s: GameState, me: PlayerId, t: TerritoryId) =>
  ADJACENCY[t].filter((n) => s.owner[n] !== me)

const threat = (s: GameState, me: PlayerId, t: TerritoryId) =>
  enemyNeighbours(s, me, t).reduce((sum, n) => sum + s.troops[n], 0) - s.troops[t]

const borders = (s: GameState, me: PlayerId) =>
  territoriesOf(s, me).filter((t) => enemyNeighbours(s, me, t).length > 0)

function pickDeployTarget(s: GameState, me: PlayerId): TerritoryId {
  const front = borders(s, me)
  const pool = front.length ? front : territoriesOf(s, me)
  return pool.reduce((best, t) => (threat(s, me, t) > threat(s, me, best) ? t : best), pool[0])
}

// Thinnest border first: most-threatened-first piles ~20 setup armies onto one tile.
function pickSetupTarget(s: GameState, me: PlayerId): TerritoryId {
  const front = borders(s, me)
  const pool = front.length ? front : territoriesOf(s, me)
  return pool.reduce((best, t) => {
    if (s.troops[t] !== s.troops[best]) return s.troops[t] < s.troops[best] ? t : best
    return threat(s, me, t) > threat(s, me, best) ? t : best
  }, pool[0])
}

export const easyBot: Bot = {
  key: 'easy',
  name: 'Sergeant',
  blurb: 'Reinforces its weakest border, attacks only when it outnumbers you',

  decide(s, me, rand): Move {
    switch (s.phase) {
      case 'setup':
        return { type: 'placeInitial', territory: pickSetupTarget(s, me) }

      case 'deploy': {
        const sets = findSets(s.players[me].cards)
        if (sets.length) return { type: 'tradeCards', cards: sets[0] }
        // Thirds, so the threat score drops and successive calls rotate across the front.
        const chunk = Math.max(1, Math.ceil(s.toDeploy / 3))
        return { type: 'deploy', territory: pickDeployTarget(s, me), count: Math.min(chunk, s.toDeploy) }
      }

      case 'attack': {
        // margin >= 0, not >= 1: at >= 1 two of these bots never conquer, so never draw cards.
        let best: { from: TerritoryId; to: TerritoryId; margin: number } | null = null
        for (const from of territoriesOf(s, me)) {
          if (s.troops[from] < 2) continue
          for (const to of attackableFrom(s, from)) {
            const margin = s.troops[from] - 1 - s.troops[to]
            if (margin >= 0 && (!best || margin > best.margin)) best = { from, to, margin }
          }
        }
        if (!best) return { type: 'endAttack' }
        return { type: 'attack', from: best.from, to: best.to, dice: Math.min(3, s.troops[best.from] - 1) }
      }

      case 'occupy': {
        const occ = s.pendingOccupation!
        return { type: 'occupy', count: Math.max(occ.min, occ.max - 1) }
      }

      case 'fortify': {
        if (!s.canFortify) return { type: 'endTurn' }
        const front = borders(s, me)
        if (front.length) {
          const target = front.reduce((a, b) => (threat(s, me, a) > threat(s, me, b) ? a : b))
          const interior = territoriesOf(s, me)
            .filter((t) => t !== target && s.troops[t] > 1 && enemyNeighbours(s, me, t).length === 0)
            .filter((t) => connectedOwn(s, me, t).has(target))
            .sort((a, b) => s.troops[b] - s.troops[a])
          if (interior.length) {
            return { type: 'fortify', from: interior[0], to: target, count: s.troops[interior[0]] - 1 }
          }
        }
        return { type: 'endTurn' }
      }

      default: {
        const moves = legalMoves(s)
        return moves[Math.floor(rand() * moves.length)]
      }
    }
  },
}
