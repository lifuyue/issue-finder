import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import tailwindcss from '@tailwindcss/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  plugins: [
    tailwindcss(),
    viteSingleFile(),
    {
      name: 'panel:embed-notices',
      enforce: 'post',
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          const report = bundle['licenses.json']
          const html = bundle['index.html']
          if (report?.type !== 'asset' || html?.type !== 'asset') throw Error('Missing panel assets')
          const entries: { name: string; version: string; text?: string; identifier?: string }[] = JSON.parse(
            String(report.source),
          )
          // Vite traces bundled JS modules. Tailwind also contributes CSS.
          const notices = new Map<string, string[]>()
          for (const entry of entries) {
            const license = entry.text || entry.identifier || ''
            if (!notices.has(license)) notices.set(license, [])
            notices.get(license)!.push(entry.name + '@' + entry.version)
          }
          const tailwind = readFileSync('node_modules/tailwindcss/LICENSE', 'utf8')
          const content = JSON.stringify([...notices, [tailwind, ['tailwindcss']]]).replaceAll('<', '\\u003c')
          html.source = String(html.source).replace(
            '</body>',
            () => '<script type="application/json" id="licenses">' + content + '</script></body>',
          )
          delete bundle['licenses.json']
        },
      },
    },
  ],
  css: {
    postcss: {
      plugins: [
        {
          postcssPlugin: 'omit-unused-math-fonts',
          AtRule: {
            'font-face': (rule) => {
              // Apps SDK UI includes KaTeX. This offline panel displays plain
              // text and diffs, so it must not request any CDN fonts.
              if (rule.toString().includes('KaTeX_')) rule.remove()
            },
          },
        },
      ],
    },
  },
  build: {
    license: { fileName: 'licenses.json' },
    target: 'es2022',
    cssCodeSplit: false,
    modulePreload: false,
    rolldownOptions: {
      onLog(level, log, forward) {
        // This resource is entirely client-side. React server component
        // boundaries in UI dependencies have no effect inside the widget.
        if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('"use client"')) return
        forward(level, log)
      },
    },
  },
  test: { include: ['test/**/*.test.ts'] },
})
