import { IconButton } from './ui'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  NotificationBell,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileDocument,
  ChatCompose,
  Play,
  PlayCircle,
  Terminal,
  Warning,
  Tools,
  X,
} from '@openai/apps-sdk-ui/components/Icon'
import { activity, nearest, requestTitle } from './activity'
import { Mark, Share, useUI } from './common'
import { Body } from './Evidence'
import { displayPhase, label, seconds, time, type Step, type View } from './protocol'

const tracks = {
  turn: [Play, '轮次'],
  tool: [Tools, '工具'],
  command: [Terminal, '命令'],
  files: [FileDocument, '文件'],
  request: [ChatCompose, '请求'],
} as const

function summary(n: Step) {
  switch (n.kind) {
    case 'turn':
      return n.data.attempt ? '第 ' + label(n.data.attempt) + ' 轮' : n.label
    case 'tool':
      return [n.data.tool, n.data.section].filter(Boolean).join(' · ') || n.label
    case 'request':
      return requestTitle(n)
    case 'command':
      return label(n.data.command, n.label)
    default:
      return n.label
  }
}

function tone(n: Step) {
  if (n.status === 'failed' || (typeof n.data.exitCode === 'number' && n.data.exitCode !== 0)) return 'bad'
  if (n.status === 'needs_input') return 'wait'
  if (n.status === 'running') return 'now'
  if (n.status === 'cancelled' || n.status === 'canceled' || n.data.incomplete) return 'incomplete'
  return ''
}

// Each row is one accessible hit area, even when thirty events fall on the
// same pixel. Keyboard and previous/next also reach every overlapping span.
export function ActivityMap({ view, now }: { view: View; now: number }) {
  const { setPlaying, replayAt, sending, syncing } = useUI()
  const detail = useRef<HTMLDivElement>(null)
  const [selected, pick] = useState('')
  const [hover, preview] = useState('')
  const { lanes, from, length, percent } = useMemo(() => activity(view.nodes, now), [view.nodes, now])
  const current = lanes.find((row) => row.spans.some((s) => s.step.id === selected))
  const spans = current?.spans ?? []
  const index = spans.findIndex((s) => s.step.id === selected)
  const active = spans[index]
  const all = lanes.flatMap((row) => row.spans)
  const hint = all.find((s) => s.step.id === hover) ?? active
  const select = (id: string) => {
    setPlaying(false)
    pick(id)
    preview('')
  }
  useLayoutEffect(() => {
    detail.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  if (!lanes.length) return null
  return (
    <section className="tracks" aria-label="执行轨迹">
      <div className="plot">
        <div className="axis">
          <Clock width={13} height={13} aria-label="经过时间" />
          <span className="ruler tabular-nums">
            <span>0</span>
            <span>{length > 2000 ? seconds(length / 2) : ''}</span>
            <span>{seconds(length)}</span>
          </span>
        </div>
        {lanes.map(({ kind, spans, depth }) => {
          const [Icon, title] = tracks[kind]
          const pointed = (el: HTMLElement, x: number, y: number) => {
            const r = el.querySelector('.stripe')!.getBoundingClientRect()
            return nearest(
              spans,
              from + Math.min(1, Math.max(0, (x - r.left) / r.width)) * length,
              Math.max(0, Math.min(depth - 1, Math.floor(((y - r.top) / r.height) * depth))),
            )
          }
          return (
            <button
              key={kind}
              className={'track ' + kind}
              aria-label={title + ' · ' + spans.length}
              title={title}
              aria-pressed={current?.kind === kind}
              onPointerMove={(e) => {
                if (e.pointerType === 'mouse') preview(pointed(e.currentTarget, e.clientX, e.clientY).step.id)
              }}
              onPointerLeave={() => preview('')}
              onClick={(e) => {
                const n =
                  e.detail &&
                  e.clientX >= e.currentTarget.querySelector('.stripe')!.getBoundingClientRect().left
                    ? pointed(e.currentTarget, e.clientX, e.clientY).step
                    : spans.at(-1)!.step
                select(n.id === selected ? '' : n.id)
              }}
              onKeyDown={(e) => {
                if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
                e.preventDefault()
                const i = current?.kind === kind ? index : -1
                const next =
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? spans.length - 1
                      : i + (e.key === 'ArrowRight' ? 1 : -1)
                select(spans[Math.max(0, Math.min(spans.length - 1, next))].step.id)
              }}
            >
              <span className="track-key">
                <Icon width={15} height={15} />
                <span className="tabular-nums">{spans.length}</span>
              </span>
              <span
                aria-hidden="true"
                className="stripe"
                style={{ height: Math.min(48, Math.max(14, depth * 9)) }}
              >
                {spans.map(({ step, start, end, lane }) => (
                  <span
                    key={step.id}
                    className={'interval ' + tone(step) + (step.id === hint?.step.id ? ' pinpoint' : '')}
                    style={{
                      left: 'min(' + percent(start) + '%, 100% - 4px)',
                      width: Math.max(0, percent(end) - percent(start)) + '%',
                      top: ((lane + 0.5) * 100) / depth + '%',
                      height: Math.max(4, Math.min(10, 12 / depth)),
                    }}
                  />
                ))}
                {hint && <i style={{ left: percent(hint.start) + '%' }} />}
              </span>
            </button>
          )
        })}
        {hover && hint && (
          <div className="hover-hint" aria-hidden="true">
            <span className="truncate">{summary(hint.step)}</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">{time(hint.start)}</span>
          </div>
        )}
      </div>
      {active && (
        <article className="picked stack" aria-label="轨迹详情">
          <div ref={detail} className="row scroll-mb-36">
            <Mark status={active.step.status} />
            <strong>{tracks[current!.kind][1]}</strong>
            <small className="tabular-nums">
              {index + 1} / {spans.length}
            </small>
            <span className="ml-auto inline-flex items-center gap-1">
              <IconButton
                title="回放此处"
                disabled={syncing || sending}
                onClick={() => void replayAt(selected)}
              >
                <PlayCircle />
              </IconButton>
              <IconButton
                title="上一条"
                disabled={index === 0}
                onClick={() => select(spans[index - 1].step.id)}
              >
                <ChevronLeft />
              </IconButton>
              <IconButton
                title="下一条"
                disabled={index === spans.length - 1}
                onClick={() => select(spans[index + 1].step.id)}
              >
                <ChevronRight />
              </IconButton>
              <IconButton title="关闭详情" onClick={() => select('')}>
                <X />
              </IconButton>
            </span>
          </div>
          <div className="inline-flex items-center gap-1">
            <small>{time(active.start)}</small>
            {!(active.step.kind === 'command' && typeof active.step.data.durationMs === 'number') && (
              <small>{seconds(active.end - active.start)}</small>
            )}
            <small>{displayPhase(active.step.status)}</small>
            {active.step.data.incomplete === true && (
              <Warning width={14} height={14} aria-label="未收到完整结束事件" />
            )}
            <span className="ml-auto inline-flex items-center gap-1">
              <Share selection={{ workflowId: view.meta.id, nodeId: selected, detail: active.step.data }} />
            </span>
          </div>
          {active.step.kind === 'request' && active.step.status === 'needs_input' ? (
            <span className="inline-flex items-center gap-1">
              <NotificationBell width={14} height={14} />
              {requestTitle(active.step)}
            </span>
          ) : (
            <Body key={selected} step={active.step} view={view} current={false} />
          )}
        </article>
      )}
    </section>
  )
}
