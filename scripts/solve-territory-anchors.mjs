/**
 * Moves each territory's troop-count anchor (cx, cy) to the point of its largest
 * landmass farthest from any edge, and rewrites data/territories.json.
 *
 *   node scripts/solve-territory-anchors.mjs
 */
import { readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const file = join(root, 'data/territories.json')
const geo = JSON.parse(readFileSync(file, 'utf8'))

// Control points are kept as vertices: the curves are short, so the outline stays close.
const rings = (d) =>
  d.split(/(?=M)/).map((sub) => [...sub.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]))

const area = (ring) => Math.abs(ring.reduce((a, [x, y], i) => {
  const [nx, ny] = ring[(i + 1) % ring.length]
  return a + x * ny - nx * y
}, 0)) / 2

const inside = (ring, x, y) => {
  let hit = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

const edgeDistance = (ring, x, y) => {
  let best = Infinity
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j]
    const [bx, by] = ring[i]
    const dx = bx - ax
    const dy = by - ay
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy))
  }
  return best
}

for (const t of geo.territories) {
  const ring = rings(t.d).sort((a, b) => area(b) - area(a))[0]
  const xs = ring.map((p) => p[0])
  const ys = ring.map((p) => p[1])
  let best = { d: -1, x: t.cx, y: t.cy }
  const step = 0.5
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += step) {
    for (let y = Math.min(...ys); y <= Math.max(...ys); y += step) {
      if (!inside(ring, x, y)) continue
      const d = edgeDistance(ring, x, y)
      if (d > best.d) best = { d, x, y }
    }
  }
  t.cx = Math.round(best.x * 10) / 10
  t.cy = Math.round(best.y * 10) / 10
}

writeFileSync(file, JSON.stringify(geo, null, 1) + '\n')
console.log(`${geo.territories.length} anchors written`)
