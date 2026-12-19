import { test, expect } from '@playwright/test'
import { mount, server } from './host'

test('widget starts in a sandbox, respects host controls, rejects bad issues and restores a saved search', async ({
  page,
}) => {
  const backend = server()
  try {
    const { frame, events, errors } = await mount(page, backend, { view: 'issue', issue: 'not-an-issue' })
    await expect(frame.getByLabel('Issue 地址')).toHaveValue('not-an-issue')
    await frame.getByRole('button', { name: '评估 Issue' }).click()
    await expect(frame.getByRole('alert')).toBeVisible()
    await frame.getByTitle('关闭提示').click()
    await frame.getByTitle('全屏', { exact: true }).click()
    await expect(frame.getByTitle('退出全屏')).toBeVisible()
    await frame.getByText('搜索候选', { exact: true }).click()
    await frame.getByLabel('GitHub 搜索条件').fill('is:open fixture')
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.getByText('搜索与排序', { exact: true })).toBeVisible()
    await expect(frame.getByText('查看候选', { exact: true })).toBeVisible({ timeout: 15000 })
    await frame.getByTitle('历史记录').click()
    await frame.locator('.record').first().click()
    await frame.getByText('回放', { exact: true }).click()
    await expect(frame.getByLabel('回放进度')).toBeVisible()
    await frame.getByLabel('下一帧').click()
    await frame.getByText('退出回放', { exact: true }).click()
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
    await expect(frame.getByTitle('全屏', { exact: true })).toHaveCount(0)
    await frame.getByLabel('GitHub 搜索条件').fill('parser')
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.locator('.candidate')).toHaveCount(3)
    await frame.getByText('回放', { exact: true }).click()
    await expect(frame.getByRole('alert')).toContainText('历史记录不完整')
    await expect(frame.getByLabel('回放进度')).toHaveCount(0)
    await frame.locator('.candidate-title').first().click()
    await expect(frame.getByText('询问 Codex')).toHaveCount(0)
    await expect(frame.getByText('选择并评估', { exact: true })).toBeEnabled()
    expect(local.writes()).toBe(0)
    expect(errors).toEqual([])
  } finally {
    backend.close()
    local.close()
  }
})

test('installed desktop App Server exposes the real resource, timeline, diff and replay', async ({
  page,
}) => {
  test.skip(!process.env.PANEL_CODEX_HOME, 'Only for an isolated local plugin install')
  const backend = server({ desktop: true })
  try {
    const { frame, errors, events } = await mount(page, backend, {}, 'light')
    await expect(frame.getByText('最近任务')).toBeVisible()
    const capture = async (name: string) => {
      const path = process.env.PANEL_SCREENSHOTS
      if (path) await page.screenshot({ path: path + '/' + name + '.png', animations: 'disabled' })
    }
    await capture('home')
    await frame.locator('.record').first().click()
    await expect(frame.getByText('最终结果', { exact: true })).toBeVisible()
    await capture('timeline')
    await frame.getByText('差异', { exact: true }).click()
    await expect(frame.locator('.code.diff').first()).toBeVisible()
    await frame.getByTitle('全屏', { exact: true }).click()
    await page.setViewportSize({ width: 1160, height: 890 })
    await expect(frame.locator('main.fullscreen')).toBeVisible()
    await expect(frame.locator('.task-heading')).toHaveCSS('max-width', '840px')
    await frame.getByText('差异', { exact: true }).click()
    await capture('fullscreen')
    await frame.getByTitle('退出全屏', { exact: true }).click()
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
    await frame.getByText('差异', { exact: true }).click()
    await expect(frame.locator('.code.diff').first()).toBeInViewport()
    await capture('diff')
    await frame.getByText('询问 Codex').first().click()
    await expect.poll(() => events).toContain('ui/message')
    expect(events).toContain('ui/update-model-context')
    await frame.getByText('回放', { exact: true }).click()
    await expect(frame.getByLabel('回放进度')).toBeVisible()
    await frame.getByLabel('回放进度').press('End')
    await expect(frame.getByText('最终结果', { exact: true })).toBeVisible()
    await capture('replay')
    expect(await frame.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth)).toEqual(true)
    await expect(frame.getByText('询问 Codex')).toHaveCount(0)
    await frame.getByTitle('新建搜索').click()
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
    await frame.locator('.candidate input').first().check()
    await frame.locator('.candidate input').nth(1).check()
    await expect(frame.getByRole('table')).toBeVisible()
    await capture('compare')
    await frame.getByText('清除选择', { exact: false }).click()
    await frame.locator('.candidate-title').first().click()
    await frame.getByRole('button', { name: '忽略', exact: true }).click()
    await frame.getByRole('button', { name: '恢复', exact: true }).click()
    await frame.getByText('选择并评估', { exact: true }).click()
    await expect(frame.getByText('可以准备工作区')).toBeVisible()
    await frame.getByText('准备工作区', { exact: true }).click()
    await expect(frame.getByText('批准任务包', { exact: true })).toBeVisible({ timeout: 15000 })
    await capture('review')
    const preparation = frame.locator('.step-head').filter({ hasText: '准备工作区' }).first()
    await preparation.click()
    await expect(frame.getByText('工作区就绪', { exact: true })).toBeVisible()
    await expect(frame.getByText('已写入交接文件', { exact: true })).toBeVisible()
    await preparation.click()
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

test('anonymous search keeps enough GitHub requests for assessment', async ({ page }) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server({ api: local.api, extra: { PATH: '', GITHUB_TOKEN: '' } })
  try {
    const { frame, errors } = await mount(page, backend, { query: 'parser' })
    await frame.getByText('搜索 Issue', { exact: true }).click()
    await expect(frame.getByText(/未登录 GitHub/)).toBeVisible()
    expect(local.searches.map((query) => query.get('per_page'))).toEqual(['6'])
    await frame.locator('.candidate-title').first().click()
    await frame.getByText('选择并评估', { exact: true }).click()
    await expect(frame.getByText('可以准备工作区')).toBeVisible()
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
    await expect(frame.getByText('可以准备工作区')).toBeVisible()
    await frame.getByRole('button', { name: '当前会话', exact: true }).click()
    await frame.getByText('准备工作区', { exact: true }).click()
    await expect(frame.getByText('当前会话继续实现')).toBeVisible({ timeout: 15000 })
    await expect(frame.getByText('批准任务包')).toHaveCount(0)
    await expect(frame.getByText('补充指令')).toHaveCount(0)
    await frame.getByText('读取工作区状态', { exact: true }).click()
    await expect(frame.getByText('读取当前会话工作区')).toBeVisible()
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

test('a closed issue at prepare time invalidates the earlier assessment', async ({ page }) => {
  const { fixture } = await import('./github')
  const local = await fixture()
  const backend = server(local)
  try {
    const { frame, errors } = await mount(page, backend, { issue: 'owner/argparse#1' })
    await frame.getByRole('button', { name: '评估 Issue' }).click()
    await expect(frame.getByText('可以准备工作区')).toBeVisible()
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
