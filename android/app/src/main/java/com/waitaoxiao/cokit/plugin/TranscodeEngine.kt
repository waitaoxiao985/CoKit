package com.waitaoxiao.cokit.plugin

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min

class TranscodeCancelledException : Exception("cancelled")

data class TranscodeRequest(
    val inputUri: Uri,
    val outputName: String,
    val codec: String, // h265 | h264
    val targetVideoBitrate: Int,
    val outputWidth: Int,
    val outputHeight: Int,
    val frameRate: Double,
    val durationSec: Double,
    val rotation: Int,
)

data class TranscodeOutput(
    val outputUri: String,
    val outputSizeBytes: Long,
    val encoderUsed: String,
    val audioDropped: Boolean,
)

/**
 * MediaExtractor → MediaCodec 解码（Surface）→ MediaCodec 硬编 → MediaMuxer。
 * 分两遍：先转出纯视频临时文件，再把原音频轨直通 remux 进去，
 * 避免单遍时 muxer 轨道添加时序与音视频交织的复杂状态机。
 */
class TranscodeEngine(private val context: Context) {

    val cancelled = AtomicBoolean(false)

    fun transcode(
        request: TranscodeRequest,
        onProgress: (Int) -> Unit,
    ): TranscodeOutput {
        val cacheDir = File(context.cacheDir, "cokit").apply { mkdirs() }
        val videoOnly = File(cacheDir, "video_${System.currentTimeMillis()}.mp4")
        val muxed = File(cacheDir, "muxed_${System.currentTimeMillis()}.mp4")
        try {
            val encoderUsed = transcodeVideoOnly(request, videoOnly, onProgress)
            checkCancelled()

            var audioDropped = false
            val finalFile: File = if (hasMuxableAudioTrack(request.inputUri)) {
                try {
                    remuxWithAudio(videoOnly, request.inputUri, muxed, request.rotation)
                    muxed
                } catch (e: TranscodeCancelledException) {
                    throw e
                } catch (_: Exception) {
                    // 音频轨不兼容 muxer 时保视频、丢音频，不让整单失败
                    audioDropped = true
                    videoOnly
                }
            } else {
                // 无音频轨或音频编码 muxer 不支持（如部分机型的 Opus/Vorbis）
                audioDropped = hasAnyAudioTrack(request.inputUri)
                if (request.rotation != 0) {
                    // 纯视频也要写回旋转标记
                    try {
                        remuxWithAudio(videoOnly, null, muxed, request.rotation)
                        muxed
                    } catch (_: Exception) {
                        videoOnly
                    }
                } else {
                    videoOnly
                }
            }

            verifyOutput(finalFile)
            val savedUri = saveToGallery(finalFile, request.outputName)
            onProgress(100)
            return TranscodeOutput(
                outputUri = savedUri.toString(),
                outputSizeBytes = finalFile.length(),
                encoderUsed = encoderUsed,
                audioDropped = audioDropped,
            )
        } finally {
            videoOnly.delete()
            muxed.delete()
        }
    }

    private fun checkCancelled() {
        if (cancelled.get()) throw TranscodeCancelledException()
    }

    private fun mimeFor(codec: String): String =
        if (codec == "h264") MediaFormat.MIMETYPE_VIDEO_AVC else MediaFormat.MIMETYPE_VIDEO_HEVC

    private fun transcodeVideoOnly(
        request: TranscodeRequest,
        output: File,
        onProgress: (Int) -> Unit,
    ): String {
        // HEVC 编码器不可用/配置失败时回退 AVC，并按效率比抬高码率
        val attempts = if (request.codec == "h264") {
            listOf("h264" to request.targetVideoBitrate)
        } else {
            listOf(
                "h265" to request.targetVideoBitrate,
                "h264" to min(35_000_000, (request.targetVideoBitrate * 1.53).toInt()),
            )
        }
        var lastError: Exception? = null
        for ((codec, bitrate) in attempts) {
            try {
                return transcodeVideoWithCodec(request, output, codec, bitrate, onProgress)
            } catch (e: TranscodeCancelledException) {
                throw e
            } catch (e: Exception) {
                lastError = e
                output.delete()
            }
        }
        throw IllegalStateException("硬件编码失败：${lastError?.message ?: "未知错误"}", lastError)
    }

