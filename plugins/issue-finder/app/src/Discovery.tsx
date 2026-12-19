import { SegmentedControl } from '@openai/apps-sdk-ui/components/SegmentedControl'
import { Checkbox } from '@openai/apps-sdk-ui/components/Checkbox'
import { Textarea } from '@openai/apps-sdk-ui/components/Textarea'
import { IconButton } from './ui'
import { Button } from '@openai/apps-sdk-ui/components/Button'
import { useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Compare,
  Eye,
  EyeOff,
  ArrowRotateCcw,
  Filter,
  Tasks,
  Search,
  Sparkles,
  PullRequestOpen,
  Chat,
  Users,
  Lock,
  ExclamationMarkCircle,
  CheckCircle,
  AgentMode,
  Terminal,
} from '@openai/apps-sdk-ui/components/Icon'
import { Bullets, Code, Details, Facts, Link, Share, symbols, useLocked, useUI } from './common'
import {
  issueKey,
  label,
  lines,
  obj,
  rows,
  seconds,
  signed,
  type Data,
  type Meta,
  type Step,
} from './protocol'

const localLabels: Record<string, string> = {
  repoInfluence: '项目影响力',
  profileFit: '技术匹配',
  executionQuality: '可执行性',
  maintainerSignal: '维护者信号',
  freshness: '时效性',
  risk: '风险',
}
const modelLabels: Record<string, string> = {
  fit: '匹配度',
  scope: '范围',
  impact: '影响',
  verification: '可验证性',
}
const verdicts: Record<string, string> = {
  recommend: '推荐参与',
  claimed: '有人跟进',
  resolved: '可能已解决',
  blocked: '存在阻塞',
  noise: '噪声较多',
  unrelated: '与偏好不符',
  underspecified: '信息不足',
  uncertain: '判断不确定',
}
const verdict = (value: unknown) => verdicts[label(value)] ?? label(value)
const intentLabels = {
  volunteer: '有人认领',
  activeWork: '正在处理',
  resolved: '已解决',
  blocked: '有阻塞',
  noise: '噪声',
  relevant: '相关性',
}
const availability = {
  available: '可参与',
  claimed: '已认领',
  patch: '已有补丁',
  resolved: '已解决',
  blocked: '有阻塞',
}
const factors: Record<string, string> = {
  freshnessBoost: '时效加分',
  feedbackPenalty: '反馈减分',
  qualityPenalty: '质量减分',
  reactivationBoost: '重新活跃',
  memoryAdjustment: '历史调整',
}
const gates: Record<string, string> = {
  lowDepth: '任务深度',
  repoInfluence: '项目影响力',
  competition: '竞争情况',
  profileFit: '技术匹配',
}
const category = (s: unknown) =>
  (
    ({
      high_value_ready: '高价值，可着手',
      high_value_needs_scoping: '高价值，需明确范围',
      niche_but_actionable: '小众，可执行',
      contested_or_low_trust: '竞争或可信度风险',
      filtered_low_depth: '任务过浅',
      needs_triage: '待甄别',
      strong_pick: '优先考虑',
      review: '待复核',
      recommended: '推荐',
      consider: '可考虑',
      skip: '不推荐',
      good_pick: '值得参与',
      filtered: '已过滤',
    }) as Record<string, string>
  )[label(s)] ?? label(s)
const score = (c: Data) => label(obj(c.recommendation).finalFeedScore ?? c.rankScore, '—')
const usd = (n: unknown) => (typeof n === 'number' ? '$' + (n / 1e9).toFixed(6) : '')
const review = (v: unknown) => (v === 'direct' ? '直接匹配' : v === 'adjacent' ? '相邻技术领域' : label(v))
function namedValues(values: Data, labels: Record<string, string>) {
  return Object.fromEntries(Object.entries(labels).map(([key, title]) => [title, label(values[key])]))
}

