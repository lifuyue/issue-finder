// Preserve actual patch lines verbatim. In the reading view only omit the
// redundant git index hashes and repeated, identical file headers.
export type PatchLine = {
  text: string
  kind: 'add' | 'remove' | 'hunk' | 'path' | ''
  old?: number
  next?: number
}

export function parsePatch(diff: string) {
  let inHunk = false,
    old = 0,
    next = 0,
    added = 0,
    removed = 0
  const lines: PatchLine[] = []
  const source = diff.split('\n')
  if (!source.at(-1)) source.pop()
  for (let i = 0; i < source.length; i++) {
    const text = source[i]
    if (text.startsWith('diff --git ')) {
      inHunk = false
      const match = /^diff --git a\/(.+) b\/\1$/.exec(text)
      if (
        match &&
        /^index [a-f0-9]+\.\.[a-f0-9]+( \d+)?$/.test(source[i + 1]) &&
        source[i + 2] === '--- a/' + match[1] &&
        source[i + 3] === '+++ b/' + match[1] &&
        source[i + 4]?.startsWith('@@ ')
      ) {
        lines.push({ text: match[1], kind: 'path' })
        i += 3
        continue
      }
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) {
      inHunk = true
      old = Number(hunk[1])
      next = Number(hunk[2])
      lines.push({ text, kind: 'hunk' })
    } else if (inHunk && text.startsWith('+')) {
      added++
      lines.push({ text, kind: 'add', next: next++ })
    } else if (inHunk && text.startsWith('-')) {
      removed++
      lines.push({ text, kind: 'remove', old: old++ })
    } else if (inHunk && text.startsWith(' ')) {
      lines.push({ text, kind: '', old: old++, next: next++ })
    } else {
      if (!text.startsWith('\\')) inHunk = false
      lines.push({ text, kind: '' })
    }
  }
  const incomplete = /\[(?:redacted|truncated)\]/i.test(diff)
  return { lines, counts: incomplete || (!added && !removed) ? null : { added, removed } }
}
