import { createContext, useContext, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  CircleDashed,
  Clipboard,
  Clock3,
  Diamond,
  LoaderCircle,
  MessageCircleQuestion,
  Minus,
  RotateCcw,
  TextSelect,
} from 'lucide-react'
import { displayPhase, json, label, lines, type Data } from './protocol'
import { github, share } from './bridge'
import type { Controller } from './usePanel'

export const Context = createContext<Controller | undefined>(undefined)
export const useUI = () => useContext(Context)!
export function useLocked() {
  const ui = useUI()
  return !!(ui.sending || ui.frames || ui.offline || ui.syncing || ui.catchingUp || ui.state?.view.meta.busy)
}

const icons: Record<string, typeof Check> = {
  completed: Check,
  posted: Check,
  succeeded: Check,
  running: LoaderCircle,
  starting: LoaderCircle,
  evaluating: LoaderCircle,
  needs_input: Diamond,
  review: Diamond,
  proposed: Diamond,
  needs_user: Diamond,
  failed: CircleAlert,
  blocked: CircleAlert,
  disconnected: CircleAlert,
  partial: CircleDashed,
  queued: Clock3,
  cancelled: Ban,
  canceled: Ban,
  rejected: Ban,
  retrying: RotateCcw,
  skipped: Minus,
  resolved: Check,
  recorded: Minus,
  expired: Minus,
}
export function Mark({ status }: { status: string }) {
  const Icon = icons[status] ?? Circle
  return (
    <span className={'mark ' + status} title={displayPhase(status)} aria-label={displayPhase(status)}>
      <Icon size={Icon === Circle ? 10 : 15} className={Icon === LoaderCircle ? 'spin' : undefined} />
    </span>
  )
}

export function Details({
  title,
  children,
  open = false,
}: {
  title: ReactNode
  children: ReactNode
  open?: boolean
}) {
  return (
    <details open={open || undefined} className="details">
      <summary>
        <ChevronDown size={13} />
        {title}
      </summary>
      <div className="inset">{children}</div>
    </details>
  )
}

export function Bullets({ items }: { items: unknown }) {
  const values = lines(items)
  if (!values.length) return null
  return (
    <ul className="bullets">
      {values.map((text, i) => (
        <li key={i}>{text}</li>
      ))}
    </ul>
  )
}

export function Facts({ items }: { items: Record<string, ReactNode> }) {
  return (
    <dl className="facts">
      {Object.entries(items)
        .filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false)
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  )
}

export function Code({ value, diff = false }: { value: unknown; diff?: boolean }) {
  const [copied, setCopied] = useState(false)
  const ui = useUI()
  if (value == null || value === '') return null
  const data = typeof value === 'string' ? value : json(value)
  async function copy() {
    try {
      await navigator.clipboard.writeText(data)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      ui.notify('宿主禁用了剪贴板，请选中内容复制。')
    }
  }
  return (
    <div className={'code' + (diff ? ' diff' : '')}>
      <button className="icon copy" onClick={copy} title="复制" aria-label="复制">
        {copied ? <Check /> : <Clipboard />}
      </button>
      <pre tabIndex={0}>
        {diff
          ? data.split('\n').map((line, i) => (
              <span
                key={i}
                className={
                  line.startsWith('+')
                    ? 'add'
                    : line.startsWith('-')
                      ? 'remove'
                      : line.startsWith('@@')
                        ? 'hunk'
                        : ''
                }
              >
                {line + '\n'}
              </span>
            ))
          : data}
      </pre>
    </div>
  )
}

export function Link({ url, children = '在 GitHub 查看' }: { url: unknown; children?: ReactNode }) {
  const { host, notify } = useUI()
  if (!label(url)) return null
  return host.link ? (
    <button className="link" onClick={() => void github(label(url)).catch(notify)}>
      {children}
      <ArrowUpRight size={13} />
    </button>
  ) : (
    <span className="muted selectable">{label(url)}</span>
  )
}

export function Share({ selection }: { selection: Data }) {
  const { host, notify, setNotice, frames } = useUI()
  if (frames) return null
  const send = (ask: boolean) =>
    void share(selection, ask)
      .then(() => setNotice(ask ? '已向 Codex 提问' : '已添加到 Codex 上下文'))
      .catch(notify)
  return (
    <>
      {host.context && (
        <button className="link" onClick={() => send(false)}>
          <TextSelect />
          添加上下文
        </button>
      )}
      {host.ask && (
        <button className="link" onClick={() => send(true)}>
          <MessageCircleQuestion />
          询问 Codex
        </button>
      )}
    </>
  )
}

export function Confirm({
  title,
  description,
  action,
  disabled = false,
  danger = false,
}: {
  title: string
  description: string
  action: () => void
  disabled?: boolean
  danger?: boolean
}) {
  const [confirm, set] = useState(false)
  if (!confirm)
    return (
      <button
        className={danger ? 'secondary danger' : 'primary'}
        disabled={disabled}
        onClick={() => set(true)}
      >
        {title}
      </button>
    )
  return (
    <div className="confirm" role="group" aria-label={title}>
      <p>{description}</p>
      <div className="row">
        <button
          className={danger ? 'primary destructive' : 'primary'}
          disabled={disabled}
          onClick={() => {
            set(false)
            action()
          }}
        >
          确认{title}
        </button>
        <button className="secondary" onClick={() => set(false)}>
          取消
        </button>
      </div>
    </div>
  )
}

export const symbols = (values: unknown) => lines(values).join(' · ')
