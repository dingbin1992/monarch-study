# Monarch学习平台 Android 移植技术方案与改造清单

> 基线版本：0.1.2（2026-12-30 代码盘点）  
> 状态：方案稿。本轮只输出方案，不修改业务代码、不创建 Android 工程。  
> 目标：在保留现有 Electron 桌面版的前提下，新增一个可离线使用、可安装的 Android APK，并尽可能复用现有 Vue 页面与 TypeScript 业务层。

---

## 0. 结论摘要

1. **Electron 的“跨平台”只覆盖 Windows、macOS、Linux 桌面系统**。它没有官方的 Android/iOS 目标，electron-builder 也只能打桌面安装包，所以无法从现有工程直接生成 APK。
2. Android 版本需要新建一个 **Capacitor 9 工程** 作为容器，复用现有 Vue 3 渲染层。
3. 最大难点不是界面，而是主进程：数据库、题型生成、判分、统计等约 1.6 万行 TypeScript 逻辑依赖 `better-sqlite3` 的**同步 API**，并且有 9 个主进程文件直接依赖 Electron API。
4. 推荐路线：**Capacitor + 在 Web Worker 中复用现有 TS 业务层 + `sql.js`（SQLite WASM）兼容层**。这样 83 个 IPC 通道中的大部分业务通道几乎不用改业务逻辑，只替换运行时。
5. 设备相关能力单独适配：本地 ASR 用 sherpa-onnx Android 原生插件，TTS 用 Android 系统 TTS + 现有离线英语音频，打印用 Android WebView 的 `PrintManager` / `PrintDocumentAdapter`。
6. 分 6 个阶段推进，完整功能移植约 **20–32 人日**；只做“账号 + 首页 + 练习核心闭环”的 MVP 约 **8–13 人日**（均为 1 名熟悉该项目的开发者估算，不含真机采购、上架审核等外部等待）。
7. 这台机器已经具备 Android 构建工具链（JDK 21、Android SDK 35/36、build-tools、Gradle、adb），不需要 NDK 就能完成第一版（只用 Java/Kotlin 插件和预编译 AAR）。

---

## 1. 先澄清：Electron 的跨平台范围

| 能力 | Electron | 说明 |
|---|---|---|
| Windows / macOS / Linux 桌面 | ✅ 官方支持 | 现有 `electron-builder.yml` 已配置 win/mac/linux |
| Android APK | ❌ 不支持 | 没有官方 Android Runtime，也没有 `electron-builder --android` |
| iOS | ❌ 不支持 | 同上 |
| 移动端替代方案 | Capacitor / Cordova / Tauri Mobile / 原生 / Flutter 等 | 需要另建移动端工程 |

因此，Android 移植**不是改一下打包配置**，而是一次带明确边界的客户端架构迁移；好消息是本项目的页面与数据层分离得比较干净，迁移成本可控。

---

## 2. 现状盘点（为什么要迁移、能复用多少）

### 2.1 代码与结构

| 项目 | 规模 / 事实 |
|---|---|
| Electron 主进程 TS | 104 个文件，约 16,300 行 |
| 渲染层 Vue | 64 个 `.vue`，约 18,700 行；另有 33 个 `.ts`（API、store、i18n 等） |
| IPC 通道 | 83 个，全部注册在 `electron/ipc.ts`（571 行），渲染层统一经 `window.studyAPI.invoke(channel, payload)` 调用 |
| 渲染层 API 封装 | `src/api/index.ts` 导出 22 个 `*Api` 对象，页面只调用这些对象 |
| 数据库 | `better-sqlite3`；`prepare(` 约 235 处、`transaction(` 20 处、`exec(` 14 处、`new Database` 8 处；题库 schema 37 张表 |
| 直接 `import 'electron'` 的 Electron 侧文件 | 9 个：`main.ts`、`preload.ts`、`ipc.ts`、`asr.ts`、`audio-library.ts`、`db/connection.ts`、`db/repositories/character.repo.ts`、`print/service.ts`、`print/document.ts` |
| 路由 | Vue Router 使用 `createWebHashHistory`，对 WebView 友好 |
| 状态 | Pinia + `localStorage`，不依赖 Electron |
| 字体 | MiSans Semibold 已通过 `@font-face` 打包为全局字体 |
| 平台检测 | 目前没有 `navigator.platform` 分支，渲染层基本假设自己在桌面窗口内运行 |

**关键有利条件**：渲染层没有直接访问数据库或 Node，所有数据都走统一的 `window.studyAPI.invoke`。只要在 Android 端提供同名、同协议（`{ code, message, data }`）的 `studyAPI`，页面基本不用改数据调用。

### 2.2 IPC 通道分组（共 83 个）

| 通道组 | 数量 | 当前实现位置 | Android 目标处理位置 |
|---|---:|---|---|
| user / subject / knowledge / question | 12 | `electron/ipc.ts` + `db/repositories` | Worker + sql.js |
| practice / exam / wrong | 20 | 同上，另有生成器/判分逻辑 | Worker + sql.js |
| character / english / import / print-template | 11 | 同上；汉字笔顺读 `hanzi-writer-data` 文件 | Worker + sql.js + 静态资源 |
| stats / incentive / goal / level / challenge / family / relay | 25 | 同上 | Worker + sql.js |
| portfolio（list/remove） | 2 | `portfolio.repo.ts` | Worker + sql.js（写入由打印流程触发） |
| `tts:synthesize` | 1 | `electron/tts.ts`（msedge-tts + 离线音频） | 离线音频查询 + Android TTS 插件 |
| `asr:status` / `asr:transcribe` | 2 | `electron/asr.ts`（sherpa-onnx-node） | 自研 Capacitor ASR 插件 |
| `print:*` | 10 | `electron/print/service.ts`（BrowserWindow + printToPDF + dialog） | 页面内打印路由 + 原生打印插件 + Worker 负责文档生成 |

### 2.3 桌面专属能力清单

