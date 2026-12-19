import { IconButton } from './ui'
import { Button } from '@openai/apps-sdk-ui/components/Button'
import { CodeBlock } from '@openai/apps-sdk-ui/components/CodeBlock'
import { LoadingIndicator } from '@openai/apps-sdk-ui/components/Indicator'
import { createContext, useContext, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  XCircle,
  Check,
  ChevronDown,
  Circle,
  ExclamationMarkCircle,
  CircleDashed,
  ClipboardCopy,
  FileCode,
  Clock,
  ChatCompose,
  MinusCircle,
  ArrowRotateCcw,
  AddSources,
} from '@openai/apps-sdk-ui/components/Icon'
import { displayPhase, json, label, lines, type Data } from './protocol'
import { parsePatch } from './diff'
import { github, share } from './bridge'
import type { Controller } from './usePanel'

export const Context = createContext<Controller | undefined>(undefined)
export const useUI = () => useContext(Context)!
export function useLocked() {
  const ui = useUI()
  return !!(
    ui.readOnly ||
    ui.sending ||
    ui.frames ||
    ui.offline ||
    ui.syncing ||
    ui.catchingUp ||
    ui.state?.view.meta.busy
  )
}

const icons: Record<string, typeof Check> = {
  completed: Check,
  posted: Check,
  succeeded: Check,
  needs_input: Clock,
  review: Clock,
  proposed: Clock,
  needs_user: Clock,
  failed: ExclamationMarkCircle,
  blocked: ExclamationMarkCircle,
  disconnected: ExclamationMarkCircle,
  partial: CircleDashed,
  queued: Clock,
  cancelled: XCircle,
  canceled: XCircle,
  rejected: XCircle,
  retrying: ArrowRotateCcw,
  skipped: MinusCircle,
  resolved: Check,
  recorded: MinusCircle,
  expired: MinusCircle,
}
export function Mark({ status }: { status: string }) {
  if (['running', 'starting', 'evaluating'].includes(status))
    return <LoadingIndicator size={15} aria-label={displayPhase(status)} />
  const Icon = icons[status] ?? Circle
  return (
    <span className={'mark ' + status} title={displayPhase(status)} aria-label={displayPhase(status)}>
      <Icon width={16} height={16} />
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
        <ChevronDown width={13} height={13} />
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
  const [raw, setRaw] = useState(false)
  const [copied, setCopied] = useState(false)
  const ui = useUI()
  if (value == null || value === '') return null
  const data = typeof value === 'string' ? value : json(value)
  if (!diff)
    return (
      <CodeBlock className="report-code" language={typeof value === 'string' ? 'text' : 'json'}>
        {data}
      </CodeBlock>
    )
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
    <div className="code diff">
      <div className="code-tools">
        <IconButton title="原始补丁" aria-pressed={raw} onClick={() => setRaw(!raw)}>
          <FileCode />
        </IconButton>
        <IconButton className="copy" onClick={copy} title="复制完整补丁">
          {copied ? <Check /> : <ClipboardCopy />}
        </IconButton>
      </div>
      <pre tabIndex={0}>
        {!raw
          ? parsePatch(data).lines.map((line, i) => (
              <span key={i} className={'patch-line ' + line.kind}>
                <i aria-hidden="true" data-before={line.old} data-after={line.next} />
                <span>{line.text + '\n'}</span>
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
    <Button color="secondary" variant="ghost" size="xs" onClick={() => void github(label(url)).catch(notify)}>
      {children}
      <ArrowUpRight width={13} height={13} />
    </Button>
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
        <IconButton aria-label="添加上下文" title="添加上下文" onClick={() => send(false)}>
          <AddSources />
        </IconButton>
      )}
      {host.ask && (
        <IconButton aria-label="询问 Codex" title="询问 Codex" onClick={() => send(true)}>
          <ChatCompose />
        </IconButton>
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
      <Button
        size="sm"
        color={danger ? 'danger' : 'primary'}
        variant={danger ? 'outline' : 'solid'}
        disabled={disabled}
        onClick={() => set(true)}
      >
        {title}
      </Button>
    )
  return (
    <div className="confirm" role="group" aria-label={title}>
      <p>{description}</p>
      <div className="row">
        <Button
          size="sm"
          color={danger ? 'danger' : 'primary'}
          disabled={disabled}
          onClick={() => {
            set(false)
            action()
          }}
        >
          确认{title}
        </Button>
        <Button color="primary" variant="outline" size="sm" onClick={() => set(false)}>
          取消
        </Button>
      </div>
    </div>
  )
}

export const symbols = (values: unknown) => lines(values).join(' · ')
