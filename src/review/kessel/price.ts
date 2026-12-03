// A turn is priced as a whole order set through the engine, averaged over `SAMPLES` seeds
// shared by every candidate so the comparison is paired.
import type { PlayerId } from '../../engine/types'
import { rngFrom } from '../../engine/rng'
import { attackValue, defendValue, engage } from '../../games/kessel/combat'
import { evaluate } from '../../games/kessel/evaluate'
import { applyMove } from '../../games/kessel/game'
import { DOCTRINES, decideFor } from '../../games/kessel/bot'
import { STACK_LIMIT, mapOf } from '../../games/kessel/map'
import type { GameMap, ProvinceId } from '../../games/kessel/map'
import { reachable } from '../../games/kessel/movement'
import { depthMap, retreatOptions, supplyStates } from '../../games/kessel/supply'
import type { Formation, FormationId, KesselState, Order } from '../../games/kessel/types'

export type OrderSet = Record<FormationId, Order>

// Enough that one outlying resolution can't decide a comparison; cost is linear.
export const SAMPLES = 5

// `ASSAULT_PREMIUM` (1.4) makes the cohesion bills break even near 1.18:1; this adds a
// margin for the province. Set by the rules, not by any doctrine's threshold.
export const WORTHWHILE_RATIO = 1.25

export type KesselFault =
  | 'thin-odds'
  | 'culmination'
  | 'idle-strained'
  | 'missed-pocket'
  | 'exposed'
  | 'dispersal'

export const KESSEL_FAULT_LABEL: Record<KesselFault, string> = {
  'thin-odds': 'attacking below the odds that pay',
  culmination: 'advancing past your own supply',
  'idle-strained': 'leaving formations idle out of supply',
  'missed-pocket': 'leaving the last way out open',
  exposed: 'standing where you cannot fall back',
  dispersal: 'attacking in too many places at once',
}

// Either a doctrine's whole plan or the player's orders with one thing changed.
export interface Candidate {
  key: string
  label: string
  orders: OrderSet
  /** set when the candidate is a fix for one fault */
  fault: KesselFault | null
  advice: string
  value: number
}

/** grouped and capped exactly as `resolveTurn` does */
export interface Assault {
  to: ProvinceId
  /** before the frontage cap */
  sent: Formation[]
  committed: Formation[]
  defenders: Formation[]
  ratio: number
  /** defenders with no retreat, who are destroyed rather than pushed back */
  trapped: number
}

// Derived from the turn so reviews repeat, and shared across candidates so they are paired.
export function seedsFor(base: number): number[] {
  const out: number[] = []
  for (let k = 1; k <= SAMPLES; k++) out.push(Math.imul(base + k, 2654435761) | 0)
  return out
}

// `record` off and log dropped: a hypothetical turn is never replayed, and copying the move list is costly.
export function resolveOnce(s: KesselState, orders: OrderSet, seed: number): KesselState {
  return applyMove(
    { ...s, orders, rngState: seed, record: false, moves: [], log: [] },
    { type: 'commit' },
  )
}

export function valueOf(
  s: KesselState,
  orders: OrderSet,
  me: PlayerId,
  seeds: number[],
): number {
  let sum = 0
  for (const seed of seeds) sum += evaluate(resolveOnce(s, orders, seed), me)
  return sum / seeds.length
}

// Staged one order at a time because `decideFor` reads earlier orders to mass an assault.
export function doctrineOrders(
  doctrine: (typeof DOCTRINES)[number],
  s: KesselState,
  me: PlayerId,
  rand: () => number,
): OrderSet {
  let cur: KesselState = { ...s, orders: {}, record: false, moves: [], log: [] }
  const cap = cur.formations.length + 4
  for (let i = 0; i < cap; i++) {
    let move
    try {
      move = decideFor(doctrine, cur, me, rand)
    } catch {
      break
    }
    if (move.type !== 'order' && move.type !== 'moveHq') break
    try {
      cur = applyMove(cur, move)
    } catch {
      // keep the orders given so far rather than dropping the candidate
      break
    }
  }
  return cur.orders
}

