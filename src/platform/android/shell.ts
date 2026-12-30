import { watch } from 'vue'
import type { Router } from 'vue-router'
import { useThemeStore } from '@/stores/theme.store'
import { useUiStore } from '@/stores/ui.store'
import { flushAndroidData } from './study-api'

/**
 * Android 系统壳集成：返回键、状态栏、后台落盘、安全区类名。
 * 仅在 Android 上动态加载，不影响 Electron 桌面端。
 */
export async function setupAndroidShell(router: Router): Promise<void> {
  document.documentElement.classList.add('platform-android')
  const { App } = await import('@capacitor/app')
  const { StatusBar, Style } = await import('@capacitor/status-bar')
  const ui = useUiStore()
  const theme = useThemeStore()

  const syncStatusBar = async (): Promise<void> => {
    try {
      await StatusBar.setStyle({ style: theme.isDark ? Style.Dark : Style.Light })
    } catch {
      // 个别设备不支持状态栏样式时忽略
    }
  }
  await syncStatusBar()
  watch(() => theme.isDark, syncStatusBar)

  await App.addListener('backButton', ({ canGoBack }) => {
    if (ui.mobileNavOpen) {
      ui.closeNav()
      return
    }
    const current = router.currentRoute.value
    if (current.name === 'home' || current.name === 'gate') {
      void App.minimizeApp()
      return
    }
    if (canGoBack) {
      router.back()
      return
    }
    if (current.name === 'print' || current.name === 'paper-editor') {
      router.replace('/home')
      return
    }
    void App.minimizeApp()
  })

  await App.addListener('appStateChange', ({ isActive }) => {
    if (!isActive) void flushAndroidData()
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushAndroidData()
  })
  window.addEventListener('pagehide', () => {
    void flushAndroidData()
  })

  // 软键盘弹出时把当前输入控件滚动到可见区域
  document.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement | null
    if (!target) return
    if (!/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
    window.setTimeout(() => {
      try {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' })
      } catch {
        // 某些旧 WebView 不支持 smooth 选项
      }
    }, 300)
  })
}
