import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { EventSchemas } from '@ag-ui/core/schemas'
import { obj, rows, label, replay, type View, type Frame } from '../src/protocol.ts'
import type { server } from '../test/host.ts'

export interface Recording {
  name: string
  snapshot: View
  frames: Frame[]
}

// Exercise the same paged MCP path the real replay uses. Only the dedicated
// lab fixture can be exported by lab.sh, never the operator's own history.
export async function recordLab(host: ReturnType<typeof server>): Promise<Recording> {
  if (!host.lab) throw Error('Only disposable lab runs can be exported')
  const sync = async (args: Record<string, unknown>) =>
    obj(obj((await host.tool('issue_panel_sync', args))._meta).panel)
  const id = label(rows((await sync({ history: true })).history)[0]?.id)
  const panel = await sync({ workflowId: id })
  const view = panel.snapshot as View
  if (!id || view.meta.issue !== 'owner/argparse#1' || view.meta.phase !== 'succeeded')
    throw Error('No successful fixture to export')
  const frames: Frame[] = []
  while (frames.length < Number(panel.cursor)) {
    const page = await sync({ workflowId: id, after: frames.length, through: panel.cursor, replay: true })
    if (
      page.workflowId !== id ||
      !Array.isArray(page.frames) ||
      !page.frames.length ||
      page.frames[0].cursor !== frames.length + 1
    )
      throw Error('Missing replay page')
    frames.push(...page.frames)
  }
  if (frames.length !== panel.cursor) throw Error('Unexpected replay length')
  const payload = JSON.stringify({ name: '本地沙盒', snapshot: view, frames })
    .replaceAll(host.home, '~/issue-finder-lab')
    .replaceAll(host.home.replace(/^\/private\//, '/'), '~/issue-finder-lab')
  if (/"panelKey"|\/Users\/|github_pat_|sk-proj-|BEGIN PRIVATE KEY/i.test(payload))
    throw Error('Unexpected fixture content')
  return JSON.parse(payload)
}

export function savePreview(
  recordings: Recording[],
  html: string,
  file = resolve('../../../dist/issue-finder-lab.html'),
) {
  for (const { snapshot, frames, name } of recordings) {
    const events = frames.flatMap((frame) => frame.events)
    for (const event of events) EventSchemas.parse(event)
    if (!frames.length || !isDeepStrictEqual(replay(frames, frames.length)?.view, snapshot))
      throw Error('Replay did not reconstruct the exported snapshot')
    console.log(
      '✓ ' + name + ' · ' + frames.length + ' 帧 · ' + events.length + ' 个 AG-UI 事件 · 末帧与快照一致',
    )
  }
  // The JSON is carried as inert text, including any script-like issue,
  // diff or command content. The widget runs in a sandbox with no network.
  const payload = JSON.stringify({ html, recordings }).replaceAll('<', '\\u003c')
  const reader = readFileSync('lab/reader.html', 'utf8').replace('__PAYLOAD__', () => payload)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, reader, { mode: 0o600 })
  console.log('✓ 离线回放 ' + file)
  return file
}
