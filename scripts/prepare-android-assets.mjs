import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import initSqlJs from 'sql.js'

const root = process.cwd()
const webAssets = join(root, 'android-web-assets')
const bankSource = join(root, 'build', 'bank.db')
const audioSource = join(root, 'build', 'audio', 'en')
const hanziSource = join(root, 'node_modules', 'hanzi-writer-data')
const ASR_MODEL = 'sherpa-onnx-nemo-ctc-en-conformer-small'
const asrSource = join(root, 'build', 'asr', ASR_MODEL)
const androidAsrDir = join(root, 'android', 'app', 'src', 'main', 'assets', 'asr', ASR_MODEL)

function requireFile(path, label) {
  if (!existsSync(path)) throw new Error(`缺少${label}：${path}`)
  if (statSync(path).isFile() && statSync(path).size === 0) throw new Error(`${label}为空：${path}`)
}

function resetDir(dir) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

function copyIfChanged(source, target) {
  if (!existsSync(target)) return copyFileSync(source, target)
  const a = statSync(source)
  const b = statSync(target)
  if (a.size !== b.size || Math.abs(a.mtimeMs - b.mtimeMs) > 2000) copyFileSync(source, target)
  return undefined
}

requireFile(bankSource, '题库文件')
requireFile(audioSource, '英语发音库')
requireFile(hanziSource, '汉字笔顺数据')
requireFile(join(asrSource, 'model.int8.onnx'), 'ASR 模型')
requireFile(join(asrSource, 'tokens.txt'), 'ASR tokens')

mkdirSync(webAssets, { recursive: true })

// 1. 题库：直接作为 Web 资产，Worker fetch 后载入 sql.js
mkdirSync(join(webAssets, 'data'), { recursive: true })
copyIfChanged(bankSource, join(webAssets, 'data', 'bank.db'))
console.log(`[android-assets] bank.db ${(statSync(bankSource).size / 1024 / 1024).toFixed(1)} MB`)

// 2. 离线英语音频 + 索引
const audioDest = join(webAssets, 'audio', 'en')
mkdirSync(join(webAssets, 'audio'), { recursive: true })
const audioNames = readdirSync(audioSource).filter((name) => name.endsWith('.mp3'))
if (audioNames.length === 0) throw new Error('英语发音库为空')
resetDir(audioDest)
cpSync(audioSource, audioDest, { recursive: true })
writeFileSync(
  join(webAssets, 'audio-index.json'),
  JSON.stringify({ files: audioNames.sort() }, null, 0)
)
console.log(`[android-assets] audio ${audioNames.length} files`)

// 3. 汉字笔顺：只抽取题库 ref_hanzi 实际用到的字
const SQL = await initSqlJs({
  locateFile: (file) => join(root, 'node_modules', 'sql.js', 'dist', file)
})
const db = new SQL.Database(readFileSync(bankSource))
let chars = []
try {
  const result = db.exec('SELECT DISTINCT char FROM ref_hanzi ORDER BY char')
  chars = (result[0]?.values ?? []).map((row) => String(row[0]))
} finally {
  db.close()
}
const hanziDest = join(webAssets, 'hanzi')
resetDir(hanziDest)
let copiedHanzi = 0
let missingHanzi = 0
for (const char of chars) {
  if (typeof char !== 'string' || !char || /[\\/\0]/.test(char) || char.includes('..')) continue
  const source = join(hanziSource, `${char}.json`)
  if (!existsSync(source)) {
    missingHanzi += 1
    continue
  }
  copyFileSync(source, join(hanziDest, `${char}.json`))
  copiedHanzi += 1
}
console.log(
  `[android-assets] hanzi ${copiedHanzi} files (requested ${chars.length}, missing ${missingHanzi})`
)

// 4. ASR 模型：原生 AsrPlugin 从 assets 复制到 filesDir
if (existsSync(join(root, 'android', 'app', 'src', 'main'))) {
  mkdirSync(dirname(androidAsrDir), { recursive: true })
  resetDir(androidAsrDir)
  cpSync(asrSource, androidAsrDir, { recursive: true })
  console.log(
    `[android-assets] ASR model ${(statSync(join(androidAsrDir, 'model.int8.onnx')).size / 1024 / 1024).toFixed(1)} MB`
  )
} else {
  console.warn('[android-assets] android 工程不存在，暂未复制 ASR 模型')
}

console.log('[android-assets] 完成')
