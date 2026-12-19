import { expect, test } from '@playwright/test'
import { mount, server } from './host'
import type { Data } from '../src/protocol'

// Drive real widget gestures against inert snapshots. This test never forwards
// a comment or touches a GitHub server, even when the final button is clicked.
test('a narrow six-stage task keeps publication separate and invalidates stale confirmations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 660 })
  const backend = server()
  const actions: Data[] = []
  const id = 'publication'
  let version = 1
  let comment = { body: 'I verified the fix in the fixture.', status: 'draft', redacted: false }
  const snapshot = () => {
    const meta = {
      id,
      version,
      title: 'Fix repeated flags',
      mode: 'dispatch',
      issue: 'owner/argparse#1',
      phase: 'succeeded',
      created: 1,
      updated: 30,
      pending: [],
      feedback: {},
      github: comment,
      outcome: { status: 'succeeded' },
    }
    const nodes = ['scout', 'assess', 'prepare', 'turn', 'outcome'].map((kind, i) => ({
      kind,
      id: kind,
      at: i + 1,
      end: i + 2,
      status: 'completed',
      label: kind,
      data: {},
    }))
    nodes.push({
      id: 'comment',
      at: 10,
      end: 12,
      kind: 'github',
      status: comment.status === 'posted' ? 'completed' : 'needs_input',
      label: 'GitHub 评论',
      data: comment,
    })
    return {
      _meta: { panel: { workflowId: id, panelKey: 'test', cursor: version, snapshot: { meta, nodes } } },
    }
  }
  backend.tool = async (name, args) => {
    if (name === 'issue_panel_action') {
      actions.push(args)
      version++
      comment = { ...comment, status: args.op === 'approveComment' ? 'approved' : 'posted' }
    }
    return snapshot()
  }
  try {
    const { frame, errors } = await mount(page, backend, {}, 'light', snapshot())
    const button = (name: string) => frame.getByRole('button', { name, exact: true })
    const stage = (name: string) => frame.getByRole('radio', { name, exact: true })
    await expect(stage('发布')).toBeChecked()
    await expect(frame.getByRole('radio')).toHaveCount(6)
    await expect(button('发布评论')).toHaveCount(0)
    await stage('验收').click()
    await expect(frame.getByRole('region', { name: '验收结果' })).toBeVisible()
    await expect(button('批准草稿')).toHaveCount(0)
    const nav = frame.locator('.phases')
    await expect.poll(() => nav.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await button('确认评论').click()
    await button('批准草稿').click()
    await button('发布评论').click()
    await expect(button('确认发布评论')).toBeVisible()
    expect(actions.map((a) => a.op)).toEqual(['approveComment'])
    version++
    comment = { ...comment, body: 'Updated evidence from a different review.', redacted: true }
    await button('刷新').click()
    await expect(frame.getByText(comment.body)).toBeVisible()
    await expect(button('确认发布评论')).toHaveCount(0)
    await expect(button('发布评论')).toBeDisabled()
    version++
    comment = { ...comment, redacted: false }
    await button('刷新').click()
    await button('发布评论').click()
    await button('确认发布评论').click()
    await expect.poll(() => actions.length).toBe(2)
    expect(actions[1]).toMatchObject({ op: 'post', confirm: true, version: 4, workflowId: id })
    expect(errors).toEqual([])
  } finally {
    backend.close()
  }
})
