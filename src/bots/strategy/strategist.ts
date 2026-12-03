// Tiers are doctrines over this one agent; a doctrine enables behaviours, never handicaps them.
import { ADJACENCY } from '../../engine/board'
import type { TerritoryId } from '../../engine/board'
import { findSets } from '../../engine/cards'
import { expectedLoss, expectedSurvivors, winProb } from '../../engine/combat'
import { HAND_LIMIT, attackableFrom, connectedOwn, legalMoves, territoriesOf } from '../../engine/game'
import type { GameState, Move, PlayerId } from '../../engine/types'
import {
  aggressorsAgainst,
  CONTINENT_BORDERS,
  borderSecurityRatio,
  breaksContinent,
  chooseGoal,
  completesContinent,
  garrisonFor,
  isBorder,
  pressure,
  stagingFor,
} from './board-sense'
import { coalition, exposure, killableRival, primaryThreat, profiledShark, rivals, setsDominate } from './evaluate'
import type { Coalition, Rival } from './evaluate'
import { selectIntent } from './plans'
import type { Intent } from './plans'
import { bestSweep } from './sweep'
import { cashValue } from '../../engine/cards'
import { CONTINENTS as CONTS } from '../../engine/board'
import type { Bot } from '../types'

export type Plan = 'expand' | 'consolidate' | 'deny' | 'cycle' | 'decapitate'

export interface Doctrine {
  key: string
  name: string
  blurb: string
  attackThreshold: number
  minSurvivors: number
  lossAversion: number
  plans: ReadonlySet<Plan>
  // 0 grabs anything with good odds; 1 refuses ground whose new border outguns the garrison
  holdDiscipline?: number
  modelsOpponents?: boolean
  cardPatience?: boolean
  huntsEliminations?: boolean
  readsTable?: boolean
  retaliates?: boolean
  usesPlans?: boolean
  formsCoalitions?: boolean
  // 0 or 1 disables route planning
  sweepDepth?: number
  draftsChokepoints?: boolean
  // treat a profiled set-racer (`sharkLikeness`) as the primary threat and mass against it
  profilesOpponents?: boolean
}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

// Heads-up only: at a full table the others rearrange the board before a plan pays.
// An on/off gate on purpose; weighting plans by 1/opponents was worse.
function planApplies(s: GameState, me: PlayerId, d: Doctrine): boolean {
  return !!d.usesPlans && liveOpponents(s, me) <= 1
}

const liveOpponents = (s: GameState, me: PlayerId): number =>
  Math.max(1, s.players.filter((p) => p.alive && p.id !== me).length)

// Read once per decision: each field walks the whole board, too slow per target.
interface TableRead {
  threatId: PlayerId | null
  grudges: Map<PlayerId, number>
  intent: Intent | null
  pact: Coalition | null
  prey: Rival | null
  // filled lazily as targets are scored
  sprawl: Map<PlayerId, number>
}

function readTable(s: GameState, me: PlayerId, d: Doctrine): TableRead {
  return {
    threatId:
      (d.profilesOpponents ? profiledShark(s, me)?.id : null) ??
      (d.modelsOpponents ? primaryThreat(s, me)?.id ?? null : null),
    grudges: d.retaliates ? aggressorsAgainst(s, me) : new Map<PlayerId, number>(),
    intent: planApplies(s, me, d) ? selectIntent(s, me, d.plans) : null,
    pact: d.formsCoalitions ? coalition(s, me) : null,
    prey: d.huntsEliminations ? killableRival(s, me) : null,
    sprawl: new Map<PlayerId, number>(),
  }
}

