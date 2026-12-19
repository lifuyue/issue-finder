import { defineConfig } from 'vitest/config'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  plugins: [viteSingleFile()],
  build: { target: 'es2022', cssCodeSplit: false, modulePreload: false },
  test: { include: ['test/**/*.test.ts'] },
})
