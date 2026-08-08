import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.integration.test.ts', 'test/authorization.test.ts'],
    fileParallelism: false,
  },
})
