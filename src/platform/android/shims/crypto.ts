import { sha1 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

const encoder = new TextEncoder()

type HashFn = (data: Uint8Array) => Uint8Array

interface HashHandle {
  update(data: string | Uint8Array): HashHandle
  digest(encoding: 'hex'): string
}

/**
 * 同步 sha1/sha256 的 node:crypto 子集，供业务代码在 Web Worker 中复用。
 * 项目只使用 createHash(...).update(string).digest('hex')。
 */
export function createHash(algorithm: string): HashHandle {
  const normalized = algorithm.toLowerCase().replace(/-/g, '')
  let fn: HashFn
  if (normalized === 'sha1') fn = sha1
  else if (normalized === 'sha256') fn = sha256
  else throw new Error(`不支持的哈希算法：${algorithm}`)

  const chunks: Uint8Array[] = []
  let total = 0

  const hasher: HashHandle = {
    update(data: string | Uint8Array): HashHandle {
      const bytes = typeof data === 'string' ? encoder.encode(data) : data
      chunks.push(bytes)
      total += bytes.byteLength
      return hasher
    },
    digest(encoding: 'hex'): string {
      if (encoding !== 'hex') throw new Error('仅支持 hex 输出')
      const merged = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.byteLength
      }
      return bytesToHex(fn(merged))
    }
  }
  return hasher
}
