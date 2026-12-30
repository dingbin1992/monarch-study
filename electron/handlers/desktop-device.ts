import { IPC } from '../../shared/ipc'
import {
  printBatchSchema,
  printRequestSchema,
  printTokenSchema
} from '../../shared/validators'
import { isAsrAvailable, transcribePcm } from '../asr'
import { ValidationError } from '../errors'
import {
  getPayload,
  markReady,
  previewPdf,
  previewRequest,
  printRequest,
  saveBatch,
  saveJob,
  saveRequest
} from '../print/service'
import { synthesizeSpeech } from '../tts'
import type { Handler } from './registry'
import { validate } from './registry'

/**
 * 桌面设备能力：TTS、ASR、PDF 渲染与系统打印。
 * Android 端不打包本文件，对应通道由 Capacitor 桥接和 Android Worker 实现。
 */
export function addDesktopDeviceHandlers(handlers: Map<string, Handler>): void {
  handlers.set(IPC.ttsSynthesize, (payload) => {
    const text = String(payload.text ?? '').trim()
    if (!text) throw new ValidationError('朗读内容不能为空')
    if (text.length > 400) throw new ValidationError('朗读内容过长')
    if (payload.lang !== 'zh-CN' && payload.lang !== 'en-US') {
      throw new ValidationError('朗读语言不合法')
    }
    return synthesizeSpeech({ text, lang: payload.lang })
  })

  handlers.set(IPC.asrStatus, () => ({ available: isAsrAvailable() }))

  handlers.set(IPC.asrTranscribe, (payload) => {
    const audio = String(payload.audio ?? '')
    if (!audio) throw new ValidationError('录音数据为空')
    if (audio.length > 2_000_000) throw new ValidationError('录音过长')
    if (payload.sampleRate !== 16000) throw new ValidationError('采样率不合法')
    return transcribePcm(audio, payload.sampleRate)
  })

  handlers.set(IPC.printSave, (payload) => saveRequest(validate(printRequestSchema, payload)))

  handlers.set(IPC.printPreview, (payload) => previewRequest(validate(printRequestSchema, payload)))

  handlers.set(IPC.printPayload, (payload) => getPayload(validate(printTokenSchema, payload).token))

  handlers.set(IPC.printReady, (payload) => {
    markReady(validate(printTokenSchema, payload).token)
    return { ready: true }
  })

  handlers.set(IPC.printSaveJob, (payload) =>
    saveJob(validate(printTokenSchema, payload).token)
  )

  handlers.set(IPC.printPreviewPdf, (payload) =>
    previewPdf(validate(printTokenSchema, payload).token)
  )

  handlers.set(IPC.printPrint, (payload) => printRequest(validate(printRequestSchema, payload)))

  handlers.set(IPC.printBatch, (payload) => saveBatch(validate(printBatchSchema, payload)))
}
