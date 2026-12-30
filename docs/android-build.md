# Android 构建与架构说明

Android 端使用 **Capacitor 9** 作为容器，复用现有 Vue 3 渲染层与 TypeScript 业务层。Windows / macOS / Linux 的 Electron 主进程、预加载与打包链路保持原行为（Windows 只需继续使用 `npm run dist`）。

## 当前能力

- 83 个 IPC 通道全部有 Android 实现，或提供明确的降级提示（不静默失败）。
- 业务通道（用户、题库、练习、考试、错题、统计、激励、玩法、导入、打印模板等）在 Web Worker 内运行同一份 `electron/handlers/registry.ts` 与 `electron/db/*` 代码。
- 用户库写入 OPFS（优先）或 IndexedDB（回退），写请求在返回前落盘；题库运行时新增的题目会同步回挂载中的 `bank` 库。
- 设备能力：Android 系统 TTS + 离线英语音频、sherpa-onnx 本地 ASR、系统打印/另存为 PDF、文件分享、返回键、状态栏、安全区、导航抽屉。
- 启动时自动准备：`build/bank.db`、1746 个英语音频、2469 个汉字笔顺 JSON、ASR 模型。

## 数据层实现

### sql.js 兼容层

`src/platform/android/sqlite/database.ts` 实现与 better-sqlite3 同形状的：

- `new Database(path, { readonly, timeout })`
- `prepare(sql)` 的 `get / all / run`
- `exec(sql)`、`pragma(...)`、`transaction(fn)`（嵌套用 SAVEPOINT）
- `close()`、`export()`

**关于 ATTACH**：sql.js 1.17 没有对外暴露 Emscripten FS，不能直接 `ATTACH '/path/bank.db'`。Android 端使用 SQLite Online Backup API，把题库字节复制进内存库 `ATTACH DATABASE ':memory:' AS bank`，SQL 中的 `bank.` 前缀保持不变。用户库 `export()` 只导出 main，不会把 37MB 题库写进 OPFS。

### 持久化

`src/platform/android/sqlite/storage.ts`：

- 首选 OPFS（`study-platform-android/` 目录，主文件 + `.bak`）；不可用时回退 IndexedDB。
- 写请求在返回渲染层前 `await` 落盘；`pagehide`、`visibilitychange`、Capacitor `appStateChange` 时额外强制 flush。
- 首次启动/题库版本升级时执行与桌面等价的 `migratePracticePapers`、`migrateUserColumns`、`migrateLegacy`。

### 资源

`scripts/prepare-android-assets.mjs` 生成 `android-web-assets/`（Vite 的 Android `publicDir`）：

| 源 | 目标 | 消费方 |
|---|---|---|
| `build/bank.db` | `data/bank.db` | Worker fetch 后载入 sql.js |
| `build/audio/en/*.mp3` | `audio/en/` + `audio-index.json` | Worker 与渲染层 |
| `hanzi-writer-data` 的 `ref_hanzi` 子集 | `hanzi/<字>.json` | 笔顺动画、打印字帖 |
| `build/asr/...` | `android/app/src/main/assets/asr/...` | `StudyAsrPlugin` |
| `src`、`shared` | Vite 输出 `out-android/` | Capacitor WebView |

`node_modules/sql.js/dist/sql-wasm.wasm` 由 Vite 作为资源输出，不需要手工复制。生成的 `android-web-assets/`、`out-android/`、Android ASR/Web 资产与签名文件已在 `.gitignore` 中排除。

## 构建前置条件

- Node.js 22+（当前验证 Node 24）、npm
- JDK 21（`JAVA_HOME`）
- Android SDK Platform 37.0（SDK 仓库包名 `platforms;android-37.0`）、Build-Tools 36.0.0+（`ANDROID_HOME`）
- 首次构建需要访问 JitPack（下载 `com.github.k2-fsa.sherpa-onnx:sherpa-onnx:v1.13.5`，约 49MB）
- AGP 9.4.1 内置 Kotlin，无需额外应用 kotlin-android 插件

> 如果本机全局 Gradle init 脚本把 Google/Maven Central 替换成缺少 AAR 的镜像，项目的
> `android/settings.gradle` 会通过 `dependencyResolutionManagement` + `PREFER_SETTINGS`
> 将 Google / Maven Central / JitPack 固定为 Settings 级仓库，不受全局项目仓库改写影响；
> 不需要修改全局 Gradle 配置。

## 常用命令

