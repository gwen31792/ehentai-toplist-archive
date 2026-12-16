import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createThemeStore } from '../src/lib/stores/theme-store.ts'
import { parseTheme } from '../src/lib/theme.ts'

// Node 可能自带只读的 localStorage 属性，测试结束后还原原始描述符。
function mockBrowserValue(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original)
    else delete globalThis[name]
  })
}

test('服务端只接受手动选择的深浅色，缺失或无效的偏好跟随系统', () => {
  for (const value of ['dark', 'light']) assert.equal(parseTheme(value), value)
  for (const value of [undefined, null, '', 'DARK', 'auto']) assert.equal(parseTheme(value), 'system')
})

test('Cookie 优先于旧记录，不同根布局的主题状态独立', t => {
  const getItem = t.mock.fn(() => 'light')
  mockBrowserValue(t, 'localStorage', { getItem })
  mockBrowserValue(t, 'document', { cookie: 'theme=dark' })
  const first = createThemeStore('dark')
  const second = createThemeStore('dark')
  first.getState().migrateLegacyTheme()
  assert.equal(getItem.mock.callCount(), 0)
  first.getState().toggleTheme()
  assert.equal(first.getState().theme, 'light')
  assert.equal(second.getState().theme, 'dark')
  assert.equal(first.getInitialState().theme, 'dark')
})

test('跟随系统时按点击瞬间的配色切换，后续点击以手动选择为准', t => {
  const matchMedia = t.mock.fn(() => ({ matches: true }))
  mockBrowserValue(t, 'window', { matchMedia })
  mockBrowserValue(t, 'document', { cookie: '' })
  mockBrowserValue(t, 'localStorage', { removeItem: t.mock.fn() })
  const store = createThemeStore('system')
  assert.equal(matchMedia.mock.callCount(), 0)
  store.getState().toggleTheme()
  assert.equal(store.getState().theme, 'light')
  assert.match(document.cookie, /^theme=light; path=\//)
  store.getState().toggleTheme()
  assert.equal(store.getState().theme, 'dark')
  assert.match(document.cookie, /^theme=dark; path=\//)
  assert.equal(matchMedia.mock.callCount(), 1)
})

test('旧偏好只在挂载后迁移，Cookie 写入成功后才删除旧记录', t => {
  const removeItem = t.mock.fn()
  mockBrowserValue(t, 'localStorage', { getItem: () => 'dark', removeItem })
  const browser = { cookie: '' }
  mockBrowserValue(t, 'document', browser)
  const store = createThemeStore('system')
  assert.equal(store.getInitialState().theme, 'system')
  store.getState().migrateLegacyTheme()
  store.getState().migrateLegacyTheme()
  assert.equal(store.getState().theme, 'dark')
  assert.match(browser.cookie, /^theme=dark;/)
  assert.equal(removeItem.mock.callCount(), 1)
  assert.deepEqual(removeItem.mock.calls[0].arguments, ['theme'])

  // 模拟浏览器静默拒绝写入 Cookie，其他名称相近的 Cookie 不能被误判成写入成功。
  Object.defineProperty(browser, 'cookie', { get: () => 'other-theme=dark', set: t.mock.fn() })
  const blocked = createThemeStore('system')
  blocked.getState().migrateLegacyTheme()
  assert.equal(blocked.getState().theme, 'dark')
  assert.equal(removeItem.mock.callCount(), 1)
})