// Value ignores whether we can take it. Price the baseline too low and the bot stops
// expanding once its goal continent is held.
function targetValue(
  s: GameState,
  me: PlayerId,
  t: TerritoryId,
  goal: string | null,
  d: Doctrine,
  read: TableRead,
): number {
  let v = 1.5
  const completed = completesContinent(s, me, t)
  if (completed) v += CONTINENTS[completed].bonus * 3
  else if (goal && goalContains(t, goal)) v += 3
  if (s.troops[t] <= 2) v += 0.4

  // every surviving opponent shares the relief from a broken bonus
  if (d.plans.has('deny')) {
    const broken = breaksContinent(s, t)
    if (broken && s.owner[t] !== me) v += (CONTS[broken].bonus * 2.5) / liveOpponents(s, me)
  }

  if (d.plans.has('cycle') && !s.conqueredThisTurn) v += cashValue(s.setsTraded) / 3

  if (d.modelsOpponents && read.threatId !== null && s.owner[t] === read.threatId) v *= 1.25

  const grudge = read.grudges.get(s.owner[t])
  if (grudge) v *= 1 + Math.min(0.3, grudge * 0.12)

  if (read.intent && read.intent.targets.has(t)) v += 4

  // eliminating them takes their hand
  const prey = read.prey
  if (prey && s.owner[t] === prey.id) v += 4 + prey.cards * (cashValue(s.setsTraded) / 3)

  if (d.readsTable) {
    const owner = s.players[s.owner[t]]
    if (owner && owner.id !== me) {
      if (owner.cards.length >= HAND_LIMIT - 1) v *= 1.3
      let sprawl = read.sprawl.get(owner.id)
      if (sprawl === undefined) read.sprawl.set(owner.id, (sprawl = exposure(s, owner.id)))
      if (sprawl > 8) v *= 1.15
    }
  }

  // Soft so a free elimination is still taken; gated on `canReach` so a bot that can't
  // reach the leader doesn't stop attacking altogether.
  const pact = read.pact
  if (pact && !pact.againstMe && pact.canReach && pact.joined) {
    if (s.owner[t] === pact.target) v *= 1 + clamp((pact.lead - 1) * 1.6, 0.2, 1)
    else v *= 0.6
  }

  return v
}

function postCapturePressure(s: GameState, me: PlayerId, from: TerritoryId, to: TerritoryId): number {
  return ADJACENCY[to]
    .filter((n) => n !== from && s.owner[n] !== me)
    .reduce((sum, n) => sum + s.troops[n], 0)
}

import { CONTINENT_OF, CONTINENTS } from '../../engine/board'
const goalContains = (t: TerritoryId, goal: string) => CONTINENT_OF[t] === goal

// Patient bots wait because the cash-in counter is global: every rival's trade raises our payout.
function shouldTrade(
  s: GameState,
  me: PlayerId,
  d: Doctrine,
  goal: { resistance: number } | null,
): boolean {
  if (!d.cardPatience) return true
  const hand = s.players[me].cards.length
  if (hand >= HAND_LIMIT) return true
  const value = cashValue(s.setsTraded)
  if (goal && value >= goal.resistance * 1.3) return true
  // counts the set and the armies in hand, since the kill is what the cash buys
  if (d.huntsEliminations && killableRival(s, me, 1.4, s.toDeploy + value)) return true
  // Once sets outweigh the map, cashing with nothing to buy hands the bigger rungs
  // to whoever is banking, so hold for a kill or until forced.
  return value >= PATIENCE_CEILING && !setsDominate(s)
}

// Backstop; the other rules in `shouldTrade` usually decide first.
const PATIENCE_CEILING = 15