const answers: Record<string, string> = {
  task_type: '任务',
  description_quality: '描述',
  scope: '范围',
  preference_match: '偏好',
  contribution_signal: '参与信号',
  verification_clues: '验证线索',
  maintainer_signal: '维护者',
}
const meanings: Record<string, string> = {
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
  skipped_facts: '已按事实排除',
  skipped_budget: '未评估',
  not_evaluated: '未评估',
  concrete_change: '具体改动',
  support_question: '使用咨询',
  open_discussion: '讨论',
  unclear: '不明确',
  clear: '明确',
  interest_only: '有意参与',
  working: '正在处理',
  withdrawn: '已退出',
  fix_claimed: '有人称已修复',
  conflicting: '信号冲突',
  not_observed: '未观察到',
  unknown: '未知',
  bounded: '明确',
  design_needed: '需设计',
  broad: '较大',
  matches: '匹配',
  mismatch: '不匹配',
  not_specified: '未指定',
  present: '有',
  absent: '无',
  encouraged: '鼓励参与',
  clarification_needed: '需澄清',
  deferred: '已搁置',
}
function Screening({ decision }: { decision: Data }) {
  const status = label(decision.status)
  if (!status || status === 'not_evaluated' || status === 'skipped_budget') return null
  const values = obj(decision.answers)
  const result = Object.fromEntries(
    Object.entries(answers).map(([key, title]) => {
      const value = label(values[key])
      return [
        title,
        key === 'description_quality' && value === 'partial' ? '部分明确' : (meanings[value] ?? value),
      ]
    }),
  )
  return (
    <Details title={'AI 初筛 · ' + (meanings[status] ?? status)}>
      <Facts
        items={{
          模型: label(obj(decision.provider).model),
          ...result,
          缓存: decision.cacheHit ? '命中' : '',
        }}
      />
      {decision.error != null && <small className="warn">{label(decision.error)}</small>}
    </Details>
  )
}

function Availability({ data }: { data: Data }) {
  const coverage: Record<string, string> = {
    complete: '完整',
    partial: '部分',
    not_checked: '未检查',
    unavailable: '不可用',
  }
  const relations: Record<string, string> = {
    explicit_resolution: '明确关联修复',
    mention: '提及',
    search_lead: '搜索线索',
  }
  if (!data.depth) return null
  return (
    <>
      <Facts
        items={{
          关联检查: coverage[label(obj(data.linked_coverage).status)],
          搜索检查: coverage[label(obj(data.search_coverage).status)],
          仓库: data.archived ? '已归档' : '',
        }}
      />
      {rows(data.pull_requests).map((pr) => {
        const key = label(pr.repo_full_name) + '#' + label(pr.number)
        const state = !pr.verified
          ? '未核实'
          : pr.merged === true
            ? '已合并'
            : pr.state === 'closed'
              ? '已关闭'
              : pr.state === 'open'
                ? '开放中'
                : '未知'
        return (
          <div className="row" key={key}>
            {pr.url ? <Link url={pr.url}>{key}</Link> : key}
            <small>
              {[relations[label(pr.relation)], state, label(pr.base_branch)].filter(Boolean).join(' · ')}
            </small>
          </div>
        )
      })}
      <Bullets items={data.uncertainties} />
    </>
  )
}

function ScoreBar({ value, name }: { value: string; name: string }) {
  const n = Number(value)
  if (!value || !Number.isFinite(n) || n < 0 || n > 100) return <>{value || '—'}</>
  return (
    <span className={'meter' + (name === '风险' ? ' risk' : '')} title={name + ' · ' + value + '/100'}>
      <span role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={n}>
        <i style={{ width: value + '%' }} />
      </span>
      <span className="tabular-nums">{value}</span>
    </span>
  )
}

function Breakdown({ values, labels }: { values: Data; labels: Record<string, string> }) {
  return (
    <div className="breakdown">
      {Object.entries(labels).map(([key, name]) => {
        const value = label(values[key])
        return value !== '' ? (
          <div key={key}>
            <small>{name}</small>
            <ScoreBar value={value} name={name} />
          </div>
        ) : null
      })}
    </div>
  )
}

