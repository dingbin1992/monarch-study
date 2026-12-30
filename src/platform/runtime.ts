/** Capacitor Android WebView 的 UA 一定包含 Android；Windows Electron 页面不包含 */
export function isAndroidRuntime(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Android/i.test(navigator.userAgent)
}