```powershell
npm install

# 1) 准备资产 + 构建渲染层/Worker + cap sync
npm run android:build

# 2) 可选：验证 Android Worker（用 Electron Chromium 实际跑数据层，不需要 Android 设备）
npm run android:test:worker

# 3) 生成 Debug APK
npm run android:apk:debug
# 输出：android/app/build/outputs/apk/debug/app-debug.apk

# 4) 生成 Release APK / AAB（需要配置签名，见下文）
npm run android:apk:release
npm run android:bundle:release
```

`android:apk:release` 会把已签名 APK 按标准命名复制到
`release/<产品名>-v<版本>-release.apk`（例如 `学习平台-v2.0.0-release.apk`），
并生成同名 `.sha256` 校验文件。Gradle 原始产物仍位于
`android/app/build/outputs/apk/release/app-release.apk`。

也可以直接执行 Gradle 任务：

```powershell
node scripts/run-gradle.mjs assembleDebug
```

## 签名

在 `android/keystore.properties`（不入库）中配置：

```properties
storeFile=/absolute/path/to/release.jks
storePassword=xxxxxx
keyAlias=xxxxxx
keyPassword=xxxxxx
```

`android/app/build.gradle` 检测到该文件后会启用 `signingConfigs.release`。没有该文件时 `assembleRelease` 产出未签名包，仅用于本地测试。请勿把 keystore、密码提交到仓库。

## 设备能力说明

| 能力 | Android 实现 | 说明 |
|---|---|---|
| TTS | `@capacitor-community/text-to-speech` + 离线英语音频 | 英文优先离线音频，未命中回退系统 TTS；中文直接系统 TTS；不再使用 WebView `speechSynthesis` |
| ASR | `StudyAsrPlugin.kt` + sherpa-onnx Android AAR | 模型从 assets 复制到 `filesDir`；首次识别可能需等待模型释放；需要 `RECORD_AUDIO` 权限 |
| 打印 | `StudyPrintPlugin.kt`（`WebView.createPrintDocumentAdapter`） | 打印前进入 `/print` 页面；系统打印界面选择“另存为 PDF”；不生成桌面那种 PDF 分页图预览 |
| 批量导出 | 明确提示不支持 | 页面隐藏“多套”入口；`print:batch` 返回可读错误 |
| 文件导出 | Capacitor Filesystem + Share | 例如 CSV 模板；不使用 Blob 下载 |
| 返回键 | `@capacitor/app` | 抽屉优先关闭；根页面最小化应用；打印/组卷页面返回上一页 |
| 状态栏/安全区 | `@capacitor/status-bar` + CSS `env(safe-area-inset-*)` | 跟随深浅色切换状态栏图标样式 |
| 软键盘 | `focusin` 延迟 `scrollIntoView` | 作为无 Keyboard 插件时的基础兜底 |

## UI 适配

- `html.platform-android` 生效时：标题栏高度 44px、隐藏窗口控制与桌面快捷键提示、导航栏在窄屏（<900 CSS px）变为抽屉。
- 原始桌面页面与组件尽量复用；窄屏下 `.view-host` 内的网格强制单列（不影响打印纸张内部网格），对话框与页面头部自适应。
- 打印页面与组卷编辑器不套用单列规则，打印纸张布局保持原有 `mm` 尺寸。

## 冒烟测试覆盖

`npm run android:test:worker` 会在临时用户目录中启动一个隐藏的 Electron 窗口，直接实例化 Android Worker 并验证：

- 题库加载、`bank` 查询（学科、英语词表、汉字列表、笔顺数据）
- 用户创建、PIN 校验（sha256 shim）、错题/统计/激励查询
- 练习创建 → 答题 → 交卷 → 列表
- 汉字字帖 `print:build`、`print:preview/payload/ready` 与 Android 打印任务元数据
- Worker 重启后用户数据仍在（OPFS 持久化）

## 尚未在真机验证/已知限制

- 当前环境没有 Android 真机/模拟器，**TTS、ASR、系统打印、WebView 权限请求需要在目标设备上做回归**。
- 性能数据（题库载入约 200ms、重启持久化约 220ms）来自 Electron Chromium 未打包资源环境，Android WebView 需实测内存与冷启动。
- Release 包默认开启 R8；已为 `sherpa-onnx`、Capacitor 插件与自研插件添加 keep 规则，真机仍需验证 release 包。
- APK 体积较大（题库 37MB + 音频 24MB + ASR 模型 44MB + 前端/字体），建议后续用 ABI split 或按需下载模型瘦身。
