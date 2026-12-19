import { IconButton, Status } from './ui'
import { Button } from '@openai/apps-sdk-ui/components/Button'
import { SegmentedControl } from '@openai/apps-sdk-ui/components/SegmentedControl'
import { Tooltip } from '@openai/apps-sdk-ui/components/Tooltip'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  NotificationBell,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Clock,
  Credits,
  Folder,
  Branch,
  PlayCircle,
  NotebookCheck,
  Document,
  Chats,
  Analytics,
  Search,
  ArrowUp,
  Terminal,
  AgentMode,
  Chart,
  Dot,
  X,
} from '@openai/apps-sdk-ui/components/Icon'
import { Controls, Package, Review } from './Actions'
import { ActivityMap } from './ActivityMap'
import { latest, project, requestTitle, stageNames, stageOf, type Stage } from './activity'
import { Details, Mark, useUI } from './common'
import { Body, StepLabel, StepRow } from './Evidence'
import { Player } from './Player'
import { Changes, Results } from './Results'
import {
  displayPhase,
  group,
  label,
  live,
  obj,
  replay,
  rows,
  seconds,
  type Step,
  type View,
} from './protocol'

type Projection = ReturnType<typeof project>
const icons = {
  discovery: Search,
  assessment: Analytics,
  preparation: Folder,
  execution: Terminal,
  acceptance: NotebookCheck,
  publication: ArrowUp,
}

function Stages({
  model,
  selected,
  choose,
}: {
  model: Projection
  selected?: Stage
  choose: (s: Stage) => void
}) {
  if (model.stages.length <= 1 || !selected) return null
  return (
    <SegmentedControl<Stage>
      aria-label="任务阶段"
      className="phases"
      value={selected}
      onChange={choose}
      block
      size="md"
      gutterSize="2xs"
      pill={false}
    >
      {model.stages.map((stage) => {
        const Icon = icons[stage]
        const active = model.current === stage
        const name = stageNames[stage]
        return (
          <SegmentedControl.Option key={stage} value={stage} aria-label={name}>
            <Tooltip
              content={(active ? '当前阶段 · ' : '') + name + ' · ' + displayPhase(model.status(stage))}
              compact
            >
              <span
                className="inline-flex items-center justify-center gap-1"
                aria-current={active ? 'step' : undefined}
              >
                <Icon
                  className={
                    'size-4 ' +
                    (model.stages.length > 4
                      ? 'hidden sm:block'
                      : model.stages.length > 3
                        ? 'hidden xs:block'
                        : '')
                  }
                />
                {name}
                {active && stage !== selected && <Dot className="size-3 text-info" aria-label="当前阶段" />}
              </span>
            </Tooltip>
          </SegmentedControl.Option>
        )
      })}
    </SegmentedControl>
  )
}

function Audit({ view, model, focus, now }: { view: View; model: Projection; focus: string; now: number }) {
  const tree = useMemo(() => group(view.nodes), [view.nodes])
  const [expanded, set] = useState<Record<string, boolean>>({})
  useLayoutEffect(() => {
    if (!focus) return
    const next: Record<string, boolean> = {}
    let id: string | undefined = focus
    while (id && !next[id]) {
      next[id] = true
      id = view.nodes.find((n) => n.id === id)?.parentId
    }
    set(next)
    const r = requestAnimationFrame(() =>
      document.querySelector('[data-node="' + CSS.escape(focus) + '"]')?.scrollIntoView({ block: 'start' }),
    )
    return () => cancelAnimationFrame(r)
  }, [focus])
  return (
    <ol className="tree" aria-label="全部记录">
      {tree.get('')?.map((n) => (
        <StepRow
          key={n.id}
          step={n}
          view={view}
          tree={tree}
          expanded={expanded}
          show={(s, v) => set((o) => ({ ...o, [s.id]: v }))}
          focus={focus}
          latest={model.latestAssessment}
          now={now}
        />
      ))}
    </ol>
  )
}

