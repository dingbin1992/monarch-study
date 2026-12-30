import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../shared/ipc'
import { addDesktopDeviceHandlers } from './handlers/desktop-device'
import { createBusinessHandlers, runHandler, type Handler } from './handlers/registry'
import { startPrintJanitor } from './print/service'

/**
 * Electron 薄适配器：IPC 通道的业务实现全部位于平台无关的
 * electron/handlers/registry.ts，Android Worker 复用同一份实现。
 */
export function registerIpcHandlers(): void {
  startPrintJanitor()
  const handlers = createBusinessHandlers()
  addDesktopDeviceHandlers(handlers)

  for (const channel of IPC_CHANNELS) {
    ipcMain.handle(channel, async (_event, payload: unknown) => {
      const handler: Handler | undefined = handlers.get(channel)
      if (!handler) return { code: 404, message: '当前平台不支持该功能' }
      return runHandler(channel, handler, payload)
    })
  }
}
