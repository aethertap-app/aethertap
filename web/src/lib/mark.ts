/** The mark's geometry (brand kit): its centre, its scale inside the 256 box, and its star. */
export const C = 128
export const S = 124 / 137
export const at = (r: number, deg: number, cx = C, cy = C): [number, number] => [
  cx + r * Math.cos((deg * Math.PI) / 180),
  cy + r * Math.sin((deg * Math.PI) / 180),
]
export const f = (n: number) => +n.toFixed(2)
/** The kit's concave four point star: arcs between its four points. */
export function starPath(cx: number, cy: number, r: number, turn = 0) {
  const p = [0, 90, 180, 270].map((a) => at(r, a + turn, cx, cy))
  const arcs = p.map((a, i) => {
    const b = p[(i + 1) % 4] ?? a
    const k = f(Math.hypot(a[0] - b[0], a[1] - b[1]) * 0.85)
    return `A${k} ${k} 0 0 0 ${f(b[0])} ${f(b[1])}`
  })
  const [x, y] = at(r, turn, cx, cy)
  return `M${f(x)} ${f(y)}${arcs.join('')}Z`
}
