import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'

const HANZI_PREFIX = 'hanzi/'

/**
 * 跨平台只读资源访问入口（桌面实现）。
 * Android 构建会通过 Vite 别名把本模块替换为 fetch 版本，调用方无需感知差异。
 */
export async function readAssetText(relativePath: string): Promise<string | null> {
  const file = relativePath.startsWith(HANZI_PREFIX)
    ? join(
        app.getAppPath(),
        'node_modules',
        'hanzi-writer-data',
        relativePath.slice(HANZI_PREFIX.length)
      )
    : join(app.getAppPath(), relativePath)
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}
