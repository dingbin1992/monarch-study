import type { IpcResponse } from '@shared/types'
import { createBusinessHandlers, runHandler } from '../../../electron/handlers/registry'
import { ANDROID_INTERNAL } from './internal'
import { addAndroidWorkerHandlers } from './worker-handlers'
import { bootAndroidDatabase, flushAndroidDatabase } from './sqlite/connection.android'
import { getStorageBackend } from './sqlite/storage'

interface WorkerRequest {
  id: number
  type: 'invoke' | 'flush'
  channel?: string
  payload?: unknown
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage(message: unknown): void
}

const scope = self as unknown as WorkerScope
const handlers = createBusinessHandlers()
addAndroidWorkerHandlers(handlers)

const bootTask = bootAndroidDatabase().then(() => {
  console.log('[android-worker] 数据库就绪，存储后端：', getStorageBackend())
})
void bootTask.catch((error) => {
  console.error('[android-worker] 启动失败：', error)
})

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

async function handleRequest(request: WorkerRequest): Promise<IpcResponse<unknown>> {
  await bootTask
  const channel = request.channel
  if (request.type === 'flush' || channel === ANDROID_INTERNAL.flush) {
    await flushAndroidDatabase()
    return { code: 200, message: '成功', data: { flushed: true } }
  }
  if (!channel) return { code: 403, message: '非法的调用通道' }
  const handler = handlers.get(channel)
  if (!handler) return { code: 403, message: '非法的调用通道' }
  const response = await runHandler(channel, handler, request.payload)
  if (response.code === 200) {
    try {
      // 所有写操作在返回渲染层前落盘；只读请求这里是快速空操作
      await flushAndroidDatabase()
    } catch (error) {
      console.error(`[android-worker] ${channel} 落盘失败：`, error)
      return { code: 500, message: `数据保存失败：${errorMessage(error)}` }
    }
  }
  return response
}

let queue: Promise<void> = Promise.resolve()

scope.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const request = event.data
  queue = queue.then(async () => {
    let response: IpcResponse<unknown>
    try {
      response = await handleRequest(request)
    } catch (error) {
      console.error('[android-worker] 请求处理失败：', error)
      response = { code: 500, message: errorMessage(error) }
    }
    try {
      scope.postMessage({ id: request.id, response })
    } catch (error) {
      console.error('[android-worker] 返回值无法序列化：', error)
      scope.postMessage({
        id: request.id,
        response: { code: 500, message: '返回值无法序列化' }
      })
    }
  })
}