export function Ranking({ candidate: c }: { candidate: Data }) {
  const rec = obj(c.recommendation)
  const decision = obj(rec.decision)
  const scores = obj(decision.scores)
  const ranks = obj(c.gates)
  const evidence = Object.entries(gates).filter(([k]) => !!ranks[k])
  return (
    <div className="stack">
      <div className="row">
        <strong>{category(c.category)}</strong>
        <span className="ml-auto inline-flex items-center gap-1 tabular-nums" title="基础分 → 最终分">
          {label(rec.baseRankScore ?? c.rankScore) !== score(c) && (
            <>
              {label(rec.baseRankScore ?? c.rankScore)}
              <ArrowRight />
            </>
          )}
          <strong>{score(c)}</strong>
        </span>
      </div>
      <Breakdown labels={localLabels} values={obj(c.scores)} />
      <Screening decision={obj(c.decision)} />
      <Details title="评分依据与门槛">
        <Facts
          items={{
            ...namedValues(rec, factors),
            'AI 调整': typeof decision.adjustment === 'number' ? signed(decision.adjustment) : '',
            原排名: label(rec.originalRank),
            排名变化: label(rec.rankChange),
          }}
        />
        <Bullets items={rec.reasons} />
        {evidence.map(([k, title]) => {
          const gate = obj(ranks[k])
          return (
            <div className="gate" key={k}>
              <strong>{title}</strong>{' '}
              <small>
                {label(gate.band)} · {label(gate.status)}
              </small>
              <Bullets items={gate.reasons} />
              {!!lines(gate.evidenceRefs).length && <small>{symbols(gate.evidenceRefs)}</small>}
            </div>
          )
        })}
      </Details>
      {!!rec.decision && (
        <Details title="Luna 辅助判断" open>
          <Facts
            items={{
              建议: verdict(decision.verdict),

              偏好复核: review(decision.review),
              召回: decision.recovered === true ? '已恢复候选' : '',
            }}
          />
          <Breakdown labels={modelLabels} values={scores} />
          {!!scores.availability && (
            <Details title="参与状态与判断依据">
              <small>参与状态分布（%）</small>
              <Breakdown labels={availability} values={obj(scores.availability)} />
              <small>各项独立信号（0–100）</small>
              <Breakdown labels={intentLabels} values={scores} />
            </Details>
          )}
        </Details>
      )}
      <Facts items={{ 风险: symbols(c.riskTags), 证据缺口: symbols(c.missingEvidence) }} />
      <Bullets items={c.warnings} />
    </div>
  )
}