| 能力 | 当前实现 | 主要文件 | Android 上的问题 / 替代 |
|---|---|---|---|
| SQLite | `better-sqlite3`（Node 原生模块，同步 API） | `db/connection.ts`、`db/generators/runtime.ts`、`db/generators/custom.ts` | Android 没有 Node；改用 sql.js（同步 WASM）或原生桥 |
| 用户数据目录 | `app.getPath('userData')`；`process.resourcesPath`、`app.getAppPath()` | `db/connection.ts`、`audio-library.ts`、`asr.ts`、`character.repo.ts`、`print/document.ts` | 改为应用私有目录 / APK 资产 / OPFS |
| 本地 ASR | `sherpa-onnx-node`，Windows 用 `sherpa-onnx-win-x64` | `electron/asr.ts` | 用 sherpa-onnx Android AAR + Kotlin 插件 |
| TTS | Node 的 `msedge-tts` + 离线 mp3；渲染层 `speechSynthesis` | `electron/tts.ts`、`src/speech/useSpeech.ts` | Android WebView 的 `speechSynthesis` 不可靠；用 `@capacitor-community/text-to-speech` + 离线音频；Edge TTS 可后置 |
| Web Speech 识别 | `SpeechRecognition` / `webkitSpeechRecognition` | `src/views/english/EnglishListeningView.vue` | Android WebView 基本没有该 API；必须走本地 ASR 或显示“不支持” |
| 打印 / PDF | 主进程创建隐藏 `BrowserWindow`，`webContents.printToPDF()`、`webContents.print()`、`dialog.showSaveDialog` | `electron/print/service.ts`、`src/views/print/*` | 改成页面内打印路由 + `PrintManager` / `WebView.createPrintDocumentAdapter()`；PDF 由系统“另存为 PDF” |
| 窗口 | `frame: false` 自绘标题栏，最小化/最大化/关闭 | `src/components/layout/AppTitleBar.vue`、`electron/main.ts` | Android 隐藏标题栏和窗口控制，用系统状态栏/安全区；返回键交给 `@capacitor/app` |
| 文件导入/导出 | `<input type="file">`、`Blob` + `<a download>` | `src/views/admin/ImportView.vue` | 文件选择器通常可用；Blob 下载需换 `@capacitor/filesystem` / `@capacitor/share` |
| 汉字笔顺数据 | `fs.readFileSync(node_modules/hanzi-writer-data/<字>.json)` | `character.repo.ts`、`print/document.ts` | 构建期抽取需要的汉字 JSON 作为 APK 资产，用 fetch/资产读取器 |
| 音频资源 | `fs.readFileSync(build/audio/en/<sha1>.mp3)` → base64 | `electron/audio-library.ts` | 资产目录 + 构建期 sha1 清单，由 Worker/前端 fetch 成 Blob |
| 菜单与快捷键 | Alt+1~4 切页 | `src/components/layout/AppLayout.vue` | 可保留外接键盘支持，移动端不起主要作用 |

### 2.4 必须随 APK 分发的资源（估算体积）

| 资源 | 当前大小 | 说明 |
|---|---:|---|
| `build/bank.db` | 35.7 MB | 题库 + 组卷基础数据 |
| `build/audio/en` | 23.6 MB（1746 个 mp3） | 离线英语发音库 |
| `build/asr` | 44.3 MB | sherpa-onnx 识别模型 + tokens |
| `node_modules/hanzi-writer-data` | 30.8 MB | 全量汉字笔顺 JSON，Android 只需抽取 `ref_hanzi` 涉及的字 |
| `out/` 构建产物（含 main、preload、渲染层） | 约 14.7 MB（渲染层占大部分） | Vue、PrimeVue、KaTeX、pdfjs、MiSans 字体等 |
| MiSans Semibold | 8.0 MB | 已全局使用 |

> 原始资源合计约 150 MB+。APK 经压缩、抽取汉字子集、按 ABI 拆分后可明显瘦身；**ASR 模型建议做成可选 flavor 或首次下载**，否则安装包会长期在 100 MB 以上。P0 阶段需要实测最终 APK 大小。

### 2.5 构建环境现状

| 工具 | 状态 |
|---|---|
| JDK | Zulu OpenJDK 21.0.13 |
| Gradle | 9.7.1（Capacitor 工程使用自带 wrapper，不直接依赖全局版本） |
| Android SDK | `D:\SDK\android-sdk-windows`，已装 platforms `android-35`、`android-36`，build-tools `35.0.1`、`37.0.0`，platform-tools/adb 1.0.41 可用 |
| NDK | 未安装。第一版不编译自定义 C/C++，不需要 NDK；若未来要自编译 SQLite/sherpa 才需要 |
| Capacitor 版本（registry 查询，2026-12-30） | `@capacitor/core` 9.2.1、`@capacitor/android` 9.2.1；`@capacitor-community/sqlite` 9.0.0；`@capacitor-community/text-to-speech` 9.0.1；`@capacitor/filesystem` 9.0.0；`sql.js` 1.17.0 |

> 版本仅作选型依据，实施时以 `@capacitor/core` 的兼容矩阵为准并锁定版本。

---

## 3. 技术路线选型

### 3.1 候选方案对比

| 方案 | 做法 | 代码复用 | 主要问题 | 结论 |
|---|---|---|---|---|
| **A. Capacitor + Worker 复用 TS 业务层 + sql.js** | WebView 跑 Vue；Worker 内跑原 `electron/db` 业务逻辑；`better-sqlite3` 换同形状的同步适配层；设备能力走插件 | **高**（业务层与大部分页面基本复用） | sql.js 全内存，性能/内存/持久化要验证；需要 Node 内置模块小范围 polyfill | **推荐，先做 POC** |
| B. Capacitor + 原生 SQLite 插件（`@capacitor-community/sqlite`） | 用官方插件访问系统 SQLite | 中 | 插件 API 全异步，现有 235 处 `prepare` 与 20 处同步事务需要大范围改成 async，且 `ATTACH`/WAL/迁移语义要重写 | 不推荐作为首版方案 |
| C. Node.js Mobile 等内嵌 Node 运行时 | 把主进程几乎原样搬到 Android，用真实 `better-sqlite3` | 最高 | 运行时维护/ABI 风险、`better-sqlite3` 需 Android 交叉编译、Electron API 仍需 shim、`sherpa-onnx-node` 无 Android 包 | 不作为主路线，可做技术储备 |
| D. 纯 WebView 套壳 | 只放 Vue 页面，不迁数据层 | 页面可复用 | `window.studyAPI` 为空，所有数据操作都会报“当前不在桌面环境中运行”，核心功能不可用 | 只能做界面演示，不采用 |
| E. 原生 Kotlin/Compose 重写 | 重写全部页面与业务 | 仅复用 shared 类型/SQL 资产 | 成本最高、双端维护分裂 | 不采用 |

### 3.2 为什么推荐 A

1. **保持同步数据层**：现有 repo 全是 `db.prepare(...).get/all/run` 同步调用；sql.js 在 Worker 中也是同步 API，业务逻辑几乎可以原样运行，避免 235 处调用点重写。
2. **页面零改动或极少改动**：`invoke()` 的 Promise 契约不变，Worker RPC 负责把同步结果异步返回。
3. **SQLite 版本可控**：sql.js 把较新的 SQLite 编进 WASM，不依赖不同 Android 系统自带的 SQLite 版本。
4. **接口边界清晰**：纯业务全部在 Worker；需要权限和系统 UI 的 TTS/ASR/打印留在主线程插件，互不污染。

### 3.3 必须先验证的三个假设（P0 Gate）

