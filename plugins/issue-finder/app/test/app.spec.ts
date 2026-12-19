import { test, expect } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, server } from './host'
import { type Frame, type View } from '../src/protocol'

test('widget starts in a sandbox, respects host controls, rejects bad issues and restores a saved search', async ({
  page,
}) => {
  const backend = server()
  try {
    const { frame, events, errors } = await mount(page, backend, { view: 'issue', issue: 'not-an-issue' })
    await expect(frame.getByLabel('Issue 地址')).toHaveValue('not-an-issue')
    await frame.getByRole('button', { name: '评估 Issue' }).click()
    await expect(frame.getByRole('alert')).toBeVisible()
    await frame.getByRole('button', { name: '关闭提示', exact: true }).click()
    await frame.getByRole('button', { name: '全屏', exact: true }).click()
    await expect(frame.getByRole('button', { name: '退出全屏', exact: true })).toBeVisible()
    await frame.getByText('搜索候选', { exact: true }).click()
    await frame.getByLabel('GitHub 搜索条件').fill('is:open fixture')
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.getByRole('button', { name: '全部记录', exact: true })).toBeVisible()
    await expect(frame.getByText('查看候选', { exact: true })).toBeVisible({ timeout: 15000 })
    await frame.getByRole('button', { name: '历史记录', exact: true }).click()
    await frame.locator('.record').first().click()
    await frame.getByRole('button', { name: '回放', exact: true }).click()
    await expect(frame.getByLabel('回放进度')).toBeVisible()
    await frame.getByLabel('下一帧').click()
    await frame.getByRole('button', { name: '退出回放', exact: true }).click()
    await expect(frame.getByText('查看候选', { exact: true })).toBeVisible()
    expect(events).toContain('ui/request-display-mode')
    expect(errors).toEqual([])
  } finally {
    backend.close()
  }
})

test('a direct app launch needs no tool result, and a broken replay cannot replace live state', async ({
  page,
}) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server(local)
  const tool = backend.tool
  backend.tool = async (name, args) => {
    const result = await tool(name, args)
    if (args.replay === true && name === 'issue_panel_sync') {
      const panel = (result._meta as { panel: { frames: unknown[] } }).panel
      panel.frames.shift()
    }
    return result
  }
  try {
    const { frame, errors } = await mount(page, backend, {}, 'dark', null)
    await expect(frame.getByText('搜索 Issue', { exact: true })).toBeEnabled()
    await expect(frame.getByRole('button', { name: '全屏', exact: true })).toHaveCount(0)
    await frame.getByLabel('GitHub 搜索条件').fill('parser')
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.locator('.candidate')).toHaveCount(3)
    await frame.getByRole('button', { name: '回放', exact: true }).click()
    await expect(frame.getByRole('alert')).toContainText('历史记录不完整')
    await expect(frame.getByLabel('回放进度')).toHaveCount(0)
    await frame.locator('.candidate-title').first().click()
    await expect(frame.getByRole('button', { name: '询问 Codex' })).toHaveCount(0)
    await expect(frame.getByText('选择并评估', { exact: true })).toBeEnabled()
    expect(local.writes()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})

