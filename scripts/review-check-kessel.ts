// The stronger doctrine in the headline pair must give up significantly less per turn.
//   npm run review-check:kessel [games per pair, default 16]
import { MISSIONS } from '../src/games/kessel/missions'
import { KESSEL_GRADE_CUTS } from '../src/review/kessel/review'
import type { Grade } from '../src/review/review'
import { RECKLESS, runAll } from './kessel-review-job'
import type { ReviewJob, ReviewResult } from './kessel-review-job'

const GAMES = Number(process.argv[2] ?? 16)
const TURN_CAP = 100

// Only the headline is asserted. Loss measures use of the options available, so a
// passive doctrine like Elastic gives up little per turn whatever the result.
const PAIRS: [string, string][] = [
  ['maneuver', 'reckless'],
  ['maneuver', 'elastic'],
  ['attrition', 'elastic'],
  ['maneuver', 'attrition'],
]
const HEADLINE = 0
const DOCTRINES = { reckless: RECKLESS }

const GRADES: Grade[] = KESSEL_GRADE_CUTS.map((g) => g.grade)

const jobs: ReviewJob[] = []
for (const [a, b] of PAIRS) {
  for (let g = 0; g < GAMES; g++) {
    // Odd seeds swap the seats, so the same board is fought from both sides.
    const order = g % 2 === 1 ? [b, a] : [a, b]
    const scenario = MISSIONS[Math.floor(g / 2) % MISSIONS.length].id
    jobs.push({ order, seed: Math.floor(g / 2) * 104729 + 7, turnCap: TURN_CAP, scenario, doctrines: DOCTRINES })
  }
}

const started = Date.now()
let ticked = 0
const results: ReviewResult[] = await runAll(jobs, (done, total) => {
  const pct = Math.floor((done / total) * 20)
  if (pct === ticked) return
  ticked = pct
  process.stderr.write(`\r  judging ${done}/${total} battles…   `)
})
process.stderr.write('\r'.padEnd(40) + '\r')

interface Side {
  key: string
  /** mean loss per turn, by game */
  perGame: number[]
  losses: number[]
  grades: Record<Grade, number>
  faults: Record<string, { count: number; cost: number }>
  turnsJudged: number
}

const blank = (key: string): Side => ({
  key,
  perGame: [],
  losses: [],
  grades: Object.fromEntries(GRADES.map((g) => [g, 0])) as Record<Grade, number>,
  faults: {},
  turnsJudged: 0,
})

