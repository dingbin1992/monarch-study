import { IPC } from '@shared/ipc'
import type { PrintDocument } from '@shared/print'
import { printRequestSchema, printTokenSchema } from '@shared/validators'
import { ValidationError } from '../../../electron/errors'
import type { Handler } from '../../../electron/handlers/registry'
import { validate } from '../../../electron/handlers/registry'
import { buildPrintDocument } from '../../../electron/print/document'
import { normalizeRequest } from '../../../electron/print/request'
import { recordPrint } from '../../../electron/db/repositories/portfolio.repo'
import { createHash } from './shims/crypto'
import { androidAssetUrl } from './sqlite/connection.android'
import { ANDROID_INTERNAL } from './internal'

interface AndroidPrintJob {
  token: string
  userId: number
  document: PrintDocument
  createdAt: number
  ready: boolean
  recorded: boolean
}

const PRINT_TTL = 10 * 60 * 1000
const printJobs = new Map<string, AndroidPrintJob>()

function prunePrintJobs(): void {
  const now = Date.now()
  for (const [token, job] of printJobs) {
    if (now - job.createdAt > PRINT_TTL) printJobs.delete(token)
  }
}

function makeToken(): string {
  const cryptoApi = globalThis.crypto as unknown as { randomUUID?: () => string } | undefined
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID()
  return `android-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

async function createPrintJob(payload: unknown): Promise<AndroidPrintJob> {
  prunePrintJobs()
  const request = normalizeRequest(validate(printRequestSchema, payload))
  const document = await buildPrintDocument(request)
  const job: AndroidPrintJob = {
    token: makeToken(),
    userId: request.userId,
    document,
    createdAt: Date.now(),
    ready: false,
    recorded: false
  }
  printJobs.set(job.token, job)
  return job
}

function requireJob(token: string): AndroidPrintJob {
  const job = printJobs.get(token)
  if (!job) throw new ValidationError('打印任务已过期，请重新导出')
  return job
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

/**
 * Android Worker 侧的设备能力替代实现：
 * - tts:synthesize 只查随包离线音频，未命中由渲染层回退 Android 系统 TTS；
 * - 打印任务生成/分页数据在 Worker 内生成，系统打印由主线程原生插件完成。
 */
export function addAndroidWorkerHandlers(handlers: Map<string, Handler>): void {
  handlers.set(IPC.ttsSynthesize, async (payload) => {
    const text = String(payload.text ?? '').trim()
    if (!text) throw new ValidationError('朗读内容不能为空')
    if (text.length > 400) throw new ValidationError('朗读内容过长')
    if (payload.lang !== 'zh-CN' && payload.lang !== 'en-US') {
      throw new ValidationError('朗读语言不合法')
    }
    if (payload.lang !== 'en-US') {
      throw new ValidationError('该语言没有随包音频，请使用 Android 系统语音')
    }
    const key = createHash('sha1').update(text).digest('hex')
    const response = await fetch(androidAssetUrl(`audio/en/${key}.mp3`))
    if (!response.ok) throw new ValidationError('未找到离线发音')
    const bytes = new Uint8Array(await response.arrayBuffer())
    return { audio: bytesToBase64(bytes), mime: 'audio/mpeg', source: 'bundled' }
  })

  handlers.set(IPC.printPreview, async (payload) => {
    const job = await createPrintJob(payload)
    return { token: job.token }
  })

  handlers.set(IPC.printPayload, (payload) => {
    const input = validate(printTokenSchema, payload)
    return requireJob(input.token).document
  })

  handlers.set(IPC.printReady, (payload) => {
    const input = validate(printTokenSchema, payload)
    const job = requireJob(input.token)
    job.ready = true
    return { ready: true }
  })

  handlers.set(IPC.printPreviewPdf, () => {
    throw new ValidationError('Android 使用页面内 HTML 预览，不生成 PDF 分页图')
  })

  handlers.set(IPC.printBatch, () => {
    throw new ValidationError('Android 暂不支持批量导出，请逐套打印')
  })

  handlers.set(ANDROID_INTERNAL.printMeta, (payload) => {
    const input = validate(printTokenSchema, payload)
    const job = requireJob(input.token)
    return { title: job.document.title, userId: job.userId }
  })

  handlers.set(ANDROID_INTERNAL.printRecord, (payload) => {
    const input = validate(printTokenSchema, payload)
    const job = requireJob(input.token)
    if (!job.recorded) {
      job.recorded = true
      try {
        recordPrint({
          userId: job.userId,
          title: job.document.title,
          subjectName: job.document.meta.subject,
          grade: job.document.meta.grade,
          questionCount: job.document.meta.questionCount,
          pages: 0
        })
      } catch (error) {
        console.error('[print] 记录试卷作品集失败：', error)
      }
    }
    return { recorded: true }
  })
}
