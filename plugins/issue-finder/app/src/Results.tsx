import { Button } from '@openai/apps-sdk-ui/components/Button'
import { Tooltip } from '@openai/apps-sdk-ui/components/Tooltip'
import { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ExclamationMarkCircle,
  FileCode,
  FileDocument,
  ShieldCheck,
  Flask,
  NotebookCheck,
  Tasks,
  Terminal,
} from '@openai/apps-sdk-ui/components/Icon'
import { latest, passedTests, resultOf } from './activity'
import { Checks, checkLabels } from './Actions'
import { Body, DiffCount } from './Evidence'
import { Bullets, Mark, Share } from './common'
import { label, lines, obj, rows, type Data, type View } from './protocol'

const icons: Record<string, typeof NotebookCheck> = {
  provenance: ShieldCheck,
  changed_files: FileDocument,
  success_criteria: Tasks,
  validation: Flask,
  command_events: Terminal,
}
function Verdicts({ checks }: { checks: Data[] }) {
  const [selected, select] = useState(-1)
  const passed = checks.filter((c) => c.passed === true).length
  if (!checks.length) return null
  return (
    <div className="verdicts">
      <div className="row">
        <span className="inline-flex items-center gap-1" title="已通过的验收项">
          <NotebookCheck width={16} height={16} />
          <strong className="tabular-nums">
            {passed}/{checks.length}
          </strong>
        </span>
        <div className="flex flex-wrap gap-1" role="group" aria-label="验收项目">
          {checks.map((c, i) => {
            const name = label(c.name)
            const Icon = icons[name] ?? NotebookCheck
            const state = c.passed === true ? 'ok' : c.passed === false ? 'bad' : ''
            const text =
              (checkLabels[name] ?? name) +
              ' · ' +
              (state === 'ok' ? '通过' : state === 'bad' ? '未通过' : '待核对')
            return (
              <Tooltip key={i} content={text} compact>
                <Button
                  uniform
                  pill={false}
                  size="md"
                  color={state === 'ok' ? 'success' : state === 'bad' ? 'danger' : 'secondary'}
                  variant={selected === i ? 'solid' : 'soft'}
                  aria-label={text}
                  aria-expanded={selected === i}
                  onClick={() => select(selected === i ? -1 : i)}
                >
                  <Icon />
                </Button>
              </Tooltip>
            )
          })}
        </div>
      </div>
      {checks[selected] && (
        <div className="check-detail" role="region" aria-label="验收依据">
          <strong>{checkLabels[label(checks[selected].name)] ?? label(checks[selected].name)}</strong>
          <p className="prose">{label(checks[selected].detail)}</p>
        </div>
      )}
    </div>
  )
}