export function makeStrategist(doctrine: Doctrine): Bot {
  return {
    key: doctrine.key,
    name: doctrine.name,
    blurb: doctrine.blurb,

    decide(s, me, rand): Move {
      const goal = chooseGoal(s, me)
      const goalId = goal?.id ?? null

      switch (s.phase) {
        case 'setup': {
          const mine = territoriesOf(s, me)

          // a continent is held at its doors, so the opening armies go there
          if (doctrine.draftsChokepoints && goalId) {
            const doors = CONTINENT_BORDERS[goalId].filter((t) => s.owner[t] === me)
            if (doors.length) {
              return {
                type: 'placeInitial',
                territory: doors.reduce((a, b) => (s.troops[a] <= s.troops[b] ? a : b)),
              }
            }
          }

          const wanted = goal && !goal.held ? goal.missing : []
          const staging = stagingFor(s, me, wanted)
          // spread over the thinnest useful territories; one big stack wastes the opening
          const pool = mine.filter((t) => staging.has(t) || (goalId && goalContains(t, goalId)))
          const candidates = pool.length ? pool : mine.filter((t) => isBorder(s, me, t))
          const final = candidates.length ? candidates : mine
          const pick = final.reduce((best, t) => {
            const a = s.troops[t] - borderSecurityRatio(s, me, t)
            const b = s.troops[best] - borderSecurityRatio(s, me, best)
            return a < b ? t : best
          }, final[0])
          return { type: 'placeInitial', territory: pick }
        }

        case 'deploy': {
          const sets = findSets(s.players[me].cards)
          if (sets.length && shouldTrade(s, me, doctrine, goal)) {
            return { type: 'tradeCards', cards: sets[0] }
          }

          const mine = territoriesOf(s, me)
          // a rival forced to cash next turn arrives with a surge of armies
          const surging = doctrine.readsTable
            ? new Set(rivals(s, me).filter((r) => r.cashingSoon).map((r) => r.id))
            : new Set<PlayerId>()
          const risk = (t: TerritoryId) => {
            const extra = surging.size
              ? ADJACENCY[t].some((n) => surging.has(s.owner[n]))
                ? cashValue(s.setsTraded) * 0.5
                : 0
              : 0
            return (pressure(s, me, t) + extra) / Math.max(1, s.troops[t])
          }
          const atRisk = mine.filter((t) => risk(t) > 1.1).sort((a, b) => risk(b) - risk(a))

          // Only defend when a bonus is at stake: otherwise the armies buy a tile that
          // was going to fall anyway instead of buying ground.
          if (doctrine.plans.has('consolidate') && atRisk.length && goal?.held) {
            const t = atRisk[0]
            const need = Math.ceil(pressure(s, me, t) * 0.6) - s.troops[t]
            return { type: 'deploy', territory: t, count: clamp(need, 1, s.toDeploy) }
          }

          // pairs with the kill clause in `shouldTrade`: the cash must land where the kill is
          if (doctrine.huntsEliminations && s.toDeploy > 0) {
            const prey = killableRival(s, me, 1.4, s.toDeploy)
            if (prey) {
              const theirs = new Set(territoriesOf(s, prey.id))
              const doors = mine.filter((t) => ADJACENCY[t].some((n) => theirs.has(n)))
              if (doors.length) {
                const door = doors.reduce((a, b) => (s.troops[a] >= s.troops[b] ? a : b))
                return { type: 'deploy', territory: door, count: s.toDeploy }
              }
            }
          }

          // Bank pacts mass armies on the target's border; ground pacts only redirect
          // attacks. A profiling doctrine masses before the bank pact triggers.
          if (doctrine.formsCoalitions) {
            const pact = coalition(s, me)
            const mark =
              pact?.bank && !pact.againstMe && pact.joined && pact.canReach
                ? pact.target
                : doctrine.profilesOpponents
                  ? (profiledShark(s, me)?.id ?? null)
                  : null
            if (mark !== null) {
              const theirs = new Set(territoriesOf(s, mark))
              const doors = mine.filter((t) => ADJACENCY[t].some((n) => theirs.has(n)))
              if (doors.length) {
                const door = doors.reduce((a, b) => (s.troops[a] >= s.troops[b] ? a : b))
                return { type: 'deploy', territory: door, count: s.toDeploy }
              }
            }
          }

          // one stack takes continents, many don't
          const plan = planApplies(s, me, doctrine) ? selectIntent(s, me, doctrine.plans) : null
          if (plan && plan.staging.length) {
            const door = plan.staging.reduce((a, b) => (s.troops[a] >= s.troops[b] ? a : b))
            return { type: 'deploy', territory: door, count: s.toDeploy }
          }
          const wanted = goal && !goal.held ? goal.missing : []
          const staging = [...stagingFor(s, me, wanted)]
          if (doctrine.plans.has('expand') && staging.length) {
            const best = staging.reduce((a, b) => (s.troops[a] >= s.troops[b] ? a : b))
            return { type: 'deploy', territory: best, count: s.toDeploy }
          }

          const fallback = (atRisk[0] ?? mine.filter((t) => isBorder(s, me, t))[0] ?? mine[0])
          return { type: 'deploy', territory: fallback, count: s.toDeploy }
        }

        case 'attack': {
          let best: { from: TerritoryId; to: TerritoryId; score: number } | null = null
          const read = readTable(s, me, doctrine)

          for (const from of territoriesOf(s, me)) {
            const a = s.troops[from]
            if (a < 2) continue
            const keep = garrisonFor(s, me, from)

            for (const to of attackableFrom(s, from)) {
              const d = s.troops[to]
              const p = winProb(a, d)
              // Flat on purpose: `score` already prices the odds, so scaling the gate by
              // the prize would count them twice.
              if (p < doctrine.attackThreshold) continue

              const survivors = expectedSurvivors(a, d)
              if (survivors < doctrine.minSurvivors) continue

              const leftBehind = survivors - 1
              if (isBorder(s, me, from) && leftBehind < keep * 0.5) continue

              let value = targetValue(s, me, to, goalId, doctrine, read)

              // Scales with opponents, since each can punish sprawl. Deliberately not raised
              // when the table turns on us: a leader wins by finishing, not turtling.
              const discipline = (doctrine.holdDiscipline ?? 0) * liveOpponents(s, me) * 0.6
              if (discipline > 0) {
                const after = postCapturePressure(s, me, from, to)
                const holding = survivors - 1
                if (after > holding * 1.4) {
                  value -= discipline * (after - holding) * 0.4
                }
              }

              const cost = expectedLoss(a, d) * doctrine.lossAversion
              const score = value * p - cost


              if (score > 0 && (!best || score > best.score)) best = { from, to, score }
            }
          }

          // routes and single captures are priced the same way, so the better one wins
          const sweep = doctrine.sweepDepth
            ? bestSweep(
                s,
                me,
                doctrine.sweepDepth,
                (t) => targetValue(s, me, t, goalId, doctrine, read),
                { minStepOdds: doctrine.attackThreshold, lossAversion: doctrine.lossAversion },
              )
            : null
          if (sweep && (!best || sweep.score > best.score)) {
            return { type: 'blitz', from: sweep.from, to: sweep.route[0] }
          }

          if (!best) return { type: 'endAttack' }
          return { type: 'blitz', from: best.from, to: best.to }
        }

        // `to` is already ours here, so `garrisonFor` reads both sides post-capture
        case 'occupy': {
          const occ = s.pendingOccupation!
          const here = s.troops[occ.from]
          const needFrom = garrisonFor(s, me, occ.from)
          const shortTo = Math.max(0, garrisonFor(s, me, occ.to) - s.troops[occ.to])
          const sparable = here - needFrom

          let extra: number
          if (needFrom <= 1) {
            // the source is interior now, so armies left there would be stranded
            extra = occ.max
          } else if (sparable < shortTo) {
            // not enough for both, so split by pressure
            const pTo = pressure(s, me, occ.to)
            const pFrom = pressure(s, me, occ.from)
            extra = Math.round(((here - 1) * pTo) / Math.max(1, pTo + pFrom))
          } else if (isBorder(s, me, occ.to)) {
            extra = sparable
          } else {
            extra = shortTo // nothing beyond it to fight, so keep the reserve at the door
          }
          return { type: 'occupy', count: clamp(extra, occ.min, occ.max) }
        }

        // drains interior stacks only, so one border is never stripped for another
        case 'fortify': {
          if (!s.canFortify) return { type: 'endTurn' }
          const mine = territoriesOf(s, me)
          const fronts = mine
            .filter((t) => isBorder(s, me, t))
            .sort((a, b) => borderSecurityRatio(s, me, b) - borderSecurityRatio(s, me, a))
          if (!fronts.length) return { type: 'endTurn' }

          for (const target of fronts) {
            const sources = mine
              .filter((t) => t !== target && s.troops[t] > 1 && !isBorder(s, me, t))
              .filter((t) => connectedOwn(s, me, t).has(target))
              .sort((a, b) => s.troops[b] - s.troops[a])
            if (sources.length) {
              return { type: 'fortify', from: sources[0], to: target, count: s.troops[sources[0]] - 1 }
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
}

export const neighboursOwnedBy = (s: GameState, p: PlayerId, t: TerritoryId): TerritoryId[] =>
  ADJACENCY[t].filter((n) => s.owner[n] === p)
