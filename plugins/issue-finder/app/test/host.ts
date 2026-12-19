import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'
import { label, obj, rows, type Data } from '../src/protocol'

export function server(options: { api?: string; extra?: NodeJS.ProcessEnv; desktop?: boolean } = {}) {
  const home = mkdtempSync(resolve(tmpdir(), 'panel-e2e-'))
  const desktop = !!options.desktop
  if (desktop && (!process.env.PANEL_CODEX_BIN || !process.env.PANEL_CODEX_HOME))
    throw Error('Need an isolated installed app server')
  const command = desktop ? process.env.PANEL_CODEX_BIN! : resolve('../../../target/debug/issue-finder')
  const args = desktop ? ['--enable', 'enable_mcp_apps', 'app-server'] : ['mcp', '--profile', 'panel']
  const proc = spawn(command, args, {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      ISSUE_FINDER_HOME: home,
      CODEX_HOME: desktop ? process.env.PANEL_CODEX_HOME : home,
      ...(desktop ? {} : { ISSUE_FINDER_PANEL_HTML: resolve('dist/index.html') }),
      GITHUB_TOKEN: 'local-test-only',
      ISSUE_FINDER_GITHUB_API_BASE: options.api ?? 'http://127.0.0.1:1',
      ...options.extra,
    },
  })
  const pending = new Map<number, { resolve: (result: Data) => void; reject: (e: Error) => void }>()
  let count = 0
  let threadId: string | undefined
  const fail = (err: Error) => {
    for (const p of pending.values()) p.reject(err)
    pending.clear()
  }
  proc.on('error', fail)
  proc.on('exit', () => fail(Error('MCP process closed')))
  proc.stderr.on('data', () => {})
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const response = JSON.parse(line)
    if (response.method) return
    const p = pending.get(response.id)
    if (p) {
      pending.delete(response.id)
      if (response.error) p.reject(Error(response.error.message))
      else p.resolve(response.result)
    }
  })
  function call(method: string, params: Data = {}) {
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
  const tool = (name: string, args: Data) =>
    desktop
      ? call('mcpServer/tool/call', { server: 'issue_finder_panel', threadId, tool: name, arguments: args })
      : call('tools/call', { name, arguments: args })
  function close() {
    proc.stdin.end()
    proc.kill()
    rmSync(home, { recursive: true, force: true })
  }
  return { initialize, call, tool, close, home }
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
  await page.exposeFunction('rpc', async (method: string, params: Data) => {
    events.push(method)
    if (method === 'tools/call') return backend.tool(label(params.name), obj(params.arguments))
    if (method === 'ui/request-display-mode') return { mode: params.mode }
    return {}
  })
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<style>body{margin:0}iframe{width:100vw;height:100vh;border:none}</style>',
    }),
  )
  await page.goto('https://widget.example.invalid/')
  await page.evaluate(
    ({ html, initial, input, theme }) => {
      const iframe = document.createElement('iframe')
      iframe.setAttribute('sandbox', 'allow-scripts')
      window.addEventListener('message', async (event) => {
        if (event.source !== iframe.contentWindow || !event.data?.method) return
        const { method, id, params } = event.data
        const send = (data: unknown) =>
          iframe.contentWindow!.postMessage({ jsonrpc: '2.0', ...(data as object) }, '*')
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
                theme,
                displayMode: 'inline',
                availableDisplayModes: initial === null ? ['inline'] : ['inline', 'fullscreen'],
                containerDimensions: { height: innerHeight, width: innerWidth },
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
      iframe.srcdoc = html
      document.body.appendChild(iframe)
    },
    { html, initial, input, theme },
  )
  return { frame: page.frameLocator('iframe'), events, errors }
}