export function assaultsIn(
  m: GameMap,
  s: KesselState,
  orders: OrderSet,
  me: PlayerId,
): Assault[] {
  const byTarget = new Map<ProvinceId, Formation[]>()
  for (const f of s.formations) {
    if (f.owner !== me) continue
    const order = orders[f.id]
    if (order?.type !== 'attack') continue
    byTarget.set(order.to, [...(byTarget.get(order.to) ?? []), f])
  }

  const out: Assault[] = []
  for (const [to, sent] of byTarget) {
    const defenders = s.formations.filter((f) => f.at === to && f.owner !== me)
    if (defenders.length === 0) continue
    const committed = engage(m, sent, to)
    const ours = committed.reduce((n, f) => n + attackValue(f), 0)
    const theirs = defenders.reduce((n, f) => n + defendValue(m, f, to), 0)
    out.push({
      to,
      sent,
      committed,
      defenders,
      ratio: theirs === 0 ? Infinity : ours / theirs,
      trapped: defenders.filter((f) => retreatOptions(m, s, f).length === 0).length,
    })
  }
  return out
}

// Supply is drawn where a formation ends the turn, so culmination is measured here.
export function projectMoves(s: KesselState, orders: OrderSet): KesselState {
  const owner = { ...s.owner }
  const formations = s.formations.map((f) => {
    const order = orders[f.id]
    if (order?.type !== 'move') return f
    owner[order.to] = f.owner
    return { ...f, at: order.to }
  })
  return { ...s, owner, formations }
}

/** orders that leave a formation free to be given another */
const idle = (o: Order | undefined) => !o || o.type === 'hold' || o.type === 'refit'

const withOrder = (orders: OrderSet, id: FormationId, order: Order): OrderSet => ({
  ...orders,
  [id]: order,
})

const adjacentEnemy = (m: GameMap, s: KesselState, f: Formation): boolean =>
  (m.adjacency[f.at] ?? []).some((n) => s.formations.some((x) => x.at === n && x.owner !== f.owner))

const roomAt = (m: GameMap, s: KesselState, p: ProvinceId): number =>
  STACK_LIMIT[m.province[p].terrain] - s.formations.filter((f) => f.at === p).length

// Retreat needs friendly ground, but a move into empty enemy ground takes it.
function breakoutFor(m: GameMap, s: KesselState, f: Formation): ProvinceId | null {
  for (const n of m.adjacency[f.at] ?? []) {
    if (s.formations.some((x) => x.at === n && x.owner !== f.owner)) continue
    if (roomAt(m, s, n) <= 0) continue
    return n
  }
  return null
}

const IDLE_COHESION = 75

const DISPERSAL_TARGETS = 3

