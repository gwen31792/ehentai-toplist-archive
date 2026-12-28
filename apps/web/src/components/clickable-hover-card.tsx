'use client'

import { useRef, type ComponentProps, type ComponentRef, type ReactElement, type ReactNode } from 'react'

import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'

interface ClickableHoverCardProps
  extends
    Pick<ComponentProps<typeof HoverCardContent>, 'align' | 'side' | 'sideOffset' | 'className'>,
    Pick<ComponentProps<typeof HoverCard>, 'open' | 'onOpenChange' | 'closeDelay'> {
  children: ReactElement
  disabled?: boolean
  content: ReactNode
  openDelay: number
}

// 每张卡片只识别自己的触发元素，点击其他行或按钮时仍允许 Radix 关闭当前卡片。
export function ClickableHoverCard({
  children,
  disabled,
  content,
  openDelay,
  closeDelay = 100,
  open,
  onOpenChange,
  ...contentProps
}: ClickableHoverCardProps) {
  const triggerRef = useRef<ComponentRef<typeof HoverCardTrigger>>(null)
  if (disabled) return children

  return (
    <HoverCard open={open} onOpenChange={onOpenChange} openDelay={openDelay} closeDelay={closeDelay}>
      <HoverCardTrigger
        asChild
        ref={triggerRef}
        onBlur={event => {
          // 打开新标签页会让原页面失焦。鼠标仍在触发元素上时，跳过 Radix 的延迟关闭。
          const trigger = event.currentTarget
          if (event.relatedTarget === null && !trigger.ownerDocument.hasFocus() && trigger.matches(':hover')) {
            event.preventDefault()
          }
        }}
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent
        {...contentProps}
        onPointerDownOutside={event => {
          // 触发元素在浮层外，只取消 Radix 的关闭事件，保留链接跳转和按钮点击。
          const target = event.detail.originalEvent.target
          if (target instanceof Node && triggerRef.current?.contains(target)) {
            event.preventDefault()
          }
        }}
      >
        {content}
      </HoverCardContent>
    </HoverCard>
  )
}
