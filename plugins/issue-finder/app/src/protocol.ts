import type { AGUIEvent } from '@ag-ui/core'

export type Data = Record<string, unknown>
export const obj = (v: unknown): Data =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Data) : {}
export const rows = (v: unknown): Data[] => (Array.isArray(v) ? v.map(obj) : [])
export const label = (v: unknown, fallback = '') =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : fallback
export const lines = (v: unknown) =>
  Array.isArray(v)
    ? v.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
    : label(v)
      ? [label(v)]
      : []
export const json = (v: unknown) => JSON.stringify(v, null, 2)
export const issueKey = (item: Data) => label(item.repoFullName) + '#' + label(item.number)

export interface Meta {
  id: string
  title: string
  issue: string
  mode: 'session' | 'dispatch'
  phase: string
  created: number
  updated: number
  busy: boolean
  version: number
  workspace: string
  runId: string
  threadId: string
  turnId: string
  attempt: number
  tokens: number | null
  pending: Data[]
  feedback: Record<string, string>
  finalizing?: boolean
  github: Data | null
  outcome: Data | null
}
export interface Step {
  id: string
  parentId?: string
  kind: string
  label: string
  status: string
  at: number
  end?: number
  data: Data
}
export interface View {
  meta: Meta
  nodes: Step[]
}
export interface State {
  view: View
  cursor: number
}
export interface Frame {
  cursor: number
  at: number
  events: AGUIEvent[]
}
export interface PanelData {
  snapshot?: View
  cursor?: number
  workflowId?: string
  capabilities?: { decisions: boolean; decisionProvider?: string; readOnly?: boolean }
  history?: Data[]
  runs?: Data[]
  inbox?: Data[]
  nextOffset?: number
  initial?: Data
  warnings?: string[]
  frames?: Frame[]
  end?: number
  catchingUp?: boolean
  panelKey?: string
}

export function snapshot(p: PanelData): State {
  if (
    !p.snapshot?.meta ||
    p.snapshot.meta.id !== p.workflowId ||
    !p.cursor ||
    !Array.isArray(p.snapshot.nodes)
  ) {
    throw Error('任务快照不完整，请刷新')
  }
  return { view: p.snapshot, cursor: p.cursor }
}

// The Rust adapter emits a restricted RFC 6902 vocabulary. Never traverse
// arbitrary pointers supplied by a tool, issue description or log.
export function reduce(state: State | undefined, frame: Frame): State {
  if (state && frame.cursor <= state.cursor) return state
  if (frame.cursor !== (state?.cursor ?? 0) + 1) throw Error('事件有缺口，正在恢复快照')
  let view = state?.view
  for (const event of frame.events) {
    if (event.type === 'STATE_SNAPSHOT') view = event.snapshot as View
    if (event.type !== 'STATE_DELTA') continue
    if (!view) throw Error('缺少初始快照')
    const nodes: Step[] = [...view.nodes]
    let meta: Meta = view.meta
    for (const patch of event.delta) {
      if (patch.op === 'add' && patch.path === '/nodes/-') nodes.push(patch.value as Step)
      else if (patch.op === 'replace' && patch.path === '/meta') meta = patch.value as Meta
      else if (patch.op === 'replace' && /^\/nodes\/[0-9]+$/.test(patch.path)) {
        const i = Number(patch.path.slice(7))
        const next = patch.value as Step
        if (!nodes[i] || nodes[i].id !== next.id) throw Error('节点已变化，请刷新')
        nodes[i] = next
      } else throw Error('未知的状态变更，请刷新')
    }
    view = { nodes, meta }
  }
  if (!view || (state && view.meta.id !== state.view.meta.id)) throw Error('任务标识不一致')
  return { view, cursor: frame.cursor }
}

export function apply(state: State, batch: PanelData) {
  if (batch.workflowId !== state.view.meta.id) throw Error('任务已切换')
  return (batch.frames ?? []).reduce<State>(reduce, state)
}

export function replay(frames: Frame[], count: number): State | undefined {
  return frames.slice(0, count).reduce<State | undefined>(reduce, undefined)
}

// A reconnected worker can deliver earlier events in a later batch. Seek by
// the first projection containing this node, never by the nearest wall time.
export function firstFrame(frames: Frame[], nodeId: string): number {
  let state: State | undefined
  for (const frame of frames) {
    state = reduce(state, frame)
    if (state.view.nodes.some((node) => node.id === nodeId)) return frame.cursor
  }
  throw Error('历史记录中找不到此活动')
}

export function group(steps: Step[]) {
  const keys = new Set(steps.map((step) => step.id))
  const children = new Map<string, Step[]>()
  for (const step of steps) {
    const parent = step.parentId && keys.has(step.parentId) ? step.parentId : ''
    const group = children.get(parent) ?? []
    group.push(step)
    children.set(parent, group)
  }
  return children
}

export const live = (m: Meta) =>
  m.busy ||
  m.finalizing ||
  ['starting', 'running', 'needs_user', 'evaluating', 'reconnecting'].includes(m.phase)
export const displayPhase = (phase: string) =>
  (
    ({
      idle: '待开始',
      candidates: '查看候选',
      assessed: '已评估',
      blocked: '准备受限',
      prepared: '已准备',
      review: '待审核',
      reviewed: '已审核',
      proposed: '待批准',
      approved: '已批准',
      starting: '启动中',
      running: '执行中',
      evaluating: '验收中',
      needs_user: '待处理',
      succeeded: '已通过',
      partial: '部分完成',
      failed: '失败',
      rejected: '已拒绝',
      cancelled: '已中断',
      canceled: '已中断',
      disconnected: '执行中断',
      unconfirmed: '待核对',
      superseded: '任务包已更新',
      session: '当前会话',
      ready: '待导入',
      needs_input: '待处理',
      completed: '已完成',
      resolved: '已处理',
      retrying: '等待重试',
      queued: '已入队',
      recorded: '已记录',
      skipped: '已跳过',
      in_progress: '进行中',
      issue_unavailable: '不可准备',
      no_candidates: '无候选',
      draft: '待批准',
      posted: '已发布',
      no_comment: '无需评论',
      retried: '已重试',
      pending: '等待审核',
      expired: '已失效',
      passed: '已通过',
      success: '已通过',
      accepted_success: '已通过',
      accepted_partial: '部分通过',
      validation_failed: '验证未通过',
      retry: '重试',
      needs_review: '待审核',
      response_queued: '已入队',
      pending_approval: '待批准',
      approved_for_dispatch: '待启动',
      prepared_session: '工作区就绪',
      declined: '已拒绝',
    }) as Record<string, string>
  )[phase] ?? phase

export function seconds(ms: number) {
  if (ms < 1000) return Math.max(0, Math.round(ms)) + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  return Math.floor(ms / 60000) + ' 分 ' + Math.floor((ms % 60000) / 1000) + ' 秒'
}
export const time = (n: unknown) =>
  typeof n === 'number' && n > 0 ? new Date(n).toLocaleTimeString('zh-CN', { hour12: false }) : ''
export const date = (n: unknown) =>
  typeof n === 'number' && n > 0
    ? new Date(n).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : ''
export const signed = (n: number) => (n > 0 ? '+' + n : String(n))
