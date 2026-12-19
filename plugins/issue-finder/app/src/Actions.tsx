import { RadioGroup } from '@openai/apps-sdk-ui/components/RadioGroup'
import { Textarea } from '@openai/apps-sdk-ui/components/Textarea'
import { Input } from '@openai/apps-sdk-ui/components/Input'
import { Button } from '@openai/apps-sdk-ui/components/Button'
import { useState } from 'react'
import {
  ArrowRight,
  Check,
  ArrowCurvedLeft,
  Branch,
  Clock,
  Folder,
  Globe,
  GlobeOffRealTimeSearch,
  LockKeyHole,
  EditPencil,
  Agent,
  Stack,
  ArrowRotateCcw,
  ArrowUp,
  X,
} from '@openai/apps-sdk-ui/components/Icon'
import { Bullets, Code, Confirm, Details, Facts, Mark, Share, symbols, useLocked, useUI } from './common'
import { displayPhase, label, lines, obj, rows, type Data, type Meta, type Step } from './protocol'

function Workspace({ path, branch }: { path: string; branch: string }) {
  if (!path && !branch) return null
  return (
    <details className="workspace">
      <summary>
        <Folder width={16} height={16} />
        <span className="truncate" title={path}>
          {path.split('/').filter(Boolean).at(-1) || path}
        </span>
        {branch && (
          <>
            <Branch width={15} height={15} />
            <span title={branch} className="truncate">
              {branch}
            </span>
          </>
        )}
      </summary>
      <p className="font-mono text-xs">{path}</p>
      {branch && <p className="font-mono text-xs">{branch}</p>}
    </details>
  )
}

function Permissions({ data }: { data: Data }) {
  const r = obj(data.runtimePolicy)
  const write = r.sandbox === 'workspaceWrite'
  const Access = write ? EditPencil : LockKeyHole
  const Network = r.networkAccess ? Globe : GlobeOffRealTimeSearch
  return (
    <div className="scope row">
      {!!r.sandbox && (
        <span className="inline-flex items-center gap-1">
          <Access />
          {write ? '工作区可写' : label(r.sandbox)}
        </span>
      )}
      {r.networkAccess != null && (
        <span className="inline-flex items-center gap-1">
          <Network />
          {r.networkAccess ? '允许联网' : '网络受限'}
        </span>
      )}
      {typeof r.maxTimeSeconds === 'number' && (
        <span className="inline-flex items-center gap-1" title="运行时限">
          <Clock />
          {r.maxTimeSeconds % 60 ? r.maxTimeSeconds + ' 秒' : r.maxTimeSeconds / 60 + ' 分钟'}
        </span>
      )}
      {r.maxAttempts != null && (
        <span className="inline-flex items-center gap-1" title="尝试上限">
          <ArrowRotateCcw />
          最多 {label(r.maxAttempts)} 次
        </span>
      )}
    </div>
  )
}