function Desk({
  view,
  items,
  model,
  selected,
}: {
  view: View
  items: Step[]
  model: Projection
  selected: Stage
}) {
  const { meta } = view
  const [request, setRequest] = useState('')
  const pending = model.pending.filter((n) => stageOf(n) === selected)
  const index = Math.max(
    0,
    pending.findIndex((n) => n.id === request),
  )
  const target = pending[index]
  const tail = items.at(-1)
  const body = (step?: Step) =>
    step && <Body key={step.id} step={step} view={view} current={model.latestAssessment === step.id} />
  const retry = latest(items, 'retry')
  const pkg = latest(items, 'package')
  if (target) {
    const Icon = target.kind === 'request' ? Chats : NotificationBell
    return (
      <section className="decision stack" key={target.id} aria-label={requestTitle(target)}>
        <div className="row">
          <strong className="inline-flex items-center gap-1">
            <Icon />
            {requestTitle(target)}
          </strong>
          {pending.length > 1 && (
            <span className="ml-auto inline-flex items-center gap-1">
              <IconButton
                title="上一项"
                disabled={index === 0}
                onClick={() => setRequest(pending[index - 1].id)}
              >
                <ChevronLeft />
              </IconButton>
              <small>
                {index + 1}/{pending.length}
              </small>
              <IconButton
                title="下一项"
                disabled={index === pending.length - 1}
                onClick={() => setRequest(pending[index + 1].id)}
              >
                <ChevronRight />
              </IconButton>
            </span>
          )}
        </div>
        {target.kind === 'approval' && pkg && target.data.type !== 'issue_review' && (
          <>
            <p>{label(obj(pkg.data.goal).objective)}</p>
            <Details title="任务范围与验收条件">
              <Package data={pkg.data} />
            </Details>
          </>
        )}
        {target.kind === 'approval' ? (
          <Review step={target} meta={meta} taskPackage={pkg?.data} />
        ) : (
          body(target)
        )}
      </section>
    )
  }
  if (!tail) return null
  if (tail.status === 'failed' && tail.data.output && selected !== 'acceptance')
    return <div className="stack">{body(tail)}</div>
  switch (selected) {
    case 'discovery': {
      const pages = items.filter((n) => n.kind === 'scout' || n.kind === 'more')
      return (
        <div className="stack">
          {pages.map((n, i) =>
            i === pages.length - 1 ? (
              body(n)
            ) : (
              <Details
                key={n.id}
                title={'第 ' + (i + 1) + ' 页 · ' + rows(obj(n.data.output).candidates).length}
              >
                {body(n)}
              </Details>
            ),
          )}
        </div>
      )
    }
    case 'assessment':
      return body(latest(items, 'comments', 'assess'))
    case 'preparation': {
      const prepared = latest(items, 'session', 'prepare')
      const approval = latest(items, 'approval')
      const detail =
        prepared && (meta.phase === 'session' || ['failed', 'blocked', 'running'].includes(prepared.status))
          ? prepared
          : (pkg ?? prepared ?? approval ?? tail)
      const events = items.filter((n) => n.kind === 'prepareEvent')
      return (
        <div className="stack">
          {retry && retry !== detail && body(retry)}
          {prepared?.status === 'running' && (
            <span className="inline-flex items-center gap-1">
              <Mark status="running" />
              <StepLabel step={events.at(-1) ?? prepared} view={view} />
            </span>
          )}
          {body(detail)}
          {events.length > 0 && (
            <Details title={'工作区记录 · ' + events.length}>
              {events.map((n) => (
                <div key={n.id} className="inline-flex items-center gap-1">
                  <Mark status={n.status} />
                  <StepLabel step={n} view={view} />
                </div>
              ))}
            </Details>
          )}
        </div>
      )
    }
    case 'publication':
      return body(latest(items, 'github') ?? tail)
    case 'acceptance':
      return <Results view={view} />
    case 'execution': {
      const plan = latest(items, 'plan')
      const last = latest(items, 'message', 'error', 'connection')
      const current = items
        .filter((n) => n.status === 'running' && !['turn', 'request'].includes(n.kind))
        .at(-1)
      const command = latest(items, 'command')
      const signal =
        current ??
        (tail.kind === 'interrupt' || tail.kind === 'steer' || tail.kind === 'respond' ? tail : undefined)
      return (
        <div className="stack work">
          {signal && (
            <div className="inline-flex items-center gap-1">
              <Mark status={signal.status} />
              <StepLabel step={signal} view={view} />
            </div>
          )}
          {plan && body(plan)}
          {last &&
            (last.kind === 'message' ? (
              <p className="prose worker-message">{label(last.data.text || last.data.log)}</p>
            ) : (
              body(last)
            ))}
          {command && command.status === 'failed' && body(command)}
          <Changes view={view} />
          {!last &&
            !plan &&
            !signal &&
            command?.status !== 'failed' &&
            !['files', 'diff'].includes(tail.kind) && (
              <span className="inline-flex items-center gap-1">
                <Mark status={tail.status} />
                <StepLabel step={tail} view={view} />
              </span>
            )}
        </div>
      )
    }
  }
}

