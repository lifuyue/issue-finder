import { useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  BookOpen,
  ChevronRight,
  CircleDot,
  FolderOpen,
  History as Clock,
  Search,
  SlidersHorizontal,
  SquareTerminal,
  Workflow,
} from 'lucide-react'
import { date, displayPhase, label, lines, obj, type Data } from './protocol'
import { useUI, Bullets } from './common'

const clean = (text: string) =>
  text
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
function Profile({ profile }: { profile: Data }) {
  return (
    <div className="options grid">
      <label>
        技术栈
        <input
          name="stack"
          placeholder="Rust, TypeScript"
          defaultValue={lines(profile.techStack).join(', ')}
        />
      </label>
      <label>
        偏好关键词
        <input
          name="keywords"
          placeholder="CLI, 开发工具"
          defaultValue={lines(profile.keywords).join(', ')}
        />
      </label>
      <small>多项用逗号分隔，留空沿用 CLI 配置。</small>
    </div>
  )
}

function SearchForm() {
  const ui = useUI()
  const form = useRef<HTMLFormElement>(null)
  const initial = ui.initial
  const [tab, setTab] = useState(
    initial.issue || initial.view === 'issue'
      ? 'issue'
      : initial.workspace || initial.view === 'session'
        ? 'session'
        : 'search',
  )
  const [AI, setAI] = useState(false)
  const [options, showOptions] = useState(!!initial.profile)
  const tabs = [
    ['search', '搜索候选', Search],
    ['issue', '指定 Issue', CircleDot],
    ['session', '恢复工作区', FolderOpen],
  ] as const
  function onSubmit() {
    if (!form.current?.reportValidity()) return
    const data = new FormData(form.current)
    const read = (name: string) => label(data.get(name)).trim()
    const profile: Data = {}
    if (read('stack')) profile.techStack = clean(read('stack'))
    if (read('keywords')) profile.keywords = clean(read('keywords'))
    if (tab === 'issue') return void ui.submit({ op: 'assess', issue: read('issue'), profile })
    if (tab === 'session') return void ui.submit({ op: 'session', workspace: read('workspace') })
    void ui.submit({
      op: 'scout',
      repo: read('repo'),
      query: read('query'),
      profile,
      limit: Number(read('limit') || 8),
      ...(AI ? { decisions: true, intent: read('intent') } : {}),
    })
  }

  return (
    <div className="entry">
      <nav className="tabs" aria-label="开始方式">
        {tabs.map(([key, title, Icon]) => (
          <button
            key={key}
            className={tab === key ? 'active' : ''}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
          >
            <Icon size={14} />
            {title}
          </button>
        ))}
      </nav>
      <form
        ref={form}
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement) {
            e.preventDefault()
            onSubmit()
          }
        }}
      >
        <div className="searchbox">
          {tab === 'search' ? (
            <>
              <label className="field">
                <Search size={16} />
                <input
                  name="query"
                  aria-label="GitHub 搜索条件"
                  maxLength={1024}
                  defaultValue={label(initial.query)}
                  placeholder="关键词或 GitHub 搜索条件"
                />
              </label>
              <label className="field">
                <BookOpen size={16} />
                <input
                  name="repo"
                  aria-label="限定仓库"
                  defaultValue={label(initial.repo)}
                  placeholder="限定仓库，如 rust-lang/cargo"
                />
              </label>
            </>
          ) : tab === 'issue' ? (
            <label className="field">
              <CircleDot />
              <input
                name="issue"
                aria-label="Issue 地址"
                required
                defaultValue={label(initial.issue)}
                placeholder="owner/repo#123 或 GitHub 链接"
              />
            </label>
          ) : (
            <label className="field">
              <FolderOpen />
              <input
                name="workspace"
                aria-label="工作区路径"
                required
                defaultValue={label(initial.workspace)}
                placeholder="已准备的工作区绝对路径"
              />
            </label>
          )}
          {tab === 'search' && AI && (
            <label className="field">
              <Workflow size={16} />
              <input
                name="intent"
                aria-label="排序偏好"
                maxLength={1000}
                defaultValue={label(initial.intent)}
                placeholder="希望优先考虑什么样的问题？"
              />
            </label>
          )}
          {tab !== 'session' && options && <Profile profile={obj(initial.profile)} />}
          <div className="formbar">
            {tab !== 'session' && (
              <button
                type="button"
                className={'subtle' + (options ? ' selected' : '')}
                aria-expanded={options}
                onClick={() => showOptions(!options)}
              >
                <SlidersHorizontal />
                偏好
              </button>
            )}
            {tab === 'search' && (
              <>
                <select name="limit" aria-label="候选数量" defaultValue="8">
                  {[5, 8, 12, 20].map((n) => (
                    <option key={n} value={n}>
                      {n} 条
                    </option>
                  ))}
                </select>
                {ui.decisions && (
                  <label className="check">
                    <input type="checkbox" checked={AI} onChange={(e) => setAI(e.target.checked)} />
                    Luna 辅助
                  </label>
                )}
              </>
            )}
            <button
              type="button"
              onClick={onSubmit}
              className="primary push"
              disabled={ui.sending || !ui.ready}
            >
              {tab === 'issue' ? '评估 Issue' : tab === 'session' ? '读取工作区' : '搜索 Issue'}
              <ArrowUp size={15} />
            </button>
          </div>
        </div>
        <small className="hint">
          {tab === 'session'
            ? '仅显示当前会话的文件状态和已记录的检查。'
            : tab === 'issue'
              ? '读取正文、讨论和已有参与者，评估后可选择执行方式。'
              : AI
                ? '将公开候选摘要和偏好发给 OpenAI Decisions 辅助排序，按 API 用量计费。'
                : '搜索条件可留空，按本地偏好推荐开放中的 Issue。'}
        </small>
      </form>
    </div>
  )
}

