package com.waitaoxiao.cokit.plugin

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * CoKit 安卓原生插件：选视频 / 探测 / 硬编压缩 / 取消 / 打开文件。
 * 接口与 src/platform/mobile.ts 中的 CoKitCompressorPlugin 一一对应。
 */
@CapacitorPlugin(name = "CoKitCompressor")
class CoKitCompressorPlugin : Plugin() {

    private val executor = Executors.newSingleThreadExecutor()
    private val running = AtomicBoolean(false)
    private val engines = ConcurrentHashMap<String, TranscodeEngine>()

    @PluginMethod
    fun pickVideos(call: PluginCall) {
        // ACTION_OPEN_DOCUMENT：全版本可用、支持多选、返回可持久授权的 content URI。
        // （PickVisualMedia 在部分国产 ROM 上行为不一致，故不用。）
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            type = "video/*"
            addCategory(Intent.CATEGORY_OPENABLE)
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
            )
        }
        startActivityForResult(call, intent, "pickVideosResult")
    }

    @ActivityCallback
    fun pickVideosResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val videos = JSArray()
        if (result.resultCode == Activity.RESULT_OK) {
            val data = result.data
            val uris = mutableListOf<Uri>()
            val clipData = data?.clipData
            if (clipData != null) {
                for (i in 0 until clipData.itemCount) {
                    clipData.getItemAt(i).uri?.let { uris.add(it) }
                }
            } else {
                data?.data?.let { uris.add(it) }
            }
            for (uri in uris) {
                try {
                    context.contentResolver.takePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION,
                    )
                } catch (_: SecurityException) {
                    // 部分来源不支持持久授权，本次会话内仍可读
                }
                val (name, size) = MediaProbe.queryNameAndSize(context, uri)
                videos.put(
                    JSObject().apply {
                        put("uri", uri.toString())
                        put("name", name)
                        put("sizeBytes", size)
                    },
                )
            }
        }
        call.resolve(JSObject().apply { put("videos", videos) })
    }

    @PluginMethod
    fun probe(call: PluginCall) {
        val uriString = call.getString("uri") ?: run {
            call.reject("缺少 uri 参数")
            return
        }
        executor.execute {
            try {
                val info = MediaProbe.probe(context, Uri.parse(uriString))
                val result = JSObject().apply {
                    put("name", info.name)
                    put("sizeBytes", info.sizeBytes)
                    put("durationSec", info.durationSec)
                    put("width", info.width)
                    put("height", info.height)
                    put("fps", info.fps)
                    put("videoCodec", info.videoCodec)
                    put("videoBitrate", info.videoBitrate ?: JSONObject.NULL)
                    put("audioCodec", info.audioCodec ?: JSONObject.NULL)
                    put("audioBitrate", info.audioBitrate ?: JSONObject.NULL)
                    put("rotation", info.rotation)
                }
                call.resolve(result)
            } catch (e: Exception) {
                call.reject("读取视频信息失败：${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun getCapabilities(call: PluginCall) {
        call.resolve(
            JSObject().apply {
                put("hevcEncoder", MediaProbe.hasHardwareEncoder(MediaFormat.MIMETYPE_VIDEO_HEVC))
                put("avcEncoder", MediaProbe.hasHardwareEncoder(MediaFormat.MIMETYPE_VIDEO_AVC))
            },
        )
    }

    @PluginMethod
    fun startCompress(call: PluginCall) {
        val jobId = call.getString("jobId") ?: run {
            call.reject("缺少 jobId 参数")
            return
        }
        val uriString = call.getString("uri") ?: run {
            call.reject("缺少 uri 参数")
            return
        }
        if (!running.compareAndSet(false, true)) {
            call.reject("已有压缩任务在运行，手机端串行执行")
            return
        }
        val outputName = call.getString("outputName", "video_compressed.mp4") ?: "video_compressed.mp4"
        val codec = call.getString("codec", "h265") ?: "h265"
        val targetBitrate = call.getInt("targetVideoBitrate") ?: run {
            running.set(false)
            call.reject("缺少 targetVideoBitrate 参数")
            return
        }
        val outputWidth = call.getInt("outputWidth") ?: 0
        val outputHeight = call.getInt("outputHeight") ?: 0
        val frameRate = call.getDouble("frameRate") ?: 30.0
        val minSavingsPercent = call.getInt("minSavingsPercent") ?: 15

        executor.execute {
            val engine = TranscodeEngine(context)
            engines[jobId] = engine
            try {
                val uri = Uri.parse(uriString)
                val info = MediaProbe.probe(context, uri)

                // 原生层复核防负优化（与 JS 层同一公式）
                if (BitratePolicy.shouldSkip(
                        targetBitrate,
                        info.audioBitrate,
                        info.durationSec,
                        info.sizeBytes,
                        minSavingsPercent,
                    )
                ) {
                    val savings = BitratePolicy.estimatedSavingsPercent(
                        targetBitrate,
                        info.audioBitrate,
                        info.durationSec,
                        info.sizeBytes,
                    )
                    call.resolve(
                        JSObject().apply {
                            put("status", "skipped")
                            put("outputUri", JSONObject.NULL)
                            put("outputSizeBytes", JSONObject.NULL)
                            put("encoderUsed", JSONObject.NULL)
                            put(
                                "message",
                                "预估仅节省 $savings%，低于 $minSavingsPercent% 阈值，跳过以免负优化",
                            )
                        },
                    )
                    return@execute
                }

                val output = engine.transcode(
                    TranscodeRequest(
                        inputUri = uri,
                        outputName = outputName,
                        codec = codec,
                        targetVideoBitrate = targetBitrate,
                        outputWidth = if (outputWidth > 0) outputWidth else info.width,
                        outputHeight = if (outputHeight > 0) outputHeight else info.height,
                        frameRate = frameRate,
                        durationSec = info.durationSec,
                        rotation = info.rotation,
                    ),
                ) { progress ->
                    notifyListeners(
                        "progress",
                        JSObject().apply {
                            put("jobId", jobId)
                            put("progress", progress)
                        },
                    )
                }

                call.resolve(
                    JSObject().apply {
                        put("status", "done")
                        put("outputUri", output.outputUri)
                        put("outputSizeBytes", output.outputSizeBytes)
                        put("encoderUsed", output.encoderUsed)
                        put(
                            "message",
                            if (output.audioDropped) {
                                "音频编码与 MP4 不兼容，压缩版无音频轨"
                            } else {
                                JSONObject.NULL
                            },
                        )
                    },
                )
            } catch (_: TranscodeCancelledException) {
                call.resolve(
                    JSObject().apply {
                        put("status", "cancelled")
                        put("outputUri", JSONObject.NULL)
                        put("outputSizeBytes", JSONObject.NULL)
                        put("encoderUsed", JSONObject.NULL)
                        put("message", "任务已取消")
                    },
                )
            } catch (e: Exception) {
                call.reject("压缩失败：${e.message}", e)
            } finally {
                engines.remove(jobId)
                running.set(false)
            }
        }
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        val jobId = call.getString("jobId")
        if (jobId != null) {
            engines[jobId]?.cancelled?.set(true)
        }
        call.resolve()
    }

    @PluginMethod
    fun openFile(call: PluginCall) {
        val uriString = call.getString("uri") ?: run {
            call.reject("缺少 uri 参数")
            return
        }
        try {
            var uri = Uri.parse(uriString)
            if (uri.scheme == "file") {
                // API 26-28 保存路径返回 file URI，经 FileProvider 转 content URI 再打开
                val file = File(uri.path ?: throw IllegalArgumentException("文件路径为空"))
                uri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    file,
                )
            }
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "video/*")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(Intent.createChooser(intent, "播放压缩版"))
            call.resolve()
        } catch (e: Exception) {
            call.reject("打开文件失败：${e.message}", e)
        }
    }

    @PluginMethod
    fun getAppInfo(call: PluginCall) {
        val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.packageManager.getPackageInfo(
                context.packageName,
                PackageManager.PackageInfoFlags.of(0),
            )
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(context.packageName, 0)
        }
        call.resolve(
            JSObject().apply {
                put("versionName", pkgInfo.versionName ?: "")
            },
        )
    }

    @PluginMethod
    fun openExternalUrl(call: PluginCall) {
        val rawUrl = call.getString("url") ?: run {
            call.reject("缺少 url 参数")
            return
        }
        val uri = Uri.parse(rawUrl)
        if (uri.scheme != "https" && uri.scheme != "http") {
            call.reject("不支持的链接协议")
            return
        }
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
            call.resolve()
        } catch (e: Exception) {
            call.reject("无法打开链接：${e.message}", e)
        }
    }
}
