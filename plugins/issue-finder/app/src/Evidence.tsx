import { Button } from '@openai/apps-sdk-ui/components/Button'
import { ChevronDown, ChevronRight, ArrowRotateCcw } from '@openai/apps-sdk-ui/components/Icon'
import { parsePatch } from './diff'
import { Assessment, Candidates, Prepare } from './Discovery'
import { Checks, Package, Publication, Request, Review, Session } from './Actions'
import { Bullets, Code, Details, Facts, Mark, Share, symbols, useUI } from './common'
import { displayPhase, label, obj, rows, seconds, time, type Data, type Step, type View } from './protocol'

function Result({ view, step }: { view: View; step: Step }) {
  const data = step.data
  const verify = view.nodes.find((n) => n.id === data.resultId)?.data
  const evaluation = view.nodes.find((n) => n.id === data.evaluationId)?.data
  return (
    <div className="stack">
      <strong>{displayPhase(label(data.status))}</strong>
      {verify && <p className="prose">{label(verify.summary)}</p>}
      <Facts
        items={{
          验收结果: displayPhase(label(data.validation)),
          尝试: label(data.attempt),
          文件变更: symbols(verify?.changedFiles),
          失败类别: label(data.failureClass),
        }}
      />
      {data.detail != null && <p className="prose">{label(data.detail)}</p>}
      {verify && (
        <>
          <Checks items={verify.validation} />
          <Bullets items={verify.residualRisks} />
          {!!verify.suggestedGitHubReply && (
            <Details title="建议回复">
              <p className="prose">{label(verify.suggestedGitHubReply)}</p>
            </Details>
          )}
        </>
      )}
      {evaluation && (
        <Details title="验收报告">
          <Checks items={evaluation.checks} />
          <Bullets items={evaluation.feedback} />
        </Details>
      )}
      <Details title="结果记录">
        <Code value={data} />
      </Details>
    </div>
  )
}

export function DiffCount({ diff }: { diff: unknown }) {
  const { counts } = parsePatch(label(diff))
  if (!counts) return null
  const { added: additions, removed: removals } = counts
  return (
    <small className="tabular-nums count">
      <span>+{additions}</span> <span>−{removals}</span>
    </small>
  )
}

function Command({ data: d }: { data: Data }) {
  const stats = [
    d.exitCode != null ? 'exit ' + label(d.exitCode) : '',
    typeof d.durationMs === 'number' ? seconds(d.durationMs) : '',
  ].filter(Boolean)
  return (
    <>
      <Code value={d.command} />
      <Code value={d.aggregatedOutput || d.log} />
      <small>{stats.join(' · ')}</small>
      {!!d.cwd && (
        <Details title="工作目录">
          <p className="font-mono text-xs">{label(d.cwd)}</p>
        </Details>
      )}
    </>
  )
}

