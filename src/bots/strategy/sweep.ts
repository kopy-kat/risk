import { ADJACENCY, TERRITORY_IDS } from '../../engine/board'
import type { TerritoryId } from '../../engine/board'
import { expectedSurvivors, winProb } from '../../engine/combat'
import type { GameState, PlayerId } from '../../engine/types'

export interface Sweep {
  from: TerritoryId
  route: TerritoryId[]
  p: number
  survivors: number
  // each tile discounted by the chance of getting that far
  score: number
}

// Smaller stacks only reach one-tile routes, which the greedy scorer already covers.
const MIN_STACK = 4

// Prices a whole route, so a worthless first tile is taken to reach the one that matters.
// `valueOf` is the caller's single-capture pricing, so the two compare directly.
export function bestSweep(
  s: GameState,
  me: PlayerId,
  depth: number,
  valueOf: (t: TerritoryId) => number,
  opts: { minStepOdds: number; lossAversion: number },
): Sweep | null {
  if (depth < 2) return null
  let best: Sweep | null = null

  const consider = (cand: Sweep) => {
    if (!best || cand.score > best.score) best = cand
  }

  for (const from of TERRITORY_IDS) {
    if (s.owner[from] !== me) continue
    const stack = s.troops[from]
    if (stack < MIN_STACK) continue

    const walk = (
      at: TerritoryId,
      armies: number,
      visited: Set<TerritoryId>,
      route: TerritoryId[],
      pSoFar: number,
      valueSoFar: number,
    ) => {
      if (route.length >= depth || armies < 2) return
      for (const next of ADJACENCY[at]) {
        if (s.owner[next] === me || visited.has(next)) continue
        const d = s.troops[next]
        const step = winProb(armies, d)
        if (step < opts.minStepOdds) continue
        // one army stays behind in the territory attacked from
        const advancing = Math.floor(expectedSurvivors(armies, d)) - 1
        if (advancing < 1) continue

        const p = pSoFar * step
        const value = valueSoFar + valueOf(next) * p
        const nextRoute = [...route, next]
        // one-tile routes are the greedy scorer's job
        if (nextRoute.length >= 2) {
          consider({
            from,
            route: nextRoute,
            p,
            survivors: advancing,
            score: value - (stack - advancing) * opts.lossAversion,
          })
        }
        visited.add(next)
        walk(next, advancing, visited, nextRoute, p, value)
        visited.delete(next)
      }
    }

    walk(from, stack, new Set([from]), [], 1, 0)
  }

  return best
}