// Each differs from the played orders in exactly one respect, so the gap prices that respect.
export function perturbations(
  m: GameMap,
  s: KesselState,
  played: OrderSet,
  me: PlayerId,
): Omit<Candidate, 'value'>[] {
  const out: Omit<Candidate, 'value'>[] = []
  const name = (p: ProvinceId) => m.province[p].name
  const assaults = assaultsIn(m, s, played, me)

  // A trapped defender surrenders when beaten, so attacking it is never thin.
  const thin = assaults
    .filter((a) => a.ratio < WORTHWHILE_RATIO && a.trapped === 0)
    .sort((a, b) => a.ratio - b.ratio)
  const holdAll = (orders: OrderSet, sent: Formation[]) =>
    sent.reduce((acc, f) => withOrder(acc, f.id, { type: 'hold' }), orders)

  for (const a of thin.slice(0, 3)) {
    out.push({
      key: `drop:${a.to}`,
      label: `your orders without the attack on ${name(a.to)}`,
      orders: holdAll(played, a.sent),
      fault: 'thin-odds',
      advice: `Call off ${name(a.to)}: it went in at ${a.ratio.toFixed(2)}:1, under the ${WORTHWHILE_RATIO.toFixed(
        2,
      )}:1 an assault needs to pay for itself.`,
    })
  }
  if (thin.length > 1) {
    out.push({
      key: 'drop:all',
      label: `your orders without the ${thin.length} thin attacks`,
      orders: thin.reduce((acc, a) => holdAll(acc, a.sent), played),
      fault: 'thin-odds',
      advice: `Call off all ${thin.length} attacks under ${WORTHWHILE_RATIO.toFixed(2)}:1 and hold the line instead.`,
    })
  }

  const after = supplyStates(m, projectMoves(s, played), me)
  const culminating = s.formations.filter((f) => {
    const order = played[f.id]
    return order?.type === 'move' && f.supply >= 3 && (after[f.id] ?? 3) < 3
  })
  if (culminating.length > 0) {
    const first = culminating[0]
    const to = (played[first.id] as { to: ProvinceId }).to
    out.push({
      key: 'culminate',
      label: `your orders without the ${culminating.length > 1 ? 'advances' : 'advance'} that outrun supply`,
      orders: culminating.reduce((acc, f) => withOrder(acc, f.id, { type: 'hold' }), played),
      fault: 'culmination',
      advice:
        culminating.length > 1
          ? `${culminating.length} formations arrive short of full supply, ${name(first.at)} → ${name(
              to,
            )} among them, and cannot attack from where they land.`
          : `${name(first.at)} → ${name(to)} arrives short of full supply and cannot attack from there.`,
    })
  }

  const strained = s.formations.filter(
    (f) =>
      f.owner === me &&
      f.supply <= 2 &&
      f.cohesion < IDLE_COHESION &&
      idle(played[f.id]) &&
      !adjacentEnemy(m, s, f),
  )
  if (strained.length > 0) {
    out.push({
      key: 'refit',
      label: `your orders with ${strained.length} strained ${strained.length > 1 ? 'formations' : 'formation'} refitting`,
      orders: strained.reduce((acc, f) => withOrder(acc, f.id, { type: 'refit' }), played),
      fault: 'idle-strained',
      advice: `Refit ${name(strained[0].at)}${
        strained.length > 1 ? ` and ${strained.length - 1} more` : ''
      }: out of supply, out of contact and doing nothing this turn.`,
    })
  }

  // Anywhere reachable and nearer the railheads counts, and a move that gets no nearer
  // is as stranded as standing still.
  const depth = depthMap(m, s, me)
  const stranded = s.formations
    .map((f) => {
      if (f.owner !== me || f.supply > 1) return null
      const order = played[f.id]
      if (order?.type === 'move' && depth[order.to] < depth[f.at]) return null
      const back = Object.keys(reachable(m, s, f).cost)
        .filter((n) => s.owner[n] === me && depth[n] < depth[f.at])
        .sort((a, b) => depth[a] - depth[b])[0]
      return back ? { f, back } : null
    })
    .filter((x): x is { f: Formation; back: ProvinceId } => x !== null)
  if (stranded.length > 0) {
    const first = stranded[0]
    out.push({
      key: 'unstrand',
      label: `your orders with ${stranded.length} ${stranded.length > 1 ? 'formations' : 'formation'} pulled back into supply`,
      orders: stranded.reduce((acc, x) => withOrder(acc, x.f.id, { type: 'move', to: x.back }), played),
      fault: 'idle-strained',
      advice: `${name(first.f.at)} has outrun its supply and is not heading back to it. ${name(
        first.back,
      )} is within reach down the chain${
        stranded.length > 1 ? `, and ${stranded.length - 1} more are in the same position` : ''
      }.`,
    })
  }

  for (const e of nearlyTrapped(m, s, me).slice(0, 2)) {
    const closer = s.formations
      .filter(
        (f) =>
          f.owner === me &&
          (m.adjacency[f.at] ?? []).includes(e.escape) &&
          roomAt(m, s, e.escape) > 0 &&
          idle(played[f.id]),
      )
      .sort((a, b) => b.strength - a.strength)[0]
    if (!closer) continue
    if (Object.values(played).some((o) => o.type === 'move' && o.to === e.escape)) continue
    out.push({
      key: `pocket:${e.formation.id}`,
      label: `your orders, plus closing ${name(e.escape)}`,
      orders: withOrder(played, closer.id, { type: 'move', to: e.escape }),
      fault: 'missed-pocket',
      advice: `The corps in ${name(e.formation.at)} had one way out, ${name(
        e.escape,
      )}, and ${name(
        closer.at,
      )} could have stood in it. Beaten in a pocket, a formation surrenders instead of falling back.`,
    })
  }

  // Only formations with no retreat at all: on a dense front nearly everything has just
  // one road back, and flagging that would flag the whole line every turn.
  const escapes = s.formations
    .map((f) => {
      if (f.owner !== me || !idle(played[f.id])) return null
      if (!adjacentEnemy(m, s, f)) return null
      if (retreatOptions(m, s, f).length > 0) return null
      const to = breakoutFor(m, s, f)
      return to ? { f, to } : null
    })
    .filter((x): x is { f: Formation; to: ProvinceId } => x !== null)
  if (escapes.length > 0) {
    const first = escapes[0]
    out.push({
      key: 'withdraw',
      label: `your orders with ${escapes.length} encircled ${escapes.length > 1 ? 'formations' : 'formation'} broken out`,
      orders: escapes.reduce((acc, e) => withOrder(acc, e.f.id, { type: 'move', to: e.to }), played),
      fault: 'exposed',
      advice: `The corps in ${name(
        first.f.at,
      )} is in contact with no line of retreat, so the next assault it loses destroys it outright rather than pushing it back. ${name(
        first.to,
      )} is still open.`,
    })
  }

  if (assaults.length >= DISPERSAL_TARGETS) {
    const best = [...assaults].sort((a, b) => b.ratio - a.ratio)[0]
    let orders = played
    let redirected = 0
    for (const a of assaults) {
      if (a.to === best.to) continue
      for (const f of a.sent) {
        const canJoin =
          f.supply >= 3 &&
          (m.adjacency[f.at] ?? []).includes(best.to) &&
          f.at !== best.to
        orders = withOrder(orders, f.id, canJoin ? { type: 'attack', to: best.to } : { type: 'hold' })
        if (canJoin) redirected++
      }
    }
    out.push({
      key: 'concentrate',
      label: `everything you sent, aimed at ${name(best.to)}`,
      orders,
      fault: 'dispersal',
      advice: `You attacked ${assaults.length} provinces at once. ${
        redirected > 0
          ? `${redirected} of those formations could have gone in at ${name(best.to)} instead`
          : `Only ${name(best.to)} was worth forcing`
      }.`,
    })
  }

  return out
}