function RecordRow({ entry }: { entry: Data }) {
  const ui = useUI()
  const mode = entry.mode === 'session' ? '当前会话' : '受管执行'
  const Icon = entry.mode === 'session' ? SquareTerminal : Workflow
  function open() {
    if (entry.id) return void ui.open({ workflowId: entry.id })
    if (entry.runId) return void ui.open({ runId: entry.runId })
    if (entry.inboxId) return void ui.submit({ op: 'import', inboxId: entry.inboxId })
    if (entry.workspace) return void ui.submit({ op: 'session', workspace: entry.workspace })
  }
  return (
    <button className="record" onClick={open} disabled={ui.sending || ui.syncing}>
      <Icon className="muted" size={16} aria-label={mode} />
      <span className="record-info">
        <span className="ellipsis">{label(entry.title)}</span>
        <small>
          {label(entry.issue, mode) || '候选搜索'}
          {entry.updated ? ' · ' + date(entry.updated) : ''}
        </small>
      </span>
      <span className={'tag ' + label(entry.phase)}>
        {entry.busy ? '处理中' : displayPhase(label(entry.phase))}
      </span>
      <ChevronRight size={13} />
    </button>
  )
}

export function Home() {
  const ui = useUI()
  const all = ui.screen === 'history'
  const recent = [...(ui.history.history ?? []), ...(ui.history.runs ?? [])].sort(
    (a, b) => Number(b.updated) - Number(a.updated),
  )
  const sessions = ui.history.sessions ?? []
  const inbox = ui.history.inbox ?? []
  const groups: [string, Data[]][] = all
    ? [
        ['任务与搜索', recent],
        ['当前会话工作区', sessions],
        ['已准备 · 点击导入审核', inbox],
      ]
    : [['最近任务', [...recent, ...sessions].slice(0, 4)]]
  return (
    <div className="home wrap">
      {!all && <SearchForm />}
      {!!ui.history.warnings?.length && <Bullets items={ui.history.warnings} />}
      {groups.map(
        ([title, items]) =>
          items.length > 0 && (
            <section className="history" key={title}>
              <div className="section-title">
                <Clock size={14} />
                <h2>{title}</h2>
                {!all && (
                  <button className="link push" onClick={() => ui.navigate('history')}>
                    全部记录
                    <ArrowRight size={13} />
                  </button>
                )}
              </div>
              {items.map((item) => (
                <RecordRow
                  key={label(item.id ?? item.runId ?? item.workspace ?? item.inboxId)}
                  entry={item}
                />
              ))}
            </section>
          ),
      )}
      {!all && recent.length + sessions.length === 0 && inbox.length > 0 && (
        <button className="link" onClick={() => ui.navigate('history')}>
          <FolderOpen />
          导入已有工作区
          <ArrowRight />
        </button>
      )}
      {all && !ui.syncing && recent.length + sessions.length + inbox.length === 0 && (
        <div className="empty">
          <Clock size={22} />
          <p>还没有任务记录</p>
          <button className="secondary" onClick={() => ui.navigate('home')}>
            开始搜索
            <ArrowRight />
          </button>
        </div>
      )}
      {all && !!ui.history.nextOffset && (
        <button className="subtle" onClick={() => void ui.loadHistory(ui.history.nextOffset)}>
          加载更多
        </button>
      )}
    </div>
  )
}
