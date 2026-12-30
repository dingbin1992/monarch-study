import initSqlJs from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'

type SqlJsStatic = Awaited<ReturnType<typeof initSqlJs>>
type RawDatabase = InstanceType<SqlJsStatic['Database']>
type RawStatement = InstanceType<SqlJsStatic['Statement']>

let sqlRuntime: SqlJsStatic | null = null
let sqlRuntimePromise: Promise<SqlJsStatic> | null = null

/** 虚拟数据库文件：题库只读资产 + 用户库。sql.js 没有暴露 FS，因此用内存文件表管理字节。 */
const fileBytes = new Map<string, Uint8Array>()

let mainWrapper: CompatDatabase | null = null
let bankWrapper: CompatDatabase | null = null
let userDirty = false
let bankDirty = false
let bankNeedsAttach = false

const BANK_PATH = '/bank.db'
const USER_PATH = '/study-platform.db'

export async function ensureSqlJs(): Promise<SqlJsStatic> {
  if (sqlRuntime) return sqlRuntime
  if (!sqlRuntimePromise) {
    sqlRuntimePromise = initSqlJs({ locateFile: () => wasmUrl }).then((module) => {
      sqlRuntime = module
      return module
    })
  }
  return sqlRuntimePromise
}

function getSqlJs(): SqlJsStatic {
  if (!sqlRuntime) throw new Error('SQLite 运行时尚未初始化')
  return sqlRuntime
}

function canonicalPath(input: string): string {
  const normalized = input.trim().replace(/\\/g, '/')
  if (!normalized || normalized === ':memory:') return ':memory:'
  if (normalized === 'bank.db' || normalized.endsWith('/bank.db')) return BANK_PATH
  if (normalized === 'study-platform.db' || normalized.endsWith('/study-platform.db')) {
    return USER_PATH
  }
  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

export function normalizeDatabasePath(input: string): string {
  return canonicalPath(input)
}

export function putFileBytes(path: string, bytes: Uint8Array): void {
  fileBytes.set(canonicalPath(path), bytes)
}

export function getFileBytes(path: string): Uint8Array | undefined {
  return fileBytes.get(canonicalPath(path))
}

function markDirty(path: string): void {
  if (path === USER_PATH) userDirty = true
  if (path === BANK_PATH) {
    bankDirty = true
    bankNeedsAttach = true
  }
}

export function isUserDirty(): boolean {
  return userDirty
}

export function isBankDirty(): boolean {
  return bankDirty
}

export function markUserClean(): void {
  userDirty = false
}

export function markBankClean(): void {
  bankDirty = false
}

export function exportUserBytes(): Uint8Array | null {
  return mainWrapper ? mainWrapper.exportInternal() : null
}

export function exportBankBytes(): Uint8Array | null {
  return bankWrapper ? bankWrapper.exportInternal() : null
}

/** 题库更新后（例如运行时生成新题），把变化同步到主连接里已 ATTACH 的 bank 库 */
export function refreshMainBankIfNeeded(): void {
  if (!bankNeedsAttach || !bankWrapper || !mainWrapper) return
  const bytes = bankWrapper.exportInternal()
  fileBytes.set(BANK_PATH, bytes)
  mainWrapper.attachFromBytes('bank', bytes)
  bankNeedsAttach = false
}

export function hasMainDatabase(): boolean {
  return mainWrapper !== null
}

function isMutatingSql(sql: string): boolean {
  const head = sql
    .replace(/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)+/, '')
    .trimStart()
    .toLowerCase()
  return /^(create|insert|update|delete|replace|drop|alter|vacuum|reindex|analyze)\b/.test(head)
}

function normalizeValue(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'bigint') return Number(value)
  return value
}

function normalizePositional(params: unknown[]): unknown[] {
  return params.map(normalizeValue)
}

function normalizeNamed(sql: string, input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {}
  let matched = false
  const placeholder = /([:$@])([A-Za-z_][A-Za-z0-9_]*)/g
  for (const match of sql.matchAll(placeholder)) {
    const full = match[0]
    const name = match[2]
    if (full in input) {
      output[full] = normalizeValue(input[full])
      matched = true
    } else if (name in input) {
      output[full] = normalizeValue(input[name])
      matched = true
    }
  }
  if (matched) return output
  for (const [key, value] of Object.entries(input)) output[key] = normalizeValue(value)
  return output
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array)
  )
}