    private fun transcodeVideoWithCodec(
        request: TranscodeRequest,
        output: File,
        codec: String,
        bitrate: Int,
        onProgress: (Int) -> Unit,
    ): String {
        val extractor = MediaExtractor()
        var decoder: MediaCodec? = null
        var encoder: MediaCodec? = null
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        try {
            extractor.setDataSource(context, request.inputUri, null)
            val videoTrack = (0 until extractor.trackCount).firstOrNull { i ->
                extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                    ?.startsWith("video/") == true
            } ?: throw IllegalArgumentException("未找到视频轨")
            extractor.selectTrack(videoTrack)
            val inputFormat = extractor.getTrackFormat(videoTrack)
            val inputMime = inputFormat.getString(MediaFormat.KEY_MIME)
                ?: throw IllegalArgumentException("视频轨缺少 MIME 类型")
            if (!inputFormat.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
                val w = if (inputFormat.containsKey(MediaFormat.KEY_WIDTH)) {
                    inputFormat.getInteger(MediaFormat.KEY_WIDTH)
                } else {
                    request.outputWidth
                }
                val h = if (inputFormat.containsKey(MediaFormat.KEY_HEIGHT)) {
                    inputFormat.getInteger(MediaFormat.KEY_HEIGHT)
                } else {
                    request.outputHeight
                }
                inputFormat.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, max(1_048_576, w * h))
            }

            val outputMime = mimeFor(codec)
            val encoderFormat = MediaFormat.createVideoFormat(
                outputMime,
                request.outputWidth,
                request.outputHeight,
            ).apply {
                setInteger(
                    MediaFormat.KEY_COLOR_FORMAT,
                    MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface,
                )
                setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
                setInteger(MediaFormat.KEY_FRAME_RATE, max(1, request.frameRate.toInt()))
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
                setInteger(
                    MediaFormat.KEY_BITRATE_MODE,
                    MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_VBR,
                )
            }

            encoder = MediaCodec.createEncoderByType(outputMime)
            encoder.configure(encoderFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val encoderSurface = encoder.createInputSurface()
            encoder.start()
            val encoderName = encoder.name

            decoder = MediaCodec.createDecoderByType(inputMime)
            decoder.configure(inputFormat, encoderSurface, null, 0)
            decoder.start()

            muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            var muxerTrack = -1
            var lastPtsUs = -1L
            var extractorDone = false
            var decoderDone = false
            var encoderDone = false
            val bufferInfo = MediaCodec.BufferInfo()
            val timeoutUs = 10_000L

            while (!encoderDone) {
                checkCancelled()

                if (!extractorDone) {
                    val inputIndex = decoder.dequeueInputBuffer(timeoutUs)
                    if (inputIndex >= 0) {
                        val inputBuffer = decoder.getInputBuffer(inputIndex)
                        val sampleSize = if (inputBuffer == null) {
                            -1
                        } else {
                            extractor.readSampleData(inputBuffer, 0)
                        }
                        if (sampleSize < 0) {
                            decoder.queueInputBuffer(
                                inputIndex, 0, 0, 0,
                                MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                            )
                            extractorDone = true
                        } else {
                            decoder.queueInputBuffer(
                                inputIndex, 0, sampleSize,
                                extractor.sampleTime, extractor.sampleFlags,
                            )
                            extractor.advance()
                        }
                    }
                }

                if (!decoderDone) {
                    val decoderIndex = decoder.dequeueOutputBuffer(bufferInfo, timeoutUs)
                    if (decoderIndex >= 0) {
                        val isEos =
                            bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                        decoder.releaseOutputBuffer(decoderIndex, bufferInfo.size > 0)
                        if (isEos) {
                            decoderDone = true
                            encoder.signalEndOfInputStream()
                        }
                    }
                }

                var encoderIndex = encoder.dequeueOutputBuffer(bufferInfo, timeoutUs)
                while (encoderIndex >= 0 || encoderIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    if (encoderIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        if (muxerStarted) throw IllegalStateException("编码器输出格式重复变化")
                        muxerTrack = muxer.addTrack(encoder.outputFormat)
                        muxer.start()
                        muxerStarted = true
                    } else {
                        val encoded = encoder.getOutputBuffer(encoderIndex)
                        val isConfig =
                            bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                        if (encoded != null && bufferInfo.size > 0 && !isConfig && muxerStarted) {
                            encoded.position(bufferInfo.offset)
                            encoded.limit(bufferInfo.offset + bufferInfo.size)
                            // muxer 要求时间戳单调递增
                            if (bufferInfo.presentationTimeUs <= lastPtsUs) {
                                bufferInfo.presentationTimeUs = lastPtsUs + 1
                            }
                            lastPtsUs = bufferInfo.presentationTimeUs
                            muxer.writeSampleData(muxerTrack, encoded, bufferInfo)
                            if (request.durationSec > 0) {
                                val pct = (bufferInfo.presentationTimeUs / 1_000_000.0 /
                                    request.durationSec * 95).toInt()
                                onProgress(pct.coerceIn(5, 95))
                            }
                        }
                        val isEos =
                            bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                        encoder.releaseOutputBuffer(encoderIndex, false)
                        if (isEos) {
                            encoderDone = true
                            break
                        }
                    }
                    encoderIndex = encoder.dequeueOutputBuffer(bufferInfo, 0)
                }
            }
            return "$encoderName (${if (codec == "h264") "H.264" else "H.265"})"
        } finally {
            try {
                decoder?.stop()
            } catch (_: Exception) {
            }
            decoder?.release()
            try {
                encoder?.stop()
            } catch (_: Exception) {
            }
            encoder?.release()
            if (muxerStarted) {
                try {
                    muxer?.stop()
                } catch (_: Exception) {
                }
            }
            muxer?.release()
            extractor.release()
        }
    }

