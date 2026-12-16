'use client'

import { use } from 'react'

import { Moon, Sun } from 'lucide-react'

import { ThemeToggleContext } from '@/components/locale-html'

export function ThemeToggle() {
  const toggleTheme = use(ThemeToggleContext)

  // 始终渲染两个图标，由同一套深色规则决定显隐，避免水合时替换节点。
  return (
    <button
      onClick={toggleTheme}
      className="rounded-full bg-zinc-100 p-2 text-zinc-900 transition-colors hover:text-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:text-zinc-400"
    >
      <Moon size={24} className="dark:hidden" />
      <Sun size={24} className="hidden dark:block" />
    </button>
  )
}