- sql.js 能正确执行 `ATTACH DATABASE ... AS bank`、现有迁移、PRAGMA、事务和全部 repo 查询。
- 目标设备上加载 35.7 MB 题库后的内存与常用查询性能可接受，不 OOM。
- 用户库落盘后，杀进程/重启数据不丢，写入耗时在可接受范围。

任一项不达标就切换到备选：SQLite 官方 WASM + OPFS VFS（`@sqlite.org/sqlite-wasm`），或自研同步原生 SQLite 桥；不要带着未验证的假设进入业务迁移。

---

## 4. 目标架构

```text
┌──────────────────────────── Android APK（Capacitor 9）────────────────────────────┐
│                                                                                   │
│  Vue 3 渲染层（沿用 src/）                                                         │
│    views / components / stores / router / i18n                                    │
│         │                                                                         │
│         │  src/api/*.ts → invoke(channel, payload)                                │
│         ▼                                                                         │
│  Android StudyAPI 适配入口（新）                                                    │
│    ├─ 业务通道 ── RPC ──► Dedicated Worker（新）                                    │
│    │                        ├─ 原 electron/ipc.ts 的业务 handler（抽成纯函数注册表）│
│    │                        ├─ 原 db/repositories、generators、importers 等         │
│    │                        └─ better-sqlite3 兼容层 → sql.js                       │
│    │                                 ├─ 用户库（可写，OPFS 持久化）                │
│    │                                 └─ 题库库（只读，随包资产，ATTACH）            │
│    ├─ 离线音频（hash → fetch mp3 → base64/Blob）                                   │
│    └─ 设备通道 ── Capacitor / 自研插件 ──► TTS、ASR、Print、Filesystem、App/Back    │
│                                                                                   │
│  Native 层：MainActivity、AsrPlugin.kt、TtsPlugin.kt、PrintPlugin.kt 等             │
│  APK 资产：bank.db、audio/en/*.mp3、sql-wasm.wasm、ASR 模型、汉字笔顺子集           │
└───────────────────────────────────────────────────────────────────────────────────┘
```

一次写操作的数据流（以 `practice:answer` 为例）：

1. Vue 页面 → `practiceApi.answer()` → `window.studyAPI.invoke('practice:answer', payload)`。
2. Android StudyAPI 识别为业务通道，通过 Worker RPC 发送 `{ id, channel, payload }`。
3. Worker 调用原 `handle` 逻辑：zod 校验 → `practice.repo.ts` → 生成器按需运行时组题。
4. sql.js 的兼容层同步执行 SQL；`transaction()` 标记用户库为 dirty。
5. Worker 把用户库导出并原子写入 OPFS（首版：写盘完成后才回包，保证一致性与可恢复性）。
6. Worker 返回 `{ code: 200, message: '成功', data: ... }`，渲染层 `invoke()` 原样解包。

**Electron 桌面版继续走原路径**（`preload.ts` + `ipcMain.handle`），不受 Android 分支影响；两端共享同一份纯业务 handler 与 repo 代码。

---

## 5. 关键设计

### 5.1 共享业务层：把 `electron/ipc.ts` 拆成“注册表 + 适配器”

现状：`electron/ipc.ts` 既包含 83 个通道的纯业务实现，又在文件顶部 `import { ipcMain } from 'electron'`，无法被 Android Worker 直接打包。

建议目标形态：

```text
electron/ipc.ts                 # Electron 薄适配：ipcMain.handle → 调用共享 handler
electron/handlers/registry.ts   # 平台无关：channel → handler 的 Map（83 个业务通道逐步迁入）
electron/handlers/*.ts          # 按领域拆分：user/content/practice/exam/...；只依赖 repo、zod、shared
electron/handlers/platform.ts   # 设备通道接口（tts/asr/print），只声明接口，不引 electron
electron/preload.ts             # 桌面端保持不动
```

原则：

- **通道名、入参、返回结构（`IpcResponse`）、错误文案全部不变**，保证渲染层零改动。
- `console.error('[ipc] ...')` 等日志保留在共享层，便于 Android `adb logcat` 定位。
- Electron 的 `ipcMain.handle` 只做 adapter；Android Worker 用注册表直接 `dispatch(channel, payload)`。
- 设备类通道（`tts:*`、`asr:*`、`print:*`）在 Android 侧不进入 Worker，或在 Worker 返回明确“由设备层处理”的标记，由主线程代理。
- 入口仍校验 `IPC_CHANNELS` 白名单，避免任意字符串调用。

### 5.2 `better-sqlite3` → sql.js 兼容层

新增 `src/platform/android/sqlite/`（名称可调整）实现与 `better-sqlite3` 相同形状的 `Database` / `Statement`，并通过 Vite alias 把 Android 构建中的 `better-sqlite3` 指向它；桌面构建仍解析到真实 npm 包。

| 现有用法（约） | 兼容层实现要点 |
|---|---|
| `new Database(path, { readonly, timeout })` ×8 | 从虚拟文件系统（VFS）按文件名取 `Uint8Array` 构造 `SQL.Database`；不存在则新建；`readonly`/`timeout` 可忽略或记录 |
| `db.prepare(sql)` ×235 → `.get()/.all()/.run()` | 包装 sql.js `Statement`：`bind` 后 `step`；`get` 取第一行或 `undefined`；`all` 取全部；`run` 返回 `{ changes, lastInsertRowid }` |
| `db.transaction(fn)` ×20 | 同步回调：`BEGIN` → `fn()` → `COMMIT`，异常 `ROLLBACK`；嵌套用 `SAVEPOINT` 模拟 |
| `db.exec(sql)` ×14（多语句） | sql.js `db.exec(sql)`；注意 `ATTACH`、`PRAGMA` 语句直接透传 |
| `db.pragma('journal_mode = WAL')` | 对 sql.js 无意义，作为 no-op（记录日志）；`foreign_keys = ON/OFF` 需要真实执行 `PRAGMA` |
| `PRAGMA table_info(...)` | 直接作为查询执行，无需特殊处理 |
| `ATTACH DATABASE '<path>' AS bank` / `DETACH` | 用 Emscripten VFS 把 bank.db 写入虚拟路径后 ATTACH；P0 必须先验证。如不可用，备选：构建期/启动期合并成单库并改写 75 处 `bank.` 前缀 |
| 命名参数 / 位置参数 / 布尔 / undefined | 做参数归一化（`$name`/`:name`/`@name` 与无前缀 key）；undefined 按 better-sqlite3 规则处理；P0 补单测 |
| `db.close()`、多次打开同一文件 | 维护 VFS 文件注册表；关闭时释放；同一时刻避免并发写同一文件 |
| `lastInsertRowid` / `changes` | 用 `db.exec('SELECT last_insert_rowid(), changes()')` 或 sql.js API 获取，保证类型为 number |
| `node:crypto` 的 `createHash('sha1')`（`generators/runtime.ts`） | Worker 内改用纯 JS sha1 实现（如 `@noble/hashes`）或统一的小 `crypto` shim |
| `node:path`、`node:fs` | `path` 可用 `path-browserify`；`fs` 的 `readFileSync` 只保留在资产读取抽象层中，对业务代码暴露 `assetReader.readText(relPath)` |

