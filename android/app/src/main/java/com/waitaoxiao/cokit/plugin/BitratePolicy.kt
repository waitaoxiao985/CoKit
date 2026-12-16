package com.waitaoxiao.cokit.plugin

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/**
 * 移动端码率策略，与 src/platform/bitrate.ts 保持一致。
 * JS 层负责算目标码率；原生层用同一套公式复核防负优化，
 * 避免 JS 与原生对「要不要跳过」判断不一致。
 */
object BitratePolicy {

    private val bppTable = mapOf(
        "lossless" to mapOf("h265" to 0.105, "h264" to 0.160),
        "balanced" to mapOf("h265" to 0.075, "h264" to 0.115),
        "compact" to mapOf("h265" to 0.050, "h264" to 0.080),
    )

    private val relativeCap = mapOf(
        "lossless" to 0.92,
        "balanced" to 0.75,
        "compact" to 0.60,
    )

    const val MIN_VIDEO_BITRATE = 300_000
    private val maxVideoBitrate = mapOf("h265" to 25_000_000, "h264" to 35_000_000)

    fun targetBitrate(
        preset: String,
        codec: String,
        width: Int,
        height: Int,
        frameRate: Double,
        sourceVideoBitrate: Long?,
    ): Int {
        val safeCodec = if (codec == "h264") "h264" else "h265"
        val bpp = bppTable[preset]?.get(safeCodec) ?: 0.075
        val fps = min(max(frameRate, 1.0), 60.0)
        var target = width.toDouble() * height.toDouble() * fps * bpp
        if (sourceVideoBitrate != null && sourceVideoBitrate > 0) {
            target = min(target, sourceVideoBitrate * (relativeCap[preset] ?: 0.75))
        }
        target = min(target, (maxVideoBitrate[safeCodec] ?: 25_000_000).toDouble())
        target = max(target, MIN_VIDEO_BITRATE.toDouble())
        return target.roundToInt()
    }

    /** 预估节省百分比（一位小数），与 TS 层公式一致。 */
    fun estimatedSavingsPercent(
        targetVideoBitrate: Int,
        audioBitrate: Long?,
        durationSec: Double,
        sizeBytes: Long,
    ): Double {
        if (durationSec <= 0 || sizeBytes <= 0) return 0.0
        val audio = audioBitrate ?: 128_000L
        val estimatedBytes = ((targetVideoBitrate + audio) / 8.0 * durationSec).roundToLong()
        val percent = (1.0 - estimatedBytes.toDouble() / sizeBytes.toDouble()) * 100.0
        return (percent * 10).roundToInt() / 10.0
    }

    fun shouldSkip(
        targetVideoBitrate: Int,
        audioBitrate: Long?,
        durationSec: Double,
        sizeBytes: Long,
        minSavingsPercent: Int,
    ): Boolean =
        estimatedSavingsPercent(targetVideoBitrate, audioBitrate, durationSec, sizeBytes) <
            minSavingsPercent
}
