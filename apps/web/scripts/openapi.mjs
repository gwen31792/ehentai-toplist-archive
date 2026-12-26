import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Next.js 和 OpenNext 共同发布 public 下的静态规范，Worker 无需解析 YAML 或加载校验器。
const source = '../../docs/toplist.openapi.yaml'
const output = 'public/openapi.json'
const cli = fileURLToPath(import.meta.resolve('@redocly/cli/bin/cli.js'))

function redocly(...args) {
  execFileSync(process.execPath, [cli, ...args], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, REDOCLY_TELEMETRY: 'off', REDOCLY_SUPPRESS_NOTIFICATIONS: 'true' },
    stdio: 'inherit',
  })
}

redocly('lint', source, '--extends', 'recommended-strict')
redocly('bundle', source, '--output', output)

// Ajv 只编译各个操作的 JSON Schema。展开对规范根节点的引用，避免把整个 OpenAPI 文件当作 Schema。
if (process.argv.includes('--test')) {
  redocly('bundle', output, '--dereferenced', '--output', 'dist/openapi.expanded.json')
}