**兼容性测试**：在 Node 中同时运行真实 `better-sqlite3` 与 sql.js 适配层，对同一份 bank.db + 临时用户库执行所有 repo 的主要读写，断言结果一致。优先覆盖：生成题目的随机性（注入随机种子或只比对结构）、判分、事务回滚、题库升级迁移、`ATTACH` 跨库 join。

### 5.3 持久化与升级

- **题库库 bank.db**：只读。首次启动从 APK 资产复制到应用私有目录（或 Worker 的 OPFS），放到 sql.js VFS 后 `ATTACH AS bank`。沿用现有版本比较逻辑，题库版本升级时替换副本并执行 `practice_paper` 迁移。
- **用户库 study-platform.db**：可写。首次启动创建并执行 `USER_SCHEMA`/迁移；数据落在 WebView 可持久化的存储：
  - 首选 OPFS（`navigator.storage.getDirectory()`，在 Worker 中可用）；
  - 备选 IndexedDB 保存 `Uint8Array`；
  - 每次有写操作的事务提交后，`db.export()` → 写入临时文件 → 成功后替换正式文件，保留上一代 `.bak`；
  - 首版写入完成后再返回 IPC 响应；P0 若发现慢，再引入写合并/延迟落盘，但必须有 `visibilitychange`、`appStateChange`、`pagehide` 时强制 flush；
  - 不在 WebView `localStorage` 存业务数据（仅主题等偏好继续使用）。
- **首次创建与旧库迁移**：`connection.ts` 中 `migratePracticePapers`、`migrateUserColumns`、`migrateLegacy` 逻辑保留，调用 `DB` 接口即可；WAL 相关无语义变化。
- **备份/恢复**：MVP 可先保留 `.bak`；后续可加“导出用户数据 / 导入恢复”到应用文档目录（Filesystem/SAF），不作为首版阻塞项。

### 5.4 资产打包与读取

新增 `scripts/prepare-android-assets.mjs`（构建前执行）：

| 源 | Android 目标 | 消费方 | 备注 |
|---|---|---|---|
| `build/bank.db` | Web 资产 `data/bank.db`（Capacitor `webDir` 或 `public/`） | Worker fetch → VFS | 只拷贝 db 文件，不带 `-wal/-shm` |
| `build/audio/en/*.mp3`（1746 个） | Web 资产 `audio/en/` | Worker/前端 fetch | 构建脚本生成 `audio-index.json`（sha1 → 文件） |
| `build/asr/sherpa-onnx-nemo-ctc-en-conformer-small/*` | `android/app/src/main/assets/asr/...`（原生层） | AsrPlugin 首次运行复制到 `filesDir` | 若不装 ASR 的 MVP 可排除该 flavor |
| `node_modules/hanzi-writer-data/<char>.json` | Web 资产 `hanzi/` | Worker fetch / 渲染层 | 只抽取 `ref_hanzi` 用到的字；避免全量 30.8 MB |
| `node_modules/sql.js/dist/sql-wasm.wasm` | Web 资产 | Worker | 随 sql.js 版本固定，注意 Vite 正确处理 wasm URL |
| `build/icon.png` / `src/assets/logo.png` | Android 自适应图标源图 | Capacitor assets 生成 mipmap | 512 源图偏小，建议准备 1024 前景图 |
| 打印用字体（Times New Roman、KaiTi、Andika、音标字体等） | 目前未随包，Android 系统多半没有 | 打印页面 | P4 决策：引入 OFL 许可中文字体/音标字体，或明确降级为系统字体 |

- `webDir` 指向 Android 专用构建产物，**不包含** Electron main/preload。
- `index.html` 的 CSP 需要为 Worker/WASM 调整：`worker-src 'self' blob:`、`script-src 'self' 'wasm-unsafe-eval'`（若用 Vite 生成的 worker，再确认实际所需最小策略），并把 `connect-src 'self'` 明确列出；不要直接无脑放开 `unsafe-eval`。
- 资源路径使用相对/`new URL(..., import.meta.url)` 方式，避免 Capacitor 的 `https://localhost` 与 file 路径差异。

### 5.5 设备能力适配（原生插件）

#### TTS / 离线音频

- 英语词表句子优先走现有离线音频：`audio-index.json` + fetch → base64 → 渲染层 `toBlobUrl` → `new Audio()`（WebView 支持）。
- 中文/未命中文本：Android 系统 TTS（`@capacitor-community/text-to-speech`，`setLanguage('zh-CN')` / `en-US`，语速映射）。
- `src/speech/useSpeech.ts` 增加平台分支：Android 不走 `window.speechSynthesis`；设置项里的“系统 / Edge”在 Android 上改为“系统 TTS / 离线音频优先”，并隐藏不可用的 Edge 在线选项（或作为 P2 增强用原生网络实现）。
- `tts:synthesize` 的 `source` 字段契约需与桌面返回区分（例如新增 `android-tts`），并保证 UI 的“引擎”提示正确。

#### 本地 ASR（sherpa-onnx Android）

新增自研 Capacitor 插件 `AsrPlugin.kt`（包名 `com.zhengxian.study.plugins`）：

- 方法：`isAvailable(): Promise<{available: boolean}>`、`transcribe({ audio: string /* base64 PCM16LE, 16k, mono */, sampleRate: number }): Promise<{text: string}>`。
- 用 sherpa-onnx 官方 Android 预编译 AAR（`OfflineRecognizer`）；模型与 tokens 复制到 `filesDir` 后创建识别器（在主线程外执行）；如后续体积过大，可改为首次下载或只装一种模型。
- 渲染层现有的录音链路（`getUserMedia` + `MediaRecorder` → `AudioContext` 重采样到 16k PCM16 → base64）可复用，WebView 支持 Web Audio。
- 需要 `RECORD_AUDIO` 权限与运行时授权；在 AndroidManifest 声明，并验证 Capacitor WebView 的 `onPermissionRequest` 链路；拒绝授权时现有“麦克风被拒绝”提示继续生效。
- `src/views/english/EnglishListeningView.vue` 里 `SpeechRecognition` 回退在 Android 上应改为明确提示“本设备不支持浏览器语音识别”，不能让用户卡在无反应的录音按钮上。

#### 打印 / PDF / 作品集（P4）

