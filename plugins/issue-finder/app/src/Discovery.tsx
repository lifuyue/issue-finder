import { useState } from 'react'
import { ArrowRight, Check, ChevronDown, Columns2, Eye, EyeOff, RotateCcw } from 'lucide-react'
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

export function Ranking({ candidate: c }: { candidate: Data }) {
  const rec = obj(c.recommendation)
  const decision = obj(rec.decision)
  const scores = obj(decision.scores)
  const ranks = obj(c.gates)
  const evidence = Object.entries(gates).filter(([k]) => !!ranks[k])
  return (
    <div className="stack">
      <Facts
        items={{
          分类: category(c.category),
          基础分: label(rec.baseRankScore ?? c.rankScore),
          ...namedValues(rec, factors),
          'AI 调整': typeof decision.adjustment === 'number' ? signed(decision.adjustment) : '',
          最终分: score(c),
          原排名: label(rec.originalRank),
          排名变化: label(rec.rankChange),
        }}
      />
      <Bullets items={rec.reasons} />
      <Details title="本地评分与门槛">
        <Facts items={namedValues(obj(c.scores), localLabels)} />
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
              ...namedValues(scores, modelLabels),
              偏好复核: review(decision.review),
              召回: decision.recovered === true ? '已恢复候选' : '',
            }}
          />
          {!!scores.availability && (
            <Details title="参与状态与判断依据">
              <small>参与状态分布（%）</small>
              <Facts items={namedValues(obj(scores.availability), availability)} />
              <small>各项独立信号（0–100）</small>
              <Facts items={namedValues(scores, intentLabels)} />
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
      <div className="table" tabIndex={0}>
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
                    <td key={issueKey(obj(c.issue))}>{read(c) || '—'}</td>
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
  const excluded = rows(search.diagnosticCandidates)
  const hasAI = !!diagnostics.assistance
  return (
    <div className="stack">
      <div className="stats">
        {d.discoveryCount != null && (
          <span>
            发现 <b>{label(d.discoveryCount)}</b>
          </span>
        )}
        {d.filteredCount != null && (
          <span>
            已过滤 <b>{label(d.filteredCount)}</b>
          </span>
        )}
        {hasAI && (
          <span>
            Luna 打分 <b>{label(ai.scored)}</b>
          </span>
        )}
        <span>
          候选 <b>{rows(d.candidates).length}</b>
        </span>
      </div>
      {d.anonymous === true && (
        <p className="muted">
          未登录 GitHub。已限制单次搜索量，为评估和准备留出请求额度。可使用 gh auth login 登录。
        </p>
      )}
      <Bullets items={diagnostics.stageErrors} />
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
        <input
          type="checkbox"
          aria-label={'对比 ' + key}
          checked={checked}
          disabled={!checked && !selectable}
          onChange={toggle}
        />
        <button className="candidate-title" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <span className="candidate-info">
            <small>
              <span className="num">{index + 1}</span> {key}
              {feedback === 'read' && ' · 已读'}
              {hidden && ' · 已忽略'}
              {active && ' · 已选择'}
            </small>
            <strong>{label(issue.title)}</strong>
          </span>
          <span className="score">
            {score(c)}
            {typeof adj === 'number' && <small>AI {signed(adj)}</small>}
          </span>
          <ChevronDown size={14} className="chevron" />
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
                <button className="secondary" disabled={locked} onClick={() => send('restore')}>
                  <RotateCcw />
                  恢复
                </button>
              ) : (
                <>
                  <button
                    className="subtle"
                    disabled={locked || feedback === 'read'}
                    onClick={() => send('read')}
                  >
                    {feedback === 'read' ? <Check /> : <Eye />}已读
                  </button>
                  <button className="subtle" disabled={locked} onClick={() => send('dismiss')}>
                    <EyeOff />
                    忽略
                  </button>
                  <button
                    className="primary push"
                    disabled={locked}
                    onClick={() => void ui.submit({ op: 'assess', issue: key })}
                  >
                    选择并评估
                    <ArrowRight />
                  </button>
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
          <small className="inline">
            <Columns2 />
            勾选 2–4 项对比
          </small>
          {keys.length > 0 && (
            <button className="link push" onClick={() => setKeys([])}>
              清除选择 · {keys.length}
            </button>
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
          <button className="link" onClick={() => setCount(items.length)}>
            查看全部 {items.length} 条<ChevronDown />
          </button>
        )}
        {!!obj(obj(d.diagnostics).search).nextPage &&
          latest?.id === step.id &&
          !ui.frames &&
          ['candidates', 'assessed', 'blocked'].includes(meta.phase) && (
            <button className="link push" disabled={locked} onClick={() => void ui.submit({ op: 'more' })}>
              下一页
              <ArrowRight />
            </button>
          )}
      </div>
    </div>
  )
}

function Prepare({ issue, gate }: { issue: string; gate: Data }) {
  const ui = useUI()
  const [mode, setMode] = useState('dispatch')
  const [reason, setReason] = useState('')
  const [checkout, setCheckout] = useState('')
  const locked = useLocked()
  const blocked = gate.defaultAllowed !== true
  if (blocked && gate.bypassAvailable !== true) return null
  return (
    <div className="stack actionbox">
      <h3>选择执行方式</h3>
      <div className="segmented">
        <button aria-pressed={mode === 'dispatch'} onClick={() => setMode('dispatch')}>
          受管执行
        </button>
        <button aria-pressed={mode === 'session'} onClick={() => setMode('session')}>
          当前会话
        </button>
      </div>
      {mode === 'session' ? (
        <>
          <small>为当前 Codex 会话准备工作区。可读取文件变化和检查结果。</small>
          <input
            aria-label="本地仓库路径"
            placeholder="已有仓库的绝对路径（可选）"
            value={checkout}
            onChange={(e) => setCheckout(e.target.value)}
          />
        </>
      ) : (
        <small>准备工作区后先审核任务包，再批准启动独立 Worker。</small>
      )}
      {blocked && (
        <label>
          请求例外的原因
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="请说明为何仍要继续，由 CLI 再次校验"
          />
        </label>
      )}
      <div className="row">
        <button
          className="primary"
          disabled={locked || (blocked && !reason.trim())}
          onClick={() =>
            void ui.submit({
              op: 'prepare',
              mode,
              issue,
              ...(mode === 'session' ? { checkout } : {}),
              ...(blocked ? { reason, confirm: true } : {}),
            })
          }
        >
          {blocked ? '申请例外并准备' : '准备工作区'}
          <ArrowRight />
        </button>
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
      <strong>{label(issue.title)}</strong>
      <div className="row">
        <Link url={issue.url}>{key}</Link>
        <small>
          {label(issue.state)} · {label(issue.totalComments, '0')} 条评论
        </small>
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
          <button className="link" disabled={disabled} onClick={() => void ui.submit({ op: 'comments' })}>
            继续读取讨论
            <ArrowRight />
          </button>
        )}
      </Details>
      <Facts
        items={{
          已分配: symbols(issue.assignees) || '无',
          讨论锁定: issue.locked === true ? '是' : '否',
          竞争情况: label(comp.competitionBand),
          '开放 PR': label(comp.openPrRefs),
          认领留言: label(comp.claimComments),
          正在处理: label(comp.workingComments),
        }}
      />
      {!!d.assessment && (
        <Details title={'评分依据 · ' + score(c)}>
          <Ranking candidate={c} />
        </Details>
      )}
      {!!d.competition && (
        <Details title="参与者与相关变更">
          <Code value={d.competition} />
        </Details>
      )}
      <Bullets items={d.warnings} />
      {d.prepareGate != null && (
        <div className={gate.defaultAllowed ? 'gate' : 'gate warn'}>
          <strong>{gate.defaultAllowed ? '可以准备工作区' : '准备条件未通过'}</strong>
          <Bullets items={gate.reasons} />
        </div>
      )}
      <div className="row">
        <Share
          selection={{
            workflowId: meta.id,
            issue: key,
            title: issue.title,
            assessment: c,
            prepareGate: gate,
          }}
        />
      </div>
      {editable && !!d.prepareGate && <Prepare issue={key} gate={gate} />}
      {editable && !d.prepareGate && (
        <button
          className="secondary"
          disabled={disabled}
          onClick={() => void ui.submit({ op: 'assess', issue: key })}
        >
          重新评估
        </button>
      )}
    </div>
  )
}