/** 与 better-sqlite3 同形状的同步 Statement（sql.js 为底层实现） */
class CompatStatement {
  private rawStatement: RawStatement | null = null

  constructor(
    private readonly owner: CompatDatabase,
    private readonly sql: string
  ) {}

  private prepare(): RawStatement {
    if (!this.rawStatement) {
      this.rawStatement = this.owner.raw.prepare(this.sql)
    }
    return this.rawStatement
  }

  private bind(statement: RawStatement, params: unknown[]): void {
    if (params.length === 0) return
    if (params.length === 1 && isPlainObject(params[0])) {
      statement.bind(normalizeNamed(this.sql, params[0]) as never)
      return
    }
    statement.bind(normalizePositional(params) as never)
  }

  private fetch(params: unknown[]): Record<string, unknown>[] {
    this.owner.assertOpen()
    const statement = this.prepare()
    statement.reset()
    this.bind(statement, params)
    const rows: Record<string, unknown>[] = []
    while (statement.step()) rows.push(statement.getAsObject() as Record<string, unknown>)
    statement.reset()
    return rows
  }

  get(...params: unknown[]): unknown {
    return this.fetch(params)[0]
  }

  all(...params: unknown[]): unknown[] {
    return this.fetch(params)
  }

  run(...params: unknown[]): { changes: number; lastInsertRowid: number } {
    this.owner.assertOpen()
    const statement = this.prepare()
    statement.reset()
    this.bind(statement, params)
    statement.step()
    statement.reset()
    const changes = this.owner.raw.getRowsModified()
    if (changes > 0) this.owner.markDirty()
    const result = this.owner.raw.exec('SELECT last_insert_rowid() AS id')
    const lastId = Number(result[0]?.values[0]?.[0] ?? 0)
    return { changes, lastInsertRowid: lastId }
  }

  /** 释放底层语句；下次调用会按需重新 prepare */
  free(): void {
    if (this.rawStatement) {
      this.rawStatement.free()
      this.rawStatement = null
    }
    this.owner.forgetStatement(this)
  }

  resetRaw(): void {
    if (this.rawStatement) {
      this.rawStatement.free()
      this.rawStatement = null
    }
  }
}

/**
 * better-sqlite3 兼容 Database。
 * 支持：prepare / exec / pragma / transaction / close / export / attachFromBytes。
 */
class CompatDatabase {
  readonly raw: RawDatabase
  readonly path: string
  readonly sharedBank: boolean
  private readonly statements = new Set<CompatStatement>()
  private attached = new Set<string>()
  private transactionDepth = 0
  private savepointSeq = 0
  private closed = false

  constructor(path: string, options?: { readonly?: boolean; timeout?: number }) {
    const SQL = getSqlJs()
    this.path = canonicalPath(path)
    this.sharedBank = this.path === BANK_PATH
    const bytes = this.path === ':memory:' ? undefined : fileBytes.get(this.path)
    this.raw = bytes ? new SQL.Database(bytes) : new SQL.Database()
    void options
    if (this.path === USER_PATH) {
      mainWrapper = this
    }
  }

  assertOpen(): void {
    if (this.closed) throw new Error('数据库连接已关闭')
  }

  prepare(sql: string): CompatStatement {
    this.assertOpen()
    const statement = new CompatStatement(this, sql)
    this.statements.add(statement)
    return statement
  }

  exec(sql: string): void {
    this.assertOpen()
    this.raw.exec(sql)
    if (isMutatingSql(sql)) this.markDirty()
  }