export function Review({ step, meta, taskPackage }: { step: Step; meta: Meta; taskPackage?: Data }) {
  const ui = useUI()
  const locked = useLocked()
  const d = step.data
  const workspace = obj(d.workspace)
  const task = obj(d.instructions)
  const review = d.type === 'issue_review'
  const [reason, setReason] = useState('')
  const [reject, showReject] = useState(false)
  const actionable =
    step.status === 'needs_input' && !ui.frames && meta.phase === (review ? 'review' : 'proposed')
  return (
    <div className="stack">
      {!!task.goal && <p>{label(task.goal)}</p>}
      <Workspace
        path={label(workspace.path ?? meta.workspace)}
        branch={label(workspace.branch ?? obj(taskPackage?.workspace).branch)}
      />
      {workspace.dirty === true && <p className="warn">工作区有未提交的变更</p>}
      {!!taskPackage && <Permissions data={taskPackage} />}
      {!review && (
        <p className="inline-flex items-center gap-1 muted" title={label(d.selectedThreadId)}>
          <Agent />
          {[
            label(d.agentId),
            d.selectedThreadId ? '继续原线程' : d.executionMode === 'start_thread' ? '新建线程' : '',
            '发布需另行确认',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      <Details title={review ? '约束与交付' : '审批原文'}>
        <p className="prose">{label(d.prompt)}</p>
        {!!d.selectedThreadId && <Facts items={{ 线程: label(d.selectedThreadId) }} />}
        <Bullets items={task.constraints} />
        <Bullets items={task.expected_output} />
        {!actionable && <small>{displayPhase(label(d.decision))}</small>}
      </Details>
      {actionable &&
        (!reject ? (
          <div className="row">
            <Button
              color="primary"
              size="sm"
              disabled={locked}
              onClick={() => void ui.submit({ op: review ? 'review' : 'approve' })}
            >
              <Check />
              {review ? '批准任务包' : '批准并启动'}
            </Button>
            <Button
              color="primary"
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={() => showReject(true)}
            >
              <X />
              拒绝
            </Button>
          </div>
        ) : (
          <div className="stack">
            {review && (
              <Textarea
                rows={2}
                autoResize
                maxRows={7}
                aria-label="拒绝原因"
                placeholder="说明拒绝原因（可选）"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
            <div className="row">
              <Button
                color="danger"
                variant="outline"
                size="sm"
                disabled={locked}
                onClick={() => void ui.submit({ op: review ? 'rejectReview' : 'reject', reason })}
              >
                确认拒绝
              </Button>
              <Button color="secondary" variant="ghost" size="sm" onClick={() => showReject(false)}>
                取消
              </Button>
            </div>
          </div>
        ))}
    </div>
  )
}

export function Package({ data: d }: { data: Data }) {
  const ws = obj(d.workspace)
  const runtime = obj(d.runtimePolicy)
  const rules = obj(d.constraints)
  return (
    <div className="stack">
      <p>{label(obj(d.goal).objective)}</p>
      <Facts
        items={{
          工作区: label(ws.path),
          分支: label(ws.branch),
          执行权限: label(runtime.sandbox),
          网络: runtime.networkAccess == null ? '' : runtime.networkAccess ? '可访问' : '受限',
          尝试上限: label(runtime.maxAttempts),
          时限: runtime.maxTimeSeconds == null ? '' : label(runtime.maxTimeSeconds) + ' 秒',
          'Token 预算': label(runtime.tokenBudget),
        }}
      />
      <h3>验收条件</h3>
      <Bullets items={d.successCriteria} />
      {!!d.contextSnapshot && (
        <Details title="上下文快照">
          <Facts
            items={{
              快照: label(obj(d.contextSnapshot).snapshotId),
              入口: label(obj(d.contextSnapshot).entryArtifactId),
              关联材料: symbols(obj(d.contextSnapshot).initialArtifactIds),
            }}
          />
        </Details>
      )}
      <Details title="操作约束">
        <Bullets items={rules.instructions} />
        <Bullets items={rules.forbiddenActions} />
        <Code value={d.interactionPolicy} />
      </Details>
    </div>
  )
}

function Questions({ request }: { request: Data }) {
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const locked = useLocked()
  const ui = useUI()
  const questions = rows(obj(request.data).questions)
  const answer = request.kind === 'answer'
  const unsupported = questions.some((q) => q.isSecret === true)
  if (unsupported) return <p className="warn">需要保密输入，请在原生客户端处理。</p>
  const valid = answer
    ? !!answers.answer?.trim()
    : questions.length > 0 && questions.every((q) => !!answers[label(q.id)]?.trim())
  const respond = () => {
    if (valid)
      void ui.submit({
        op: 'respond',
        pendingId: request.id,
        ...(answer ? { answer: answers.answer } : { answers }),
      })
  }
  return (
    <div className="stack">
      {answer ? (
        <Textarea
          rows={2}
          autoResize
          maxRows={7}
          placeholder="输入答复…"
          aria-label="答复"
          value={answers.answer ?? ''}
          onChange={(e) => setAnswers({ answer: e.target.value })}
        />
      ) : (
        questions.map((q) => {
          const id = label(q.id)
          const options = rows(q.options)
          const value = answers[id] ?? ''
          const update = (v: string) => setAnswers({ ...answers, [id]: v })
          return (
            <fieldset className="stack" key={id}>
              <legend className="sr-only">{label(q.header)}</legend>
              <p>{label(q.question)}</p>
              {options.length > 0 && (
                <RadioGroup
                  aria-label={label(q.header, label(q.question))}
                  name={id}
                  value={value}
                  onChange={update}
                >
                  {options.map((option) => (
                    <RadioGroup.Item key={label(option.label)} value={label(option.label)} block>
                      <span className="flex flex-col">
                        {label(option.label)}
                        {!!option.description && <small>{label(option.description)}</small>}
                      </span>
                    </RadioGroup.Item>
                  ))}
                </RadioGroup>
              )}
              {(!options.length || q.isOther === true) && (
                <Input
                  size="lg"
                  aria-label={label(q.header, '答复')}
                  value={value}
                  onChange={(e) => update(e.target.value)}
                  placeholder="输入答复…"
                />
              )}
            </fieldset>
          )
        })
      )}
      <div className="row">
        <Button color="primary" size="sm" onClick={respond} disabled={!valid || locked}>
          提交答复
          <ArrowCurvedLeft />
        </Button>
      </div>
    </div>
  )
}

export function Request({ step, meta }: { step: Step; meta: Meta }) {
  const { frames, submit } = useUI()
  const locked = useLocked()
  const r = step.data
  const d = obj(r.data)
  const args = obj(d.arguments)
  const permission = r.kind === 'permissions'
  const question = r.kind === 'questions' || r.kind === 'answer'
  const supported = ['approval', 'permissions', 'workerTool', 'elicitation'].includes(label(r.kind))
  const active = step.status === 'needs_input' && !frames && meta.pending.some((p) => p.id === r.id)
  const reply = (decision: string) => void submit({ op: 'respond', pendingId: r.id, decision })
  const available = Array.isArray(d.availableDecisions) ? d.availableDecisions : null
  return (
    <div className="stack">
      {r.kind === 'workerTool' ? (
        <>
          <p className="inline-flex items-center gap-1">
            <Stack />
            {label(d.server)} / {label(d.tool)}{' '}
            {args.section && typeof args.section === 'string' ? ' · ' + args.section : ''}
          </p>
          {!!args.summary && <p className="prose">{label(args.summary)}</p>}
          {!!args.changedFiles && <Bullets items={args.changedFiles} />}
          {!!args.validation && <Checks items={args.validation} />}
          {!!args.failureReason && <p className="warn">{label(args.failureReason)}</p>}
          <Bullets items={args.residualRisks} />
          <Details title="工具参数">
            <p>{label(d.message)}</p>
            <Code value={args} />
          </Details>
        </>
      ) : (
        <>
          {!!(d.message || d.reason || d.failureReason || d.summary) && (
            <p>{label(d.message ?? d.reason ?? d.failureReason ?? d.summary)}</p>
          )}
          {!!d.command && <Code value={d.command} />}
          <Facts
            items={{
              目录: label(d.cwd),
              写入范围: label(d.grantRoot),
              工具: label(d.tool),
              区段: label(args.section),
              结果: label(args.summary),
            }}
          />
          {[d.permissions, d.additionalPermissions, d.networkApprovalContext, d.arguments].map((v, i) =>
            v != null ? <Code key={i} value={v} /> : null,
          )}
          {!question && !supported && <small>{label(r.method)}</small>}
        </>
      )}
      {r.redacted === true && <p className="warn">部分内容已隐藏，无法在此批准。</p>}
      {active && question ? (
        <Questions request={r} />
      ) : active && supported ? (
        <div className="row">
          {r.kind !== 'elicitation' && (!available || available.includes('accept')) && (
            <Button
              color="primary"
              size="sm"
              disabled={locked || !!r.redacted}
              onClick={() => reply('accept')}
            >
              <Check />
              {permission ? '本轮允许' : '仅本次允许'}
            </Button>
          )}
          {(!available || available.includes('decline')) && (
            <Button
              color="primary"
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={() => reply('decline')}
            >
              <X />
              拒绝
            </Button>
          )}
        </div>
      ) : active ? (
        <small>该请求需在原生客户端处理。</small>
      ) : step.status !== 'needs_input' ? (
        <small>{displayPhase(step.status)}</small>
      ) : null}
      {active && r.kind === 'elicitation' && <p>此服务的表单需要在原生客户端确认。</p>}
      {!active &&
        rows(d.questions).map((q, i) => (
          <div key={i} className="stack">
            <p>{label(q.question)}</p>
            <div className="choices">
              {rows(q.options).map((o, i) => (
                <div className="choice" key={i}>
                  <span>
                    {label(o.label)}
                    <small>{label(o.description)}</small>
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
    </div>
  )
}

export function Publication({ step, meta }: { step: Step; meta: Meta }) {
  const ui = useUI()
  const locked = useLocked()
  const d = step.data
  const failed = d.status === 'failed'
  const active = !ui.frames && meta.github?.status === d.status && meta.github?.body === d.body
  return (
    <div className="stack">
      <strong>
        {meta.issue} · {displayPhase(label(d.status))}
      </strong>
      {!!d.body && <p className="prose comment-body">{label(d.body)}</p>}
      {d.reason === 'missing_suggested_github_reply' ? (
        <p>Worker 没有建议发布的回复。执行摘要仅保存在本地。</p>
      ) : (
        <>
          <Bullets items={d.reasons} />
          {d.reason != null && <small>{label(d.reason)}</small>}
        </>
      )}
      {d.commentId != null && <small>评论 ID {label(d.commentId)}</small>}
      {d.error != null && <p className="warn">{label(d.error)}</p>}
      {d.redacted === true && <p className="warn">预览有隐藏内容，不能批准或发布。</p>}
      {active && d.status === 'draft' && (
        <>
          <small>批准后仍需单独确认发布。</small>
          <div className="row">
            <Button
              color="primary"
              size="sm"
              disabled={locked || !!d.redacted}
              onClick={() => void ui.submit({ op: 'approveComment' })}
            >
              批准草稿
            </Button>
            <Button
              color="primary"
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={() => void ui.submit({ op: 'rejectComment' })}
            >
              拒绝
            </Button>
          </div>
        </>
      )}
      {active && (d.status === 'approved' || failed) && (
        <div className="row">
          <Confirm
            key={meta.version}
            title={failed ? '重试发布' : '发布评论'}
            disabled={locked || !!d.redacted}
            description={
              '将以上内容发布到 GitHub 的 ' +
              meta.issue +
              '。' +
              (failed ? '请先确认 GitHub 上没有相同评论，避免重复。' : '')
            }
            action={() => void ui.submit({ op: failed ? 'retryPost' : 'post', confirm: true })}
          />
        </div>
      )}
    </div>
  )
}

export const checkLabels: Record<string, string> = {
  provenance: '任务与上下文一致',
  changed_files: '文件变更记录',
  success_criteria: '验收条件',
  validation: '验证结果',
  command_events: '命令执行记录',
}

export function Checks({ items }: { items: unknown }) {
  return (
    <div className="checks">
      {rows(items).map((entry, i) => {
        const ok = entry.passed ?? entry.satisfied ?? (entry.exitCode === 0 && !entry.timedOut)
        const evidence = entry.evidence ?? entry.outputTail ?? entry.detail
        const cmd = label(
          entry.command ?? checkLabels[label(entry.name)] ?? entry.name ?? entry.criterion,
          lines(entry.argv).join(' '),
        )
        return (
          <div className="check-row" key={i}>
            <Mark status={ok ? 'completed' : 'failed'} />
            <div>
              <span>{cmd}</span> {entry.exitCode != null && <small>exit {label(entry.exitCode)}</small>}
              {entry.timedOut === true && <small>超时</small>}
              {!!evidence && lines(evidence).length > 0 && (
                <Details title="证据">
                  <Code value={Array.isArray(evidence) ? lines(evidence).join('\n') : evidence} />
                </Details>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function Session({ data: d }: { data: Data }) {
  const workspace = obj(d.workspace)
  const changes = obj(d.changes)
  const result = obj(d.lastResult)
  return (
    <div className="stack">
      <Workspace path={label(workspace.path)} branch={label(workspace.branch)} />
      <Facts
        items={{
          状态: displayPhase(label(d.status)),
          已修改: symbols(changes.changedFiles),
          已暂存: symbols(changes.stagedFiles),
          未跟踪: symbols(changes.untrackedFiles),
        }}
      />
      <Code value={changes.diffStat} />
      {d.lastResult != null && (
        <>
          <h3>最近一次检查</h3>
          {d.status === 'in_progress' && <p className="warn">文件状态已改变，之前的检查只供参考。</p>}
          <p>{label(result.summary)}</p>
          <Checks items={result.checks} />
        </>
      )}
      <Bullets items={d.warnings} />
      <div className="row session-share">
        <Share selection={{ workspace, taskId: d.taskId, changes, summary: result.summary }} />
      </div>
    </div>
  )
}

export function Controls({ meta: m }: { meta: Meta }) {
  const ui = useUI()
  const locked = useLocked()
  const [message, setMessage] = useState('')
  const [open, setOpen] = useState(false)
  if (ui.frames) return null
  const act = (op: string, extra: Data = {}) => void ui.submit({ op, ...extra })
  if (m.phase === 'session')
    return (
      <div className="actionbox stack">
        <div className="row">
          <Button
            color="primary"
            variant="outline"
            size="sm"
            disabled={locked}
            onClick={() => act('session')}
          >
            <ArrowRotateCcw />
            读取工作区状态
          </Button>
        </div>
      </div>
    )
  const phase = m.phase
  if (phase === 'superseded')
    return <p className="warn actionbox">任务包已更新。请从历史记录打开最新的审核请求。</p>
  if (phase === 'reviewed' || phase === 'prepared' || phase === 'approved')
    return (
      <div className="row actionbox">
        <Button
          color="primary"
          size="sm"
          disabled={locked}
          onClick={() => act(phase === 'reviewed' ? 'propose' : phase === 'prepared' ? 'import' : 'execute')}
        >
          {phase === 'reviewed' ? '创建新提案' : phase === 'prepared' ? '导入审核' : '启动已批准的任务'}
          <ArrowRight />
        </Button>
      </div>
    )
  if (['running', 'needs_user'].includes(phase) && m.turnId) {
    const activeTurn = ui.state?.view.nodes.find((n) => n.id === 'turn-' + m.turnId)
    if (activeTurn && activeTurn.status !== 'running') return null
    return (
      <div className="control stack">
        {open && (
          <Textarea
            rows={2}
            autoResize
            maxRows={7}
            autoFocus
            placeholder="只补充当前轮次所需的信息…"
            aria-label="补充指令"
            value={message}
            maxLength={2000}
            onChange={(e) => setMessage(e.target.value)}
          />
        )}
        <div className="row">
          {open ? (
            <>
              <Button
                color="primary"
                size="sm"
                disabled={locked || !message.trim()}
                onClick={() => {
                  act('steer', { message })
                  setOpen(false)
                  setMessage('')
                }}
              >
                <ArrowUp />
                发送指令
              </Button>
              <Button color="secondary" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                取消
              </Button>
            </>
          ) : (
            <Button
              color="primary"
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={() => setOpen(true)}
            >
              <ArrowCurvedLeft />
              补充指令
            </Button>
          )}
          <div className="ml-auto">
            <Confirm
              title="中断"
              danger
              disabled={locked}
              description="请求 Worker 停止当前轮次。已经写入的文件会保留。"
              action={() => act('interrupt', { confirm: true })}
            />
          </div>
        </div>
      </div>
    )
  }
  const retry =
    !!m.runId && ['failed', 'partial', 'cancelled', 'rejected', 'unconfirmed', 'disconnected'].includes(phase)
  if (!retry && (!m.outcome || m.github)) return null
  return (
    <div className="stack actionbox">
      {retry && (
        <div className="row">
          <Confirm
            title="重新提请执行"
            disabled={locked}
            description="请先核对工作区并确认旧 Worker 已停止。将保留本次记录，并为同一任务包创建需要重新审批的提案。"
            action={() => act('retry', { confirm: true })}
          />
        </div>
      )}
      <div className="row">
        {!!m.outcome && !m.github && (
          <Button color="primary" variant="outline" size="sm" disabled={locked} onClick={() => act('draft')}>
            生成评论草稿
          </Button>
        )}
      </div>
    </div>
  )
}
