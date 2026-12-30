import { USER_SCHEMA, LEGACY_TABLES } from '../../../../electron/db/schema'
import {
  ANDROID_DB_PATHS,
  CompatDatabase,
  ensureSqlJs,
  exportBankBytes,
  exportUserBytes,
  getFileBytes,
  isBankDirty,
  isUserDirty,
  markBankClean,
  markUserClean,
  putFileBytes,
  refreshMainBankIfNeeded
} from './database'
import {
  loadBankDatabase,
  loadUserDatabase,
  saveBankDatabase,
  saveUserDatabase
} from './storage'

let db: CompatDatabase | null = null
let bankPath = ''
let freshDatabase = true
let prepared = false
let booted = false
let bootPromise: Promise<void> | null = null

export function getDb(): CompatDatabase {
  if (!db) throw new Error('数据库尚未初始化')
  return db
}

export function getBankPath(): string {
  return bankPath
}

export function getUserDbPath(): string {
  return ANDROID_DB_PATHS.user
}

export function isFreshDatabase(): boolean {
  return freshDatabase
}

function workerOrigin(): string {
  return (self as unknown as { location: { origin: string } }).location.origin
}

export function androidAssetUrl(path: string): string {
  const encoded = path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return new URL(`/${encoded}`, workerOrigin()).href
}

function hasTable(target: CompatDatabase, name: string): boolean {
  const row = target
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name: string } | undefined
  return Boolean(row)
}

function isSqliteBytes(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
  if (!bytes || bytes.byteLength < 16) return false
  const header = 'SQLite format 3\u0000'
  for (let index = 0; index < header.length; index += 1) {
    if (bytes[index] !== header.charCodeAt(index)) return false
  }
  return true
}

async function fetchBundledBank(): Promise<Uint8Array> {
  const response = await fetch(androidAssetUrl('data/bank.db'))
  if (!response.ok) throw new Error(`无法读取内置题库（HTTP ${response.status}）`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!isSqliteBytes(bytes)) throw new Error('内置题库文件无效')
  return bytes
}

type SqlJsStatic = Awaited<ReturnType<typeof ensureSqlJs>>
type RawDatabase = InstanceType<SqlJsStatic['Database']>
type RawStatement = InstanceType<SqlJsStatic['Statement']>

async function readBankVersion(SQL: SqlJsStatic, bytes: Uint8Array): Promise<string | null> {
  const probe = new SQL.Database(bytes)
  try {
    const result = probe.exec("SELECT value FROM ref_meta WHERE key = 'version'")
    const value = result[0]?.values[0]?.[0]
    return value === undefined || value === null ? null : String(value)
  } catch {
    return null
  } finally {
    probe.close()
  }
}

type Row = Record<string, unknown>

function statementRows(statement: RawStatement, params: unknown[]): Row[] {
  statement.reset()
  if (params.length > 0) statement.bind(params as never)
  const rows: Row[] = []
  while (statement.step()) rows.push(statement.getAsObject() as Row)
  statement.reset()
  return rows
}

/**
 * 与桌面版 migratePracticePapers 等价：在题库升级前把练习卷快照复制进用户库。
 * 这里直接用 sql.js 原始 API 操作内存字节，避免额外文件路径依赖。
 */
