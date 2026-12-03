export type ProvinceId = string

export type Terrain = 'plain' | 'forest' | 'hill' | 'mountain' | 'marsh' | 'urban'

export interface Province {
  id: ProvinceId
  name: string
  nation: string
  terrain: Terrain
  depot: number
  /** objective value, 0–3 */
  vp: number
  /** label anchor: pole of inaccessibility, so it stays inside concave shapes */
  cx: number
  cy: number
  d: string
}

export interface Edge {
  a: ProvinceId
  b: ProvinceId
  /** shared border length; short borders admit one attacker */
  len: number
  sea: boolean
}

export interface MapData {
  id: string
  name: string
  viewBox: string
  coast: string
  provinces: Province[]
  adjacency: Record<ProvinceId, ProvinceId[]>
  edges: Edge[]
}

export interface GameMap extends MapData {
  ids: ProvinceId[]
  province: Record<ProvinceId, Province>
  edge(a: ProvinceId, b: ProvinceId): Edge | undefined
}

const key = (a: ProvinceId, b: ProvinceId) => (a < b ? `${a}|${b}` : `${b}|${a}`)

export function loadMap(data: MapData): GameMap {
  const byKey: Record<string, Edge> = Object.fromEntries(data.edges.map((e) => [key(e.a, e.b), e]))
  return {
    ...data,
    ids: data.provinces.map((p) => p.id),
    province: Object.fromEntries(data.provinces.map((p) => [p.id, p])),
    edge: (a, b) => byKey[key(a, b)],
  }
}

const MAPS: Record<string, GameMap> = {}

export function registerMap(data: MapData): GameMap {
  const m = loadMap(data)
  MAPS[m.id] = m
  return m
}

export function mapOf(id: string): GameMap {
  const m = MAPS[id]
  if (!m) throw new Error(`unknown map: ${id}`)
  return m
}

const ENGAGEMENT_LIMIT: Record<Terrain, number> = {
  plain: 2,
  urban: 1,
  hill: 1,
  forest: 1,
  marsh: 1,
  mountain: 1,
}

export function frontage(m: GameMap, a: ProvinceId, b: ProvinceId): number {
  const e = m.edge(a, b)
  if (!e) return 0
  if (e.sea) return 1
  const limit = Math.min(ENGAGEMENT_LIMIT[m.province[a].terrain], ENGAGEMENT_LIMIT[m.province[b].terrain])
  return e.len < 18 ? 1 : limit
}

export const SUPPLY_COST: Record<Terrain, number> = {
  plain: 1,
  urban: 1,
  hill: 1,
  forest: 2,
  marsh: 2,
  mountain: 2,
}

export const TERRAIN_DEFENCE: Record<Terrain, number> = {
  plain: 1,
  urban: 1.5,
  hill: 1.25,
  forest: 1.25,
  marsh: 1.4,
  mountain: 1.6,
}

export const STACK_LIMIT: Record<Terrain, number> = {
  plain: 3,
  urban: 3,
  hill: 3,
  forest: 2,
  marsh: 2,
  mountain: 2,
}
