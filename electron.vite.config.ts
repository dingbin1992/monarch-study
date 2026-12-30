import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve('shared') }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('electron/main.ts') }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve('electron/preload.ts') }
      }
    }
  },
  renderer: {
    root: '.',
    resolve: {
      alias: [
        // 桌面端不打包 Android 数据 Worker，避免把 sql.js/Node 业务层拉进渲染层
        {
          find: /^\.\/worker-client$/,
          replacement: resolve('src/platform/android/worker-client.desktop-stub.ts')
        },
        { find: '@', replacement: resolve('src') },
        { find: '@shared', replacement: resolve('shared') }
      ]
    },
    build: {
      rollupOptions: {
        input: resolve('index.html')
      }
    },
    plugins: [vue()]
  }
})
