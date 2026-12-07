/**
 * Note templates (Sidebar → New note ▾). Each is the starting content of a
 * new note, made of the app's own blocks (headings, step-by-step maths,
 * canvases, tables, code), so everything in it can be edited as usual.
 * Maths blocks start with placeholder lines (empty ones would open their
 * editors straight away).
 */

const steps = (rows: { rel?: string; eq: string; note?: string }[]) =>
  `<div data-type="math-steps" data-rows="${JSON.stringify(rows.map((r) => ({ kind: 'step', rel: r.rel ?? '', eq: r.eq, note: r.note ?? '' }))).replace(/"/g, '&quot;')}" data-brackets="paren"></div>`

const today = () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })

export interface Template {
  id: string
  name: string
  description: string
  title: string
  html: () => string
}

export const TEMPLATES: Template[] = [
  {
    id: 'lecture',
    name: 'Lecture notes',
    description: 'Key ideas, definitions, a worked example, a diagram, questions',
    title: 'Lecture notes',
    html: () => `
<h1>Lecture: </h1>
<p><em>Course · ${today()}</em></p>
<h2>Key ideas</h2>
<ul><li><p></p></li></ul>
<h2>Definitions</h2>
<p><strong>Term:</strong> </p>
<h2>Worked example</h2>
${steps([{ eq: '\\text{first line}' }, { rel: '=', eq: '\\text{next step}', note: 'why' }])}
<h2>Diagram</h2>
<div data-type="canvas" data-background="grid" data-height="280"></div>
<h2>Questions to follow up</h2>
<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p></p></li></ul>
<h2>Summary</h2>
<p></p>`,
  },
  {
    id: 'problems',
    name: 'Problem set',
    description: 'Problems with statements and step-by-step solutions',
    title: 'Problem set',
    html: () => `
<h1>Problem set </h1>
<p><em>Name · Due ${today()}</em></p>
${[1, 2, 3]
  .map(
    (n) => `<h2>Problem ${n}</h2>
<p><strong>Problem.</strong> </p>
<p><strong>Solution.</strong></p>
${steps([{ eq: '\\text{first line}' }, { rel: '\\Rightarrow', eq: '\\text{next step}', note: 'why' }])}
<p><strong>Answer:</strong> </p>`,
  )
  .join('\n')}`,
  },
  {
    id: 'lab',
    name: 'Lab report',
    description: 'Aim, method, data table, analysis code, results, discussion',
    title: 'Lab report',
    html: () => `
<h1>Lab report: </h1>
<p><em>${today()}</em></p>
<h2>Aim</h2>
<p></p>
<h2>Theory</h2>
<div data-type="block-math" data-latex="y = m x + c"></div>
<h2>Method</h2>
<ol><li><p></p></li></ol>
<h2>Data</h2>
<table><tbody><tr><th><p>Trial</p></th><th><p>x</p></th><th><p>y</p></th></tr><tr><td><p>1</p></td><td><p></p></td><td><p></p></td></tr><tr><td><p>2</p></td><td><p></p></td><td><p></p></td></tr><tr><td><p>3</p></td><td><p></p></td><td><p></p></td></tr></tbody></table>
<h2>Analysis</h2>
<pre><code class="language-python">import numpy as np
x = np.array([1, 2, 3])
y = np.array([2.1, 3.9, 6.2])
slope, intercept = np.polyfit(x, y, 1)
print(f"y = {slope:.3f} x + {intercept:.3f}")</code></pre>
<h2>Results</h2>
<p></p>
<h2>Discussion</h2>
<p><strong>Sources of error:</strong> </p>
<h2>Conclusion</h2>
<p></p>`,
  },
  {
    id: 'cornell',
    name: 'Cornell notes',
    description: 'Cues and questions beside the notes, a summary at the end',
    title: 'Cornell notes',
    html: () => `
<h1>Topic: </h1>
<p><em>${today()}</em></p>
<table><tbody><tr><th><p>Cues / questions</p></th><th><p>Notes</p></th></tr><tr><td><p></p></td><td><p></p></td></tr><tr><td><p></p></td><td><p></p></td></tr><tr><td><p></p></td><td><p></p></td></tr></tbody></table>
<h2>Summary</h2>
<p></p>`,
  },
  {
    id: 'proof',
    name: 'Theorem and proof',
    description: 'Statement, proof steps, a diagram',
    title: 'Theorem',
    html: () => `
<h1>Theorem: </h1>
<p><strong>Statement.</strong> </p>
<h2>Proof</h2>
${steps([{ eq: '\\text{assume}' }, { rel: '\\Rightarrow', eq: '\\text{next step}', note: 'why' }])}
<p>∎</p>
<h2>Diagram</h2>
<div data-type="canvas" data-background="grid" data-height="240"></div>`,
  },
]

export const templateHtml = (id: string) => TEMPLATES.find((t) => t.id === id)?.html() ?? ''
