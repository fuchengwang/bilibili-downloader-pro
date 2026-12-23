// 整个应用共用的按键：Esc 关闭最上层弹窗，Command/Ctrl+F 跳到当前页面的搜索框。

const visible = (element: Element) => element.getClientRects().length > 0

function topOverlay(): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('.modal-overlay, .modal-backdrop')).filter(visible).at(-1)
}

export function handleGlobalKey(event: KeyboardEvent) {
  // 输入法选词时的按键不属于应用；下拉菜单等已处理过的也不再处理。
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  // 视频全屏时，Esc 只用来退出全屏。
  if (event.key === 'Escape' && (document.fullscreenElement || (document as any).webkitFullscreenElement)) return
  const overlay = topOverlay()
  const target = event.target as HTMLElement | null

  // Mac 上点击按钮不会获得焦点，展开的下拉菜单收不到按键，由这里先收起它。
  const openSelect = document.querySelector<HTMLElement>('.app-select-trigger.open')
  if (event.key === 'Escape' && openSelect) {
    event.preventDefault()
    event.stopPropagation()
    openSelect.click()
    return
  }

  if (event.key === 'Escape' && overlay) {
    event.preventDefault()
    event.stopPropagation()
    const field = target as HTMLInputElement | null
    if (field?.matches?.('input[type="search"]') && field.value && overlay.contains(field)) {
      field.value = ''
      field.dispatchEvent(new Event('input', { bubbles: true }))
    } else overlay.click() // 与点击弹窗以外的区域相同，由各弹窗自己收尾
    return
  }

  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
    const field = Array.from((overlay || document).querySelectorAll<HTMLInputElement>('input[type="search"], .search-input, .history-search'))
      .find(input => visible(input) && !input.disabled)
    if (!field) return
    event.preventDefault()
    field.focus()
    field.select()
    return
  }

  // 焦点还留在弹窗背后的按钮上时，回车和空格不应再次触发它。
  if ((event.key === 'Enter' || event.key === ' ') && overlay && target?.closest?.('button, a, [role="button"]')
    && !overlay.contains(target) && !target.closest('.app-select-menu')) event.preventDefault()
}