    private fun audioTrackMime(uri: Uri): String? {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(context, uri, null)
            for (i in 0 until extractor.trackCount) {
                val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                if (mime != null && mime.startsWith("audio/")) return mime
            }
            return null
        } finally {
            extractor.release()
        }
    }

    private fun hasAnyAudioTrack(uri: Uri): Boolean = audioTrackMime(uri) != null

    private fun hasMuxableAudioTrack(uri: Uri): Boolean {
        val mime = audioTrackMime(uri) ?: return false
        val supported = mutableSetOf(
            MediaFormat.MIMETYPE_AUDIO_AAC,
            MediaFormat.MIMETYPE_AUDIO_MPEG,
            MediaFormat.MIMETYPE_AUDIO_AMR_NB,
            MediaFormat.MIMETYPE_AUDIO_AMR_WB,
            "audio/3gpp",
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            supported.add(MediaFormat.MIMETYPE_AUDIO_OPUS)
        }
        return mime in supported
    }

    /** 把转码后的视频轨与原音频轨（可空）remux 到一起，并写入旋转标记。 */
    private fun remuxWithAudio(
        videoFile: File,
        audioSourceUri: Uri?,
        output: File,
        rotation: Int,
    ) {
        val videoExtractor = MediaExtractor()
        val audioExtractor = if (audioSourceUri != null) MediaExtractor() else null
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        try {
            videoExtractor.setDataSource(videoFile.absolutePath)
            val videoTrack = (0 until videoExtractor.trackCount).first { i ->
                videoExtractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                    ?.startsWith("video/") == true
            }
            videoExtractor.selectTrack(videoTrack)

            var audioTrack = -1
            if (audioExtractor != null && audioSourceUri != null) {
                audioExtractor.setDataSource(context, audioSourceUri, null)
                audioTrack = (0 until audioExtractor.trackCount).firstOrNull { i ->
                    audioExtractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
                        ?.startsWith("audio/") == true
                } ?: -1
                if (audioTrack >= 0) audioExtractor.selectTrack(audioTrack)
            }

            muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            val outVideoTrack = muxer.addTrack(videoExtractor.getTrackFormat(videoTrack))
            val outAudioTrack = if (audioExtractor != null && audioTrack >= 0) {
                muxer.addTrack(audioExtractor.getTrackFormat(audioTrack))
            } else {
                -1
            }
            if (rotation != 0) muxer.setOrientationHint(rotation)
            muxer.start()
            muxerStarted = true

            val buffer = ByteBuffer.allocate(1_048_576)
            val info = MediaCodec.BufferInfo()
            var videoDone = false
            var audioDone = outAudioTrack < 0

            fun copyOne(extractor: MediaExtractor, outTrack: Int): Boolean {
                buffer.clear()
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) return false
                info.offset = 0
                info.size = size
                info.presentationTimeUs = extractor.sampleTime
                info.flags = extractor.sampleFlags
                muxer.writeSampleData(outTrack, buffer, info)
                extractor.advance()
                return true
            }

            while (!videoDone || !audioDone) {
                checkCancelled()
                val videoTime = if (videoDone) Long.MAX_VALUE else videoExtractor.sampleTime
                val audioTime = if (audioDone || audioExtractor == null) {
                    Long.MAX_VALUE
                } else {
                    audioExtractor.sampleTime
                }
                when {
                    videoDone && audioDone -> break
                    !videoDone && (audioDone || videoTime <= audioTime) -> {
                        if (!copyOne(videoExtractor, outVideoTrack)) videoDone = true
                    }
                    !audioDone && audioExtractor != null -> {
                        if (!copyOne(audioExtractor, outAudioTrack)) audioDone = true
                    }
                    else -> break
                }
            }
        } finally {
            if (muxerStarted) {
                try {
                    muxer?.stop()
                } catch (_: Exception) {
                }
            }
            muxer?.release()
            videoExtractor.release()
            audioExtractor?.release()
        }
    }

    private fun verifyOutput(file: File) {
        if (!file.exists() || file.length() == 0L) {
            throw IllegalStateException("压缩输出为空")
        }
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.absolutePath)
            val duration = retriever.extractMetadata(
                MediaMetadataRetriever.METADATA_KEY_DURATION,
            )?.toLongOrNull() ?: 0L
            if (duration <= 0) throw IllegalStateException("压缩输出校验失败（时长为 0）")
        } finally {
            retriever.release()
        }
    }

    private fun saveToGallery(file: File, displayName: String): Uri {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, displayName)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/CoKit")
                put(MediaStore.Video.Media.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("无法在相册中创建文件")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    FileInputStream(file).use { input -> input.copyTo(out) }
                } ?: throw IllegalStateException("无法写入相册文件")
                values.clear()
                values.put(MediaStore.Video.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }
            return uri
        }

        @Suppress("DEPRECATION")
        val moviesDir = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
            "CoKit",
        ).apply { mkdirs() }
        val dest = File(moviesDir, displayName)
        FileInputStream(file).use { input ->
            dest.outputStream().use { out -> input.copyTo(out) }
        }
        MediaScannerConnection.scanFile(
            context,
            arrayOf(dest.absolutePath),
            arrayOf("video/mp4"),
            null,
        )
        return Uri.fromFile(dest)
    }
}
