/** A small QR code maker for short links: bytes, medium correction, versions
 *  1 to 6. Written out here so linking adds no package. */

// Per version: [data codewords per block, correction codewords per block, blocks]
const SIZES: [number, number, number][] = [[16, 10, 1], [28, 16, 1], [44, 26, 1], [32, 18, 2], [43, 24, 2], [27, 16, 4]]

const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x
  LOG[x] = i
  x = (x << 1) ^ (x & 128 ? 0x11d : 0)
}
const times = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0)

function correction(data: number[], count: number): number[] {
  let gen = [1]
  for (let i = 0; i < count; i++) {
    const next = new Array<number>(gen.length + 1).fill(0)
    gen.forEach((g, j) => {
      next[j] ^= g
      next[j + 1] ^= times(g, EXP[i])
    })
    gen = next
  }
  const rest = [...data, ...new Array<number>(count).fill(0)]
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i]
    if (lead) gen.forEach((g, j) => { rest[i + j] ^= times(g, lead) })
  }
  return rest.slice(data.length)
}

function codewords(bytes: Uint8Array, [perBlock, ecc, blocks]: [number, number, number]): number[] {
  const bits: number[] = []
  const push = (value: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1) }
  push(4, 4)
  push(bytes.length, 8)
  bytes.forEach((b) => push(b, 8))
  const room = perBlock * blocks
  push(0, Math.min(4, room * 8 - bits.length))
  while (bits.length % 8) bits.push(0)
  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2))
  for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad)
  const parts = Array.from({ length: blocks }, (_, i) => data.slice(i * perBlock, (i + 1) * perBlock))
  const checks = parts.map((p) => correction(p, ecc))
  const weave = (lists: number[][]) => lists[0].flatMap((_, i) => lists.map((l) => l[i]))
  return [...weave(parts), ...weave(checks)]
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

function penalty(m: boolean[][]): number {
  const n = m.length
  let score = 0
  const line = (at: (i: number) => boolean) => {
    let run = 1
    for (let i = 1; i <= n; i++) {
      if (i < n && at(i) === at(i - 1)) run++
      else {
        if (run >= 5) score += run - 2
        run = 1
      }
    }
    const text = Array.from({ length: n }, (_, i) => (at(i) ? '1' : '0')).join('')
    for (let i = 0; i + 11 <= n; i++) {
      const part = text.slice(i, i + 11)
      if (part === '10111010000' || part === '00001011101') score += 40
    }
  }
  for (let i = 0; i < n; i++) {
    line((j) => m[i][j])
    line((j) => m[j][i])
  }
  let dark = 0
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c]) dark++
      if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) score += 3
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10
}

/** The code's squares, dark ones true, without the light border around it. */
export function qrSquares(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  const version = SIZES.findIndex(([per, , blocks]) => per * blocks * 8 >= 12 + bytes.length * 8) + 1
  if (version === 0) throw new Error('too long for a code')
  const n = 17 + version * 4
  const m = Array.from({ length: n }, () => new Array<boolean>(n).fill(false))
  const fixed = Array.from({ length: n }, () => new Array<boolean>(n).fill(false))
  const set = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return
    m[r][c] = dark
    fixed[r][c] = true
  }
  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }
  for (const [r0, c0] of [[3, 3], [3, n - 4], [n - 4, 3]]) {
    for (let r = -4; r <= 4; r++) for (let c = -4; c <= 4; c++) {
      const d = Math.max(Math.abs(r), Math.abs(c))
      set(r0 + r, c0 + c, d !== 2 && d !== 4)
    }
  }
  if (version > 1) {
    const at = n - 7
    for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(at + r, at + c, Math.max(Math.abs(r), Math.abs(c)) !== 1)
  }
  const format = (mask: number) => {
    let rest = mask // medium correction is 00
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537)
    const bits = ((mask << 10) | rest) ^ 0x5412
    const bit = (i: number) => ((bits >> i) & 1) === 1
    for (let i = 0; i <= 5; i++) set(i, 8, bit(i))
    set(7, 8, bit(6))
    set(8, 8, bit(7))
    set(8, 7, bit(8))
    for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i))
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, bit(i))
    for (let i = 8; i < 15; i++) set(n - 15 + i, 8, bit(i))
    set(n - 8, 8, true)
  }
  format(0)

  const stream = codewords(bytes, SIZES[version - 1])
  let i = 0
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let v = 0; v < n; v++) {
      const r = ((right + 1) & 2) === 0 ? n - 1 - v : v
      for (const c of [right, right - 1]) {
        if (fixed[r][c]) continue
        m[r][c] = i < stream.length * 8 && ((stream[i >> 3] >> (7 - (i & 7))) & 1) === 1
        i++
      }
    }
  }
  const flip = (mask: number) => {
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!fixed[r][c] && MASKS[mask](r, c)) m[r][c] = !m[r][c]
  }
  let best = 0
  let least = Infinity
  for (let mask = 0; mask < 8; mask++) {
    flip(mask)
    format(mask)
    const score = penalty(m)
    if (score < least) { least = score; best = mask }
    flip(mask)
  }
  flip(best)
  format(best)
  return m
}
