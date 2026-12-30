# Android 语音输入调研与方案

本文记录 Android 端语音输入的调研结论与落地方案。当前已落地阶段 A（系统语音识别），阶段 B（手机本地模型）和阶段 C（交由配对电脑/云端转写）留作后续扩展。

## 结论

Android 端可以原生支持语音输入，不需要把语音转文字强制提交到服务器。

有三类可选路线：

1. **系统语音识别**：调用 Android `SpeechRecognizer`，APK 不增加模型。是否离线、是否支持中文、是否联网由手机系统里的语音服务决定，不同厂商差异较大。
2. **手机本地模型**：集成 sherpa-onnx 等端侧推理运行库，按需下载 SenseVoice / Whisper / Zipformer 等模型。可以完全离线，但需要额外的原生库和约百 MB 级模型文件，消耗手机 CPU、内存和电量。
3. **云端或配对电脑转写**：手机录音后交给第三方 ASR 或本机配对电脑转写。精度和长音频能力通常更强，但依赖网络、需要 API Key 或另一台设备在线，并需要明确的隐私提示。

## DSH Go 的做法（参考）

检查 `dsh-go-2.2.0-arm64.apk` 及内置指南后，可以确认 DSH Go 采用的是多后端混合方案：

- APK 内置 `libsherpa-onnx-c-api.so`、`libonnxruntime.so`、`silero_vad.onnx`（约 2.3 MB）和 `smart-turn-v3.2-cpu.onnx`（约 8.7 MB）。
- 离线识别模型不直接打进 APK，由 App 内按需下载。许可证文件注明流式模型为 `csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20` 的 int8 模型；二进制中还能找到 ModelScope 上 `FunAudioLLM/SenseVoiceSmall` 的 `model.int8.onnx`、`tokens.txt` 与 `silero_vad.onnx` 下载地址。
- 语音设置提供五种识别方式：**自动**、**DeepSeek**、**系统**、**语音模型**、**其他云端服务**。
  - 自动模式：登录 DeepSeek 或配置 API Key 时默认用 DeepSeek，否则回退到语音模型或系统识别；首次会提示音频会发送给 DeepSeek，并提示可切换语音模型以保持在端侧。
  - 语音模型：下载后中文、英文、粤语、日语、韩语在手机上识别，录音留在手机内。
  - 其他云端服务：支持 OpenAI 兼容的 `/audio/transcriptions` 接口，例如 Whisper 或硅基流动的 SenseVoice。
- 语音输入交互支持按住说话或点按开始/停止，识别结果只插入草稿，不自动发送。
- 语音通话使用流式识别、Silero VAD、smart-turn 和插话打断；语音输出使用 `/audio/speech` 或系统 TTS。
- iPhone 版目前只使用系统语音输入，没有离线模型与实时 PCM 字幕；Android 版具备完整离线能力。

## 各商家常见路线

| 路线 | 代表 | 推理位置 | 特点 |
| --- | --- | --- | --- |
| 系统级听写 | Apple Dictation、Gboard、Android Speech Services、国产 ROM 语音服务 | 端侧 + 云端混合 | 用户零配置，但离线能力、语言和隐私策略由系统/厂商决定 |
| 端侧优先/本地模型 | DSH Go 离线模式、Superwhisper、MacWhisper、whisper.cpp、sherpa-onnx 类应用 | 本机 | 隐私最好、可离线；需要下载模型，占用存储和算力 |
| 云端 ASR API | OpenAI Whisper API、Deepgram、AssemblyAI、硅基流动、阿里云/腾讯云/讯飞/火山/百度 | 第三方云 | 精度、语种、长音频能力通常更好；需要网络、API Key 和隐私授权 |
| 混合自动模式 | DSH Go、输入法、系统助手等 | 端侧兜底 + 云端增强 | 按可用性/网络/语言动态选择；关键是让用户知道当前走哪条路 |

相关文档：

- [Android SpeechRecognizer](https://developer.android.com/reference/android/speech/SpeechRecognizer)
- [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/index.html)（官方说明识别不需要联网，全部在设备本地处理）
- [OpenAI Speech-to-Text](https://developers.openai.com/api/docs/guides/speech-to-text)

## 对应到 ACP Remote 的设计

ACP Remote 的 Android 端是 `MainActivity.java` + WebView + 内置 Node.js 控制器；麦克风采集和系统权限属于 Android 原生层，WebView 只负责界面和草稿。因此语音输入应按后端分层设计：

### 阶段 A：系统语音识别（当前已落地）

- Android 原生层新增 `acpSpeech` JS Bridge，提供 `available()`、`start(language)`、`stop()`、`cancel()`；
- 增加 `RECORD_AUDIO` 权限和运行时授权；
- API 33+ 设备如果支持 on-device recognizer 则优先使用；遇到语言不支持等错误时自动回退到系统默认识别器；
- 识别结果（含 partial results）通过 `window.acpSpeechEvent` 回传 WebView；
- Compose 输入框左侧增加麦克风按钮，支持开始、停止、取消；转写文本插入光标处，不自动发送；识别期间禁用发送和附件操作；
- 取消或失败时恢复录音前的草稿；系统返回键会取消正在进行的语音输入；
- 界面明确提示使用手机系统语音识别服务（是否联网由系统决定）。

阶段 A 依赖系统语音服务，不能保证完全离线。需要真正离线、可控、录音不出手机时进入阶段 B。

### 阶段 B：手机本地模型（后续）

- 在 Android 原生层集成 sherpa-onnx 的 Java/JNI 库（arm64-v8a、x86_64，注意 16 KB 页对齐）；
- 录音使用 `AudioRecord`，16 kHz 单声道 16-bit PCM；
- 按住说话/整段转写可先用 SenseVoiceSmall int8（中英粤日韩），按需下载模型并校验 SHA256、展示大小与许可证、允许删除；
- 若要做实时字幕/语音通话，再加入 Streaming Zipformer 中英双语模型、Silero VAD 和 smart-turn；
- 模型保存在应用私有目录，不放进 APK 本身。

### 阶段 C：配对电脑 / 云端转写（后续）

- 手机录音后经现有加密 peer 通道发送给配对的电脑，新增 `speech.capabilities` / `speech.transcribe` 类请求；
- 电脑端复用本地模型或配置 OpenAI 兼容的 `/audio/transcriptions` 服务，API Key 留在电脑上；
- 音频只用于转写，不写入会话历史；云端模式需明确显示服务提供方并获得用户授权；
- 不建议默认交给远程开发 Host：Host 只是 Harness 执行环境，可能共享且未必适合处理语音数据。

推荐优先级：**已下载本机模型 → 系统识别 → 用户显式开启的电脑/云端**，不要默认把音频上传云端。
