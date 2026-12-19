import { EventSchemas } from '@ag-ui/core/schemas'
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import {
  apply,
  firstFrame,
  group,
  obj,
  reduce,
  replay,
  snapshot,
  type Frame,
  type PanelData,
} from '../src/protocol'
import { server } from './host'

function check(frames: Frame[]) {
  let segment: string | undefined
  const spans = new Set<string>()
  const starts = new Set<string>()
  for (const [i, frame] of frames.entries()) {
    expect(frame.cursor).toBe(i + 1)
    for (const event of frame.events) {
      const result = EventSchemas.safeParse(event)
      if (!result.success) throw Error(event.type + ' ' + result.error.message)
      const e = obj(event)
      if (event.type !== 'RUN_STARTED')
        expect(segment, 'event outside a run at frame ' + frame.cursor).toBeDefined()
      if (event.type === 'RUN_STARTED') {
        expect(segment).toBeUndefined()
        expect(starts.has(event.runId)).toBe(false)
        if (event.parentRunId) expect(starts.has(event.parentRunId)).toBe(true)
        segment = event.runId
        starts.add(segment)
      } else if (event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR') {
        expect(segment).toBeDefined()
        if (event.type === 'RUN_FINISHED') expect(event.runId).toBe(segment)
        segment = undefined
      }
      const id = String(e.messageId ?? e.stepName ?? e.toolCallId)
      if (['STEP_STARTED', 'TOOL_CALL_START', 'TEXT_MESSAGE_START'].includes(event.type)) {
        expect(spans.has(id)).toBe(false)
        spans.add(id)
      }
      if (['STEP_FINISHED', 'TOOL_CALL_END', 'TEXT_MESSAGE_END'].includes(event.type)) {
        expect(spans.delete(id)).toBe(true)
      }
    }
  }
  expect(segment).toBeUndefined()
  expect(spans.size).toBe(0)
  const state = replay(frames, frames.length)!
  expect(state.cursor).toBe(frames.length)
  const ids = state.view.nodes.map((n) => n.id)
  expect(new Set(ids).size).toBe(ids.length)
  for (const { id } of state.view.nodes.filter((n) => n.kind === 'command')) {
    const cursor = firstFrame(frames, id)
    expect(replay(frames, cursor)?.view.nodes.some((n) => n.id === id)).toBe(true)
    expect(replay(frames, cursor - 1)?.view.nodes.some((n) => n.id === id) ?? false).toBe(false)
  }
  expect(() => firstFrame(frames, 'missing-command')).toThrow(/找不到/)
  for (const n of state.view.nodes) if (n.parentId) expect(ids.indexOf(n.parentId)).toBeGreaterThanOrEqual(0)
  // Redelivery of a transport page cannot duplicate items.
  expect(apply(state, { workflowId: state.view.meta.id, frames })).toBe(state)
  expect(() => reduce(state, { cursor: state.cursor + 2, at: 0, events: [] })).toThrow(/缺口/)
  return state
}

describe('Rust MCP transport → AG-UI 1.0 → widget', () => {
  test('the server emits valid protocol events, protects panel metadata and replays an exact snapshot', async () => {
    const backend = server()
    try {
      const { tools } = await backend.initialize()
      expect(tools.map((t) => t.name)).toContain('issue_panel_sync')
      const result = await backend.tool('issue_panel_open', {})
      const open = obj(obj(result._meta).panel)
      expect(JSON.stringify(result.structuredContent)).not.toContain('panelKey')
      const input = { op: 'scout', requestId: 'fixture-01', query: 'offline' }
      expect((await backend.tool('issue_panel_action', input)).isError).toBe(true)
      const click = { ...input, panelKey: open.panelKey }
      const res = await backend.tool('issue_panel_action', click)
      expect(res.isError).toBe(false)
      const first = snapshot(obj(obj(res._meta).panel))
      const id = first.view.meta.id
      let current: PanelData
      const until = Date.now() + 8000
      do {
        await new Promise((resolve) => setTimeout(resolve, 25))
        current = obj(obj((await backend.tool('issue_panel_sync', { workflowId: id }))._meta).panel)
        if (Date.now() > until) throw Error('Worker did not settle')
      } while (current.snapshot?.meta.busy)
      const page = obj(
        obj((await backend.tool('issue_panel_sync', { workflowId: id, after: 0, replay: true }))._meta).panel,
      ) as PanelData
      expect(check(page.frames!)).toEqual(snapshot(current))
      const duplicate = obj(obj((await backend.tool('issue_panel_action', click))._meta).panel) as PanelData
      expect(duplicate.cursor).toBe(current.cursor)
    } finally {
      backend.close()
    }
  })

  test.runIf(process.env.PANEL_REPLAY)(
    'a captured, completed Supervisor run replays with closed spans',
    () => {
      const file = process.env.PANEL_REPLAY!
      const frames = JSON.parse(readFileSync(file + '/replay.json', 'utf8')) as Frame[]
      const state = check(frames)
      expect(state.view).toEqual(JSON.parse(readFileSync(file + '/snapshot.json', 'utf8')))
      expect(state.view.meta.outcome?.status).toBe('succeeded')
      expect(
        Array.from(group(state.view.nodes).values()).some((g) => g.some((n) => n.kind === 'command')),
      ).toBe(true)
    },
  )
})