- 新增页面内打印流程：复用 `PrintPaper.vue`、`PrintView.vue` 的渲染与 `electron/print/document.ts` 的纯文档生成；Android 不创建新 `BrowserWindow`，改为路由页/全屏模态；`window.close()` 改为 `router.back()`。
- 原生 `PrintPlugin.kt`：把打印 HTML 载入隐藏 `WebView`，使用 `createPrintDocumentAdapter()` + `PrintManager.print()` 调起 Android 系统打印；选择系统打印服务里的“另存为 PDF”即得到 PDF。需要向用户说明文件位置由系统“另存为 PDF”对话框决定。
- 现有 `printApi.previewPdf()` 依赖 Electron 的 PDF 生成与 pdf.js 预览；Android 首版可退回 HTML/CSS 分页预览，或后续在 WebView 侧用 pdf.js/paged 方案生成；`print:save-job`、`print:batch` 等以系统打印/文件保存能力重写。`print:payload`、`print:build`、`print:generate`、模板 CRUD 仍是 Worker 纯逻辑。
- 作品集 `pages` 数量目前由 PDF 字节解析得到；Android 拿不到字节时需可空或按分页估算，并记录到 `print_history`（不影响主流程）。
- 打印字体是主要保真风险：`src/styles/print.css` 明确指定了 Microsoft YaHei、KaiTi、Times New Roman、Courier New、Andika 等，Android 设备不一定有；P4 需评估打包开源字体（注意许可证）或接受降级。

#### 其他插件

| 能力 | 方案 |
|---|---|
| 返回键 | `@capacitor/app` 的 `backButton`：可后退则 `router.back()`，在根路由/登录页弹退出确认 |
| 状态栏 / 安全区 | `@capacitor/status-bar` + CSS `env(safe-area-inset-*)`；targetSdk 35+ 的 edge-to-edge 需处理 insets |
| 文件导出（CSV 模板、PDF） | `@capacitor/filesystem` 写入应用目录/下载目录，`@capacitor/share` 分享；不再依赖 `<a download>` + Blob |
| 文件导入（CSV/JSON、题库） | `<input type=file>` 在 Capacitor WebView 需验证文件选择回调；必要时用 `@capacitor/filesystem` + 原生选择器 |
| 屏幕方向 | 首版建议平板横屏；`@capacitor/screen-orientation` 或 Manifest `screenOrientation` |
| 深链/通知 | 不需要，首版不做 |

### 5.6 界面与交互适配（Android 不能直接照搬桌面布局）

现状：窗口默认 1360×860、最小 1080×700；标题栏 `frame: false` 自绘；`AppSidebar` 固定 220px；断点主要在 1080/1100/1200，均按桌面窗口设计；全项目约 66 处 `cursor: pointer`/`:hover`，不少 hover-only 交互在触屏上不可发现。

改造目标：

1. **去掉桌面窗口外壳**：Android 上不渲染 `AppTitleBar` 的最小化/最大化/关闭按钮，不显示拖拽区；应用使用系统状态栏（或自定义统一的顶部 AppBar + 内容区标题），标题栏只在桌面版保留。
2. **侧边栏改抽屉**：`AppSidebar` 在窄屏改成 `Drawer`/Bottom Navigation；保留现有导航项与路由。平板横屏可保留固定栏（按宽度 ≥ 900dp 判断），手机竖屏用抽屉。
3. **响应式与触控**：逐个审计 64 个 `.vue` 中的固定 `grid-template-columns`、固定宽度、`min-width`、绝对定位、表格列数；按钮/表单项最小触控高度 44–48px；hover 才出现的操作改为常显或长按/更多菜单；输入框适配软键盘（`visualViewport`/滚动到可见）。
4. **字号与密度**：桌面信息密度较高，Android 平板可沿用 1x，手机需调大触控目标、放大字号；优先保证平板横屏体验，手机竖屏作为 P5 适配。
5. **返回键与生命周期**：路由返回优先，其次回首页，根页面双击退出；页面隐藏/应用切后台触发 Worker flush 且停止 TTS/录音。
6. **文件与打印页面**：`PrintView` 不再用 `window.close()`；打印预览在 `AppLayout` 内或独立路由全屏展示。
7. **持久化偏好**：`localStorage` 继续保存主题、TTS 提供方等轻量设置即可。
8. **页面不改语言与业务文案**：`src/i18n` 全部复用；新增的 Android 专有提示（权限、打印保存、ASR 不可用）加入 i18n。

### 5.7 构建、签名与分发

建议新增以下脚本（名称可按团队习惯调整）：

```json
{
  "android:assets": "node scripts/prepare-android-assets.mjs",
  "android:build": "npm run android:assets && vite build --config vite.android.config.ts && cap sync android",
  "android:apk:debug": "npm run android:build && node scripts/run-gradle.mjs assembleDebug",
  "android:apk:release": "npm run android:build && node scripts/run-gradle.mjs assembleRelease"
}
```

`capacitor.config.ts` 草图：

```ts
import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.zhengxian.study',
  appName: 'Monarch学习平台',
  webDir: 'out-android', // Android 专用渲染层输出，不含 main/preload
  server: { androidScheme: 'https', cleartext: false },
  android: { allowMixedContent: false }
}

export default config
```

Android 工程（`npx cap add android` 生成）的要点：

| 项目 | 建议 |
|---|---|
| packageId / applicationId | `com.zhengxian.study`（与桌面 appId 一致） |
| compileSdk / targetSdk | 使用已装 SDK 36（以 Capacitor 模板与商店最新要求为准）；`minSdk` 用 Capacitor 9 默认值/要求，建议不低于 Android 10 目标 |
| Java 版本 | 21（本机已装） |
| ABI | 首选 `arm64-v8a`；模拟器加 `x86_64`；如需减少体积用 ABI split，对外发布通用包则合并。需确认 sherpa AAR 的 ABI 覆盖 |
| 权限 | `RECORD_AUDIO`（ASR/录音）；`INTERNET`（若保留 Edge TTS/在线能力；纯离线可移除）；不申请存储权限（用 SAF/应用目录） |
| Manifest 配置 | `android:allowBackup="false"` 或配置 dataExtractionRules 排除数据库/模型；`usesCleartextTraffic=false`；`screenOrientation` 视首版设备决定 |
| Gradle 签名 | `keystore.properties` 不进仓库；`signingConfigs.release` 读取环境变量或本地文件；debug 用项目 `debug.keystore` 仅供测试 |
| 版本 | `versionName` 与 `package.json` 同步；`versionCode` 每次发布递增 |
| 构建产物 | `android/app/build/outputs/apk/release/app-release.apk`；上架 Google Play 需要 AAB（`bundleRelease`），侧载 APK 即可 |
| 资产排除 | ASR 模型、字库按需打包；`.gitignore` 增加 `android/.gradle/`、`android/app/build/`、`android/local.properties`、`*.jks`、`keystore.properties` |

