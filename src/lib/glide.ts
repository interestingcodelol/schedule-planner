/** Where the dot on the hours chart is, for a finger at `x`. It goes where the
 *  finger goes, and softly settles on the end of a trip when it comes close:
 *  no step on the way in or out, and it never turns back. */
export function settle(x: number, stops: readonly number[], reach = 16): number {
  let near = -1
  for (let i = 0; i < stops.length; i++) if (near < 0 || Math.abs(stops[i] - x) < Math.abs(stops[near] - x)) near = i
  if (near < 0) return x
  const s = stops[near], d = x - s
  // Two trips close together share the room between them.
  const gap = Math.min(...stops.map((o) => (o === s ? Infinity : Math.abs(o - s))))
  const r = Math.min(reach, gap / 2), still = r / 4
  if (r < 2 || Math.abs(d) >= r) return x
  const u = Math.max(0, Math.abs(d) - still) / (r - still)
  return s + Math.sign(d) * r * (2.25 * u * u - 1.25 * u * u * u)
}

/** The nearest stop a tap can have meant, or the tap itself. */
export function tapped(x: number, stops: readonly number[], reach = 18): number {
  const near = stops.reduce<number | null>((a, s) => (a === null || Math.abs(s - x) < Math.abs(a - x) ? s : a), null)
  return near !== null && Math.abs(near - x) <= reach ? near : x
}

/** The value between two days, so the dot stays on the drawn line. */
export function between(days: readonly number[], at: number): number {
  const i = Math.min(days.length - 1, Math.max(0, Math.floor(at)))
  const a = days[i], b = days[Math.min(days.length - 1, i + 1)]
  return a + (b - a) * Math.min(1, Math.max(0, at - i))
}

type Point = readonly [number, number]
/** The line in two sets of runs: at or above a level, and under it. */
export function pieces(line: readonly Point[], level: number): [Point[][], Point[][]] {
  const out: [Point[][], Point[][]] = [[], []]
  const side = (v: number) => (Math.round(v * 100) / 100 < level ? 1 : 0)
  line.forEach((p, i) => {
    const s = side(p[1])
    if (!i) return void out[s].push([p])
    const was = side(line[i - 1][1])
    if (s === was) return void out[s][out[s].length - 1].push(p)
    const q = line[i - 1], t = (level - q[1]) / (p[1] - q[1])
    const cut: Point = [q[0] + t * (p[0] - q[0]), level]
    out[was][out[was].length - 1].push(cut)
    out[s].push([cut, p])
  })
  return out
}
