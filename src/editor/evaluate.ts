/**
 * Evaluate maths in the equation editor, with the Compute Engine (the maths
 * engine made for MathLive): it reads the LaTeX directly and runs in the app,
 * offline and instantly. Loaded the first time it's used.
 */

export type EvalAction = 'auto' | 'value' | 'simplify' | 'expand' | 'factor' | 'solve' | 'derivative' | 'integral'

export interface EvalResult {
  /** LaTeX of the result, to show and to add after the equation */
  latex: string
  /** Instead of adding after it: the whole equation to put in its place (d/dx, ∫) */
  replace?: string
  /** What was done, e.g. "Solved for x" */
  label: string
  /** The unknowns found in the expression (for solve / d/dx / ∫) */
  unknowns: string[]
  isEquation: boolean
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let engine: Promise<any> | null = null
function getEngine() {
  engine ??= import('@cortex-js/compute-engine').then(({ ComputeEngine }) => new ComputeEngine())
  return engine
}

/** A number as short LaTeX: up to 10 significant digits, no trailing zeros. */
function shortNumber(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? '\\infty' : n < 0 ? '-\\infty' : '\\text{undefined}'
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n)
  const s = Number(n.toPrecision(10)).toString()
  const m = s.match(/^(-?[\d.]+)e([+-]\d+)$/)
  return m ? `${m[1]}\\times 10^{${Number(m[2])}}` : s
}

export async function evaluateLatex(input: string, action: EvalAction, variable?: string): Promise<EvalResult> {
  const ce = await getEngine()
  // "2 + 3 =" (asking for the answer): evaluate the left side.
  const latex = input.trim().replace(/=\s*$/, '').trim()
  if (!latex) throw new Error('Type something to evaluate')
  const expr = ce.parse(latex)
  if (!expr.isValid) throw new Error('That isn’t a complete expression yet')
  const isEquation = expr.operator === 'Equal'
  const unknowns: string[] = [...(expr.unknowns ?? [])].filter((u: string) => !/^(Pi|ExponentialE|ImaginaryUnit)$/.test(u))
  const v = variable ?? (unknowns.includes('x') ? 'x' : unknowns[0])
  const numeric = (e: { N: () => { re?: number; im?: number; latex: string } }) => {
    const n = e.N()
    return typeof n.re === 'number' && (!n.im || Math.abs(n.im) < 1e-12) ? shortNumber(n.re) : n.latex
  }
  let act = action
  if (act === 'auto') act = isEquation && v ? 'solve' : unknowns.length ? 'simplify' : 'value'

  switch (act) {
    case 'solve': {
      if (!v) throw new Error('Nothing to solve for')
      const roots = (expr.solve(v) ?? []) as { latex: string; N: () => { re?: number; im?: number; latex: string } }[]
      if (!roots.length) return { latex: `\\text{no solution found for } ${v}`, label: `Solve for ${v}`, unknowns, isEquation }
      const shown = roots.map((r) => (/[\\{]/.test(r.latex) ? `${r.latex} \\approx ${numeric(r)}` : r.latex))
      return { latex: `\\Rightarrow ${v} = ${shown.join(` \\text{ or } ${v} = `)}`, label: `Solved for ${v}`, unknowns, isEquation }
    }
    case 'value': {
      const exact = expr.evaluate().latex as string
      const approx = numeric(expr)
      return { latex: exact === approx ? `= ${exact}` : `= ${exact} \\approx ${approx}`, label: 'Value', unknowns, isEquation }
    }
    case 'simplify':
      return { latex: `= ${expr.simplify().latex}`, label: 'Simplified', unknowns, isEquation }
    case 'expand':
      return { latex: `= ${ce.box(['Expand', expr]).evaluate().latex}`, label: 'Expanded', unknowns, isEquation }
    case 'factor':
      return { latex: `= ${ce.box(['Factor', expr]).evaluate().latex}`, label: 'Factored', unknowns, isEquation }
    case 'derivative': {
      if (!v) throw new Error('No variable to differentiate by')
      const r = ce.box(['D', expr, v]).evaluate().latex
      return { latex: `\\frac{d}{d${v}} = ${r}`, replace: `\\frac{d}{d${v}}\\left(${latex}\\right) = ${r}`, label: `Derivative (d/d${v})`, unknowns, isEquation }
    }
    case 'integral': {
      if (!v) throw new Error('No variable to integrate over')
      const r = ce.box(['Integrate', expr, v]).evaluate().latex
      return { latex: `\\int \\, d${v} = ${r} + C`, replace: `\\int \\left(${latex}\\right) d${v} = ${r} + C`, label: `Integral (d${v})`, unknowns, isEquation }
    }
  }
  throw new Error('Unknown action')
}
