/** 仅 Android 桥与 Worker 之间使用的内部通道，不进入桌面 IPC 契约 */
export const ANDROID_INTERNAL = {
  flush: 'android:internal:flush',
  printMeta: 'android:internal:print-meta',
  printRecord: 'android:internal:print-record'
} as const

export const ANDROID_DEVICE_CHANNELS = {
  ttsSynthesize: 'tts:synthesize',
  asrStatus: 'asr:status',
  asrTranscribe: 'asr:transcribe',
  printSave: 'print:save',
  printPreview: 'print:preview',
  printPreviewPdf: 'print:preview-pdf',
  printSaveJob: 'print:save-job',
  printPrint: 'print:print',
  printBatch: 'print:batch'
} as const