CI（可选，P5）：Ubuntu runner 安装 JDK 21 + Android SDK 36，执行 `npm ci` → `npm run android:build` → `./gradlew assembleRelease`，上传 APK/AAB 产物；签名密钥放在 CI secret，不落盘到仓库。

---

## 6. 分阶段实施计划

> 估算前提：1 名熟悉项目的开发者；人日为粗略范围，包含自测，不含 UI 视觉重做和商店审核。

| 阶段 | 目标 | 主要工作 | 交付/验收 | 估算 |
|---|---|---|---|---:|
| **P0 可行性 POC** | 证明推荐架构成立 | `npx cap add android`；Capacitor 加载 `out/renderer`；Worker 内初始化 sql.js 并加载 `bank.db`；跑通 1 条查询 + 1 次 `user:create` + 重启后用户仍在；测 `ATTACH`、PRAGMA、事务、参数绑定；记录冷启动/内存/查询耗时 | 可安装 debug APK（壳 + 数据探针）；一页 POC 报告；明确是否继续方案 A 或切换备选 | 1–2 人日 |
| **P1 共享底座** | 把 Electron 依赖从业务层剥离 | 拆 `electron/ipc.ts` 为纯 handler 注册表 + Electron adapter；`db/connection.ts` 注入存储/资产环境；sql.js 兼容层与测试；Worker RPC 和 `window.studyAPI` Android 实现；用户库 OPFS 落盘；题目/用户/首页相关通道可用 | 真实 APK：能新建用户、登录、进入首页看到真实统计；杀进程重开数据还在；Electron 桌面构建仍通过 | 3–5 人日 |
| **P2 全部数据业务** | 业务通道全量迁移（不含设备能力） | 逐组接入并回归：practice/exam/wrong、character/english/import、stats/incentive/goal/level/challenge/family/relay、question 管理、print-template、portfolio 列表；修 sql.js 兼容问题；基础 Android UI（隐藏窗口按钮、抽屉导航） | Debug APK 内完成一轮完整练习/考试/错题/统计/激励/玩法流程；所有业务通道冒烟通过 | 4–6 人日 |
| **P3 设备能力** | 语音相关功能可用 | TTS：系统 TTS 插件 + 离线音频索引；录音权限；ASR Kotlin 插件 + sherpa AAR + 模型打包；英语听力跟读、朗读按钮实测；不支持设备降级提示 | 真机：朗读、听音辨义、录音评分可用；拒绝麦克风权限时不崩溃 | 3–5 人日 |
| **P4 打印与作品集** | 打印链路 Android 化 | `PrintDocument` 资产读取去 Electron 化；打印页面路由化；`PrintPlugin` + 系统打印/另存 PDF；批量导出改用 SAF/分享（可后置）；作品集记录；打印字体评估；`print:previewPdf` 替代方案 | 真机：试卷/字帖/口算卡可预览、系统打印或另存 PDF；作品集可查询/删除 | 5–8 人日 |
| **P5 UI 适配与发布** | 可交付的 release APK/AAB | 手机/平板响应式与触控审计；返回键、状态栏安全区、横竖屏、软键盘；图标/启动页；版本号、签名、加固/上架资料；全量回归与 CI | 已签名 release APK；安装/升级/重启/权限拒绝/离线场景回归通过；桌面版回归通过 | 4–6 人日 |
| **合计** | | | 完整功能约 **20–32 人日**；MVP = P0–P2 约 **8–13 人日** | |

**建议先做 P0，再以 P0 结果决定是否继续。** P0 的成本很小，但能最早暴露 sql.js 的性能/内存/持久化风险，避免在错误路线上投入。

---

## 7. 文件级改造清单

> `[ ]` 为待办；`~` 表示需要改写；`+` 表示新增。桌面端已有文件除非注明，均保留原行为。

### A. 工程与构建

- [ ] `+ capacitor.config.ts`：`appId: com.zhengxian.study`、`appName: Monarch学习平台`、`webDir` 指向 Android 专用产物、`androidScheme: 'https'`、`cleartext: false`。
- [ ] `+ vite.android.config.ts`：以 Vite 构建 `src` 渲染层到 `out-android/`（或项目约定的 `webDir`）；配置 `@`、`@shared` 别名；生产 sourcemap 关闭；Worker 构建选项；WASM 资源处理。
- [ ] `+ scripts/prepare-android-assets.mjs`：打包前抽取 bank.db、audio、asr、汉字子集、sql-wasm、图标资源；校验文件完整性；生成 `audio-index.json`。
- [ ] `+ scripts/run-gradle.mjs`（或 npm 脚本）：跨平台调用 `./gradlew` / `gradlew.bat`，统一构建 debug/release。
- [ ] `package.json`：新增 Capacitor 依赖（`@capacitor/core`、`@capacitor/cli`、`@capacitor/android`、`@capacitor/app`、`@capacitor/filesystem`、`@capacitor/share`、`@capacitor/status-bar`、`@capacitor-community/text-to-speech`、`sql.js` 等）；新增 `android:*` 脚本；**不要改**桌面 `dist:*` 脚本的语义。
- [ ] `npx cap add android` 生成 `android/`；提交 Android 工程骨架（或按团队规范管理 `.gitignore`）。
- [ ] `.gitignore`：补 `android/.gradle/`、`android/app/build/`、`android/local.properties`、`keystore.properties`、`*.jks`、`out-android/` 等。
- [ ] AndroidManifest：`RECORD_AUDIO`（必要时 `INTERNET`）；`usesCleartextTraffic=false`；备份策略；屏幕方向；`noCompress` 对 `.onnx`/`.db` 按需配置。
- [ ] `index.html`：`viewport-fit=cover`、CSP 增加 Worker/WASM 所需最小指令。
- [ ] 不修改 `electron-builder.yml` 来支持 Android（它只负责桌面三平台）。

### B. 共享业务层去掉 Electron 依赖

