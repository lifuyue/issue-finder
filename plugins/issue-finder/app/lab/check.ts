import { expect, type FrameLocator, type Page } from '@playwright/test'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

export async function exercise(page: Page, frame: FrameLocator, interrupt: boolean) {
  page.setDefaultTimeout(12000)
  const capture = async (name: string) => {
    if (process.env.PANEL_SCREENSHOTS)
      await page.screenshot({ path: resolve(process.env.PANEL_SCREENSHOTS, 'lab-' + name + '.png') })
  }
  const button = (name: string) => frame.getByRole('button', { name, exact: true })
  const status = frame.locator('.task-heading .tag')
  async function width(name: string, pixels: number) {
    await page.getByRole('button', { name, exact: true }).click()
    await expect.poll(() => frame.locator('html').evaluate((el) => el.clientWidth)).toBe(pixels)
    await expect
      .poll(() =>
        frame
          .locator('html')
          .evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight + 1 &&
              [...el.querySelectorAll('main,.scroll,.task-heading,.desk,.tail,.wrap,[role="group"]')].every(
                (n) => n.scrollWidth <= n.clientWidth + 1,
              ),
          ),
      )
      .toBe(true)
  }
  await width('320', 320)
  await capture('start')
  await width('400', 400)
  await button('搜索 Issue').click()
  await expect(frame.locator('.candidate')).toHaveCount(3)
  await frame.locator('.candidate-title').filter({ hasText: 'Fix panic' }).click()
  await button('选择并评估').click()
  await button('准备工作区').click()
  await expect(button('批准任务包')).toBeVisible({ timeout: 12000 })
  await capture('review')
  await button('批准任务包').click()
  await button('批准并启动').click()
  await expect(frame.getByText('同一个参数出现两次，保留哪个值？')).toBeVisible({ timeout: 12000 })
  await capture('request')
  await width('320', 320)
  await capture('narrow')
  await frame.getByRole('radio', { name: '评估', exact: true }).click()
  await expect(status).toContainText('执行')
  await expect(button('准备工作区')).toHaveCount(0)
  await capture('inspect')
  await button('需要答复').click()
  await width('400', 400)
  console.log('✓ 搜索 → 评估 → 准备 → 两次批准 → Worker 提问')
  const reconnect = page.getByRole('button', { name: '重连', exact: true })
  await reconnect.click()
  await expect(reconnect).toBeEnabled({ timeout: 15000 })
  await expect(frame.getByRole('radio', { name: /保留最后一个/ })).toBeVisible({ timeout: 12000 })
  await button('执行轨迹').click()
  await expect(frame.getByRole('button', { name: /^轮次 · 1$/ })).toBeVisible()
  await button('执行轨迹').click()
  console.log('✓ 重建面板连接后恢复原轮次及待答复请求')
  if (interrupt) {
    await button('补充指令').click()
    await frame.getByRole('textbox', { name: '补充指令' }).fill('补充一个空输入测试')
    await button('发送指令').click()
    await button('全部记录').click()
    await frame.locator('.step-label.turn').click()
    await expect(frame.getByText('沙盒已收到补充内容，仅执行固定测试。')).toBeVisible({ timeout: 12000 })
    await button('返回概览').click()
    await expect(frame.getByRole('radio', { name: /保留最后一个/ })).toBeVisible()
    console.log('✓ 补充指令送达原轮次，待答复内容仍保留')
    await button('中断').click()
    await button('确认中断').click()
    await expect(status).toHaveText('已中断', { timeout: 12000 })
    console.log('✓ 中断已由 Worker 确认')
    return
  }
  await frame.getByRole('radio', { name: /保留最后一个/ }).check()
  await button('提交答复').click()
  await expect(status).toHaveText('已通过', { timeout: 20000 })
  await expect(frame.getByLabel('2 项测试通过')).toBeVisible()
  await capture('passed')
  await width('320', 320)
  await capture('result-320')
  await width('铺满', 960)
  await expect(frame.locator('main.fullscreen')).toBeVisible()
  await capture('wide')
  await width('400', 400)
  console.log('✓ 答复 → 修改 src/lib.rs → rustc --test → submit_result → 验收')
  await button('差异').click()
  await expect(frame.locator('.code.diff').first()).toContainText('flags.last()')
  await capture('diff')
  await button('差异').click()
  await button('回放').click()
  const slider = frame.getByLabel('回放进度')
  await slider.press('End')
  await expect(status).toHaveText('回放 · 已通过')
  await expect(button('批准并启动')).toHaveCount(0)
  await page.getByRole('button', { name: '深色' }).click()
  await expect(frame.locator('html')).toHaveAttribute('data-theme', 'dark')
  await capture('replay')
  await width('320', 320)
  await capture('replay-320')
  console.log('✓ diff → 回放 → 深色')
}

export async function checkPreview(page: Page, file: string) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push('Unexpected remote request')
  })
  await page.route(/^https?:/, (route) => route.abort())
  await page.goto(pathToFileURL(file).href)
  const frame = page.frameLocator('iframe')
  const button = (name: string) => frame.getByRole('button', { name, exact: true })
  const status = frame.locator('.task-heading .tag')
  await expect(status).toHaveText('已通过')
  await button('差异').click()
  await expect(frame.locator('.code.diff').first()).toBeVisible()
  await button('回放').click()
  const slider = frame.getByRole('slider', { name: '回放进度' })
  await expect(slider).toHaveAttribute('aria-valuenow', '1')
  await slider.press('End')
  await expect(status).toHaveText('回放 · 已通过')
  await expect(button('提交答复')).toHaveCount(0)
  await button('退出回放').click()
  await button('历史记录').click()
  await frame.locator('.record').first().click()
  await expect(status).toHaveText('已通过')
  await expect(button('新建搜索')).toHaveCount(0)
  const moments = page.getByRole('combobox', { name: '跳到关键时刻' })
  await moments.selectOption({ label: '批准执行' })
  await expect(frame.getByRole('region', { name: '批准执行' })).toBeVisible()
  await expect(button('批准并启动')).toHaveCount(0)
  await moments.selectOption({ label: '等待答复' })
  await expect(frame.getByRole('region', { name: '需要答复' })).toBeVisible()
  await expect(button('提交答复')).toHaveCount(0)
  await expect(button('中断')).toHaveCount(0)
  await button('退出回放').click()
  await expect(status).toHaveText('已通过')
  expect(errors).toEqual([])
  console.log('✓ file:// 打开 → 差异 → 回放 → 历史 → 跳转审批与答复 · 0 次外部请求')
}
