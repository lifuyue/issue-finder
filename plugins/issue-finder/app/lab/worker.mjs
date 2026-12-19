#!/usr/bin/env node
// A deterministic App Server peer for the local lab. Only the supervisor's
// worker MCP profile, fixed test commands and a disposable fixture are used.
import { createInterface } from 'node:readline'
import { basename, resolve, sep } from 'node:path'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, realpathSync, existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'

if (process.argv.includes('--version') || process.argv.includes('--help')) process.exit(0)
const home = realpathSync(process.env.ISSUE_FINDER_HOME)
const marker = resolve(home, '.panel-lab')
const flag = (name) => JSON.parse(process.argv.find((a) => a.startsWith(name + '=')).slice(name.length + 1))
const binary = flag('mcp_servers.issue_finder.command')
const args = flag('mcp_servers.issue_finder.args')
if (
  !basename(home).startsWith('panel-e2e-') ||
  home !== process.env.HOME ||
  process.env.GIT_ALLOW_PROTOCOL !== 'file' ||
  readFileSync(marker, 'utf8') !== binary ||
  args.slice(0, 3).join(' ') !== 'mcp --profile worker'
)
  throw Error('Lab only')

const threadId = randomUUID()
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const reply = (id, result = {}) => send({ id, result })
let cwd,
  turnId,
  task,
  waiting = false,
  done = true
const emit = (method, params = {}, id) => send({ id, method, params: { threadId, turnId, ...params } })
const item = (method, entry) => emit('item/' + method, { item: entry })
const finish = (status) => {
  if (done) return
  done = true
  waiting = false
  emit('turn/completed', { turn: { id: turnId, status } })
}
const ensureActive = () => {
  if (done || !existsSync(marker)) throw Error('Lab closed')
}
function tool(name, input) {
  ensureActive()
  const entry = {
    type: 'mcpToolCall',
    id: randomUUID(),
    server: 'issue_finder',
    tool: name,
    arguments: input,
  }
  item('started', { ...entry, status: 'inProgress' })
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }
  const result = JSON.parse(
    execFileSync(binary, args, { cwd, input: JSON.stringify(rpc) + '\n', encoding: 'utf8', timeout: 10000 }),
  ).result
  if (!result || result.isError) throw Error(name + ' failed in lab')
  item('completed', { ...entry, status: 'completed', result: { content: result.content } })
}

function command(program, args, display = program) {
  ensureActive()
  const command = [display, ...args].join(' ')
  const entry = { type: 'commandExecution', id: randomUUID(), command, cwd }
  item('started', { ...entry, status: 'inProgress' })
  const start = Date.now()
  const output = execFileSync(program, args, { cwd, encoding: 'utf8', timeout: 15000 })
  item('completed', {
    ...entry,
    status: 'completed',
    exitCode: 0,
    aggregatedOutput: output,
    durationMs: Date.now() - start,
  })
  return { command, passed: true, exitCode: 0, evidence: [output.trim() || 'exit 0'] }
}

