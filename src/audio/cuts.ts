/**
 * Cuts in a recording: stretches left out (a tangent, a break). Times are ms
 * in the recording as it was made (the "original" timeline), which is also
 * what ink and text remember, so cutting never changes those links.
 *
 * The "kept" timeline is the recording with the cuts taken out: what you hear,
 * and the time inside a trimmed audio file.
 */

export type Cut = [number, number]

/** Sorted, clamped, overlapping cuts merged, tiny ones dropped. */
export function normalizeCuts(cuts: readonly Cut[], duration = Infinity): Cut[] {
  const sorted = cuts
    .map(([a, b]): Cut => [Math.max(0, Math.min(a, b)), Math.min(duration, Math.max(a, b))])
    .filter(([a, b]) => b - a >= 50)
    .sort((x, y) => x[0] - y[0])
  const out: Cut[] = []
  for (const c of sorted) {
    const last = out.at(-1)
    if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1])
    else out.push([c[0], c[1]])
  }
  return out
}

/** Original time → kept time (a moment inside a cut maps to where the cut was). */
export function keptTime(cuts: readonly Cut[], t: number): number {
  let removed = 0
  for (const [a, b] of cuts) {
    if (t >= b) removed += b - a
    else if (t > a) removed += t - a
    else break
  }
  return t - removed
}

/** Kept time → original time (the moment just after a cut, at a cut's edge). */
export function originalTime(cuts: readonly Cut[], k: number): number {
  let t = k
  for (const [a, b] of cuts) {
    if (t >= a) t += b - a
    else break
  }
  return t
}

export const cutAt = (cuts: readonly Cut[], t: number): Cut | undefined => cuts.find(([a, b]) => t >= a && t < b)

export const keptDuration = (duration: number, cuts: readonly Cut[]) => duration - cuts.reduce((s, [a, b]) => s + (Math.min(b, duration) - Math.min(a, duration)), 0)

/** The parts of `cuts` not already covered by `done` (both normalised). */
export function remainingCuts(cuts: readonly Cut[], done: readonly Cut[]): Cut[] {
  const out: Cut[] = []
  for (const [a, b] of cuts) {
    let from = a
    for (const [x, y] of done) {
      if (y <= from || x >= b) continue
      if (x > from) out.push([from, x])
      from = Math.max(from, y)
    }
    if (from < b) out.push([from, b])
  }
  return normalizeCuts(out)
}
