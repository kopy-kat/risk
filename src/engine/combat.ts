export interface Exchange {
  attackerLoss: number
  defenderLoss: number
  p: number
}

function allRolls(n: number): number[][] {
  if (n === 0) return [[]]
  return allRolls(n - 1).flatMap((r) => [1, 2, 3, 4, 5, 6].map((v) => [...r, v]))
}

function exchangeTable(attackerDice: number, defenderDice: number): Exchange[] {
  const A = allRolls(attackerDice)
  const D = allRolls(defenderDice)
  const acc = new Map<string, number>()
  const total = A.length * D.length
  for (const ar of A) {
    const as = [...ar].sort((x, y) => y - x)
    for (const dr of D) {
      const ds = [...dr].sort((x, y) => y - x)
      let al = 0
      let dl = 0
      for (let i = 0; i < Math.min(as.length, ds.length); i++) {
        // ties go to the defender
        if (as[i] > ds[i]) dl++
        else al++
      }
      const k = `${al}:${dl}`
      acc.set(k, (acc.get(k) ?? 0) + 1 / total)
    }
  }
  return [...acc].map(([k, p]) => {
    const [attackerLoss, defenderLoss] = k.split(':').map(Number)
    return { attackerLoss, defenderLoss, p }
  })
}

const EXCHANGE: Exchange[][][] = [[], [], [], []]
for (let a = 1; a <= 3; a++) {
  EXCHANGE[a] = [[], [], []]
  for (let d = 1; d <= 2; d++) EXCHANGE[a][d] = exchangeTable(a, d)
}

export const exchangeOdds = (attackerDice: number, defenderDice: number): Exchange[] =>
  EXCHANGE[attackerDice][defenderDice]

export const attackerDice = (armies: number) => Math.min(3, Math.max(0, armies - 1))
export const defenderDice = (armies: number) => Math.min(2, armies)

const winMemo = new Map<number, number>()
const survMemo = new Map<number, number>()
const leftMemo = new Map<number, number>()
const key = (a: number, d: number) => a * 4096 + d

// Above this, both sides are scaled into range: the exact recursion outgrows V8's Map
// limit. Scaling adds variance, so lopsided odds read slightly less certain.
const EXACT_CAP = 220

function inRange(a: number, d: number): { a: number; d: number; k: number } {
  if (a <= EXACT_CAP && d <= EXACT_CAP) return { a, d, k: 1 }
  const k = Math.max(a, d) / EXACT_CAP
  return { a: Math.max(2, Math.round(a / k)), d: Math.max(1, Math.round(d / k)), k }
}

// Fights until the defender is wiped out or the attacker is down to its last army.
export function winProb(a: number, d: number): number {
  if (d <= 0) return 1
  if (a <= 1) return 0
  if (a > EXACT_CAP || d > EXACT_CAP) {
    const s = inRange(a, d)
    return winProb(s.a, s.d) // probability is scale-free
  }
  const k = key(a, d)
  const hit = winMemo.get(k)
  if (hit !== undefined) return hit
  let p = 0
  for (const e of exchangeOdds(attackerDice(a), defenderDice(d)))
    p += e.p * winProb(a - e.attackerLoss, d - e.defenderLoss)
  winMemo.set(k, p)
  return p
}

// Given the attack succeeds. Always at least 1, since that army cannot advance.
export function expectedSurvivors(a: number, d: number): number {
  if (d <= 0) return a
  if (a <= 1) return 0
  if (a > EXACT_CAP || d > EXACT_CAP) {
    const s = inRange(a, d)
    return expectedSurvivors(s.a, s.d) * s.k // a count, so scale back up
  }
  const k = key(a, d)
  const hit = survMemo.get(k)
  if (hit !== undefined) return hit
  const pWin = winProb(a, d)
  if (pWin === 0) {
    survMemo.set(k, 0)
    return 0
  }
  // E[survivors · 1{win}] accumulated, then divided by P(win)
  let acc = 0
  for (const e of exchangeOdds(attackerDice(a), defenderDice(d))) {
    const a2 = a - e.attackerLoss
    const d2 = d - e.defenderLoss
    if (d2 <= 0) acc += e.p * a2
    else if (a2 > 1) acc += e.p * winProb(a2, d2) * expectedSurvivors(a2, d2)
  }
  const out = acc / pWin
  survMemo.set(k, out)
  return out
}

// Given the attack fails.
export function expectedDefendersLeft(a: number, d: number): number {
  if (d <= 0) return 0
  if (a <= 1) return d
  if (a > EXACT_CAP || d > EXACT_CAP) {
    const s = inRange(a, d)
    return expectedDefendersLeft(s.a, s.d) * s.k // a count, so scale back up
  }
  const k = key(a, d)
  const hit = leftMemo.get(k)
  if (hit !== undefined) return hit
  const pLose = 1 - winProb(a, d)
  if (pLose <= 0) {
    leftMemo.set(k, 0)
    return 0
  }
  // E[defenders · 1{lose}] accumulated, then divided by P(lose)
  let acc = 0
  for (const e of exchangeOdds(attackerDice(a), defenderDice(d))) {
    const a2 = a - e.attackerLoss
    const d2 = d - e.defenderLoss
    if (d2 <= 0) continue
    if (a2 <= 1) acc += e.p * d2
    else acc += e.p * (1 - winProb(a2, d2)) * expectedDefendersLeft(a2, d2)
  }
  const out = acc / pLose
  leftMemo.set(k, out)
  return out
}

export function expectedLoss(a: number, d: number): number {
  if (d <= 0 || a <= 1) return 0
  const p = winProb(a, d)
  // on a loss the attacker is always ground down to exactly 1
  return p * (a - expectedSurvivors(a, d)) + (1 - p) * (a - 1)
}

export function armiesNeededFor(d: number, confidence = 0.7, cap = 200): number {
  for (let a = 2; a <= cap; a++) if (winProb(a, d) >= confidence) return a
  return Infinity
}

// Follows the expected case rather than the full distribution; good enough to compare routes.
export function chainOdds(a: number, defenders: number[]): { p: number; survivors: number } {
  let p = 1
  let armies = a
  for (const d of defenders) {
    const step = winProb(armies, d)
    if (step === 0) return { p: 0, survivors: 0 }
    p *= step
    armies = Math.max(1, Math.round(expectedSurvivors(armies, d)))
  }
  return { p, survivors: armies }
}
