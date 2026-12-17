# CoKit

一个本地视频压缩工具（Windows 桌面版 + 安卓版），用来把几百 MB 的手机拍摄、录屏或高码率视频压到几十 MB，同时尽量让肉眼看不出画质下降。桌面版基于 FFmpeg 和 VMAF，安卓版走系统硬件编码。

## 下载

到 [Releases](https://github.com/waitaoxiao985/CoKit/releases) 页下载最新版（当前 v0.2.1）：

- **Windows**：`CoKit-<版本>-setup-x64.exe` 安装版，或 `CoKit-<版本>-portable-x64.exe` 便携版。桌面版需要本机 FFmpeg（见下「环境要求」）。
- **安卓**：`CoKit-<版本>-android.apk`，下载后直接安装（debug 签名，仅供自用/测试，安装时需允许「未知来源」）。

传统压视频大多靠手调 CRF 或码率，调高了画面糊，调低了体积没省下来。CoKit 的做法比较直接：压之前先从视频里抽取几段代表片段合并成单段样本，用 `libvmaf` 快速迭代搜索满足目标画质分数的压缩参数，测出来合适再全片压制。

## 主要功能

- **VMAF 合并抽样与快速直压**：内置三档画质预设（95 视觉无损 / 93 高清均衡 / 90 高压缩比），高级面板可微调目标 VMAF 分数；抽样片段会先合并为单段参考再做插值搜索，通常 2–3 轮收敛。批量压制同规格素材时，也可以直接勾选「跳过 VMAF 抽样」走校准参数快速直压。
- **开箱 GPU 硬编硬解与速度档位**：默认输出 `MP4 + H.265 (hvc1) + AAC`，兼顾体积和 Windows / 手机 / 微信播放；也可切 `H.264`（老设备兼容）或 `AV1`（本地归档）。首次启动检测到可用显卡（NVENC / QSV / AMF）时会自动默认开启 GPU 硬编并配合硬件解码（不兼容片源自动回退软解），同时保留 CPU 软编和高级面板内的「编码速度」三档（极速优先 / 均衡 / 极致体积）按需切换。
- **防负优化跳过**：如果原视频本来就已经压得很狠，抽样预估省不下设定比例（默认 15%），直接跳过不白跑。
- **智能音频与规格封顶**：音频码率过高自动转成 AAC，原本就小的直接无损直通（`copy`）；可选把 4K / 120fps 等高规格按需压到 1080p / 60fps。
- **保护原文件**：默认保留拍摄时间和元数据，在原目录生成 `原文件名_compressed.mp4`。压完经过 `ffprobe` 校验无误后，如果想省硬盘空间，可以点「替换原文件」把原片移进系统回收站再替换。
- **自动更新**：启动时静默检查 GitHub Releases 新版本（也可点击标题旁版本号手动检查）。Windows 安装版支持应用内一键下载并重启静默安装；Windows 便携版与安卓版检测到新版本后可一键跳转下载。

## 环境要求（桌面版）

桌面版底层调用本机的 `ffmpeg` 和 `ffprobe`，且需要包含 `libvmaf` 滤镜（完整版 FFmpeg 一般自带）。

Windows 推荐使用 winget 安装完整版：

```powershell
winget install Gyan.FFmpeg
```

程序启动时按以下顺序自动查找 FFmpeg：

1. 内置目录（打包后的 `resources/ffmpeg/`）
2. 界面「高级」面板里手动指定的路径
3. 系统环境变量 `PATH`

## 开发与打包

需要 Node.js 24+ 和 pnpm（版本由 `package.json` 的 `packageManager` 字段锁定）。

```powershell
# 安装依赖
pnpm install

# 本地启动开发模式
pnpm dev

# 类型检查与测试（包含真实 FFmpeg + VMAF 端到端测试）
pnpm typecheck
pnpm test

# 打包 Windows 安装包与便携版（输出到 release/）
pnpm dist
```

## 档位参考

| 档位 | 目标 VMAF | 适用情况 |
| --- | --- | --- |
| 视觉无损 | ≥ 95 | 重要素材、高细节画面，几乎看不出与原片区别 |
| 高清均衡（默认） | ≥ 93 | 日常手机视频、录屏归档和社交分享，体积与画质最均衡 |
| 高压缩比 | ≥ 90 | 追求更小体积，普通屏幕观看依然清晰 |

首次启动若有可用独立显卡/核显会自动选用「GPU 极速」；如果更看重同等 VMAF 下的极限体积（通常可比硬编再小 15%–30%），可以切回「体积优先」或把编码速度调到「均衡 / 极致体积」。

## 安卓手机端

同一套 React 界面通过 Capacitor 打包为安卓 App（`android/`，包名 `com.waitaoxiao.cokit`，最低 Android 8.0 / API 26），压缩走系统 `MediaCodec` 硬件编码，不依赖 FFmpeg。

- **流程**：系统文档选择器多选视频 → 读取时长/分辨率/帧率/码率 → 按画质档位算目标码率 → 硬编压制（进度/取消）→ 保存到相册 `Movies/CoKit`，原文件不动。队列串行执行，一次只压一个，避免手机过热与编码器冲突。
- **编码**：优先 H.265 硬编，设备不支持时自动回退 H.264（码率按效率比上调）；音频轨原样直通（AAC/MP3/AMR/Opus 等 MP4 兼容编码），不兼容的音频编码会被丢弃并在结果里注明。
- **防负优化**：预估节省不足设定阈值（默认 15%）直接跳过，与桌面端一致。

### 与桌面版的差异

| | 桌面版 | 安卓版 |
| --- | --- | --- |
| 引擎 | FFmpeg + libvmaf 抽样搜索 | MediaCodec 硬件编码 |
| 画质锚定 | VMAF 95 / 93 / 90 实测搜索 | BPP 码率模型（目标码率 = 宽×高×帧率×BPP，三档对应桌面三档观感） |
| 编码 | H.265 / H.264 / AV1，CPU/GPU 可选 | H.265 优先、H.264 回退（无 AV1） |
| 输出 | 原目录 `_compressed.mp4`，可替换原文件 | 相册 `Movies/CoKit`，不替换原文件 |

BPP 系数：视觉无损 HEVC 0.105 / AVC 0.160，高清均衡 0.075 / 0.115，高压缩比 0.050 / 0.080；另有相对原码率封顶、300kbps 保底与码率上限。公式在 `src/platform/bitrate.ts`（含单测），原生端 `BitratePolicy.kt` 为同一套。

### 构建 APK

推荐直接下 [Releases](https://github.com/waitaoxiao985/CoKit/releases) 里的 `CoKit-<版本>-android.apk`。自己构建走云端（本地无需 Android SDK）：推送到 GitHub 后，Actions 的 **Build Android APK** 流水线会自动构建；打 `v*` 标签时 APK 会附加到对应 Release，分支/手动运行则在运行记录的 Artifacts 里下载 `cokit-android-debug-apk`（debug 签名，仅供自用/测试）。

本地构建需要 Node.js 24+、JDK 21、Android SDK（Platform 37），以及本机 Gradle 9.8.2 或 Android Studio（仓库不含 `gradle-wrapper.jar`，`./gradlew` 无法直接使用，图标/启动图均为纯文本矢量资源）：

```bash
pnpm install
pnpm run build:android:web   # 构建 Web 资源并 cap sync
cd android && gradle assembleDebug
```

### 已知限制

- HDR / 杜比视界视频经硬编转码后可能丢失 HDR 元数据，输出为 SDR。
- 音频只做直通不转码；与 MP4 不兼容的音频编码（如部分 Vorbis）会被丢弃。
- 长时间压 4K 视频会发热降频，属硬件限制；建议插电并避免同时跑其他重负载。
- 暂不支持文件夹批量导入与替换原文件（系统相册权限模型限制）。

## 开源协议

[MIT](LICENSE)