function migratePracticePapers(
  SQL: SqlJsStatic,
  bankBytes: Uint8Array,
  userBytes: Uint8Array
): Uint8Array | null {
  const bank = new SQL.Database(bankBytes)
  const user = new SQL.Database(userBytes)
  let copied = 0
  try {
    const hasPaper = bank.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='paper'")
    if (!hasPaper.length) return null
    user.exec(USER_SCHEMA)
    const paperRows = user.exec(
      'SELECT DISTINCT paper_id FROM practice_record WHERE paper_id IS NOT NULL'
    )
    const paperIds = (paperRows[0]?.values ?? [])
      .map((row) => Number(row[0]))
      .filter((id) => Number.isInteger(id))
    if (paperIds.length === 0) return null

    const readPaper = bank.prepare('SELECT * FROM paper WHERE id = ?')
    const readQuestions = bank.prepare('SELECT * FROM paper_question WHERE paper_id = ?')
    const insertPaper = user.prepare(
      `INSERT OR IGNORE INTO practice_paper(id, title, stage, grade, subject_id, type, rule, duration, total_score, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const insertQuestion = user.prepare(
      'INSERT OR IGNORE INTO practice_paper_question(paper_id, question_id, sort, score) VALUES (?, ?, ?, ?)'
    )

    user.exec('BEGIN')
    try {
      for (const id of paperIds) {
        const paper = statementRows(readPaper, [id])[0]
        if (!paper) continue
        insertPaper.run([
          paper.id,
          paper.title,
          paper.stage,
          paper.grade ?? null,
          paper.subject_id ?? null,
          paper.type,
          paper.rule ?? null,
          paper.duration ?? null,
          paper.total_score ?? null,
          paper.created_at
        ] as never)
        insertPaper.reset()
        for (const question of statementRows(readQuestions, [id])) {
          insertQuestion.run([
            id,
            question.question_id,
            question.sort,
            question.score
          ] as never)
          insertQuestion.reset()
        }
        copied += 1
      }
      user.exec('COMMIT')
    } catch (error) {
      try {
        user.exec('ROLLBACK')
      } catch {
        // ignore rollback failure
      }
      throw error
    }
    readPaper.free()
    readQuestions.free()
    insertPaper.free()
    insertQuestion.free()
    if (copied === 0) return null
    console.log(`[db] 已迁移 ${copied} 份练习卷到用户库`)
    return user.export()
  } catch (error) {
    console.warn('[db] 练习卷迁移失败，跳过', error)
    return null
  } finally {
    bank.close()
    user.close()
  }
}

function migrateUserColumns(target: CompatDatabase): void {
  const columns = target.prepare('PRAGMA table_info(print_template)').all() as Array<{ name: string }>
  if (!columns.some((column) => column.name === 'user_id')) {
    target.exec('ALTER TABLE print_template ADD COLUMN user_id INTEGER')
  }
  target.exec('CREATE INDEX IF NOT EXISTS idx_print_template_user ON print_template(user_id)')
}

/** 旧版单库结构：题库表已移到 bank.db，用户库中的旧表直接清理 */
function migrateLegacy(target: CompatDatabase): void {
  if (!hasTable(target, 'question')) return
  let legacy: number[] = []
  try {
    const rows = target.prepare('SELECT version FROM schema_migrations').all() as Array<{
      version: number
    }>
    legacy = rows.map((row) => row.version)
  } catch {
    legacy = []
  }
  target.pragma('foreign_keys = OFF')
  const drop = target.transaction(() => {
    for (const table of LEGACY_TABLES) target.exec(`DROP TABLE IF EXISTS main.${table}`)
    target.exec('DROP TABLE IF EXISTS main.schema_migrations')
  })
  drop()
  target.exec(USER_SCHEMA)
  target.pragma('foreign_keys = ON')
  console.log(`[db] 已从旧版单库结构迁移（原版本 ${legacy.join(',') || '无'}），题库改由 bank.db 提供`)
}

async function bootInternal(): Promise<void> {
  const startedAt = Date.now()
  const SQL = await ensureSqlJs()

  const bundledBank = await fetchBundledBank()
  const bundledVersion = await readBankVersion(SQL, bundledBank)

  let storedBank = await loadBankDatabase()
  if (!isSqliteBytes(storedBank)) storedBank = null
  const storedVersion = storedBank ? await readBankVersion(SQL, storedBank) : null

  let userBytes = await loadUserDatabase()
  if (!isSqliteBytes(userBytes)) userBytes = null
  freshDatabase = !userBytes

  if (storedBank && userBytes && storedVersion !== bundledVersion) {
    const migrated = migratePracticePapers(SQL, storedBank, userBytes)
    if (migrated) userBytes = migrated
  }

  if (!storedBank || storedVersion !== bundledVersion) {
    await saveBankDatabase(bundledBank)
  }

  putFileBytes(ANDROID_DB_PATHS.bank, bundledBank)
  if (userBytes) putFileBytes(ANDROID_DB_PATHS.user, userBytes)

  console.log(
    `[db] Android 题库已准备：版本 ${bundledVersion ?? '未知'}，${bundledBank.byteLength} 字节，` +
      `用户库${freshDatabase ? '新建' : '已加载'}，耗时 ${Date.now() - startedAt}ms`
  )

  prepared = true
  initDb()
  await flushAndroidDatabase()
  booted = true
  console.log(`[db] Android 数据库初始化完成，总耗时 ${Date.now() - startedAt}ms`)
}

export async function bootAndroidDatabase(): Promise<void> {
  if (booted) return
  if (!bootPromise) bootPromise = bootInternal()
  return bootPromise
}

/**
 * 建库：
 * 1. 题目库用 SQLite backup API 复制到 ATTACH ':memory:' AS bank；
 * 2. 用户库仍作为 main，导出/写盘只包含用户数据，不会把 37MB 题库反复写进 OPFS。
 */
export function initDb(): CompatDatabase {
  if (!prepared) throw new Error('Android 数据库尚未完成启动引导')
  const main = new CompatDatabase(ANDROID_DB_PATHS.user)
  db = main
  bankPath = ANDROID_DB_PATHS.bank

  main.pragma('journal_mode = WAL')
  main.pragma('foreign_keys = ON')
  main.exec(USER_SCHEMA)
  migrateUserColumns(main)

  const bankBytes = getFileBytes(ANDROID_DB_PATHS.bank)
  if (!bankBytes) throw new Error('题库文件尚未加载')
  main.attachFromBytes('bank', bankBytes)

  migrateLegacy(main)
  return main
}

export function closeDb(): void {
  if (!db) return
  db.close()
  db = null
}

/**
 * 把内存里的变化写回持久化存储。任何写操作在返回 IPC 响应前都必须 await 此函数。
 */
export async function flushAndroidDatabase(): Promise<void> {
  refreshMainBankIfNeeded()
  if (isBankDirty()) {
    const bytes = exportBankBytes()
    if (!bytes) throw new Error('题库数据库尚未初始化')
    putFileBytes(ANDROID_DB_PATHS.bank, bytes)
    await saveBankDatabase(bytes)
    markBankClean()
  }
  if (isUserDirty()) {
    const bytes = exportUserBytes()
    if (!bytes) throw new Error('用户数据库尚未初始化')
    putFileBytes(ANDROID_DB_PATHS.user, bytes)
    await saveUserDatabase(bytes)
    markUserClean()
  }
}
