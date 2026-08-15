import { defineConfig } from 'tsdown'

/** Host-only DSH plugin package: plain ESM node half, no client bundle. */
export default defineConfig([
  {
    name: '@bryan-cmf/dsh-infra-observability',
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  },
])
