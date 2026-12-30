import { registerPlugin } from '@capacitor/core'

export interface StudyAsrPlugin {
  isAvailable(): Promise<{ available: boolean }>
  transcribe(options: { audio: string; sampleRate: number }): Promise<{ text: string }>
}

export interface StudyPrintPlugin {
  printCurrentPage(options: { jobName: string }): Promise<{ printed: boolean }>
}

/** 自研原生插件，必须与 Kotlin @CapacitorPlugin(name = "...") 保持一致 */
export const StudyAsr = registerPlugin<StudyAsrPlugin>('StudyAsr')
export const StudyPrint = registerPlugin<StudyPrintPlugin>('StudyPrint')
