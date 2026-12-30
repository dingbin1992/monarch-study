package com.zhengxian.study.plugins

import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineNemoEncDecCtcModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import java.io.File
import java.util.concurrent.Executors

/**
 * 本地英语跟读识别：
 * - 模型随 APK assets 分发，首次使用时复制到 filesDir；
 * - 输入为 16kHz 单声道 PCM16LE 的 base64；
 * - 识别在单线程后台队列执行，避免阻塞 WebView UI 线程。
 */
@CapacitorPlugin(name = "StudyAsr")
class StudyAsrPlugin : Plugin() {
    private val executor = Executors.newSingleThreadExecutor()
    private var recognizer: OfflineRecognizer? = null
    private var initError: String? = null

    companion object {
        private const val ASSET_DIR = "asr/sherpa-onnx-nemo-ctc-en-conformer-small"
        private const val MODEL_DIR = "sherpa-onnx-nemo-ctc-en-conformer-small"
    }

    private fun modelDir(): File = File(context.filesDir, "asr/$MODEL_DIR")

    private fun ensureModelFiles(): Boolean {
        val dir = modelDir()
        val model = File(dir, "model.int8.onnx")
        val tokens = File(dir, "tokens.txt")
        if (model.exists() && model.length() > 0 && tokens.exists() && tokens.length() > 0) {
            return true
        }
        dir.mkdirs()
        try {
            context.assets.open("$ASSET_DIR/model.int8.onnx").use { input ->
                model.outputStream().use { output -> input.copyTo(output) }
            }
            context.assets.open("$ASSET_DIR/tokens.txt").use { input ->
                tokens.outputStream().use { output -> input.copyTo(output) }
            }
            return true
        } catch (e: Exception) {
            initError = e.message ?: "模型文件释放失败"
            return false
        }
    }

    private fun hasModelAssets(): Boolean {
        return try {
            context.assets.open("$ASSET_DIR/model.int8.onnx").close()
            context.assets.open("$ASSET_DIR/tokens.txt").close()
            true
        } catch (e: Exception) {
            false
        }
    }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        executor.execute {
            val dir = modelDir()
            val extracted = File(dir, "model.int8.onnx").exists() &&
                File(dir, "tokens.txt").exists()
            val ret = JSObject()
            ret.put("available", extracted || hasModelAssets())
            call.resolve(ret)
        }
    }

    private fun getRecognizer(): OfflineRecognizer {
        recognizer?.let { return it }
        initError?.let { throw IllegalStateException(it) }
        if (!ensureModelFiles()) {
            throw IllegalStateException(initError ?: "本地语音识别模型未安装")
        }
        val dir = modelDir()
        val config = OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
            modelConfig = OfflineModelConfig(
                nemo = OfflineNemoEncDecCtcModelConfig(model = File(dir, "model.int8.onnx").absolutePath),
                tokens = File(dir, "tokens.txt").absolutePath,
                numThreads = 2,
                provider = "cpu",
                debug = false
            )
        )
        val instance = OfflineRecognizer(config = config)
        recognizer = instance
        return instance
    }

    @PluginMethod
    fun transcribe(call: PluginCall) {
        val audio = call.getString("audio")
        if (audio.isNullOrEmpty()) {
            call.reject("录音数据为空")
            return
        }
        val sampleRate = call.getInt("sampleRate") ?: 16000
        if (sampleRate != 16000) {
            call.reject("采样率不合法")
            return
        }
        executor.execute {
            try {
                val bytes = Base64.decode(audio, Base64.DEFAULT)
                val count = bytes.size / 2
                val samples = FloatArray(count)
                for (index in 0 until count) {
                    val low = bytes[index * 2].toInt() and 0xFF
                    val high = bytes[index * 2 + 1].toInt()
                    val value = (high shl 8) or low
                    samples[index] = value.toShort().toFloat() / 32768f
                }
                val instance = getRecognizer()
                val stream = instance.createStream()
                try {
                    stream.acceptWaveform(samples, sampleRate)
                    instance.decode(stream)
                    val text = instance.getResult(stream).text.trim()
                    val ret = JSObject()
                    ret.put("text", text)
                    call.resolve(ret)
                } finally {
                    stream.release()
                }
            } catch (e: Exception) {
                call.reject(e.message ?: "本地语音识别失败", e)
            }
        }
    }

    override fun handleOnDestroy() {
        executor.execute {
            recognizer?.release()
            recognizer = null
        }
        executor.shutdown()
        super.handleOnDestroy()
    }
}
