import type { IpcResponse } from '@shared/types'
import { ANDROID_INTERNAL } from './internal'

interface WorkerReply {
  id: number
  response: IpcResponse<unknown>
}

interface PendingRequest {
  resolve: (response: IpcResponse<unknown>) => void
  reject: (error: Error) => void
}

/** 渲染层与 Android 数据 Worker 之间的 RPC 客户端：请求 id + Promise 表 + 错误透传 */
export class AndroidWorkerClient {
  private readonly worker: Worker
  private readonly pending = new Map<number, PendingRequest>()
  private sequence = 0

  constructor() {
    this.worker = new Worker(new URL('./worker-entry.ts', import.meta.url), {
      type: 'module',
      name: 'study-db'
    })
    this.worker.onmessage = (event: MessageEvent<WorkerReply>): void => {
      const reply = event.data
      const waiter = this.pending.get(reply.id)
      if (!waiter) return
      this.pending.delete(reply.id)
      waiter.resolve(reply.response)
    }
    this.worker.onerror = (event): void => {
      this.rejectAll(new Error(event.message || '数据库工作线程异常'))
    }
    this.worker.onmessageerror = (): void => {
      this.rejectAll(new Error('数据库工作线程消息无法解析'))
    }
  }

  invoke(channel: string, payload?: unknown): Promise<IpcResponse<unknown>> {
    const id = ++this.sequence
    return new Promise<IpcResponse<unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.worker.postMessage({ id, type: 'invoke', channel, payload })
      } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error('无法发送到数据库工作线程'))
      }
    })
  }

  flush(): Promise<IpcResponse<unknown>> {
    const id = ++this.sequence
    return new Promise<IpcResponse<unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.worker.postMessage({ id, type: 'flush', channel: ANDROID_INTERNAL.flush })
      } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error('无法刷写数据库'))
      }
    })
  }

  dispose(): void {
    this.rejectAll(new Error('数据库工作线程已关闭'))
    this.worker.terminate()
  }

  private rejectAll(error: Error): void {
    for (const waiter of this.pending.values()) waiter.reject(error)
    this.pending.clear()
  }
}
