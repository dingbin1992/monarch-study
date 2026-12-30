package com.zhengxian.study.plugins

import android.content.Context
import android.print.PrintAttributes
import android.print.PrintManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * 使用 WebView.createPrintDocumentAdapter() 打印当前页面。
 * 调用方必须先进入 /print 路由，界面里的 @media print 样式会隐藏工具栏。
 */
@CapacitorPlugin(name = "StudyPrint")
class StudyPrintPlugin : Plugin() {
    @PluginMethod
    fun printCurrentPage(call: PluginCall) {
        val jobName = call.getString("jobName") ?: "学习平台"
        activity.runOnUiThread {
            try {
                val printManager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val adapter = bridge.webView.createPrintDocumentAdapter(jobName)
                printManager.print(jobName, adapter, PrintAttributes.Builder().build())
                val ret = JSObject()
                ret.put("printed", true)
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject(e.message ?: "无法调起系统打印", e)
            }
        }
    }
}
