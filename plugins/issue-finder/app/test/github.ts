// Tiny loopback GitHub and real local git repositories. Neither the panel
// process nor its git children need an external credential for this test.
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { once } from 'node:events'

export async function fixture(parser?: string) {
  const root = mkdtempSync(resolve(tmpdir(), 'panel-git-'))
  const repositories = ['argparse', 'sprout', 'console-kit']
  const titles = [
    'Fix panic when parsing repeated CLI flags',
    'Guard empty input in the Rust parser',
    'Report invalid arguments without a panic',
  ]
  const created = new Date().toISOString()
  let closed = false
  function issue(repo: string) {
    const i = repositories.indexOf(repo)
    return {
      id: i + 1,
      number: 1,
      title: titles[i],
      body: parser
        ? 'Steps to reproduce: parse repeated flags --port 80 --port 81 in the Rust parser. Actual behavior: assertion panic in src/lib.rs. Expected behavior: select one value without a panic, or None for empty input. Add regression tests for both cases.'
        : 'Steps to reproduce: run the Rust CLI parser with a repeated flag. The parser currently panics in src/lib.rs. Expected behavior is a graceful error. Actual behavior is a panic. Suggested fix: guard the empty parse branch and verify with cargo test.',
      html_url: 'https://github.com/owner/' + repo + '/issues/1',
      repository_url: api + '/repos/owner/' + repo,
      labels: [{ name: 'good first issue' }],
      locked: false,
      state: closed ? 'closed' : 'open',
      created_at: created,
      updated_at: created,
      assignees: [],
      comments: 1,
      author_association: 'CONTRIBUTOR',
      user: { login: 'reporter' },
    }
  }
  for (const repo of repositories) {
    const cwd = resolve(root, repo + '.git')
    mkdirSync(resolve(cwd, 'src'), { recursive: true })
    writeFileSync(resolve(cwd, 'src/lib.rs'), parser ?? 'pub fn parse() {}\n')
    writeFileSync(
      resolve(cwd, 'Cargo.toml'),
      '[package]\nname="local-fixture"\nversion="0.1.0"\nedition="2021"\n',
    )
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=local',
          '-c',
          'user.email=test@example.invalid',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.hooksPath=/dev/null',
          ...args,
        ],
        { cwd, env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } },
      )
    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-qm', 'Offline fixture')
  }
  let writes = 0
  const searches: URLSearchParams[] = []
  const server = createServer((req, res) => {
    const path = req.url!.split('?')[0]
    const repo = path.split('/')[3]
    let body: unknown = []
    if (req.method !== 'GET') {
      writes++
      res.statusCode = 403
    } else if (path === '/search/issues') {
      searches.push(new URL(req.url!, api).searchParams)
      body = { total_count: 3, incomplete_results: false, items: repositories.map(issue) }
    } else if (!repositories.includes(repo)) res.statusCode = 404
    else if (path.endsWith('/issues/1')) body = issue(repo)
    else if (path.endsWith('/comments'))
      body = [
        {
          id: 10,
          body: 'Maintainer note: this is a good first contribution.',
          html_url: 'https://github.com/owner/' + repo + '/issues/1#issuecomment-10',
          author_association: 'MEMBER',
          created_at: created,
          updated_at: created,
          user: { login: 'maintainer' },
        },
      ]
    else if (path.endsWith('/stargazers'))
      body = Array.from({ length: 20 }, (_, i) => ({ starred_at: created, user: { login: 'star-' + i } }))
    else if (path.endsWith('/forks'))
      body = Array.from({ length: 12 }, (_, i) => ({ created_at: created, owner: { login: 'fork-' + i } }))
    else if (path === '/repos/owner/' + repo)
      body = {
        full_name: 'owner/' + repo,
        name: repo,
        description: 'Rust CLI parser developer tools',
        stargazers_count: repo === 'argparse' ? 12500 : repo === 'sprout' ? 2500 : 780,
        forks_count: repo === 'argparse' ? 560 : 220,
        subscribers_count: 50,
        open_issues_count: 12,
        pushed_at: created,
        created_at: '2025-01-01T00:00:00Z',
        updated_at: created,
        default_branch: 'main',
        topics: ['rust', 'cli', 'parser'],
        language: 'Rust',
        archived: false,
      }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No fixture port')
  const api = 'http://127.0.0.1:' + address.port
  return {
    api,
    searches,
    extra: {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'url.file://' + root + '/.insteadOf',
      GIT_CONFIG_VALUE_0: 'https://github.com/owner/',
      GIT_ALLOW_PROTOCOL: 'file',
    },
    writes: () => writes,
    closeIssue: () => {
      closed = true
    },
    close: () => {
      server.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}
