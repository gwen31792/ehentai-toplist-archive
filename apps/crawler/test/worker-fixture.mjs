import { registerHooks } from 'node:module'

// Node.js 没有 Workers 运行时。只在加载入口时补上基类构造函数，代理和回执方法均执行实际代码。
const hooks = registerHooks({
  load(url, context, next) {
    if (url !== 'cloudflare:workers') return next(url, context)
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }',
    }
  },
})

const { default: worker, FetchProxy } = await import('../src/index.ts').finally(() => hooks.deregister())
export { worker as default, FetchProxy }
