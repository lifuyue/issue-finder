import { expect, test } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { activity, nearest, passedTests, project, resultOf } from '../src/activity'
import { parsePatch } from '../src/diff'
import type { Step, View } from '../src/protocol'

function step(id: string, kind: string, extra: Partial<Step> = {}): Step {
  return { id, kind, at: 0, label: id, status: 'completed', data: {}, ...extra }
}
const meta: View['meta'] = {
  id: 'task',
  title: 'test',
  issue: 'owner/argparse#1',
  mode: 'dispatch',
  phase: 'running',
  created: 0,
  updated: 100,
  busy: false,
  version: 1,
  workspace: '',
  runId: 'run',
  threadId: 'thread',
  turnId: 'turn',
  attempt: 1,
  tokens: null,
  pending: [],
  feedback: {},
  github: null,
  outcome: null,
}

test('the result is bound to its exact candidate, regardless of late events, with no invented stages', () => {
  const outcome = { status: 'succeeded', resultId: 'r2', evaluationId: 'e2' }
  const view = {
    meta: { ...meta, phase: 'succeeded', outcome },
    nodes: [
      step('i', 'import'),
      step('t', 'turn'),
      step('r2', 'verify'),
      step('e2', 'evaluate'),
      step('done', 'outcome', { data: outcome }),
      step('decision', 'github', { data: { status: 'no_comment' } }),
      step('r1', 'verify'),
      step('e1', 'evaluate'),
      step('late', 'message'),
    ],
  }
  const projected = project(view)
  expect(projected.stages).toEqual(['preparation', 'execution', 'acceptance'])
  expect(projected.current).toBe('acceptance')
  expect(resultOf(view).result?.id).toBe('r2')
  expect(resultOf(view).evaluation?.id).toBe('e2')
  view.nodes = view.nodes.filter((s) => s.id !== 'r2')
  expect(resultOf(view).result).toBeUndefined()
  view.nodes.push(step('draft', 'github', { data: { status: 'draft' }, status: 'needs_input' }))
  expect(project(view).current).toBe('publication')
})

test('worker completion does not award success and pending actions take priority over older attempts', () => {
  const nodes = [
    step('t', 'turn'),
    step('e1', 'evaluate', { data: { disposition: 'needs_user' } }),
    step('t2', 'turn'),
  ]
  expect(project({ nodes, meta }).status('acceptance')).toBe('pending')
  nodes.push(step('challenge', 'request', { status: 'needs_input' }), step('late', 'verify'))
  const view = project({ nodes, meta: { ...meta, phase: 'needs_user' } })
  expect(view.current).toBe('execution')
  expect(view.pending.map((s) => s.id)).toEqual(['challenge'])
})

test('overlapping commands have separate lanes, keyboard order and truthful point events', () => {
  const nodes = [
    step('b', 'command', { at: 2, end: 5 }),
    step('a', 'command', { at: 1, end: 7 }),
    step('c', 'command', { at: 6, status: 'running' }),
    step('d', 'command', { at: 7 }),
  ]
  const { lanes, percent } = activity(nodes, 11)
  expect(lanes[0].depth).toBe(2)
  expect(lanes[0].spans.map((s) => [s.step.id, s.lane, s.end])).toEqual([
    ['a', 0, 7],
    ['b', 1, 5],
    ['c', 1, 11],
    ['d', 0, 7],
  ])
  expect(nearest(lanes[0].spans, 3, 1).step.id).toBe('b')
  expect(nearest(lanes[0].spans, 3, 0).step.id).toBe('a')
  expect([percent(1), percent(6), percent(11)]).toEqual([0, 50, 100])
  expect(activity([step('point', 'tool')], 5).percent(0)).toBe(0)
})

test('diff display keeps original hunk content, counts lines per file and respects redaction', () => {
  const s = [
    'diff --git a/x b/x',
    'index aa..bb 100644',
    '--- a/x',
    '+++ b/x',
    '@@ -9,2 +9,2 @@ fn',
    ' same',
    '-old',
    '+new',
    'diff --git a/y b/y',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/y',
    '@@ -0,0 +1 @@',
    '+++value',
  ].join('\n')
  const parsed = parsePatch(s)
  expect(parsed.counts).toEqual({ added: 2, removed: 1 })
  expect(parsed.lines.at(-1)).toEqual({ kind: 'add', next: 1, text: '+++value' })
  expect(parsed.lines.find((l) => l.text === '-old')?.old).toBe(10)
  expect(parsed.lines.find((l) => l.text === '+new')?.next).toBe(10)
  expect(parsePatch(s + '\n[truncated]').counts).toBeNull()
  expect(parsePatch(s + '\n[redacted]').counts).toBeNull()
})

test('test counts require explicit evidence from one successful runner', () => {
  const report = { passed: true, exitCode: 0, evidence: ['2 passed'] }
  expect(passedTests(report)).toBe(2)
  expect(
    passedTests({
      ...report,
      evidence: ['running 4 tests\ntest result: ok. 3 passed; 0 failed; 1 ignored;'],
    }),
  ).toBe(3)
  expect(passedTests({ ...report, exitCode: 1 })).toBeUndefined()
  for (const evidence of [
    ['exit 0'],
    ['2 passed', '2 passed'],
    ['2 passed', '1 failed'],
    ['[truncated]', '2 passed'],
  ]) {
    expect(passedTests({ ...report, evidence })).toBeUndefined()
  }
})

test('the shipping resource is self-contained and excludes the lab', () => {
  const html = readFileSync('dist/index.html', 'utf8')
  expect(readdirSync('dist')).toEqual(['index.html'])
  expect(html).toContain('Copyright 2025 OpenAI')
  expect(html).toContain('Tailwind Labs')
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('')
  expect(styles.length).toBeGreaterThan(0)
  expect(styles.match(/url\(["']?(?:https?:|\/\/)/gi)).toBeNull()
  expect(
    html.match(
      /<(?:link|script)\b[^>]+(?:src|href)\s*=|\.panel-lab|widget\.example\.invalid|PANEL_LAB_RUSTC/i,
    ),
  ).toBeNull()
})
