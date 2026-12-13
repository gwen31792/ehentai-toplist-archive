import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  plugins: [cloudflare({ remoteBindings: mode !== 'offline' })],
  server: { port: 8787 },
  environments: {
    ssr: { build: { sourcemap: false } },
  },
}))
