import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'

const root = process.cwd()

/**
 * Android 专用渲染层构建：
 * - 只输出 Vue 应用，不包含 Electron main/preload；
 * - 业务层保持同一份源码，通过别名替换数据库连接、资源读取与配置；
 * - Worker 使用 ESM 格式（Capacitor WebView 为 https://localhost）。
 */
export default defineConfig({
  root,
  publicDir: resolve(root, 'android-web-assets'),
  plugins: [vue()],
  resolve: {
    alias: [
      // 业务层里的相对导入在 Android 构建中替换为平台实现（桌面构建不受影响）
      {
        find: /^\.\.\/connection$/,
        replacement: resolve(root, 'src/platform/android/sqlite/connection.android.ts')
      },
      {
        find: /^\.\/connection$/,
        replacement: resolve(root, 'src/platform/android/sqlite/connection.android.ts')
      },
      {
        find: /^\.\.\/db\/connection$/,
        replacement: resolve(root, 'src/platform/android/sqlite/connection.android.ts')
      },
      {
        find: /^\.\.\/asset-source$/,
        replacement: resolve(root, 'src/platform/android/asset-reader.ts')
      },
      {
        find: /^\.\.\/\.\.\/asset-source$/,
        replacement: resolve(root, 'src/platform/android/asset-reader.ts')
      },
      {
        find: /^\.\.\/\.\.\/config$/,
        replacement: resolve(root, 'src/platform/android/config.ts')
      },
      { find: '@shared', replacement: resolve(root, 'shared') },
      { find: '@', replacement: resolve(root, 'src') },
      {
        find: 'better-sqlite3',
        replacement: resolve(root, 'src/platform/android/sqlite/database.ts')
      },
      {
        find: 'node:crypto',
        replacement: resolve(root, 'src/platform/android/shims/crypto.ts')
      }
    ]
  },
  worker: {
    format: 'es'
  },
  build: {
    outDir: resolve(root, 'out-android'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: resolve(root, 'index.html')
    }
  }
})