export function Timeline() {
  const ui = useUI()
  const { frames, position, state } = ui
  const [clock, tick] = useState(Date.now)
  const scroller = useRef<HTMLDivElement>(null)
  const [chosen, select] = useState<Stage>()
  const [audit, showAudit] = useState(false)
  const [tracing, showTrace] = useState(false)
  const trace = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState('')
  const sliced = useMemo(
    () => (frames && position ? replay(frames, position) : undefined),
    [frames, position],
  )
  const view = (sliced ?? state)!.view
  const m = view.meta
  const model = useMemo(() => project(view), [view])
  const busy = live(m)
  const now = frames?.[position - 1]?.at ?? (busy ? Math.max(clock, m.updated) : m.updated)
  const waiting = model.pending[0]
  const selected = chosen && model.map.has(chosen) ? chosen : model.current
  const tracks = model.map
    .get('execution')
    ?.some((n) => ['turn', 'command', 'tool', 'search', 'request', 'files'].includes(n.kind))
  const items = selected ? (model.map.get(selected) ?? []) : []
  const tokenText =
    m.tokens == null
      ? ''
      : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(m.tokens)
  useEffect(() => {
    if (!busy || frames) return
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [busy, frames])
  useLayoutEffect(() => {
    select(undefined)
    showAudit(false)
    setFocus('')
    if (scroller.current) scroller.current.scrollTop = 0
  }, [frames, model.latestAssessment])
  useLayoutEffect(() => {
    if (!audit && !chosen && scroller.current) scroller.current.scrollTop = 0
  }, [model.current, waiting?.id])
  useLayoutEffect(() => {
    if (tracing) trace.current?.scrollIntoView({ block: 'nearest' })
  }, [tracing])
  useEffect(() => {
    if (!ui.focus || frames) return
    const node = view.nodes.find((n) => n.id === ui.focus) ?? latest(view.nodes, ui.focus)
    if (node) {
      showAudit(true)
      setFocus(node.id)
    }
  }, [ui.focus])
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [selected, audit])
  function jump(stage: Stage) {
    ui.setPlaying(false)
    showAudit(false)
    setFocus('')
    select(stage === model.current ? undefined : stage)
  }
  const showControls = selected === model.current && (!busy || !m.runId) && !audit
  const showPending = waiting && (audit || selected !== stageOf(waiting))
  const mode = m.mode === 'dispatch' ? AgentMode : Branch
  const Mode = m.issue ? mode : Search
  return (
    <>
      <section className="task-heading wrap">
        <div className="row">
          <span className="inline-flex items-center gap-1 muted truncate">
            <Mode />
            <span className="truncate" title={m.issue}>
              {m.issue || 'Issue 搜索'}
            </span>
          </span>
          <div role="status" className="ml-auto">
            <Status
              phase={m.phase}
              busy={m.busy}
              historical={!!frames}
              prefix={model.current && selected !== model.current ? stageNames[model.current] : undefined}
            />
          </div>
        </div>
        <h1 title={m.title} className="line-clamp-2 text-base font-semibold">
          {m.title}
        </h1>
        {audit ? (
          <div className="flex items-center justify-between">
            <strong>全部记录 · {view.nodes.length}</strong>
            <IconButton
              title="返回概览"
              onClick={() => {
                showAudit(false)
                setFocus('')
              }}
            >
              <X />
            </IconButton>
          </div>
        ) : (
          <Stages model={model} selected={selected} choose={jump} />
        )}
        <Player />
        {showPending && !frames && (
          <Button color="warning" variant="soft" block onClick={() => jump(stageOf(waiting)!)}>
            <NotificationBell />
            {requestTitle(waiting)}
            <ChevronRight />
          </Button>
        )}
      </section>
      <div className="scroll timeline" ref={scroller}>
        <div className="wrap">
          {audit || !selected ? (
            <Audit view={view} model={model} focus={focus} now={now} />
          ) : (
            <div className={'desk ' + selected + (tracing && tracks ? ' has-plot' : '')}>
              <div className="min-w-0">
                <Desk key={selected} view={view} selected={selected} items={items} model={model} />
                {showControls && <Controls meta={m} />}
              </div>
              <div ref={trace} className="min-w-0">
                <div className="flex items-center gap-1 border-t border-default pt-2 text-secondary">
                  {tracks ? (
                    <Button
                      variant="ghost"
                      color="secondary"
                      size="sm"
                      aria-label="执行轨迹"
                      aria-expanded={tracing}
                      onClick={() => showTrace(!tracing)}
                    >
                      <Chart />
                      执行轨迹
                      <ChevronDown className={tracing ? 'rotate-180' : ''} />
                    </Button>
                  ) : null}
                  <span className="ml-auto flex items-center gap-1">
                    <IconButton
                      title="全部记录"
                      onClick={() => {
                        showAudit(true)
                        setFocus('')
                        ui.setPlaying(false)
                      }}
                    >
                      <Document />
                    </IconButton>
                    {!frames && (
                      <IconButton title="回放" disabled={ui.syncing || ui.sending} onClick={ui.toggleReplay}>
                        <PlayCircle />
                      </IconButton>
                    )}
                  </span>
                </div>
                {tracing && tracks && (
                  <>
                    <div className="flex items-center gap-4 py-3 tabular-nums">
                      <small className="inline-flex items-center gap-1" title="任务耗时">
                        <Clock />
                        {seconds(Math.max(0, now - m.created))}
                      </small>
                      {m.tokens != null && (
                        <small
                          className="inline-flex items-center gap-1"
                          title={m.tokens.toLocaleString() + ' tokens'}
                        >
                          <Credits />
                          {tokenText}
                        </small>
                      )}
                      <small className="ml-auto">{view.nodes.length} 条记录</small>
                    </div>
                    <ActivityMap view={view} now={now} />
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      {!!m.runId && busy && !m.finalizing && (
        <div className="wrap tail">
          <Controls key={m.turnId} meta={m} />
        </div>
      )}
    </>
  )
}