export function Changes({ view, files }: { view: View; files?: unknown }) {
  const diffs = view.nodes.filter((n) => n.kind === 'diff' || n.kind === 'files')
  const [expanded, open] = useState(false)
  const diff = latest(diffs, 'diff') ?? diffs.at(-1)
  const named = lines(files)
  const paths = named.length
    ? named
    : [
        ...new Set(
          diffs
            .flatMap((n) =>
              rows(n.data.changes).map((f) => label(f.path).replace(view.meta.workspace + '/', '')),
            )
            .filter(Boolean),
        ),
      ]
  if (!diff && !paths.length) return null
  const first = paths.length === 1 ? paths[0] : paths.length ? paths.length + ' 个文件' : '差异'
  const earlier = diffs.filter((n) => n.kind === diff?.kind && n.id !== diff?.id)
  return (
    <div className="changes">
      <button
        className="expand-row"
        aria-label={diff ? '差异' : '变更文件'}
        aria-expanded={expanded}
        onClick={() => open(!expanded)}
      >
        <FileCode />
        <span className="font-mono text-xs truncate" title={paths.join('\n')}>
          {first}
        </span>
        <span className="ml-auto inline-flex items-center gap-1">
          {earlier.length > 0 && <small>最近一次</small>}
          {diff && (
            <DiffCount
              diff={
                diff.data.diff ??
                rows(diff.data.changes)
                  .map((f) => f.diff)
                  .join('\n')
              }
            />
          )}
          <ChevronRight className="chevron" width={14} height={14} />
        </span>
      </button>
      {expanded && (
        <div className="stack" role="region" aria-label="变更内容">
          {paths.length > 1 && <Bullets items={paths} />}
          {diff && (
            <>
              <Body step={diff} view={view} current={false} />
              <div className="inline-flex items-center gap-1">
                <Share selection={{ workflowId: view.meta.id, nodeId: diff.id, detail: diff.data }} />
              </div>
              {earlier.map((n, i) => (
                <details key={n.id} className="details">
                  <summary>
                    <ChevronDown width={13} height={13} />第 {i + 1} 次差异
                  </summary>
                  <Body step={n} view={view} current={false} />
                </details>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function Summary({ text }: { text: string }) {
  const [open, toggle] = useState(false)
  return text.length <= 120 && !text.includes('\n') ? (
    <p className="prose">{text}</p>
  ) : (
    <button
      className="abstract"
      aria-expanded={open}
      aria-label={open ? '收起摘要' : '展开摘要'}
      onClick={() => toggle(!open)}
    >
      <span className="prose">{text}</span>
      <ChevronDown className="chevron" width={13} height={13} />
    </button>
  )
}

export function Results({ view }: { view: View }) {
  const { outcome, result, evaluation } = resultOf(view)
  const data = result?.data ?? {}
  const checks = rows(evaluation?.data.checks)
  const validation = rows(data.validation)
  const failure = label(data.failureReason || outcome?.data.detail || outcome?.data.failureClass)
  const feedback = lines(evaluation?.data.feedback)
  const { meta } = view
  return (
    <div className="results stack" aria-label="验收结果" role="region">
      {!!data.summary && <Summary text={label(data.summary)} />}
      {failure && (
        <div className="warn inline-flex items-center gap-1">
          <ExclamationMarkCircle />
          {failure}
        </div>
      )}
      {!result && !failure && !!outcome && <small>没有关联的验证报告</small>}
      <Verdicts key={evaluation?.id} checks={checks} />
      <div className="outputs">
        <Changes view={view} files={data.changedFiles} />
        {validation.map((v, i) => {
          const ok = v.passed === true && v.exitCode === 0
          const count = passedTests(v)
          const Icon = count ? Flask : Terminal
          const command = label(v.command)
          const compact = count && /^(?:~?\/|\.\.?\/)\S+$/.test(command)
          return (
            <details className="validation" key={i}>
              <summary className="expand-row">
                <Icon width={15} height={15} />
                <span className="font-mono text-xs truncate" title={command}>
                  {compact ? '测试结果' : command}
                </span>
                <span className="ml-auto inline-flex items-center gap-1">
                  <Mark
                    status={
                      ok ? 'succeeded' : v.passed === false || Number(v.exitCode) ? 'failed' : 'pending'
                    }
                  />
                  {count && (
                    <span
                      className="tabular-nums text-xs text-success"
                      aria-label={count + ' 项测试通过'}
                      title={count + ' 项测试通过'}
                    >
                      {count}
                    </span>
                  )}
                  <ChevronRight className="chevron" width={14} height={14} />
                </span>
              </summary>
              <Checks items={[v]} />
            </details>
          )
        })}
      </div>
      {(!!feedback.length || !!lines(data.residualRisks).length) && (
        <div className="warn">
          <Bullets items={feedback} />
          <Bullets items={data.residualRisks} />
        </div>
      )}
      <div className="row result-tools">
        <Share
          selection={{
            workflowId: meta.id,
            runId: meta.runId,
            issue: meta.issue,
            outcome: meta.outcome,
            summary: data.summary,
            validation,
            checks,
          }}
        />
        {obj(meta.github).status === 'no_comment' && (
          <small className="ml-auto" title="无需发布 GitHub 评论">
            仅本地
          </small>
        )}
      </div>
    </div>
  )
}
