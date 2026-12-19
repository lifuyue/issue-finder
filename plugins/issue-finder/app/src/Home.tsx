import { SegmentedControl } from '@openai/apps-sdk-ui/components/SegmentedControl'
import { Input } from '@openai/apps-sdk-ui/components/Input'
import { Switch } from '@openai/apps-sdk-ui/components/Switch'
import { IconButton, Status } from './ui'
import { Button } from '@openai/apps-sdk-ui/components/Button'
import { useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  BookOpen,
  ChevronRight,
  Link,
  FolderOpen,
  History as Clock,
  Search,
  SettingsSlider,
  Terminal,
  AgentMode,
} from '@openai/apps-sdk-ui/components/Icon'
import { date, label, lines, obj, type Data } from './protocol'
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
        <Input
          size="lg"
          name="stack"
          placeholder="Rust, TypeScript"
          defaultValue={lines(profile.techStack).join(', ')}
        />
      </label>
      <label>
        偏好关键词
        <Input
          size="lg"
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
  const providers: Record<string, string> = {
    aliyun_decision: '阿里云 Decision',
    cloudflare_clef_flash: 'Cloudflare Clef Flash',
    codex: 'Codex',
  }
  const provider = providers[ui.decisionProvider]
  const [options, showOptions] = useState(!!initial.profile)
  const tabs = [
    ['search', '搜索候选', Search],
    ['issue', '指定 Issue', Link],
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
      ...(AI && provider
        ? { decisions: true, decisionProvider: ui.decisionProvider, intent: read('intent') }
        : {}),
    })
  }

  return (
    <div className="flex flex-col gap-4 py-4">
      <SegmentedControl
        aria-label="开始方式"
        block
        pill={false}
        size="lg"
        gutterSize="2xs"
        value={tab}
        onChange={setTab}
      >
        {tabs.map(([key, title, Icon]) => (
          <SegmentedControl.Option key={key} value={key} aria-label={title}>
            <span className="inline-flex items-center gap-1">
              <Icon className="size-4" />
              {title}
            </span>
          </SegmentedControl.Option>
        ))}
      </SegmentedControl>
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
        <div className="flex min-w-0 flex-col gap-3">
          {tab === 'search' ? (
            <>
              <Input
                startAdornment={<Search />}
                size="xl"
                name="query"
                aria-label="GitHub 搜索条件"
                maxLength={1024}
                defaultValue={label(initial.query)}
                placeholder="搜索条件，留空按偏好推荐"
              />
              <Input
                startAdornment={<BookOpen />}
                size="xl"
                name="repo"
                aria-label="限定仓库"
                defaultValue={label(initial.repo)}
                placeholder="限定仓库，如 rust-lang/cargo"
              />
            </>
          ) : tab === 'issue' ? (
            <Input
              startAdornment={<Link />}
              size="xl"
              name="issue"
              aria-label="Issue 地址"
              required
              defaultValue={label(initial.issue)}
              placeholder="owner/repo#123 或 GitHub 链接"
            />
          ) : (
            <Input
              startAdornment={<FolderOpen />}
              size="xl"
              name="workspace"
              aria-label="工作区路径"
              required
              defaultValue={label(initial.workspace)}
              placeholder="已准备的工作区绝对路径"
            />
          )}
          {tab === 'search' && AI && (
            <Input
              startAdornment={<AgentMode />}
              size="xl"
              name="intent"
              aria-label="排序偏好"
              maxLength={4000}
              defaultValue={label(initial.intent ?? obj(initial.profile).taskPreferences)}
              placeholder="希望优先考虑什么样的问题？"
            />
          )}
          {tab !== 'session' && options && <Profile profile={obj(initial.profile)} />}
          <div className="flex flex-wrap items-center gap-2">
            {tab !== 'session' && (
              <IconButton
                title="偏好"
                selected={options}
                aria-expanded={options}
                onClick={() => showOptions(!options)}
              >
                <SettingsSlider />
              </IconButton>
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
                {provider && <Switch label="AI 筛选" checked={AI} onCheckedChange={setAI} />}
              </>
            )}
            <Button
              type="button"
              onClick={onSubmit}
              color="primary"
              size="sm"
              className="ml-auto"
              disabled={ui.sending || !ui.ready}
            >
              {tab === 'issue' ? '评估 Issue' : tab === 'session' ? '读取工作区' : '搜索 Issue'}
              <ArrowUp width={15} height={15} />
            </Button>
          </div>
        </div>
        {tab === 'search' && AI && (
          <small className="hint">将把 Issue、评论和偏好发给 {provider}，可能产生费用。</small>
        )}
      </form>
    </div>
  )
}

function RecordRow({ entry }: { entry: Data }) {
  const ui = useUI()
  const mode = entry.mode === 'session' ? '当前会话' : '受管执行'
  const Icon = entry.mode === 'session' ? Terminal : AgentMode
  function open() {
    if (entry.id) return void ui.open({ workflowId: entry.id })
    if (entry.runId) return void ui.open({ runId: entry.runId })
    if (entry.inboxId) return void ui.submit({ op: 'import', inboxId: entry.inboxId })
  }
  return (
    <button className="record" onClick={open} disabled={ui.sending || ui.syncing}>
      <Icon className="muted" width={16} height={16} aria-label={mode} />
      <span className="record-info">
        <span className="truncate">{label(entry.title)}</span>
        <small>
          {label(entry.issue, mode) || '候选搜索'}
          {entry.updated ? ' · ' + date(entry.updated) : ''}
        </small>
      </span>
      <Status phase={label(entry.phase)} busy={!!entry.busy} />
      <ChevronRight width={13} height={13} />
    </button>
  )
}

export function Home() {
  const ui = useUI()
  const all = ui.screen === 'history'
  const recent = [...(ui.history.history ?? []), ...(ui.history.runs ?? [])].sort(
    (a, b) => Number(b.updated) - Number(a.updated),
  )
  const inbox = ui.history.inbox ?? []
  const groups: [string, Data[]][] = all
    ? [
        ['任务与搜索', recent],
        ['已准备 · 点击导入审核', inbox],
      ]
    : [['最近任务', recent.slice(0, 4)]]
  return (
    <div className="home wrap">
      {!all && <SearchForm />}
      {!!ui.history.warnings?.length && <Bullets items={ui.history.warnings} />}
      {groups.map(
        ([title, items]) =>
          items.length > 0 && (
            <section className="history" key={title}>
              <div className="section-title">
                <Clock width={14} height={14} />
                <h2>{title}</h2>
                {!all && (
                  <Button
                    color="secondary"
                    variant="ghost"
                    size="xs"
                    className="ml-auto"
                    onClick={() => ui.navigate('history')}
                  >
                    全部记录
                    <ArrowRight width={13} height={13} />
                  </Button>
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
      {!all && recent.length === 0 && inbox.length > 0 && (
        <Button color="secondary" variant="ghost" size="xs" onClick={() => ui.navigate('history')}>
          <FolderOpen />
          导入已有工作区
          <ArrowRight />
        </Button>
      )}
      {all && !ui.syncing && recent.length + inbox.length === 0 && (
        <div className="empty">
          <Clock width={22} height={22} />
          <p>还没有任务记录</p>
          <Button color="primary" variant="outline" size="sm" onClick={() => ui.navigate('home')}>
            开始搜索
            <ArrowRight />
          </Button>
        </div>
      )}
      {all && !!ui.history.nextOffset && (
        <Button
          color="secondary"
          variant="ghost"
          size="sm"
          onClick={() => void ui.loadHistory(ui.history.nextOffset)}
        >
          加载更多
        </Button>
      )}
    </div>
  )
}
