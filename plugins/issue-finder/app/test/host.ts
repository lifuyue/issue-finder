import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { label, obj, rows, type Data } from '../src/protocol.ts'

export function server(
  options: {
    api?: string
    extra?: NodeJS.ProcessEnv
    desktop?: boolean
    standalone?: string
    lab?: boolean
    packagedCLI?: string
  } = {},
) {
  const home = realpathSync(mkdtempSync(resolve(tmpdir(), 'panel-e2e-')))
  const desktop = !!options.desktop || !!options.standalone
  if (options.desktop && (!process.env.PANEL_CODEX_BIN || !process.env.PANEL_CODEX_HOME))
    throw Error('Need an isolated installed app server')
  const cli = options.packagedCLI ?? resolve('../../../target/debug/issue-finder')
  const command = options.standalone ?? (desktop ? process.env.PANEL_CODEX_BIN! : cli)
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    ISSUE_FINDER_HOME: home,
    CODEX_HOME: options.desktop ? process.env.PANEL_CODEX_HOME : resolve(home, 'codex'),
    ...(options.desktop || options.packagedCLI
      ? {}
      : { ISSUE_FINDER_PANEL_HTML: resolve('dist/index.html') }),
    GH_TOKEN: 'local-test-only',
    ISSUE_FINDER_GITHUB_API_BASE: options.api ?? 'http://127.0.0.1:1',
    ...options.extra,
  }
  if (!options.desktop) mkdirSync(env.CODEX_HOME!)
  if (options.lab) writeFileSync(resolve(home, '.panel-lab'), cli)
  // Register only on the private child process. No config or marketplace writes
  // in the operator's profile, and no connection to an existing daemon.
  const overrides = options.standalone
    ? [
        '-c',
        'mcp_servers.issue_finder_panel.command=' + JSON.stringify(cli),
        '-c',
        'mcp_servers.issue_finder_panel.args=["mcp","--profile","panel"]',
        '-c',
        'mcp_servers.issue_finder_panel.env_vars=' + JSON.stringify(Object.keys(env)),
      ]
    : []
  const args = desktop
    ? ['--enable', 'enable_mcp_apps', ...overrides, 'app-server']
    : ['mcp', '--profile', 'panel']
  function connect() {
    const proc = spawn(command, args, { cwd: home, env })
    const pending = new Map<number, { resolve: (result: Data) => void; reject: (e: Error) => void }>()
    let count = 0
    let threadId: string | undefined
    let ended: Error | undefined
    const fail = (err: Error) => {
      ended = err
      for (const p of pending.values()) p.reject(err)
      pending.clear()
    }
    proc.on('error', fail)
    proc.stdin.on('error', fail)
    proc.on('exit', () => fail(Error('MCP process closed')))
    proc.stderr.on('data', (data) => {
      if (process.env.PANEL_DEBUG) process.stderr.write(data)
    })
    createInterface({ input: proc.stdout }).on('line', (line) => {
      const response = JSON.parse(line)
      if (response.method) {
        if (response.id != null)
          proc.stdin.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: response.id,
              error: { code: -32601, message: 'Unsupported host request' },
            }) + '\n',
          )
        return
      }
      const p = pending.get(response.id)
      if (p) {
        pending.delete(response.id)
        if (response.error) p.reject(Error(response.error.message))
        else p.resolve(response.result)
      }
    })
    function call(method: string, params: Data = {}) {
      if (ended) return Promise.reject(ended)
      const id = ++count
      return new Promise<Data>((resolve, reject) => {
        pending.set(id, { resolve, reject })
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      })
    }
    async function initialize() {
      await call('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: { experimentalApi: true },
        clientInfo: { name: 'panel_integration', version: '1.0.0' },
      })
      proc.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: desktop ? 'initialized' : 'notifications/initialized',
          params: {},
        }) + '\n',
      )
      let tools: Data[]
      if (desktop) {
        threadId = label(
          obj(
            (
              await call('thread/start', {
                cwd: home,
                ephemeral: true,
                approvalPolicy: 'on-request',
                sandbox: 'read-only',
              })
            ).thread,
          ).id,
        )
        const status = rows((await call('mcpServerStatus/list', { threadId })).data).find(
          (s) => s.name === 'issue_finder_panel',
        )
        tools = Object.values(obj(status?.tools)).map(obj)
      } else tools = rows((await call('tools/list')).tools)
      const opener = tools.find((t) => t.name === 'issue_panel_open')
      const entrypoints = rows(obj(obj(opener?._meta)['openai/ui']).entrypoints).map((v) => v.type)
      if (!entrypoints.includes('thread') || !entrypoints.includes('global'))
        throw Error('App entrypoints missing in host')
      const uri = label(obj(obj(opener?._meta).ui).resourceUri)
      if (!uri) throw Error('Plugin not loaded')
      const resource = desktop
        ? await call('mcpServer/resource/read', { threadId, uri, server: 'issue_finder_panel' })
        : await call('resources/read', { uri })
      const html = label(rows(resource.contents)[0]?.text)
      if (obj(obj(rows(resource.contents)[0]?._meta)['openai/ui']).preferredDisplayMode !== 'fullscreen')
        throw Error('Missing display mode')
      if (!html.includes('<!doctype html>')) throw Error('Missing HTML')
      return { html, tools, uri }
    }
    const tool = (name: string, args: Data) => {
      if (
        options.lab &&
        (!['issue_panel_open', 'issue_panel_action', 'issue_panel_sync', 'issue_panel_read'].includes(name) ||
          args.checkout ||
          args.workspace ||
          (args.decisions &&
            !options.extra?.ISSUE_FINDER_ALIYUN_DECISION_ENDPOINT?.startsWith('http://127.0.0.1:')) ||
          ['post', 'retryPost'].includes(label(args.op)))
      )
        return Promise.reject(Error('沙盒仅使用临时仓库，已禁用外部调用。'))
      return desktop
        ? call('mcpServer/tool/call', { server: 'issue_finder_panel', threadId, tool: name, arguments: args })
        : call('tools/call', { name, arguments: args })
    }
    return {
      initialize,
      call,
      tool,
      disconnect() {
        proc.stdin.end()
        proc.kill()
      },
    }
  }
  let transport = connect()
  return {
    home,
    lab: !!options.lab,
    initialize: () => transport.initialize(),
    call: (method: string, params?: Data) => transport.call(method, params),
    tool: (name: string, args: Data) => transport.tool(name, args),
    async reconnect() {
      if (!options.lab) throw Error('Lab only')
      transport.disconnect()
      transport = connect()
      return transport.initialize()
    },
    close() {
      transport.disconnect()
      rmSync(home, { recursive: true, force: true })
    },
  }
}

