import { BOT_BY_KEY } from '../src/bots'
import { stepBot } from '../src/bots/play'
import { makePolicyBot } from '../src/bots/pool'
import type { Policy } from '../src/bots/pool'
import { createGame } from '../src/engine/game'
import { rngFrom } from '../src/engine/rng'
import { KESSEL_BOTS, decideFor } from '../src/games/kessel/bot'
import type { Doctrine } from '../src/games/kessel/bot'
import { meanTells, tellsOn } from '../src/games/kessel/adapt'
import type { Tells } from '../src/games/kessel/adapt'
import { createGame as createKessel } from '../src/games/kessel/game'
import { mapOf } from '../src/games/kessel/map'
import { corpsLost, missionOf, starsFor } from '../src/games/kessel/missions'
import { stepBot as stepKessel } from '../src/games/kessel/play'
import '../src/games/kessel'

export interface Job {
  /** Risk when absent */
  game?: string
  order: string[]
  seed: number
  turnCap: number
  /** Unregistered bots for this game only, keyed by the name used in `order`; plain data so they clone to workers. */
  policies?: Record<string, Policy>
  doctrines?: Record<string, Doctrine>
  scenario?: string
  level?: number
}

export interface Outcome {
  /** null if the game hit the turn cap */
  winner: number | null
  turns: number
  stars?: number
  aims?: number[]
  tells?: (Tells | null)[]
  lost?: number[]
}

export function playMatch(job: Job): Outcome {
  return job.game === 'kessel' ? playKessel(job) : playRisk(job)
}

function playKessel({ order, seed, turnCap, doctrines, scenario, level }: Job): Outcome {
  const rng = rngFrom(seed ^ 0x5bf03635)
  const bots = Object.fromEntries(KESSEL_BOTS.map((b) => [b.key, b]))
  const seats = order.map((key) => {
    const probe = doctrines?.[key]
    if (!probe) return bots[key]
    return { key, name: key, blurb: '', decide: (s: never, me: number, r: () => number) =>
      decideFor(probe, s, me, r) }
  })

  let s = createKessel({
    seats: order.map((bot, i) => ({ name: `P${i}`, bot })),
    seed,
    record: false,
    scenario,
    level,
  })
  const m = mapOf(s.mapId)
  const seen: Tells[][] = order.map(() => [])
  while (s.phase !== 'gameOver' && s.turn < turnCap) {
    const mover = s.current
    const phase = s.phase
    s = stepKessel(s, seats[mover] as never, () => rng.next())
    if (phase === 'orders' && s.current !== mover) {
      const t = tellsOn(m, s, mover)
      if (t) seen[mover].push(t)
    }
  }
  const mission = scenario ? missionOf(scenario) : null
  const stars = mission ? starsFor(s, mission.player, mission) : undefined
  return {
    winner: s.winner,
    turns: s.turn,
    stars,
    aims: s.peace?.aims,
    tells: seen.map(meanTells),
    lost: order.map((_, p) => corpsLost(s, p)),
  }
}

function playRisk({ order, seed, turnCap, policies }: Job): Outcome {
  const rng = rngFrom(seed ^ 0x5bf03635)
  const bots = policies
    ? { ...BOT_BY_KEY, ...Object.fromEntries(
        Object.entries(policies).map(([k, p]) => [k, makePolicyBot(k, k, '', p)]),
      ) }
    : BOT_BY_KEY
  let s = createGame({
    seats: order.map((bot, i) => ({ name: `P${i}`, bot })),
    seed,
    // Recording makes every move copy the growing move list, and nothing replays these games.
    record: false,
  })
  while (s.phase !== 'gameOver' && s.turn < turnCap) {
    const bot = bots[s.players[s.current].bot!]
    s = stepBot(s, bot, () => rng.next())
  }
  return { winner: s.winner, turns: s.turn }
}