export interface NearPocket {
  formation: Formation
  escape: ProvinceId
}

export function nearlyTrapped(m: GameMap, s: KesselState, me: PlayerId): NearPocket[] {
  const out: NearPocket[] = []
  for (const f of s.formations) {
    if (f.owner === me) continue
    const ways = retreatOptions(m, s, f)
    if (ways.length === 1) out.push({ formation: f, escape: ways[0] })
  }
  return out.sort((a, b) => b.formation.strength - a.formation.strength)
}

// The played set is priced on the same seeds as the rest, not by what actually happened.
export function priceTurn(
  s: KesselState,
  played: OrderSet,
  me: PlayerId,
  base: number,
): { played: Candidate; candidates: Candidate[] } {
  const m = mapOf(s.mapId)
  const seeds = seedsFor(base)
  const rng = rngFrom((base ^ 0x5eed) | 0)
  const rand = () => rng.next()

  const yours: Candidate = {
    key: 'played',
    label: 'your orders',
    orders: played,
    fault: null,
    advice: '',
    value: valueOf(s, played, me, seeds),
  }

  const rest: Omit<Candidate, 'value'>[] = [
    ...DOCTRINES.map((d) => ({
      key: `doctrine:${d.key}`,
      label: `${d.name}'s orders`,
      orders: doctrineOrders(d, s, me, rand),
      fault: null,
      advice: '',
    })),
    ...perturbations(m, s, played, me),
  ]

  const candidates = rest.map((c) => ({ ...c, value: valueOf(s, c.orders, me, seeds) }))
  return { played: yours, candidates }
}
