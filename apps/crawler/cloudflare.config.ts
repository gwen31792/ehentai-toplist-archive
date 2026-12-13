import { bindings, defineConfig, exports, triggers } from 'cf/config'

const name = 'ehentai-toplist-archive-crawler'
const queue = 'ehentai-toplist-archive'

export default defineConfig({
  worker: {
    name,
    entrypoint: 'src/index.ts',
    compatibilityDate: '2025-09-17',
    compatibilityFlags: ['nodejs_compat'],
    workersDev: false,
    observability: { enabled: true },
    triggers: [
      triggers.scheduled({ schedule: '0 1 * * *' }), // Toplist
      triggers.scheduled({ schedule: '0 13 * * 1' }), // Tags translation
      triggers.scheduled({ schedule: '15 * * * *' }), // Gallery details
      triggers.scheduled({ schedule: '30 */3 * * *' }), // Preview assets
      triggers.queue({ name: queue }),
    ],
    exports: {
      // 0001_add_fetch_proxy 用 new_classes 创建了这个命名空间，沿用原有存储。
      FetchProxy: exports.durableObject({ storage: 'legacy-kv' }),
    },
    env: {
      DB: bindings.d1({
        name: 'ehentai-toplist-archive',
        id: '48fbbd89-2ea8-4543-b6b8-cb5ca5d6d805',
        dev: { remote: true },
      }),
      KV: bindings.kv({ id: '61b409af67a3475daaf5bb97e34b461c' }),
      QUEUE: bindings.queue({ name: queue }),
      // 保留现有绑定，当前兼容日期下不能直接改用 ctx.exports。
      FETCH_DO: bindings.durableObject({ worker: name, exportName: 'FetchProxy' }),
      IPB_MEMBER_ID: bindings.secret(),
      STAR: bindings.secret(),
      GITHUB_PAT: bindings.secret(),
      CLOUDFLARE_API_TOKEN: bindings.secret(),
      CLOUDFLARE_ACCOUNT_ID: bindings.secret(),
      KV_NAMESPACE_ID: bindings.secret(),
    },
  },
})