function Comparison({ selected }: { selected: Data[] }) {
  const scales = new Set([...Object.values(localLabels), ...Object.values(modelLabels).map((s) => 'AI ' + s)])
  const matrix: [string, (item: Data) => string][] = [
    ['最终分', score],
    ['分类', (c) => category(c.category)],
    ...Object.entries(localLabels).map(([key, title]): [string, (item: Data) => string] => [
      title,
      (c) => label(obj(c.scores)[key]),
    ]),
    ['AI 调整', (c) => label(obj(obj(c.recommendation).decision).adjustment)],
    ['AI 建议', (c) => verdict(obj(obj(c.recommendation).decision).verdict)],
    ...Object.entries(modelLabels).map(([key, title]): [string, (item: Data) => string] => [
      'AI ' + title,
      (c) => label(obj(obj(obj(c.recommendation).decision).scores)[key]),
    ]),
    ['历史调整', (c) => label(obj(c.recommendation).memoryAdjustment)],
    ['风险标签', (c) => symbols(c.riskTags)],
    [
      '准备条件',
      (c) =>
        obj(c.prepareGate).defaultAllowed === true
          ? '通过'
          : obj(c.prepareGate).defaultAllowed === false
            ? '受限'
            : '',
    ],
  ]
  return (
    <div className="comparison">
      <div className="table-wrap" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>对比</th>
              {selected.map((c) => (
                <th key={issueKey(obj(c.issue))}>{issueKey(obj(c.issue))}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix
              .filter(([, read]) => selected.some((c) => read(c) !== ''))
              .map(([name, read]) => (
                <tr key={name}>
                  <th>{name}</th>
                  {selected.map((c) => (
                    <td key={issueKey(obj(c.issue))}>
                      {scales.has(name) ? (
                        <ScoreBar name={name} value={read(c)} />
                      ) : name === '准备条件' && read(c) ? (
                        <span className="inline-flex items-center gap-1">
                          {read(c) === '通过' ? (
                            <CheckCircle width={14} height={14} className="success-icon" />
                          ) : (
                            <ExclamationMarkCircle width={14} height={14} className="warn" />
                          )}
                          {read(c)}
                        </span>
                      ) : (
                        read(c) || '—'
                      )}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <Share
          selection={{
            candidates: selected.map((c) => ({ issue: c.issue, score: score(c), risks: c.riskTags })),
          }}
        />
      </div>
    </div>
  )
}

function Diagnostics({ data: d }: { data: Data }) {
  const diagnostics = obj(d.diagnostics)
  const search = obj(diagnostics.search)
  const ai = obj(diagnostics.assistance)
  const execution = obj(diagnostics.decisionExecution)
  const tasks = rows(execution.tasks)
  const excluded = rows(search.diagnosticCandidates)
  const hasAI = !!diagnostics.assistance
  return (
    <div className="stack">
      <div className="stats" aria-label="筛选统计">
        {d.discoveryCount != null && (
          <span title="发现" className="inline-flex items-center gap-1">
            <Search aria-label="发现" />
            <b>{label(d.discoveryCount)}</b>
          </span>
        )}
        {d.filteredCount != null && (
          <span title="已过滤" className="inline-flex items-center gap-1">
            <Filter aria-label="已过滤" />
            <b>{label(d.filteredCount)}</b>
          </span>
        )}
        {hasAI && (
          <span className="inline-flex items-center gap-1" title="Luna 打分">
            <Sparkles aria-label="Luna 打分" />
            <b>{label(ai.scored)}</b>
          </span>
        )}
        <span title="候选" className="inline-flex items-center gap-1">
          <Tasks aria-label="候选" />
          <b>{rows(d.candidates).length}</b>
        </span>
      </div>
      {tasks.length > 0 && (
        <Details title={'AI 初筛 · ' + tasks.length + ' 项'}>
          <Facts
            items={{
              峰值并行: label(execution.peakInFlight),
              缓存命中: tasks.filter((t) => t.cacheHit).length,
            }}
          />
        </Details>
      )}
      {!!lines(diagnostics.stageErrors).length && (
        <Details title={'筛选提示 · ' + lines(diagnostics.stageErrors).length}>
          <Bullets items={diagnostics.stageErrors} />
        </Details>
      )}
      {hasAI && (
        <>
          <Details title={label(ai.model, '模型调用')}>
            <Facts
              items={{
                请求: label(ai.requests),
                缓存命中: label(ai.cacheHits),
                '输入 Token': label(ai.inputTokens),
                本次估算: usd(ai.estimatedCostNanos),
                本月估算: usd(ai.monthSpendNanos),
                本地月预算: typeof ai.monthlyBudgetUsd === 'number' ? '$' + ai.monthlyBudgetUsd : '',
                复核: label(ai.reviewed ?? ai.profileReviews),
                降低可见性: label(ai.suppressed),
                不确定: label(ai.uncertain),
                模型拒答: label(ai.refusals),
                跳过证据不完整: label(ai.skippedIncomplete),
                达到数量限制: label(ai.skippedLimit),
                跳过非公开或未确认仓库: label(ai.skippedVisibility),
                耗时: typeof ai.elapsedMs === 'number' ? seconds(ai.elapsedMs) : '',
                额外召回: label(ai.recovered),
              }}
            />
          </Details>
          <Bullets items={ai.warnings} />
        </>
      )}
      <Details title="搜索与筛选依据">
        <Facts
          items={{
            仓库: label(diagnostics.repository),
            查询: label(search.effectiveQuery),
            已扫描页数: label(search.pagesScanned),
            已评估: label(search.assessedCount),
            未评估: label(search.unassessedCount),
            技术栈: symbols(obj(d.profile).techStack),
            关键词: symbols(obj(d.profile).keywords),
          }}
        />
        {search.incompleteResults === true && <p>GitHub 返回的搜索结果不完整。</p>}
        {excluded.map((item, i) => (
          <div className="gate" key={i}>
            <Link url={item.url}>{label(item.issueReference)}</Link>
            <p>{label(item.title)}</p>
            <small>{label(item.reason)}</small>
          </div>
        ))}
        <Details title="发现过程与请求用量">
          <Code value={{ stages: diagnostics.discoveryStages, budget: d.apiBudget }} />
        </Details>
      </Details>
    </div>
  )
}

function Candidate({
  item: c,
  index,
  meta,
  checked,
  toggle,
  selectable,
}: {
  item: Data
  index: number
  meta: Meta
  checked: boolean
  toggle: () => void
  selectable: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const issue = obj(c.issue)
  const key = issueKey(issue)
  const feedback = meta.feedback[key]
  const ui = useUI()
  const locked = useLocked()
  const active = key === meta.issue
  const hidden = feedback === 'dismiss'
  const canChoose = !ui.frames && ['idle', 'candidates', 'assessed', 'blocked'].includes(meta.phase)
  const send = (action: string) => void ui.submit({ op: 'feedback', issue: key, action })
  const adj = obj(obj(c.recommendation).decision).adjustment
  return (
    <div className={'candidate' + (hidden ? ' dismissed' : '') + (checked ? ' selected' : '')}>
      <div className="candidate-main">
        <Checkbox
          aria-label={'对比 ' + key}
          checked={checked}
          disabled={!checked && !selectable}
          onCheckedChange={toggle}
        />
        <button className="candidate-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <span className="candidate-info">
            <small>
              <span className="tabular-nums">{index + 1}</span> {key}
              {feedback === 'read' && <Eye width={13} height={13} aria-label="已读" />}
              {hidden && <EyeOff width={13} height={13} aria-label="已忽略" />}
              {active && <Check width={13} height={13} aria-label="已选择" />}
            </small>
            <strong>{label(issue.title)}</strong>
          </span>
          <span className="score">
            {score(c)}
            {typeof adj === 'number' && <small>AI {signed(adj)}</small>}
          </span>
          <ChevronDown width={14} height={14} className="chevron" />
        </button>
      </div>
      {expanded && (
        <div className="candidate-body stack">
          <p className="prose">
            {label(c.bodyExcerpt)}
            {c.bodyTruncated === true && '…'}
          </p>
          <Ranking candidate={c} />
          <div className="row">
            <Link url={issue.url} />
            <Share
              selection={{
                workflowId: meta.id,
                issue,
                score: score(c),
                body: c.bodyExcerpt,
                reasons: obj(c.recommendation).reasons,
              }}
            />
          </div>
          {canChoose && (
            <div className="row">
              {hidden ? (
                <Button
                  color="primary"
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={() => send('restore')}
                >
                  <ArrowRotateCcw />
                  恢复
                </Button>
              ) : (
                <>
                  <IconButton
                    aria-label="已读"
                    title="标记为已读"
                    disabled={locked || feedback === 'read'}
                    onClick={() => send('read')}
                  >
                    {feedback === 'read' ? <Check /> : <Eye />}
                  </IconButton>
                  <IconButton
                    title="忽略"
                    aria-label="忽略"
                    disabled={locked}
                    onClick={() => send('dismiss')}
                  >
                    <EyeOff />
                  </IconButton>
                  <Button
                    color="primary"
                    size="sm"
                    className="ml-auto"
                    disabled={locked}
                    onClick={() => void ui.submit({ op: 'assess', issue: key })}
                  >
                    选择并评估
                    <ArrowRight />
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function Candidates({ step, meta }: { step: Step; meta: Meta }) {
  const d = obj(step.data.output)
  const items = rows(d.candidates)
  const [keys, setKeys] = useState<string[]>([])
  const [count, setCount] = useState(5)
  const locked = useLocked()
  const ui = useUI()
  const latest = ui.state?.view.nodes.filter((n) => n.kind === 'scout' || n.kind === 'more').at(-1)
  return (
    <div className="stack">
      <Diagnostics data={d} />
      {items.length === 0 && <p>这一轮没有可展示的候选。可以更换关键词或查看筛选依据。</p>}
      {items.length > 1 && (
        <div className="row">
          <small className="inline-flex items-center gap-1">
            <Compare />
            勾选 2–4 项对比
          </small>
          {keys.length > 0 && (
            <Button
              color="secondary"
              variant="ghost"
              size="xs"
              className="ml-auto"
              onClick={() => setKeys([])}
            >
              清除选择 · {keys.length}
            </Button>
          )}
        </div>
      )}
      {keys.length > 1 && (
        <Comparison selected={items.filter((c) => keys.includes(issueKey(obj(c.issue))))} />
      )}
      <div>
        {items.slice(0, count).map((c, i) => {
          const key = issueKey(obj(c.issue))
          const checked = keys.includes(key)
          return (
            <Candidate
              key={key}
              item={c}
              index={i}
              meta={meta}
              checked={checked}
              selectable={keys.length < 4}
              toggle={() => setKeys(checked ? keys.filter((k) => k !== key) : [...keys, key])}
            />
          )
        })}
      </div>
      <div className="row">
        {count < items.length && (
          <Button color="secondary" variant="ghost" size="xs" onClick={() => setCount(items.length)}>
            查看全部 {items.length} 条<ChevronDown />
          </Button>
        )}
        {!!obj(obj(d.diagnostics).search).nextPage &&
          latest?.id === step.id &&
          !ui.frames &&
          ['candidates', 'assessed', 'blocked'].includes(meta.phase) && (
            <Button
              color="secondary"
              variant="ghost"
              size="xs"
              className="ml-auto"
              disabled={locked}
              onClick={() => void ui.submit({ op: 'more' })}
            >
              下一页
              <ArrowRight />
            </Button>
          )}
      </div>
    </div>
  )
}

export function Prepare({
  issue,
  gate,
  mode: initial = 'dispatch',
}: {
  issue: string
  gate: Data
  mode?: string
}) {
  const ui = useUI()
  const [mode, setMode] = useState(initial)
  const [reason, setReason] = useState('')
  const locked = useLocked()
  const blocked = gate.defaultAllowed === false
  if (blocked && gate.bypassAvailable !== true) return null
  return (
    <div className="stack actionbox">
      <SegmentedControl aria-label="执行方式" value={mode} onChange={setMode} pill={false} block size="md">
        <SegmentedControl.Option value="dispatch">
          <span className="inline-flex gap-1 items-center">
            <AgentMode />
            受管执行
          </span>
        </SegmentedControl.Option>
        <SegmentedControl.Option value="session">
          <span className="inline-flex gap-1 items-center">
            <Terminal />
            当前会话
          </span>
        </SegmentedControl.Option>
      </SegmentedControl>
      {mode === 'session' ? (
        <small>准备 CLI 工作区，由当前 Codex 会话继续。</small>
      ) : (
        <small className="inline-flex items-center gap-1">
          准备 <ArrowRight /> 审核 <ArrowRight /> 启动 Worker
        </small>
      )}
      {blocked && (
        <label>
          请求例外的原因
          <Textarea
            maxRows={7}
            autoResize
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="请说明为何仍要继续，由 CLI 再次校验"
          />
        </label>
      )}
      <div className="row">
        <Button
          color="primary"
          size="sm"
          disabled={locked || (blocked && !reason.trim())}
          onClick={() =>
            void ui.submit({
              op: 'prepare',
              mode,
              issue,
              ...(blocked ? { reason, confirm: true } : {}),
            })
          }
        >
          {blocked ? '申请例外并准备' : '准备工作区'}
          <ArrowRight />
        </Button>
      </div>
    </div>
  )
}

export function Assessment({ step, meta, current }: { step: Step; meta: Meta; current: boolean }) {
  const ui = useUI()
  const disabled = useLocked()
  const d = obj(step.data.output)
  const issue = obj(d.issue)
  const key = issueKey(issue)
  const c = obj(d.assessment)
  const comp = obj(c.competition)
  const gate = obj(d.prepareGate)
  const editable = current && !ui.frames && ['assessed', 'blocked', 'candidates'].includes(meta.phase)
  return (
    <div className="stack">
      {label(issue.title) !== meta.title && <strong>{label(issue.title)}</strong>}
      <div className="row issue-stats">
        <Link url={issue.url}>{meta.issue === key ? 'GitHub' : key}</Link>
        <span title="评论" className="inline-flex items-center gap-1">
          <Chat aria-label="评论" />
          {label(issue.totalComments, '0')}
        </span>
        {Array.isArray(issue.assignees) && (
          <span title="指派" className="inline-flex items-center gap-1">
            <Users aria-label="指派" />
            {issue.assignees.length}
          </span>
        )}
        {comp.openPrRefs != null && (
          <span title="开放 PR" className="inline-flex items-center gap-1">
            <PullRequestOpen aria-label="开放 PR" />
            {label(comp.openPrRefs)}
          </span>
        )}
        {issue.locked === true && <Lock width={14} height={14} aria-label="讨论锁定" />}
        <span className="ml-auto inline-flex items-center gap-1">
          <Share
            selection={{
              workflowId: meta.id,
              issue: key,
              title: issue.title,
              assessment: c,
              prepareGate: gate,
            }}
          />
        </span>
      </div>
      {d.reason != null && <p className="warn">{label(d.reason)}</p>}
      {d.assessmentError != null && <p className="warn">{label(d.assessmentError)}</p>}
      <Details title="Issue 原文">
        <p className="prose">{label(issue.body, '未提供正文')}</p>
      </Details>
      <Details title={'讨论 · 第 ' + label(issue.commentsPage, '1') + ' 页'} open={step.kind === 'comments'}>
        {rows(issue.comments).map((comment) => (
          <div className="comment" key={label(comment.id)}>
            <strong>{label(comment.author, 'GitHub')}</strong>{' '}
            <small>{label(comment.createdAt).slice(0, 10)}</small>
            <p className="prose">{label(comment.body)}</p>
          </div>
        ))}
        {!rows(issue.comments).length && <small>本页没有评论</small>}
        {!!issue.nextCommentsPage && editable && (
          <Button
            color="secondary"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => void ui.submit({ op: 'comments' })}
          >
            继续读取讨论
            <ArrowRight />
          </Button>
        )}
      </Details>
      <Details title="参与情况">
        <Facts
          items={{
            状态: label(issue.state),
            已分配: symbols(issue.assignees) || '无',
            讨论锁定: issue.locked === true ? '是' : '否',
            竞争情况: label(comp.competitionBand),
            '开放 PR': label(comp.openPrRefs),
            认领留言: d.availability ? '' : label(comp.claimComments),
            正在处理: d.availability ? '' : label(comp.workingComments),
          }}
        />
        <Availability data={obj(d.availability)} />
        {!!d.competition && !d.availability && <Code value={d.competition} />}
      </Details>
      {!!d.assessment && (
        <Details title={'评分依据 · ' + score(c)}>
          <Ranking candidate={c} />
        </Details>
      )}
      <Bullets items={d.issueWarnings} />
      <Bullets items={d.warnings} />
      {d.prepareGate != null && (
        <div className={gate.defaultAllowed ? 'gate' : 'gate warn'}>
          <strong className="inline-flex items-center gap-1">
            {gate.defaultAllowed ? <CheckCircle className="success-icon" /> : <ExclamationMarkCircle />}
            {gate.defaultAllowed ? '可以准备工作区' : '准备条件未通过'}
          </strong>
          <Bullets items={gate.reasons} />
        </div>
      )}
      {editable && !!d.assessment && <Prepare issue={key} gate={gate} />}
      {editable && !d.assessment && (
        <Button
          color="primary"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => void ui.submit({ op: 'assess', issue: key })}
        >
          重新评估
        </Button>
      )}
    </div>
  )
}