- [ ] `~ electron/ipc.ts`：拆出平台无关 handler 注册表（建议 `electron/handlers/registry.ts` + 领域文件）；Electron adapter 只保留 `ipcMain.handle` 的注册、鉴权白名单与错误包装。
- [ ] `~ electron/db/connection.ts`：把 `app.getPath('userData')`、`app.isPackaged`、`process.resourcesPath`、`app.getAppPath()`、`fs` 的路径检查/复制替换为注入的 `PlatformStorage` 接口（桌面实现用 Node，Android 实现用 OPFS/资产）；数据库构造通过可替换的 `createDatabase` 工厂。
- [ ] `~ electron/db/repositories/character.repo.ts`：`readStrokeData` 不再 `readFileSync(node_modules/hanzi-writer-data)`，改为 `assetReader.readText('hanzi/<char>.json')`。
- [ ] `~ electron/db/generators/runtime.ts`：`new Database(getBankPath())` 走可替换工厂；`node:crypto` 的 `createHash('sha1')` 在 Android bundle 中换纯 JS 实现；确认随机生成逻辑不依赖 Node。
- [ ] `~ electron/db/generators/custom.ts`：3 处直接 `new Database(...)` 走同一适配层。
- [ ] `~ electron/print/document.ts`：`hanziGlyphs()` 改用资产读取；移除 `import { app } from 'electron'`；只保留纯字符串/HTML 生成。
- [ ] `~ electron/audio-library.ts`：抽成纯函数“根据文本找到离线音频”，Android 版用 `audio-index.json` + fetch；桌面版保持文件读取。
- [ ] `electron/asr.ts`、`electron/tts.ts`、`electron/print/service.ts`：桌面实现保持；Android 侧按同一接口提供 `src/platform/android/device/*` 实现，不直接打包这些 Electron 文件。
- [ ] `electron/preload.ts`、`electron/main.ts`：桌面专用，保持现有 `window` 控制接口。
- [ ] 检查所有 `new Database`/`prepare` 调用点：最终应全部 import 到兼容层；桌面构建仍 import 真实 `better-sqlite3`。
- [ ] `shared/ipc.ts` 的 83 个通道名与 `src/api` 的类型不变；新增 Android 专有的设备方法时走独立命名空间，避免污染桌面契约。

### C. Android 数据层与 Bridge（新增 `src/platform/android/`）

- [ ] `+ sqlite/database.ts`：better-sqlite3 形状的 Database/Statement 兼容层（见 5.2）。
- [ ] `+ sqlite/vfs.ts`：虚拟文件到 OPFS/内存的映射；`ATTACH` 的 bank.db 路径映射。
- [ ] `+ sqlite/persistence.ts`：`export` → 临时文件 → 原子替换；`.bak`；脏标记；flush 队列与生命周期钩子。
- [ ] `+ storage.ts`：用户目录、资产读取、音频索引读取的统一接口（与桌面实现共用类型）。
- [ ] `+ worker-entry.ts`：接收 RPC 消息，初始化 DB，调用共享 handler 注册表；对 `console` 日志做前缀。
- [ ] `+ worker-client.ts`：请求 id、Promise 表、取消/超时、错误透传；`invoke` 返回与 `IpcResponse` 完全一致的结构。
- [ ] `+ study-api.ts`：安装 `window.studyAPI = { invoke, window }`；校验 `IPC_CHANNELS` 白名单；设备通道路由到 Capacitor 插件。
- [ ] `~ src/main.ts`：在 `createApp(App).mount()` 前调用 Android bootstrap，确保首个页面请求前 `studyAPI` 就绪。
- [ ] `src/types/global.d.ts`：可选增加 Android 平台声明；保持桌面类型兼容。
- [ ] `+ tests/sqlite-compat.*`：用 Node/vitest（或现有测试体系）对照真实 better-sqlite3 与 sql.js 适配层。
- [ ] 所有数据库写通道：首版在返回前 await flush；性能不达标再调整，但不得静默丢最后一次写。

### D. 设备能力（原生 Android）

- [ ] `+ android/.../plugins/AsrPlugin.kt`：`isAvailable()` / `transcribe(pcm16 base64, 16k)`；sherpa-onnx Android AAR；模型从 assets 复制到 `filesDir`；后台线程识别。
- [ ] `~ android/app/src/main/AndroidManifest.xml`：`RECORD_AUDIO`、必要权限、屏幕方向、无明文流量、备份策略。
- [ ] `~ MainActivity`：注册插件、处理返回键、状态栏/安全区。
- [ ] `+ Tts` 适配：`@capacitor-community/text-to-speech`（或自研），语言/语速映射、停止/并发互斥；Android 上不再依赖 `window.speechSynthesis`。
- [ ] `+ PrintPlugin.kt`：WebView `createPrintDocumentAdapter` + `PrintManager`；打印任务名、页面参数；处理取消/完成回调。
- [ ] 录音权限与 `getUserMedia` 链路真机验证（Capacitor WebChromeClient 权限回调、拒绝提示）。
- [ ] 文件下载：`ImportView` 的 CSV 模板导出改 Filesystem/Share；导入文件选择器真机验证。
- [ ] 可选：`@capacitor/app` 返回键、`@capacitor/status-bar`、`@capacitor/screen-orientation`。

### E. 渲染层适配

- [ ] `~ src/components/layout/AppTitleBar.vue`：Android 隐藏窗口控制/拖拽区域；`window.studyAPI.window` 在 Android 提供 no-op 实现以防遗漏报错。
- [ ] `~ src/components/layout/AppLayout.vue`：移动端安全区、侧栏抽屉切换、返回键与路由联动；保留桌面布局。
- [ ] `~ src/components/layout/AppSidebar.vue`：宽度 220px 固定栏改为平板固定/手机抽屉；触控项高度。
- [ ] `~ src/styles/tokens.css`、`base.css`：`env(safe-area-inset-*)`、触屏 `@media (pointer: coarse)` 规则、最小触控区域、窄屏断点。
- [ ] 审计 `src/views/**/*.vue`：固定宽度、栅格列数、弹窗宽度、hover-only 按钮、绝对定位；优先覆盖首页、练习设置/答题/结果、考试、错题、统计、玩法。
- [ ] `~ src/speech/useSpeech.ts`：Android TTS 分支；离线音频优先；`systemVoices` 在 Android 置空逻辑；错误提示。
- [ ] `~ src/views/english/EnglishListeningView.vue`：`SpeechRecognition` 不存在时不要卡住；ASR 可用时走 Worker/原生插件；UI 提示“当前设备暂不支持跟读识别”。
- [ ] `~ src/views/print/PrintView.vue`、`src/components/print/PrintDialog.vue`、`src/views/print/PaperEditorView.vue`：`window.close()`/新窗口/系统保存改为页面内路由 + 原生打印；`save()` 的结果提示改为 Android 语义。
- [ ] `~ src/views/admin/ImportView.vue`：`<a download>` Blob 改为 Capacitor Filesystem/Share；保留文件选择 `input` 并真机验证。
- [ ] `src/stores/*`：检查依赖 `window` 尺寸/桌面行为的逻辑（如打印 store 的 visible/source）；Pinia 可直接复用。
- [ ] `src/router/index.ts`：hash history 保持；新增 Android 打印路由（若需要）；返回键逻辑不与 `beforeEach` 登录守卫冲突。

### F. 发布、文档与回归