export function StepLabel({ step: n, view }: { step: Step; view: View }) {
  const d = n.data
  const input = obj(d.input)
  const out = obj(d.output)
  let title = n.label
  if (n.kind === 'prepareEvent')
    title =
      (
        {
          prepare_started: '开始准备',
          workspace_prepared: '工作区就绪',
          prepare_completed: '准备完成',
          prepare_failed: '准备失败',
          handoff_written: '已写入交接文件',
          context_pack_written: '已生成上下文',
          probe_started: '检查项目环境',
          probe_completed: '环境检查',
          agent_policy_written: '已保存执行策略',
          probe_written: '已保存环境检查',
          prepare_needs_user: '需要核对工作区',
          prepare_gate_bypassed: '已记录例外原因',
        } as Record<string, string>
      )[title] ?? title
  if (n.kind === 'command') title = title.replace(/^\/[\w/]+sh -lc (['"])(.*)\1$/, '$2')
  if (n.kind === 'message') title = label(d.text || d.log, title)
  if (n.kind === 'request' && obj(d.data).tool && n.parentId?.startsWith('turn-'))
    title = label(obj(d.data).tool) + ' · ' + title
  let detail = ''
  if (n.kind === 'prepareEvent') detail = label(d.probe ?? d.branch)
  if (n.kind === 'tool' && d.server === 'issue_finder') {
    if (d.tool === 'read_context') {
      title = '读取任务上下文'
      detail =
        (
          {
            entry: '入口',
            issue: 'Issue',
            repo: '仓库',
            safety: '安全限制',
            probe: '环境检查',
            validation: '验证方式',
            agent_policy: '执行策略',
          } as Record<string, string>
        )[label(d.section)] ?? label(d.section)
    }
    if (d.tool === 'submit_result') title = '提交验证证据'
  }
  if (n.kind === 'assess') detail = label(input.issue)
  if (n.kind === 'files')
    detail = rows(d.changes)
      .map((c) => label(c.path).split('/').at(-1))
      .join(', ')
  if (n.kind === 'scout' && out.candidates) detail = rows(out.candidates).length + ' 个候选'
  if (n.kind === 'evaluate') detail = n.status === 'resolved' ? '已处理' : displayPhase(label(d.disposition))
  if (n.kind === 'github') detail = displayPhase(label(d.status))
  if (n.kind === 'turn' && typeof d.attempt === 'number' && d.attempt > 1) {
    const previous = d.attempt - 1
    if (
      view.nodes.some(
        (node) =>
          node.kind === 'evaluate' &&
          node.data.attempt === previous &&
          node.data.disposition === 'needs_user',
      )
    )
      title = '答复后继续 · 第 ' + d.attempt + ' 次尝试'
  }
  if (n.kind === 'turn' && n.status === 'completed') detail = '轮次结束'
  if (n.kind === 'approval' && n.status === 'completed') detail = '已批准'
  if (n.kind === 'feedback') detail = label(input.issue)
  if (n.kind === 'respond')
    detail = input.decision === 'accept' ? '允许' : input.decision === 'decline' ? '拒绝' : '回答'
  if (n.status === 'expired') detail = '已失效'
  return (
    <span className={'step-label ' + n.kind}>
      <span className="truncate">{title}</span>
      {detail && <small className="truncate">{detail}</small>}
      {n.kind === 'diff' && <DiffCount diff={d.diff} />}
    </span>
  )
}

export function Body({ step: n, view, current }: { step: Step; view: View; current: boolean }) {
  const meta = view.meta
  const d = n.data
  const output = obj(d.output)
  const input = obj(d.input)
  const ui = useUI()
  if (output.error)
    return (
      <div className="stack">
        <p className="prose warn">{label(output.error)}</p>
        {/rate.limit|api budget/i.test(label(output.error)) && (
          <p className="muted">GitHub 请求受限。请稍后重试，或先用 gh auth login 登录。</p>
        )}
        {current && n.kind === 'prepare' && !ui.frames && (
          <Button
            color="primary"
            variant="outline"
            size="sm"
            disabled={ui.sending || meta.busy}
            onClick={() => void ui.submit({ op: 'assess', issue: meta.issue })}
          >
            重新评估
          </Button>
        )}
        {!!Object.keys(input).length && (
          <Details title="本次输入">
            <Code value={input} />
          </Details>
        )}
        {!ui.frames &&
          ['idle', 'assessed', 'blocked', 'candidates'].includes(meta.phase) &&
          ['scout', 'assess', 'comments', 'more'].includes(n.kind) && (
            <div>
              <Button
                color="primary"
                variant="outline"
                size="sm"
                disabled={ui.sending || meta.busy}
                onClick={() => void ui.submit({ ...input, op: n.kind })}
              >
                <ArrowRotateCcw />
                重试
              </Button>
            </div>
          )}
      </div>
    )
  if (n.status === 'running' && d.input != null)
    return (
      <div className="muted">
        {label(input.query || input.issue || input.repo || input.message, '正在等待工具返回…')}
      </div>
    )
  switch (n.kind) {
    case 'scout':
    case 'more':
      return <Candidates step={n} meta={meta} />
    case 'assess':
    case 'comments':
      return <Assessment step={n} meta={meta} current={current} />
    case 'prepare':
    case 'session':
      return output.workspace ? (
        <Session data={output} />
      ) : (
        <>
          <Facts
            items={{
              交接记录: label(output.inboxId),
              就绪分: label(obj(output.readiness).score),
              结果: displayPhase(label(output.status)),
            }}
          />
          {!!output.handoff && (
            <Details title="准备文件">
              <Facts
                items={{
                  工作目录: label(obj(output.handoff).dir),
                  任务说明: label(obj(output.handoff).handoffMarkdownPath),
                  上下文: label(obj(output.handoff).codexMarkdownPath),
                  环境检查: label(obj(output.handoff).probeJsonPath),
                }}
              />
            </Details>
          )}
          {output.status === 'blocked_by_gate' && <strong className="warn">准备条件未通过</strong>}
          <Bullets items={obj(output.prepareGate).reasons} />
          {current && !ui.frames && output.status === 'blocked_by_gate' && (
            <Prepare issue={meta.issue} gate={obj(output.prepareGate)} mode={meta.mode} />
          )}
          {!!output.warning && <p className="warn">{label(output.warning)}</p>}
          {!!output.failure && <p className="warn">{label(obj(output.failure).reason)}</p>}
          {!!output.reason && <p>{label(output.reason)}</p>}
          {current && !ui.frames && ['blocked', 'failed'].includes(n.status) && (
            <Button
              color="primary"
              variant="outline"
              size="sm"
              disabled={ui.sending || meta.busy}
              onClick={() => void ui.submit({ op: 'assess', issue: meta.issue })}
            >
              重新评估
            </Button>
          )}
        </>
      )
    case 'prepareEvent':
      return (
        <Facts
          items={{
            Issue: label(d.issue),
            位置: label(d.path),
            分支: label(d.branch),
            检查: label(d.probe),
            退出码: label(d.exit_code),
            用时: typeof d.duration_ms === 'number' ? seconds(d.duration_ms) : '',
            原因: label(d.reason),
          }}
        />
      )
    case 'approval':
      return <Review step={n} meta={meta} />
    case 'package':
      return <Package data={d} />
    case 'request':
      return <Request step={n} meta={meta} />
    case 'turn':
      return (
        <div className="turn-meta">
          <span>{d.attempt ? '第 ' + label(d.attempt) + ' 次尝试' : ''}</span>
          <small>{label(d.turnId)}</small>
          {!!d.error && <p className="warn">{label(d.error)}</p>}
        </div>
      )
    case 'message':
      return <p className="prose">{label(d.text || d.log)}</p>
    case 'command':
      return <Command data={d} />
    case 'diff':
      return <Code diff value={d.diff} />
    case 'files':
      return (
        <>
          {rows(d.changes).map((file, i) => (
            <div key={i} className="file">
              <p className="font-mono text-xs">
                {label(file.path)} <DiffCount diff={file.diff} />
              </p>
              <Code diff value={file.diff} />
            </div>
          ))}
          <Code value={d.log} />
        </>
      )
    case 'tool':
      return (
        <>
          <Facts
            items={{
              服务: label(d.server),
              工具: label(d.tool),
              耗时: typeof d.durationMs === 'number' ? seconds(d.durationMs) : '',
            }}
          />
          <Bullets items={d.result} />
          {!!d.error && <p className="warn">{label(d.error)}</p>}
        </>
      )
    case 'plan':
      return (
        <>
          <p className="prose">{label(d.text || d.log || d.explanation)}</p>
          {rows(d.plan).map((step, i) => (
            <div key={i} className="check-row">
              <Mark status={step.status === 'inProgress' ? 'running' : label(step.status)} />
              {label(step.step)}
            </div>
          ))}
        </>
      )
    case 'verify':
      return (
        <>
          <p className="prose">{label(d.summary)}</p>
          <Facts
            items={{ 结果: label(d.status), 文件: symbols(d.changedFiles), 阻塞原因: label(d.failureReason) }}
          />
          <Checks items={d.validation} />
          <Details title="验收证据">
            <Checks items={d.successCriteria} />
          </Details>
          {d.reproduction != null && (
            <Details title="复现记录">
              <Code value={d.reproduction} />
            </Details>
          )}
          <Bullets items={d.residualRisks} />
        </>
      )
    case 'evaluate':
      return (
        <>
          <Checks items={d.checks} />
          <Bullets items={d.feedback} />
        </>
      )
    case 'outcome':
      return <Result view={view} step={n} />
    case 'github':
      return <Publication step={n} meta={meta} />
    case 'steer':
    case 'respond':
    case 'interrupt':
      return (
        <>
          {!!input.message && <p className="prose">{label(input.message)}</p>}
          <small>
            {n.status === 'resolved'
              ? '已送达 Worker'
              : n.status === 'expired'
                ? '原请求已失效，未确认送达'
                : displayPhase(n.status)}
          </small>
        </>
      )
    case 'review':
    case 'rejectReview':
    case 'approve':
    case 'reject':
    case 'execute':
    case 'propose':
    case 'import':
    case 'approveComment':
    case 'rejectComment':
    case 'post':
    case 'retryPost':
    case 'feedback':
      return (
        <Facts
          items={{
            操作结果: displayPhase(label(output.status)),
            原因: label(input.reason ?? output.reason),
            操作: label(input.action),
            任务: label(output.runId),
            记录: label(output.reviewId),
          }}
        />
      )
    case 'retry':
      return (
        <div className="row">
          {!ui.frames && !!output.nextWorkflowId && (
            <Button
              color="secondary"
              variant="ghost"
              size="xs"
              onClick={() => void ui.open({ workflowId: output.nextWorkflowId })}
            >
              转到新提案
              <ChevronRight />
            </Button>
          )}
          {!ui.frames && !!d.previousWorkflowId && (
            <Button
              color="secondary"
              variant="ghost"
              size="xs"
              onClick={() => void ui.open({ workflowId: d.previousWorkflowId })}
            >
              查看上次执行
              <ChevronRight />
            </Button>
          )}
          <small>{label(output.status)}</small>
        </div>
      )
    case 'error':
    case 'connection':
      return (
        <>
          <p className="warn">{label(d.error || d.message)}</p>
          <Facts
            items={{
              缺失增量: label(d.skipped),
              状态: label(d.status),
              错误码: label(d.code),
              分类: label(d.class),
              阶段: label(d.phase),
            }}
          />
        </>
      )
    default:
      return <Code value={d} />
  }
}

export function StepRow({
  step: n,
  view,
  tree,
  expanded,
  show,
  focus,
  latest,
  now,
}: {
  step: Step
  view: View
  tree: Map<string, Step[]>
  expanded: Record<string, boolean>
  show: (n: Step, value: boolean) => void
  focus: string
  latest: string
  now: number
}) {
  const ui = useUI()
  const kids = tree.get(n.id) ?? []
  const active = n.status === 'needs_input' || n.status === 'running'
  const current = n.id === latest
  const open = expanded[n.id] ?? false
  const duration =
    typeof n.data.durationMs === 'number'
      ? n.data.durationMs
      : (n.end ?? (n.status === 'running' ? now : n.at)) - n.at
  const timing = duration > 0 ? seconds(duration) : time(n.at)
  const title = active && n.status === 'needs_input' ? '待处理' : n.status === 'queued' ? '已入队' : timing
  return (
    <li
      className={'step ' + (open ? 'open ' : '') + (focus === n.id ? 'focused ' : '') + n.status}
      data-node={n.id}
    >
      <button className="step-head" onClick={() => show(n, !open)} aria-expanded={open}>
        <Mark status={n.status} />
        <StepLabel step={n} view={view} />
        <span className="timing">{title}</span>
        <ChevronDown width={14} height={14} className="chevron" />
      </button>
      {open && (
        <>
          <div className="step-body">
            {n.data.incomplete === true && <small>未收到完整的结束事件</small>}
            {n.data.recovered === true && <small>由持久化记录恢复</small>}
            <Body step={n} view={view} current={current} />
            {['message', 'command', 'files', 'diff', 'verify', 'evaluate', 'error', 'tool', 'plan'].includes(
              n.kind,
            ) &&
              !ui.frames && (
                <div className="row context-row">
                  <Share
                    selection={{
                      workflowId: view.meta.id,
                      runId: view.meta.runId,
                      nodeId: n.id,
                      status: n.status,
                      title: n.label,
                      detail: n.data,
                    }}
                  />
                </div>
              )}
          </div>
          {kids.length > 0 && (
            <ol className="tree">
              {kids.map((k) => (
                <StepRow
                  key={k.id}
                  step={k}
                  view={view}
                  tree={tree}
                  expanded={expanded}
                  show={show}
                  focus={focus}
                  latest={latest}
                  now={now}
                />
              ))}
            </ol>
          )}
        </>
      )}
    </li>
  )
}
