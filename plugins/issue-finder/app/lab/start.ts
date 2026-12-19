import { chromium } from '@playwright/test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { mount, server } from '../test/host.ts'
import { fixture } from '../test/github.ts'
import { exercise, checkPreview } from './check.ts'
import { recordLab, savePreview } from './preview.ts'
import { toolbar } from './toolbar.ts'

const flags = process.argv.slice(2)
const preview = flags.includes('--preview')
if (
  flags.some((f) => !['--app-server', '--check', '--interrupt', '--preview'].includes(f)) ||
  (preview && flags.includes('--interrupt'))
)
  throw Error('lab.sh [--app-server] [--check | --interrupt | --preview]')
const check = preview || flags.includes('--check') || flags.includes('--interrupt')
const packaged =
  process.env.PANEL_LAB_PACKAGE && resolve(process.env.PANEL_LAB_PACKAGE, 'plugins/issue-finder')
if (packaged) {
  const config = JSON.parse(readFileSync(resolve(packaged, 'mcp.json'), 'utf8')).mcpServers.issue_finder_panel
  if (
    config?.type !== 'stdio' ||
    config.command !== './bin/issue-finder' ||
    config.args?.join(' ') !== 'mcp --profile panel' ||
    config.env
  ) {
    throw Error('Expected a portable Issue Finder package without custom environment overrides')
  }
}
const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
const standalone = flags.includes('--app-server')
  ? process.env.PANEL_LAB_SERVER || (existsSync(bundled) ? bundled : 'codex')
  : undefined
// Resolve the compiler before switching HOME. Never run rustup in the fixture.
const compiler = execFileSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' }).trim() + '/bin/rustc'
if (!existsSync(compiler)) throw Error('rustc unavailable')
const browser = await chromium.launch({
  headless: check,
  handleSIGINT: false,
  handleSIGTERM: false,
  handleSIGHUP: false,
  channel:
    process.env.CHROME_CHANNEL || (existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined),
})
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => void browser.close())
const local = await fixture(readFileSync('lab/parser.rs', 'utf8'))
const backend = server({
  api: local.api,
  lab: true,
  packagedCLI: packaged ? resolve(packaged, 'bin/issue-finder') : undefined,
  standalone,
  extra: {
    ...local.extra,
    ISSUE_FINDER_CODEX_BIN: resolve('lab/worker.mjs'),
    ISSUE_FINDER_CODEX_TRANSPORT: 'stdio',
    PANEL_LAB_RUSTC: compiler,
  },
})
const page = await browser.newPage({ viewport: check ? { width: 960, height: 840 } : null })
try {
  console.log(
    'Issue Finder · ' +
      (standalone ? 'App Server (stdio)' : 'Rust CLI (stdio)') +
      ' · 本地 GitHub / 模拟 Worker',
  )
  const { frame, errors, events, html } = await mount(page, backend, { query: 'parser' })
  if (packaged) {
    if (html !== readFileSync(resolve(packaged, 'bin/panel.html'), 'utf8'))
      throw Error('Packaged resource mismatch')
    console.log('✓ 发行包 CLI 与面板 · MCP 资源逐字节一致')
  }
  await toolbar(page, !!standalone)
  if (check) {
    await exercise(page, frame, flags.includes('--interrupt'))
    if (preview) {
      const file = savePreview([await recordLab(backend)], html)
      await checkPreview(await browser.newPage({ viewport: { width: 900, height: 760 } }), file)
    }
    if (errors.length || local.writes() || !local.searches.length)
      throw Error(JSON.stringify({ errors, writes: local.writes(), searches: local.searches.length }))
    console.log(
      '✓ ' +
        events.filter((e) => e === 'tools/call').length +
        ' MCP 调用 · 0 次 GitHub 写请求 · 0 浏览器错误',
    )
  } else {
    console.log('关闭预览窗口或按 Ctrl+C 退出。所有沙盒数据随即清理。')
    await page.waitForEvent('close', { timeout: 0 })
  }
} catch (error) {
  if (!page.isClosed()) {
    console.error(
      (
        await page
          .frameLocator('iframe')
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-1200),
    )
    if (process.env.PANEL_SCREENSHOTS)
      await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, 'error.png') })
  }
  throw error
} finally {
  await browser.close()
  rmSync(resolve(backend.home, '.panel-lab'), { force: true })
  // A worker waiting for a reply watches this marker and reports interruption.
  await delay(450)
  backend.close()
  local.close()
}
