'use client'

import { useEffect } from 'react'

import { Moon, Sun } from 'lucide-react'

export function ThemeToggle() {
  // 挂载后再读取浏览器偏好，两个图标始终由根元素的 dark 类控制显隐，避免首屏渲染不一致。
  useEffect(() => {
    const savedTheme = localStorage.getItem('theme')
    const darkMode = savedTheme === 'dark' || (!savedTheme && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.classList.toggle('dark', darkMode)
  }, [])

  const toggleDarkMode = () => {
    const darkMode = document.documentElement.classList.toggle('dark')
    localStorage.setItem('theme', darkMode ? 'dark' : 'light')
  }

  return (
    <button
      onClick={toggleDarkMode}
      className="rounded-full bg-zinc-100 p-2 text-zinc-900 transition-colors hover:text-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:text-zinc-400"
    >
      <Moon size={24} className="dark:hidden" />
      <Sun size={24} className="hidden dark:block" />
    </button>
  )
}