export async function mount(
  page: Page,
  backend: ReturnType<typeof server>,
  input: Data = {},
  theme = 'light',
  override?: Data | null,
) {
  const events: string[] = []
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  if (process.env.PANEL_DEBUG) {
    page.on('console', (m) => console.log(m.type(), m.text().slice(0, 220)))
    page.on('pageerror', (e) => console.log(e.message))
  }
  const { html } = await backend.initialize()
  // A direct app entrypoint can initialize without a tool-result notification.
  const initial = override === undefined ? await backend.tool('issue_panel_open', input) : override
  let saved = ''
  if (backend.lab)
    await page.exposeFunction('reloadResource', async () => {
      const { html } = await backend.reconnect()
      const args = saved ? { workflowId: saved } : input
      return { html, initial: await backend.tool('issue_panel_open', args), input: args }
    })
  await page.exposeFunction('rpc', async (method: string, params: Data) => {
    events.push(method)
    if (method === 'tools/call') {
      const result = await backend.tool(label(params.name), obj(params.arguments))
      const panel = obj(obj(result._meta).panel)
      const id = label(obj(obj(panel.snapshot).meta).id)
      if (id) saved = id
      return result
    }
    if (method === 'ui/set-view-state') saved = label(obj(params.state).workflowId)
    if (method === 'ui/request-display-mode') return { mode: params.mode }
    return {}
  })
  await page.route('**/*', (route) =>
    route.request().url() !== 'https://widget.example.invalid/'
      ? route.abort()
      : route.fulfill({
          contentType: 'text/html',
          body: '<style>body{margin:0}iframe{width:100vw;height:100vh;border:none}</style>',
        }),
  )
  await page.goto('https://widget.example.invalid/')
  await page.evaluate(
    ({ html, initial, input, theme, lab }) => {
      let generation = 0
      const iframe = document.createElement('iframe')
      iframe.setAttribute('sandbox', 'allow-scripts')
      window.addEventListener('message', async (event) => {
        if (event.source !== iframe.contentWindow || !event.data?.method) return
        const { method, id, params } = event.data
        const current = generation
        const send = (data: unknown) => {
          if (current === generation)
            iframe.contentWindow!.postMessage({ jsonrpc: '2.0', ...(data as object) }, '*')
        }
        if (lab)
          window.dispatchEvent(
            new CustomEvent('panel-call', {
              detail: { method, name: params?.name, op: params?.arguments?.op, mode: params?.mode },
            }),
          )
        if (method === 'ui/initialize') {
          send({
            id,
            result: {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: 'test-host', version: '1' },
              hostCapabilities:
                initial === null
                  ? { serverTools: {} }
                  : {
                      serverTools: {},
                      openLinks: {},
                      message: { text: {} },
                      updateModelContext: { text: {} },
                      viewState: { maxBytes: 1024 },
                    },
              hostContext: {
                theme: lab && document.body.classList.contains('dark') ? 'dark' : theme,
                displayMode: iframe.dataset.mode ?? 'inline',
                availableDisplayModes: initial === null ? ['inline'] : ['inline', 'fullscreen'],
                containerDimensions: { height: iframe.clientHeight, width: iframe.clientWidth },
              },
            },
          })
        } else if (method === 'ui/notifications/initialized' && initial !== null) {
          send({ method: 'ui/notifications/tool-input', params: { arguments: input } })
          send({ method: 'ui/notifications/tool-result', params: initial })
        } else if (id !== undefined) {
          try {
            const result = await (
              window as unknown as { rpc: (name: string, p: unknown) => Promise<unknown> }
            ).rpc(method, params)
            send({ id, result })
          } catch (e) {
            send({ id, error: { code: -32603, message: String(e) } })
          }
        }
      })
      if (lab)
        Object.assign(window, {
          reconnect: async () => {
            generation++
            iframe.srcdoc = ''
            const resource = await (
              window as unknown as {
                reloadResource: () => Promise<{ html: string; initial: Data; input: Data }>
              }
            ).reloadResource()
            initial = resource.initial
            input = resource.input
            iframe.srcdoc = resource.html
          },
        })
      iframe.srcdoc = html
      document.body.appendChild(iframe)
    },
    { html, initial, input, theme, lab: backend.lab },
  )
  return { frame: page.frameLocator('iframe'), events, errors, html }
}