test('a captured Supervisor run supports phase navigation, trace inspection, diff and replay', async ({
  page,
}) => {
  const dir = process.env.PANEL_REPLAY
  test.skip(!dir && !process.env.PANEL_CODEX_HOME, 'Supply an isolated capture or a test installation')
  test.slow()
  const backend = server({ desktop: !dir })
  if (dir) {
    const snapshot = JSON.parse(readFileSync(dir + '/snapshot.json', 'utf8')) as View
    const frames = JSON.parse(readFileSync(dir + '/replay.json', 'utf8')) as Frame[]
    const id = snapshot.meta.id
    const tool = backend.tool
    backend.tool = async (name, args) => {
      if (name === 'issue_panel_action') return tool(name, args)
      const after = Number(args.after ?? 0)
      const data =
        args.history || name === 'issue_panel_open'
          ? { history: [snapshot.meta] }
          : args.after === undefined
            ? { workflowId: id, snapshot, cursor: frames.length }
            : { workflowId: id, frames: frames.slice(after, after + 64), end: frames.length }
      return { isError: false, content: [], _meta: { panel: { panelKey: 'recording', ...data } } }
    }
  }
  try {
    const { frame, errors, events } = await mount(page, backend, {}, 'light')
    await expect(frame.getByText('最近任务')).toBeVisible()
    const capture = async (name: string) => {
      const path = process.env.PANEL_SCREENSHOTS
      if (path) {
        await page.mouse.move(1, 1)
        await page.screenshot({ path: path + '/' + name + '.png', animations: 'disabled' })
      }
    }
    await capture('home')
    await frame.locator('.record').first().click()
    await expect(frame.getByRole('region', { name: '验收结果' })).toBeVisible()
    await expect(frame.locator('.step')).toHaveCount(0)
    await expect(frame.locator('.tag')).toHaveText('已通过')
    await expect(frame.getByRole('radio', { name: '验收', exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await capture('timeline')
    await page.setViewportSize({ width: 320, height: 670 })
    await expect(frame.locator('.tag')).toBeInViewport()
    expect(
      await frame
        .locator('main')
        .evaluate((el) =>
          Array.from(el.querySelectorAll('.task-heading,.scroll,.desk,.wrap')).every(
            (n) => n.scrollWidth <= n.clientWidth + 1,
          ),
        ),
    ).toBe(true)
    await capture('narrow')
    await page.setViewportSize({ width: 400, height: 760 })
    await expect(frame.locator('.tracks,.tree')).toHaveCount(0)
    const chosen = frame.getByRole('radio', { name: '验收', exact: true })
    await chosen.focus()
    await chosen.press('ArrowLeft')
    const execution = frame.getByRole('radio', { name: '执行', exact: true })
    await expect(execution).toBeFocused()
    await execution.press('Space')
    await expect(frame.getByRole('radio', { name: '执行', exact: true })).toBeChecked()
    await expect(frame.locator('.task-heading .tag')).toContainText('验收')
    await execution.press('ArrowRight')
    await expect(chosen).toBeFocused()
    await chosen.press('Enter')
    await expect(chosen).toBeChecked()
    const track = frame.getByRole('button', { name: /^命令 · / })
    await expect(track).toHaveCount(0)
    await frame.getByRole('button', { name: '执行轨迹', exact: true }).click()
    await capture('expanded')
    await track.focus()
    await track.press('Home')
    const detail = frame.getByRole('article', { name: '轨迹详情' })
    await expect(detail.locator('.report-code').first()).toBeInViewport()
    await capture('track')
    await detail.getByRole('button', { name: '回放此处' }).click()
    const progress = frame.getByRole('slider', { name: '回放进度' })
    await expect(progress).toBeVisible()
    const at = Number(await progress.getAttribute('aria-valuenow'))
    await expect(frame.locator('.task-heading .tag')).toContainText('回放')
    expect(at).toBeGreaterThan(1)
    expect(at).toBeLessThan(Number(await progress.getAttribute('aria-valuemax')))
    await expect(frame.getByRole('region', { name: '验收结果' })).toHaveCount(0)
    await expect(frame.getByRole('button', { name: '中断', exact: true })).toHaveCount(0)
    await capture('seek')
    await frame.getByRole('button', { name: '退出回放', exact: true }).click()
    await expect(frame.getByRole('region', { name: '验收结果' })).toBeVisible()
    await track.press('End')
    await frame.getByRole('button', { name: '关闭详情', exact: true }).click()
    await frame.getByRole('radio', { name: '执行', exact: true }).click()
    await expect(frame.getByRole('region', { name: '验收结果' })).toHaveCount(0)
    await frame.getByRole('radio', { name: '验收', exact: true }).click()
    await frame.getByRole('button', { name: /^命令执行记录 · / }).click()
    await expect(frame.getByRole('region', { name: '验收依据' })).toBeVisible()
    await frame.getByRole('button', { name: /^命令执行记录 · / }).click()
    await frame.getByRole('button', { name: '全部记录', exact: true }).click()
    await expect(frame.locator('.step').first()).toBeVisible()
    await frame.getByRole('button', { name: '返回概览' }).click()
    await frame.getByRole('button', { name: '差异', exact: true }).click()
    await expect(frame.locator('.code.diff').first()).toBeVisible()
    await frame.getByRole('button', { name: '全屏', exact: true }).click()
    await page.setViewportSize({ width: 1160, height: 890 })
    await expect(frame.locator('main.fullscreen')).toBeVisible()
    await expect(frame.locator('.task-heading')).toHaveCSS('max-width', '840px')
    await frame.getByRole('button', { name: '差异', exact: true }).click()
    await capture('fullscreen')
    await frame.getByRole('button', { name: '退出全屏', exact: true }).click()
    await page.evaluate(() =>
      document
        .querySelector('iframe')
        ?.contentWindow?.postMessage(
          { jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark' } },
          '*',
        ),
    )
    await page.setViewportSize({ width: 340, height: 760 })
    await expect(frame.locator('html')).toHaveAttribute('data-theme', 'dark')
    await frame.getByRole('button', { name: '差异', exact: true }).click()
    await expect(frame.locator('.code.diff').first()).toBeInViewport()
    await expect(frame.locator('.code.diff').first()).not.toContainText('diff --git')
    await capture('diff')
    await frame.getByRole('button', { name: '原始补丁' }).first().click()
    await expect(frame.locator('.code.diff').first()).toContainText('diff --git')
    await frame.getByRole('button', { name: '询问 Codex' }).first().click()
    await expect.poll(() => events).toContain('ui/message')
    expect(events).toContain('ui/update-model-context')
    await frame.getByRole('button', { name: '回放', exact: true }).click()
    await expect(frame.getByLabel('回放进度')).toBeVisible()
    await expect(frame.getByRole('region', { name: '验收结果' })).toHaveCount(0)
    await frame.getByLabel('回放进度').press('End')
    await expect(frame.getByRole('region', { name: '验收结果' })).toBeVisible()
    await capture('replay')
    expect(await frame.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth)).toEqual(true)
    await expect(frame.getByRole('button', { name: '询问 Codex' })).toHaveCount(0)
    await frame.getByRole('button', { name: '新建搜索', exact: true }).click()
    await frame.getByText('指定 Issue', { exact: true }).click()
    await frame.getByLabel('Issue 地址').fill('invalid')
    await frame.getByRole('button', { name: '评估 Issue' }).click()
    await expect(frame.getByRole('alert')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    backend.close()
  }
})

test('search, compare, dismiss and restore, assess, prepare a real git workspace and reject dispatch', async ({
  page,
}) => {
  test.slow()
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server(local)
  try {
    const { frame, errors } = await mount(page, backend, { query: 'parser' })
    const capture = async (name: string) => {
      const path = process.env.PANEL_SCREENSHOTS
      if (path) await page.screenshot({ path: path + '/' + name + '.png' })
    }
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.locator('.candidate')).toHaveCount(3, { timeout: 10000 })
    await capture('candidates')
    await frame.getByRole('checkbox', { name: /对比 / }).first().check()
    await frame.getByRole('checkbox', { name: /对比 / }).nth(1).check()
    await expect(frame.getByRole('table')).toBeVisible()
    await expect(frame.getByRole('meter', { name: '项目影响力' })).toHaveCount(2)
    await expect(frame.getByRole('meter', { name: '最终分' })).toHaveCount(0)
    await capture('compare')
    await frame.getByText('清除选择', { exact: false }).click()
    await frame.locator('.candidate-title').first().click()
    await frame.getByRole('button', { name: '忽略', exact: true }).click()
    await frame.getByRole('button', { name: '恢复', exact: true }).click()
    await frame.getByText('选择并评估', { exact: true }).click()
    await expect(frame.getByRole('button', { name: '准备工作区' })).toBeEnabled()
    await frame.getByText('参与情况', { exact: true }).click()
    await expect(frame.getByText('关联检查', { exact: true })).toBeVisible()
    await expect(frame.getByText('搜索检查', { exact: true })).toBeVisible()
    await frame.getByText('参与情况', { exact: true }).click()
    expect(local.modelCalls).toHaveLength(0)
    await capture('assessment')
    await frame.getByText('准备工作区', { exact: true }).click()
    await expect(frame.getByText('批准任务包', { exact: true })).toBeVisible({ timeout: 15000 })
    await capture('review')
    const primary = frame.getByRole('button', { name: '批准任务包', exact: true })
    // Preflight must not override the SDK's hit area and pill styling after
    // production CSS concatenation.
    expect(
      await primary.evaluate((el) => {
        const style = getComputedStyle(el)
        return (
          parseFloat(style.borderRadius) > 0 &&
          parseFloat(style.paddingInlineStart) > 0 &&
          el.clientHeight >= 24
        )
      }),
    ).toBe(true)
    await frame.getByRole('button', { name: '全部记录', exact: true }).click()
    const preparation = frame.locator('.step-head').filter({ hasText: '准备工作区' }).first()
    await preparation.click()
    await expect(frame.getByText('工作区就绪', { exact: true })).toBeVisible()
    await capture('audit')
    await expect(frame.getByText('已写入交接文件', { exact: true })).toBeVisible()
    await preparation.click()
    await frame.getByRole('button', { name: '返回概览' }).click()
    await frame.getByRole('button', { name: '批准任务包', exact: true }).click()
    await expect(frame.getByText('批准并启动', { exact: true })).toBeVisible()
    await capture('approval')
    await frame.getByRole('button', { name: '拒绝', exact: true }).click()
    await frame.getByRole('button', { name: '确认拒绝', exact: true }).click()
    await expect(frame.locator('.task-heading .tag')).toHaveText('已拒绝')
    expect(local.writes()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})

test('missing GitHub authentication stops before any search or model request', async ({ page }) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server({ api: local.api, extra: { ...local.extra, PATH: '', GH_TOKEN: '' } })
  try {
    const { frame, errors } = await mount(page, backend, { query: 'parser' })
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.getByText(/GitHub authentication is unavailable/)).toBeVisible()
    expect(local.searches).toHaveLength(0)
    expect(local.modelCalls).toHaveLength(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})

test('explicit model consent uses the configured provider and passes task preferences only to scout', async ({
  page,
}) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server(local)
  try {
    const { frame, errors } = await mount(page, backend, { query: 'parser' })
    await frame.getByText('AI 筛选', { exact: true }).click()
    await expect(frame.getByText(/阿里云 Decision/)).toBeVisible()
    await frame.getByLabel('排序偏好').fill('Prefer parser bugs')
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.locator('.candidate')).toHaveCount(3, { timeout: 15000 })
    expect(local.modelCalls).toHaveLength(3)
    for (const call of local.modelCalls) {
      expect(call).toContain('Prefer parser bugs')
      expect(Object.keys(JSON.parse(call).questions)).toHaveLength(7)
    }
    await frame.locator('.candidate-title').first().click()
    await frame.getByText('AI 初筛 · 已完成', { exact: true }).click()
    await expect(frame.getByText('具体改动', { exact: true })).toBeVisible()
    await frame.getByText('选择并评估', { exact: true }).click()
    await expect(frame.getByRole('button', { name: '准备工作区' })).toBeEnabled()
    expect(local.modelCalls).toHaveLength(3)
    expect(local.writes()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})

test('current-session preparation records a real workspace without dispatch controls', async ({ page }) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server(local)
  try {
    const { frame, errors } = await mount(page, backend, { view: 'issue', issue: 'owner/argparse#1' })
    await frame.getByLabel('Issue 地址').press('Enter')
    await expect(frame.getByRole('button', { name: '准备工作区' })).toBeEnabled()
    await frame.getByRole('radio', { name: '当前会话', exact: true }).click()
    await frame.getByText('准备工作区', { exact: true }).click()
    await expect(frame.getByRole('button', { name: '读取工作区状态' })).toBeVisible({ timeout: 15000 })
    await expect(frame.getByText('批准任务包')).toHaveCount(0)
    await expect(frame.getByText('补充指令')).toHaveCount(0)
    const workspace = resolve(backend.home, 'workspaces/owner__argparse')
    writeFileSync(resolve(workspace, 'untracked.txt'), 'local change')
    await frame.getByText('读取工作区状态', { exact: true }).click()
    await expect(frame.getByRole('button', { name: '读取工作区状态' })).toBeEnabled()
    await expect(frame.getByText('进行中', { exact: true })).toBeVisible()
    await expect(frame.getByText('untracked.txt', { exact: true })).toBeVisible()
    await expect(frame.locator('.task-heading .tag')).toHaveText('当前会话')
    await expect(frame.locator('.step.failed')).toHaveCount(0)
    const path = process.env.PANEL_SCREENSHOTS
    if (path) await page.screenshot({ path: path + '/session.png' })
    expect(local.writes()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})

test('optional ranking fields appear only when the CLI returns model evidence', async ({ page }) => {
  const backend = server()
  const candidate = {
    issue: { repoFullName: 'owner/argparse', number: 1, title: 'CLI validation' },
    category: 'high_value_ready',
    recommendation: {
      finalFeedScore: 80,
      baseRankScore: 76,
      decision: {
        adjustment: 4,
        verdict: 'recommend',
        scores: {
          fit: 81,
          impact: 76,
          scope: 78,
          verification: 93,
          activeWork: 6,
          availability: { available: 89, claimed: 4, patch: 3, resolved: 2, blocked: 2 },
        },
      },
    },
  }
  const meta = {
    id: 'ranking',
    title: 'Rust',
    issue: '',
    phase: 'candidates',
    mode: 'session',
    created: 1,
    updated: 3,
    pending: [],
    feedback: {},
  }
  const output = {
    candidates: [candidate],
    diagnostics: {
      assistance: {
        model: 'gpt-6-luna',
        scored: 1,
        requests: 1,
        cacheHits: 0,
        inputTokens: 223,
        estimatedCostNanos: 123000,
        elapsedMs: 990,
      },
    },
  }
  const step = {
    id: 'scout',
    kind: 'scout',
    label: '搜索与排序',
    status: 'completed',
    at: 1,
    end: 3,
    data: { output },
  }
  const panel = { workflowId: meta.id, panelKey: 'fixture', cursor: 1, snapshot: { meta, nodes: [step] } }
  try {
    const { frame, errors } = await mount(page, backend, {}, 'dark', { _meta: { panel } })
    await frame.getByText('gpt-6-luna').click()
    await expect(frame.getByText('$0.000123')).toBeVisible()
    await frame.locator('.candidate-title').click()
    await expect(frame.getByText('推荐参与')).toBeVisible()
    await frame.getByText('参与状态与判断依据').click()
    await expect(frame.getByText('89', { exact: true })).toBeVisible()
    await expect(frame.getByText('可验证性', { exact: true })).toBeVisible()
    await expect(frame.getByText('93', { exact: true })).toBeVisible()
    await expect(frame.getByText('AI +4', { exact: true })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    backend.close()
  }
})

test('control prepare waits for an explicit exception after a gate block', async ({ page }) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server(local)
  try {
    const { frame, errors } = await mount(page, backend, { issue: 'owner/argparse#1' })
    await frame.getByRole('button', { name: '评估 Issue' }).click()
    const prepare = frame.getByRole('button', { name: '准备工作区' })
    await expect(prepare).toBeEnabled()
    local.blockPreparation()
    await prepare.click()
    await expect(frame.getByText('准备条件未通过', { exact: true })).toBeVisible()
    const retry = frame.getByRole('button', { name: '申请例外并准备' })
    await expect(retry).toBeDisabled()
    expect(existsSync(resolve(backend.home, 'workspaces/owner__argparse'))).toBe(false)
    await frame.getByRole('textbox').fill('Explicitly requested in this offline fixture')
    await retry.click()
    await expect(frame.getByRole('button', { name: '批准任务包' })).toBeVisible({ timeout: 15000 })
    expect(local.writes()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})

test('a closed issue at prepare time invalidates the earlier assessment', async ({ page }) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server(local)
  try {
    const { frame, errors } = await mount(page, backend, { issue: 'owner/argparse#1' })
    await frame.getByRole('button', { name: '评估 Issue' }).click()
    await expect(frame.getByRole('button', { name: '准备工作区' })).toBeEnabled()
    local.closeIssue()
    await frame.getByText('准备工作区', { exact: true }).click()
    await expect(frame.getByRole('button', { name: '重新评估' })).toBeVisible()
    await expect(frame.getByText('工作区就绪', { exact: true })).toHaveCount(0)
    await expect(frame.getByText('批准任务包', { exact: true })).toHaveCount(0)
    expect(local.writes()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})