  run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number } {
    const statement = this.prepare(sql)
    try {
      return statement.run(...params)
    } finally {
      statement.free()
    }
  }

  pragma(source: string, options?: { simple?: boolean }): unknown {
    this.assertOpen()
    const statement = source.trim()
    // sql.js 全部在内存中运行，WAL 没有意义
    if (/^journal_mode\b/i.test(statement)) {
      return options?.simple ? 'memory' : undefined
    }
    const rows = this.raw.exec(`PRAGMA ${statement}`)
    if (options?.simple) {
      const first = rows[0]
      return first?.values.length ? first.values[0][0] : undefined
    }
    return rows
  }

  transaction<Args extends unknown[], Result>(
    fn: (...args: Args) => Result
  ): (...args: Args) => Result {
    this.assertOpen()
    return (...args: Args): Result => {
      if (this.transactionDepth > 0) {
        const name = `study_sp_${++this.savepointSeq}`
        this.raw.exec(`SAVEPOINT ${name}`)
        this.transactionDepth += 1
        try {
          const result = fn(...args)
          this.raw.exec(`RELEASE ${name}`)
          return result
        } catch (error) {
          this.raw.exec(`ROLLBACK TO ${name}`)
          this.raw.exec(`RELEASE ${name}`)
          throw error
        } finally {
          this.transactionDepth -= 1
        }
      }

      this.raw.exec('BEGIN')
      this.transactionDepth = 1
      try {
        const result = fn(...args)
        this.raw.exec('COMMIT')
        return result
      } catch (error) {
        this.raw.exec('ROLLBACK')
        throw error
      } finally {
        this.transactionDepth = 0
      }
    }
  }

  markDirty(): void {
    markDirty(this.path)
  }

  forgetStatement(statement: CompatStatement): void {
    this.statements.delete(statement)
  }

  resetStatements(): void {
    for (const statement of this.statements) statement.resetRaw()
  }

  /**
   * 用 SQLite Online Backup API 把 bytes 复制进已附加的别名库。
   * 这绕过了 sql.js 不暴露 Emscripten FS、无法按文件路径 ATTACH 的限制。
   */
  attachFromBytes(alias: string, bytes: Uint8Array): void {
    this.assertOpen()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error('非法的数据库别名')
    const SQL = getSqlJs()
    if (!this.attached.has(alias)) {
      this.raw.exec(`ATTACH DATABASE ':memory:' AS ${alias}`)
      this.attached.add(alias)
    }
    this.resetStatements()
    const source = new SQL.Database(bytes)
    const internal = SQL as unknown as {
      stringToNewUTF8: (value: string) => number
      _free: (ptr: number) => void
      _sqlite3_backup_init: (dest: number, destName: number, src: number, srcName: number) => number
      _sqlite3_backup_step: (backup: number, pages: number) => number
      _sqlite3_backup_finish: (backup: number) => number
      _sqlite3_extended_errcode: (db: number) => number
    }
    const destName = internal.stringToNewUTF8(alias)
    const srcName = internal.stringToNewUTF8('main')
    try {
      const backup = internal._sqlite3_backup_init(
        (this.raw as unknown as { db: number }).db,
        destName,
        (source as unknown as { db: number }).db,
        srcName
      )
      if (!backup) {
        throw new Error(`附加题库失败（错误码 ${internal._sqlite3_extended_errcode((this.raw as unknown as { db: number }).db)}）`)
      }
      const step = internal._sqlite3_backup_step(backup, -1)
      internal._sqlite3_backup_finish(backup)
      // 101 = SQLITE_DONE
      if (step !== 101 && step !== 0) {
        throw new Error(`附加题库失败（backup step=${step}）`)
      }
    } finally {
      internal._free(destName)
      internal._free(srcName)
      source.close()
    }
  }

  exportInternal(): Uint8Array {
    this.assertOpen()
    return this.raw.export()
  }

  export(): Uint8Array {
    return this.exportInternal()
  }

  getRowsModified(): number {
    return this.raw.getRowsModified()
  }

  close(): void {
    if (this.sharedBank) {
      // 共享题库连接不能真正关闭；写入后立即同步到主连接，保证同一次请求内可读到新题
      if (this.closed) return
      refreshMainBankIfNeeded()
      return
    }
    if (this.closed) return
    this.closed = true
    for (const statement of this.statements) statement.resetRaw()
    this.statements.clear()
    try {
      this.raw.close()
    } finally {
      if (mainWrapper === this) mainWrapper = null
    }
  }
}

/**
 * better-sqlite3 的默认导出形状：new Database(path, options)。
 * 题库是只读共享单例（运行时写入 also 走同一实例），用户库每次从当前字节快照创建。
 */
class DatabaseFacade {
  constructor(path: string, options?: { readonly?: boolean; timeout?: number }) {
    const key = canonicalPath(path)
    if (key === BANK_PATH) {
      if (!bankWrapper) bankWrapper = new CompatDatabase(key, options)
      return bankWrapper as unknown as DatabaseFacade
    }
    return new CompatDatabase(key, options) as unknown as DatabaseFacade
  }
}

export default DatabaseFacade
export { CompatDatabase }
export const ANDROID_DB_PATHS = { bank: BANK_PATH, user: USER_PATH } as const