async function implement(answer) {
  const first = answer === '保留第一个'
  if (!first && answer !== '保留最后一个') throw Error('Unknown choice')
  const path = 'src/lib.rs'
  const file = resolve(cwd, path)
  // Never compile arbitrary repository or user content.
  if (
    realpathSync(file) !== file ||
    readFileSync(file, 'utf8') !== readFileSync(new URL('./parser.rs', import.meta.url), 'utf8')
  )
    throw Error('Unexpected fixture')
  ensureActive()
  const entry = { id: randomUUID(), type: 'fileChange' }
  item('started', { ...entry, status: 'inProgress', changes: [{ path }] })
  const source = [
    "pub fn parse<'a>(flags: &[&'a str]) -> Option<&'a str> {",
    '    flags.' + (first ? 'first' : 'last') + '().copied()',
    '}',
    '',
    '#[test]',
    'fn repeated_flags() {',
    '    assert_eq!(parse(&["a", "b"]), Some("' + (first ? 'a' : 'b') + '"));',
    '}',
    '',
    '#[test]',
    'fn empty_input() {',
    '    assert_eq!(parse(&[]), None);',
    '}',
    '',
  ].join('\n')
  writeFileSync(file, source)
  const diff = execFileSync('git', ['diff', '--', path], { cwd, encoding: 'utf8' })
  item('completed', { ...entry, status: 'completed', changes: [{ path, diff }] })
  emit('turn/diff/updated', { diff })
  // Use a fresh output path outside the checkout, never a repo-provided binary.
  const output = resolve(home, 'parser-test-' + randomUUID())
  const validation = [
    command('git', ['diff', '--check']),
    command(process.env.PANEL_LAB_RUSTC, ['--test', path, '-o', output], 'rustc'),
    command(output, []),
  ]
  if (!validation[2].evidence[0].includes('2 passed')) throw Error('Unexpected test output')
  const summary = '重复参数' + answer + '，空输入返回 None。'
  item('completed', { id: randomUUID(), type: 'agentMessage', text: summary, status: 'completed' })
  // Give the supervisor a chance to persist the command events. submit_result
  // still has to pass the real command/provenance checks before it can succeed.
  await delay(500)
  tool('submit_result', {
    runId: task.runId,
    issueTaskId: task.issueTaskId,
    packageId: task.packageId,
    status: 'success',
    summary,
    changedFiles: [path],
    reproduction: { input: ['a', 'b'] },
    successCriteria: task.successCriteria.map((criterion) => ({
      criterion,
      satisfied: true,
      evidence: [summary, validation[2].evidence[0]],
    })),
    validation,
    residualRisks: [],
    failureReason: null,
    suggestedGitHubReply: null,
    sessionContext: {},
  })
  finish('completed')
}

function receive({ id, method, params, result }) {
  if (id === undefined) return
  if (!method && id === 700 && waiting) {
    waiting = false
    return implement(result?.answers?.choice?.answers?.[0])
  }
  switch (method) {
    case 'mcpServerStatus/list':
      return reply(id, { data: [{ name: 'issue_finder' }] })
    case 'thread/start':
      cwd = realpathSync(params.cwd)
      if (!cwd.startsWith(resolve(home, 'workspaces') + sep)) throw Error('Unexpected workspace')
      return reply(id, { thread: { id: threadId, cwd } })
    case 'turn/start':
      task = JSON.parse(params.input[0].text.split('\n').at(-1))
      turnId = randomUUID()
      done = false
      reply(id, { turn: { id: turnId, status: 'inProgress' } })
      emit('turn/started', { turn: { id: turnId, status: 'inProgress' } })
      tool('read_context', { handoffId: task.handoffId, section: 'entry' })
      waiting = true
      return emit(
        'item/tool/requestUserInput',
        {
          questions: [
            {
              id: 'choice',
              header: '重复参数',
              question: '同一个参数出现两次，保留哪个值？',
              options: [
                { label: '保留最后一个', description: '--port 80 --port 81 → 81' },
                { label: '保留第一个', description: '--port 80 --port 81 → 80' },
              ],
            },
          ],
        },
        700,
      )
    case 'turn/interrupt':
      reply(id)
      return finish('interrupted')
    case 'turn/steer':
      reply(id, { turnId })
      return item('completed', {
        id: randomUUID(),
        type: 'agentMessage',
        status: 'completed',
        text: '沙盒已收到补充内容，仅执行固定测试。',
      })
    default:
      return reply(id)
  }
}

function fail(error) {
  if (done) return
  emit('error', { error: { message: String(error).slice(0, 300) } })
  finish('failed')
}
setInterval(() => {
  if (!existsSync(marker)) finish('interrupted')
}, 150).unref()
createInterface({ input: process.stdin }).on('line', (line) => {
  try {
    Promise.resolve(receive(JSON.parse(line))).catch(fail)
  } catch (error) {
    fail(error)
  }
})