- [ ] `android/app/build.gradle`：`versionName`、`versionCode`、`signingConfigs`、`abiFilters`；构建 debug/release。
- [ ] 生成 Android 图标/启动图（`@capacitor/assets` 或手工 mipmap）；确认自适应图标与深色模式。
- [ ] `+ docs/android-build.md`：本地环境、构建命令、签名密钥管理、常见问题。
- [ ] CI：Android 构建 job（可选）；桌面 `typecheck`、`build`、`dist:win` 继续通过。
- [ ] 回归矩阵：全新安装 / 覆盖升级 / 杀进程重启 / 后台切换 / 权限拒绝 / 离线 / 旋转 / 返回键 / 输入法 / 存储不足 / 低端机。
- [ ] 验证 `apksigner verify --verbose`、安装到真机/模拟器、检查 `adb logcat` 无崩溃；核对 APK 体积与内存占用。

---

## 8. 验收标准

### P0（架构可行性）

- [ ] Debug APK 能安装启动，Capacitor 加载现有 Vue 应用外壳。
- [ ] Worker 内 sql.js 成功打开 `bank.db`，能执行 `ATTACH`、初始化用户库、执行一次真实 repo 查询与一次写入。
- [ ] `user:create` 后杀掉进程重启，用户数据仍在。
- [ ] 在至少一台目标真机/模拟器上记录：冷启动时间、PSS 内存、银行库加载耗时、常用查询 p95；建议门槛（P0 再校准）：冷启动 ≤ 5s、PSS ≤ 450MB、常用 invoke p95 ≤ 200ms、单次落盘 ≤ 300ms。
- [ ] 给出继续方案 A / 切换备选方案的明确结论。

### MVP（P0–P2，外加最低 Android 壳）

- [ ] 安装 APK 后可新建用户、选择用户、进入首页，所有首页数据来自本地 sql.js。
- [ ] 完整走通：练习设置 → 答题 → 结果 → 错题本 → 统计；以及一场模拟考试。
- [ ] 玩法中心/激励/学习日历/导入等业务通道冒烟通过（不要求打印）。
- [ ] 杀进程重启不丢数据；断网可用。
- [ ] Electron 桌面版 `npm run typecheck`、`npm run build`、Windows 打包回归通过。

### 完整版（P0–P5）

- [ ] 所有 83 个通道在 Android 有实现或明确的降级提示；桌面行为不变。
- [ ] TTS、录音与本地 ASR、系统打印/另存 PDF、作品集、文件导入导出在真机可用（ASR 若未装模型则明确显示不可用而非崩溃）。
- [ ] 平板横屏（及承诺的手机竖屏）无内容溢出、无法点击的遮挡、被软键盘盖住的输入框。
- [ ] 已签名 release APK 可安装；版本、图标、权限、隐私说明、`.gitignore` 检查通过。

---

## 9. 主要风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| sql.js 全内存导致低端机卡顿/OOM | 高 | P0 先测；Worker 化避免阻塞 UI；必要时改 SQLite WASM + OPFS VFS，或只把题库读放在原生 SQLite |
| 用户库落盘丢最后一次写 | 高 | 写后落盘再回包；临时文件原子替换；`.bak`；`visibilitychange`/`appStateChange`/`pagehide` 强制 flush |
| sql.js 与 better-sqlite3 参数/事务行为差异 | 中高 | 对照单测 + repo 级集成测试；P0 先覆盖 ATTACH/PRAGMA/命名参数/嵌套事务 |
| 打印分页和 PDF 与桌面不一致、打印字体缺失 | 中高 | P4 单独立项；Android 使用系统打印；打印字体评估开源替换；首版允许“打印降级、数据不丢” |
| Android WebView 的 `speechSynthesis`/`SpeechRecognition` 不可用 | 中 | 原生 TTS 插件 + sherpa ASR 插件；不支持时清晰降级，不显示假可用按钮 |
| 麦克风权限/`getUserMedia` 在 WebView 的差异 | 中 | 真机覆盖授权/拒绝/不再询问；Manifest 与 WebChromeClient 权限回调一起验证 |
| sherpa-onnx Android AAR/ABI 与模型兼容 | 中 | P0/P3 真机验证；模型做成 flavor/首次下载；限制 ABI |
| APK 体积过大 | 中 | 字库子集、音频压缩、ASR 可选、ABI split；考虑 AAB/Play Asset Delivery |
| 桌面版回归 | 中 | 共享层重构必须保持 Electron 构建/测试通过；Android 专用依赖仅在 Android 构建 alias 中生效 |
| 生命周期：切后台/旋转/来电导致写盘或录音中断 | 中 | 页面隐藏强制 flush；停止 TTS/录音；状态恢复只依赖已落盘 DB |
| 原生插件维护与升级（Capacitor 9/社区插件） | 低中 | 锁定版本；TTS 可用官方插件或自研兜底；ASR/Print 自研不依赖社区 |
| 上架合规、签名密钥管理 | 中 | APK 侧载先行；上架前准备 keystore 托管、隐私政策、AAB；密钥不进仓库 |
| 桌面 UA/文件路径习惯（反斜杠、盘符） | 低 | 代码中路径统一走 `path` 抽象；P1 用 Android 路径测试用例覆盖 |

---

## 10. 需要你确认的问题

1. **目标设备**：以平板横屏为主，还是也要支持手机竖屏？最低支持的 Android 版本是多少（例如 Android 10 / API 29）？
2. **首版范围**：接受“P0–P2 的 MVP 先上线”（不含打印/ASR），还是一次性做完整功能？
3. **打印**：是否必须与桌面版同等保真（含字帖/英语四线格/PDF 批量导出），还是系统打印可用即可？
4. **TTS**：是否接受 Android 上使用系统 TTS + 离线英语音频，暂不做 Edge TTS？Edge TTS 需要网络访问。
5. **分发**：只侧载 APK，还是还要上架应用商店（需 AAB、签名托管、隐私政策等）？
6. **数据**：Android 端是否从全新用户库开始？（桌面端用户库/打印机数据是否需要导入 Android？）
7. **签名**：发布 keystore 由谁生成和保管？

这些答案会影响 P3–P5 的工作量，但不影响 P0 是否启动。

---

## 11. 建议的下一步

1. 确认上面的 7 个问题（尤其是设备与首版范围）。
2. 若同意推荐路线：进入 **P0 可行性 POC（1–2 人日）**，产出可安装的 debug APK 和性能/内存报告。
3. P0 通过后按 P1→P5 推进；每个阶段结束都跑一次 Electron 桌面回归，确保不破坏现有 Windows/macOS/Linux 打包。

> 附：本方案引用的关键代码位置  
> `electron/ipc.ts`、`electron/db/connection.ts`、`electron/db/repositories/character.repo.ts`、`electron/db/generators/runtime.ts`、`electron/db/generators/custom.ts`、`electron/print/service.ts`、`electron/print/document.ts`、`electron/tts.ts`、`electron/asr.ts`、`electron/audio-library.ts`、`src/api/client.ts`、`src/speech/useSpeech.ts`、`src/views/print/PrintView.vue`、`src/views/english/EnglishListeningView.vue`、`src/components/layout/AppTitleBar.vue`、`electron-builder.yml`。