const mean = (xs: number[]) => xs.reduce((n, x) => n + x, 0) / Math.max(1, xs.length)
const quantile = (sorted: number[], q: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0

/** Over each seat-swapped pair of games. Negative means the stronger side lost less. */
function pairedDiff(strong: number[], weak: number[]) {
  const diffs: number[] = []
  for (let i = 0; i + 1 < strong.length; i += 2) {
    diffs.push((strong[i] + strong[i + 1]) / 2 - (weak[i] + weak[i + 1]) / 2)
  }
  const m = mean(diffs)
  const variance =
    diffs.length > 1 ? diffs.reduce((n, x) => n + (x - m) ** 2, 0) / (diffs.length - 1) : 0
  return { n: diffs.length, mean: m, se: diffs.length ? Math.sqrt(variance / diffs.length) : 0 }
}

const allLosses: number[] = []
const allLucks: number[] = []
let ok = true
let at = 0

for (const [pair, [a, b]] of PAIRS.entries()) {
  const A = blank(a)
  const B = blank(b)
  const turns: number[] = []
  let winsA = 0
  let decided = 0

  for (let g = 0; g < GAMES; g++, at++) {
    const r = results[at]
    const swapped = g % 2 === 1
    turns.push(r.turns)
    if (r.winner !== null) {
      decided++
      if (r.winner === (swapped ? 1 : 0)) winsA++
    }
    for (const side of [A, B]) {
      const seat = side === A ? (swapped ? 1 : 0) : swapped ? 0 : 1
      const seen = r.seats[seat]
      side.losses.push(...seen.losses)
      side.turnsJudged += seen.losses.length
      side.perGame.push(mean(seen.losses))
      for (const g2 of GRADES) side.grades[g2] += seen.grades[g2]
      for (const [f, v] of Object.entries(seen.faults)) {
        const acc = (side.faults[f] ??= { count: 0, cost: 0 })
        acc.count += v.count
        acc.cost += v.cost
      }
      allLosses.push(...seen.losses)
      allLucks.push(...seen.lucks)
    }
  }

  turns.sort((x, y) => x - y)
  console.log(
    `\n${a} vs ${b}: ${GAMES} games, median ${turns[Math.floor(turns.length / 2)]} turns, ` +
      `${a} won ${winsA}/${decided}`,
  )
  for (const side of [A, B]) {
    const sorted = [...side.losses].sort((x, y) => x - y)
    console.log(
      `  ${side.key.padEnd(10)} ${String(side.turnsJudged).padStart(5)} turns   ` +
        `mean ${mean(side.losses).toFixed(2)}   p50 ${quantile(sorted, 0.5).toFixed(2)}   ` +
        `p90 ${quantile(sorted, 0.9).toFixed(2)}   p99 ${quantile(sorted, 0.99).toFixed(2)}`,
    )
  }

  const verdict = (d: { mean: number; se: number }, headline: boolean) => {
    const resolved = d.mean < -2 * d.se
    const inverted = d.mean > 2 * d.se
    return {
      resolved,
      inverted,
      text:
        `${d.mean >= 0 ? '+' : ''}${d.mean.toFixed(2)} ± ${(2 * d.se).toFixed(2)} steps/turn` +
        (resolved
          ? '   ✓ the stronger doctrine gives up less'
          : inverted
            ? '   ✗ the WEAKER doctrine gives up less'
            : headline
              ? '   ✗ nothing resolved'
              : '   ~ tied within the error bar (not asserted)'),
    }
  }

  const all = verdict(pairedDiff(A.perGame, B.perGame), pair === HEADLINE)
  if (pair === HEADLINE && !all.resolved) ok = false
  console.log(`  ${a} − ${b}   ${all.text}`)

  for (const side of [A, B]) {
    const named = Object.entries(side.faults)
      .sort((x, y) => y[1].cost - x[1].cost)
      .slice(0, 4)
      .map(([f, v]) => `${f} ${v.count}× −${v.cost.toFixed(0)}`)
    console.log(`  ${side.key.padEnd(10)} named faults: ${named.join(', ') || 'none'}`)
  }
  console.log(`  grades ${GRADES.map((g) => g.padStart(10)).join('')}`)
  for (const side of [A, B]) {
    console.log(
      `  ${side.key.padEnd(10)}` +
        GRADES.map((g) =>
          `${((side.grades[g] / Math.max(1, side.turnsJudged)) * 100).toFixed(1)}%`.padStart(10),
        ).join(''),
    )
  }
}

const sorted = [...allLosses].sort((x, y) => x - y)
console.log(
  `\nloss distribution over ${sorted.length} turns (steps):\n  ` +
    [0.5, 0.7, 0.8, 0.9, 0.95, 0.99]
      .map((q) => `p${q * 100} ${quantile(sorted, q).toFixed(2)}`)
      .join('   '),
)
console.log(`  bands at ${KESSEL_GRADE_CUTS.map((g) => g.upTo).slice(0, -1).join(' / ')}`)

// Luck is the outcome minus the expectation, so a bias means the two disagree. Loss is a
// maximum over alternatives, so it has no reason to average to zero.
const meanLuck = mean(allLucks)
const varLuck = allLucks.reduce((n, x) => n + (x - meanLuck) ** 2, 0) / Math.max(1, allLucks.length - 1)
const seLuck = Math.sqrt(varLuck / Math.max(1, allLucks.length))
console.log(
  `\nmean luck per turn: ${meanLuck.toFixed(3)} ± ${(2 * seLuck).toFixed(3)} steps (want ≈ 0)` +
    `\nmean loss per turn: ${mean(allLosses).toFixed(3)} steps (want ≫ 0)`,
)
if (Math.abs(meanLuck) > Math.max(0.25, 2 * seLuck)) {
  console.log('✗ expectation and outcome disagree: the luck split is biased')
  ok = false
}

console.log(`\n${GAMES} games per pair, ${jobs.length} battles in ${((Date.now() - started) / 1000).toFixed(1)}s`)
console.log(
  ok
    ? `\n✓ ${PAIRS[HEADLINE][0]} gives up significantly less per turn than ${PAIRS[HEADLINE][1]}, ` +
      'over both sides of every mission, and luck averages to nothing'
    : '\n✗ see above: the reviewer is not separating the sides',
)
if (!ok) process.exitCode = 1
