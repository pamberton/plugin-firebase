import path from 'path'
import { loadEnv } from 'payload/node'
import { fileURLToPath } from 'url'
import { defineConfig } from 'vitest/config'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export default defineConfig(() => {
  loadEnv(path.resolve(dirname, './dev'))

  return {
    resolve: {
      alias: {
        '@payload-config': path.resolve(dirname, './dev/payload.config.ts'),
      },
      tsconfigPaths: true,
    },
    test: {
      environment: 'node',
      include: ['src/__tests__/**/*.test.ts', 'dev/int.spec.ts', 'dev/**/*.int.spec.ts'],
      hookTimeout: 30_000,
      testTimeout: 30_000,
    },
  }
})
