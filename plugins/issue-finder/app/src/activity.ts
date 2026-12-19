import { label, lines, obj, type Data, type Step, type View } from './protocol'

// Stage navigation is a lens over the current AG-UI projection. The event
// ledger stays lossless and authoritative, including intermediate attempts.
export const stageNames = {
  discovery: '候选',
  assessment: '评估',
  preparation: '准备',
  execution: '执行',
  acceptance: '验收',
  publication: '发布',
}
export type Stage = keyof typeof stageNames
const groups: Record<Stage, string[]> = {
  discovery: ['scout', 'more', 'feedback'],
  assessment: ['assess', 'comments'],
  preparation: [
    'prepare',
    'prepareEvent',
    'session',
    'import',
    'approval',
    'review',
    'package',
    'propose',
    'approve',
    'reject',
    'rejectReview',
    'retry',
  ],
  execution: [
    'execute',
    'turn',
    'request',
    'tool',
    'command',
    'files',
    'diff',
    'message',
    'search',
    'plan',
    'respond',
    'steer',
    'interrupt',
    'error',
    'connection',
  ],
  acceptance: ['verify', 'evaluate', 'outcome'],
  publication: ['github', 'draft', 'approveComment', 'rejectComment', 'post', 'retryPost'],
}
const ordered = Object.keys(groups) as Stage[]
const kinds = new Map(ordered.flatMap((stage) => groups[stage].map((kind) => [kind, stage] as const)))
export function stageOf(step: Step): Stage | undefined {
  if (step.kind === 'github' && step.data.status === 'no_comment') return undefined
  return kinds.get(step.kind)
}
export const latest = (steps: Step[], ...kinds: string[]) =>
  steps.filter((n) => kinds.includes(n.kind)).at(-1)
const failed = [
  'blocked',
  'failed',
  'canceled',
  'cancelled',
  'rejected',
  'disconnected',
  'unconfirmed',
  'partial',
]
export function project(view: View) {
  const { meta: m, nodes } = view
  const map = new Map<Stage, Step[]>()
  for (const step of nodes) {
    const stage = stageOf(step)
    if (!stage) continue
    if (!map.has(stage)) map.set(stage, [])
    map.get(stage)!.push(step)
  }
  const stages = ordered.filter((stage) => map.has(stage))
  const pending = nodes.filter(
    (n) => n.status === 'needs_input' && ['request', 'approval', 'github'].includes(n.kind),
  )
  const last = nodes.at(-1)
  let current: Stage | undefined
  if (pending.length) current = stageOf(pending[0])
  else if (last && (last.status === 'failed' || m.busy)) current = stageOf(last)
  if (!current && map.has('publication') && m.outcome) current = 'publication'
  if (!current && m.outcome && map.has('acceptance')) current = 'acceptance'
  if (
    !current &&
    ['running', 'starting', 'needs_user', 'reconnecting'].includes(m.phase) &&
    map.has('execution')
  )
    current = 'execution'
  if (!current && ['assessed', 'blocked', 'candidates'].includes(m.phase)) {
    const found = latest(nodes, 'assess', 'comments', 'scout', 'more', 'prepare')
    if (found) current = stageOf(found)
  }
  current ??= stages.at(-1)
  const latestAssessment = latest(nodes, 'assess', 'comments', 'prepare')?.id ?? ''
  function status(stage: Stage) {
    const items = map.get(stage) ?? []
    const tail = items.at(-1)
    if (stage === current) {
      if (m.busy) return 'running'
      if (pending.length) return 'needs_input'
      if (failed.includes(m.phase) && stage !== 'publication') return m.phase
      if (['running', 'starting', 'evaluating', 'reconnecting'].includes(m.phase)) return 'running'
      if (stage === 'acceptance' && m.outcome) return label(m.outcome.status, m.phase)
    }
    if (items.some((s) => s.status === 'needs_input')) return 'needs_input'
    if (stage === 'acceptance') {
      const outcome = latest(items, 'outcome')
      if (outcome) return label(outcome.data.status, outcome.status)
      // An accepted candidate, or an ended turn, is not a terminal outcome.
      return 'pending'
    }
    if (items.some((n) => n.status === 'running')) return 'running'
    return tail?.status ?? 'pending'
  }
  return { map, stages, current, status, pending, latestAssessment }
}

