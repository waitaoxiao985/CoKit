package com.waitaoxiao.cokit.plugin

import android.content.Context
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns

data class ProbedMedia(
    val name: String,
    val sizeBytes: Long,
    val durationSec: Double,
    val width: Int,
    val height: Int,
    val fps: Double,
    val videoCodec: String,
    val videoBitrate: Long?,
    val audioCodec: String?,
    val audioBitrate: Long?,
    val rotation: Int,
)

object MediaProbe {

    fun queryNameAndSize(context: Context, uri: Uri): Pair<String, Long> {
        var name = uri.lastPathSegment ?: "video.mp4"
        var size = 0L
        context.contentResolver.query(
            uri,
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null,
            null,
            null,
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx)
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
            }
        }
        return name to size
    }

    fun probe(context: Context, uri: Uri): ProbedMedia {
        val (name, queriedSize) = queryNameAndSize(context, uri)

        var durationSec = 0.0
        var width = 0
        var height = 0
        var rotation = 0
        var overallBitrate: Long? = null

        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(context, uri)
            durationSec =
                (retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                    ?.toLongOrNull() ?: 0L) / 1000.0
            width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
                ?.toIntOrNull() ?: 0
            height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
                ?.toIntOrNull() ?: 0
            rotation = retriever.extractMetadata(
                MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION,
            )?.toIntOrNull() ?: 0
            overallBitrate = retriever.extractMetadata(
                MediaMetadataRetriever.METADATA_KEY_BITRATE,
            )?.toLongOrNull()
        } finally {
            retriever.release()
        }

        var fps = 0.0
        var videoCodec = "unknown"
        var videoBitrate: Long? = null
        var audioCodec: String? = null
        var audioBitrate: Long? = null

        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(context, uri, null)
            for (i in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(i)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
                when {
                    mime.startsWith("video/") && videoCodec == "unknown" -> {
                        videoCodec = mime.removePrefix("video/")
                        if (width == 0 && format.containsKey(MediaFormat.KEY_WIDTH)) {
                            width = format.getInteger(MediaFormat.KEY_WIDTH)
                        }
                        if (height == 0 && format.containsKey(MediaFormat.KEY_HEIGHT)) {
                            height = format.getInteger(MediaFormat.KEY_HEIGHT)
                        }
                        if (format.containsKey(MediaFormat.KEY_FRAME_RATE)) {
                            fps = try {
                                format.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble()
                            } catch (_: ClassCastException) {
                                format.getFloat(MediaFormat.KEY_FRAME_RATE).toDouble()
                            }
                        }
                        if (format.containsKey(MediaFormat.KEY_BIT_RATE)) {
                            videoBitrate = format.getInteger(MediaFormat.KEY_BIT_RATE).toLong()
                        }
                        if (durationSec == 0.0 && format.containsKey(MediaFormat.KEY_DURATION)) {
                            durationSec = format.getLong(MediaFormat.KEY_DURATION) / 1_000_000.0
                        }
                    }
                    mime.startsWith("audio/") && audioCodec == null -> {
                        audioCodec = mime.removePrefix("audio/")
                        if (format.containsKey(MediaFormat.KEY_BIT_RATE)) {
                            audioBitrate = format.getInteger(MediaFormat.KEY_BIT_RATE).toLong()
                        }
                    }
                }
            }
        } finally {
            extractor.release()
        }

        val sizeBytes = if (queriedSize > 0) {
            queriedSize
        } else if (overallBitrate != null && durationSec > 0) {
            (overallBitrate / 8.0 * durationSec).toLong()
        } else {
            0L
        }
        if (videoBitrate == null && overallBitrate != null) {
            videoBitrate = maxOf(0L, overallBitrate - (audioBitrate ?: 0L))
                .takeIf { it > 0 }
        }
        if (width <= 0 || height <= 0) {
            throw IllegalArgumentException("无法读取视频分辨率，可能不是有效的视频文件")
        }

        return ProbedMedia(
            name = name,
            sizeBytes = sizeBytes,
            durationSec = durationSec,
            width = width,
            height = height,
            fps = fps,
            videoCodec = videoCodec,
            videoBitrate = videoBitrate,
            audioCodec = audioCodec,
            audioBitrate = audioBitrate,
            rotation = rotation,
        )
    }

    /** 探测硬件编码器：优先 isHardwareAccelerated（API 29+），低版本按编码器名判断。 */
    fun hasHardwareEncoder(mime: String): Boolean {
        val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
        return list.codecInfos.any { info ->
            info.isEncoder &&
                info.supportedTypes.any { it.equals(mime, ignoreCase = true) } &&
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    info.isHardwareAccelerated
                } else {
                    !info.name.startsWith("OMX.google") && !info.name.startsWith("c2.android")
                }
        }
    }
}
