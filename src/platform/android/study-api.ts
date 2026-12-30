import { IPC, IPC_CHANNELS } from '@shared/ipc'
import type { IpcResponse, StudyWindowApi } from '@shared/types'
import { ANDROID_INTERNAL } from './internal'
import { StudyAsr, StudyPrint } from './native'
import { AndroidWorkerClient } from './worker-client'

let client: AndroidWorkerClient | null = null

function ok<T>(data: T): IpcResponse<T> {
  return { code: 200, message: '成功', data }
}

function fail(code: number, message: string): IpcResponse<never> {
  return { code, message }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

const noopWindowApi: StudyWindowApi = {
  minimize: () => undefined,
  toggleMaximize: () => undefined,
  close: () => undefined,
  onMaximizeChange: () => () => undefined
}

/** Android 打印统一进入页面内预览，再调起系统打印 / 另存为 PDF */
export function androidPrintHash(token: string, autoPrint = false): string {
  return `#/print?token=${encodeURIComponent(token)}&preview=1${autoPrint ? '&autoprint=1' : ''}`
}

function navigateToPrint(token: string, autoPrint = false): void {
  window.location.hash = androidPrintHash(token, autoPrint)
}

async function invokeAndroid(
  worker: AndroidWorkerClient,
  channel: string,
  payload?: unknown
): Promise<IpcResponse<unknown>> {
  if (!IPC_CHANNELS.includes(channel)) return fail(403, '非法的调用通道')
  try {
    if (channel === IPC.asrStatus) {
      const result = await StudyAsr.isAvailable()
      return ok({ available: Boolean(result.available) })
    }

    if (channel === IPC.asrTranscribe) {
      const raw = (payload ?? {}) as Record<string, unknown>
      const audio = String(raw.audio ?? '')
      if (!audio) return fail(400, '录音数据为空')
      if (audio.length > 2_000_000) return fail(400, '录音过长')
      if (raw.sampleRate !== 16000) return fail(400, '采样率不合法')
      const result = await StudyAsr.transcribe({ audio, sampleRate: 16000 })
      return ok({ text: result.text ?? '' })
    }

    // 其他调用方直接“保存/直接打印”时，也转成预览页流程
    if (channel === IPC.printSave || channel === IPC.printPrint) {
      const created = await worker.invoke(IPC.printPreview, payload)
      if (created.code !== 200) return created
      const token = (created.data as { token?: string } | undefined)?.token
      if (!token) return fail(500, '打印任务创建失败')
      navigateToPrint(token, true)
      return channel === IPC.printPrint
        ? ok({ ok: true })
        : ok({ canceled: false, path: '系统打印（可选择“另存为 PDF”）' })
    }

    // 预览页的“打印 / 存为 PDF”按钮：打印当前 WebView 页面
    if (channel === IPC.printSaveJob) {
      const token = String((payload as { token?: unknown } | undefined)?.token ?? '')
      if (!token) return fail(400, '打印任务无效')
      const meta = await worker.invoke(ANDROID_INTERNAL.printMeta, { token })
      if (meta.code !== 200) return meta
      const title = String((meta.data as { title?: string } | undefined)?.title || '学习平台')
      await StudyPrint.printCurrentPage({ jobName: title })
      const recorded = await worker.invoke(ANDROID_INTERNAL.printRecord, { token })
      if (recorded.code !== 200) console.warn('[android] 记录作品集失败：', recorded.message)
      return ok({ canceled: false, path: '系统打印（可选择“另存为 PDF”）' })
    }

    return await worker.invoke(channel, payload)
  } catch (error) {
    console.error(`[android] ${channel} 失败：`, error)
    return fail(500, errorMessage(error))
  }
}

export async function installAndroidStudyApi(): Promise<void> {
  if (client) return
  client = new AndroidWorkerClient()
  const worker = client
  window.studyAPI = {
    invoke: (channel: string, payload?: unknown) => invokeAndroid(worker, channel, payload),
    window: noopWindowApi
  }
}

/** 切后台/页面隐藏时强制刷写最后一次已提交的数据（正常写请求已经落盘，这里是额外保险） */
export async function flushAndroidData(): Promise<void> {
  if (!client) return
  try {
    const response = await client.flush()
    if (response.code !== 200) console.warn('[android] 数据刷写失败：', response.message)
  } catch (error) {
    console.warn('[android] 数据刷写失败：', error)
  }
}