// The artifact IDs from the outcome are authoritative even if another
// attempt logged later. Never attach evidence from a different candidate.
export function resultOf({ meta, nodes }: View) {
  const outcome = latest(nodes, 'outcome')
  const final = meta.outcome ?? outcome?.data
  const evaluation = final
    ? nodes.find((n) => n.kind === 'evaluate' && n.id === final.evaluationId)
    : latest(nodes, 'evaluate')
  const id = final?.resultId ?? evaluation?.data.candidateResultArtifactId
  const result = final || id ? nodes.find((n) => n.kind === 'verify' && n.id === id) : latest(nodes, 'verify')
  return { outcome, result, evaluation }
}
// Report only an explicit, unambiguous runner summary. A successful command
// alone says nothing about the number of tests, and repeated output can
// contain multiple suites or a retry of the same suite.
export function passedTests(validation: Data) {
  if (validation.passed !== true || validation.exitCode !== 0) return
  const output = lines(validation.evidence).join('\n')
  const matches = [
    ...output.matchAll(
      /^(?:test result: ok\. (\d+) passed; 0 failed;[^\r\n]*|(\d+) passed(?: in [\d.]+s)?)\r?$/gm,
    ),
  ]
  if (matches.length !== 1 || /\b[1-9]\d* failed\b|\[(?:truncated|redacted)\]/i.test(output)) return
  const count = Number(matches[0][1] ?? matches[0][2])
  return Number.isSafeInteger(count) && count > 0 ? count : undefined
}

export function requestTitle(step: Step) {
  if (step.kind === 'approval') return step.data.type === 'issue_review' ? '审核任务包' : '批准执行'
  if (step.kind === 'github') return '确认评论'
  const kind = label(step.data.kind)
  if (['questions', 'answer'].includes(kind)) return '需要答复'
  if (kind === 'workerTool') return obj(step.data.data).tool === 'submit_result' ? '提交结果' : '读取上下文'
  return kind === 'permissions' ? '权限请求' : '需要确认'
}

const tracks = {
  turn: ['turn'],
  tool: ['tool', 'search'],
  command: ['command'],
  files: ['files'],
  request: ['request'],
}
export type Track = keyof typeof tracks
export interface Interval {
  step: Step
  start: number
  end: number
  lane: number
}
export interface Lane {
  kind: Track
  depth: number
  spans: Interval[]
}
export function activity(nodes: Step[], now: number) {
  const lanes: Lane[] = []
  let from = Infinity,
    to = -Infinity
  for (const kind of Object.keys(tracks) as Track[]) {
    const entries = nodes
      .filter((n) => tracks[kind].includes(n.kind) && Number.isFinite(n.at))
      .sort((a, b) => a.at - b.at)
    if (!entries.length) continue
    const ends: number[] = []
    const spans = entries.map((step) => {
      const start = step.at
      const active = step.status === 'running' || step.status === 'needs_input'
      const end = Math.max(start, step.end ?? (active ? now : start))
      from = Math.min(from, start)
      to = Math.max(to, end)
      let lane = ends.findIndex((v) => v <= start)
      if (lane < 0) lane = ends.length
      ends[lane] = end
      return { step, start, end, lane }
    })
    lanes.push({ kind, depth: ends.length, spans })
  }
  const length = lanes.length ? to - from : 0
  return { lanes, from, length, percent: (at: number) => (length ? ((at - from) * 100) / length : 0) }
}
export function nearest(spans: Interval[], at: number, lane: number) {
  // Ignore visual minimum bar widths when resolving an actual timestamp.
  const candidates = spans.filter((s) => s.lane === lane)
  const distance = (s: Interval) => Math.max(0, s.start - at, at - s.end)
  return (candidates.length ? candidates : spans).reduce((best, s) =>
    distance(s) <= distance(best) ? s : best,
  )
}
