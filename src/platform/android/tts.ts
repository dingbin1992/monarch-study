type TextToSpeechModule = typeof import('@capacitor-community/text-to-speech')

let modulePromise: Promise<TextToSpeechModule> | null = null

function loadPlugin(): Promise<TextToSpeechModule> {
  if (!modulePromise) modulePromise = import('@capacitor-community/text-to-speech')
  return modulePromise
}

/** Android 系统 TTS：由 @capacitor-community/text-to-speech 提供原生实现 */
export async function speakAndroidTts(
  text: string,
  lang: 'zh-CN' | 'en-US',
  rate: number
): Promise<void> {
  const { TextToSpeech } = await loadPlugin()
  await TextToSpeech.stop()
  await TextToSpeech.speak({
    text,
    lang,
    rate: Math.min(2, Math.max(0.3, rate)),
    pitch: 1,
    volume: 1
  })
}

export async function stopAndroidTts(): Promise<void> {
  try {
    const { TextToSpeech } = await loadPlugin()
    await TextToSpeech.stop()
  } catch {
    // 插件初始化失败不影响停止操作的调用方
  }
}
