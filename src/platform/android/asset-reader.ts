const textCache = new Map<string, Promise<string | null>>()

function workerOrigin(): string {
  return (self as unknown as { location: { origin: string } }).location.origin
}

/** 读取随 Android Web 资产打包的文本文件（hanzi-writer-data 子集等） */
export function readAssetText(relativePath: string): Promise<string | null> {
  const cached = textCache.get(relativePath)
  if (cached) return cached
  const encoded = relativePath
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  const url = new URL(`/${encoded}`, workerOrigin()).href
  const task = fetch(url)
    .then(async (response) => (response.ok ? await response.text() : null))
    .catch(() => null)
  textCache.set(relativePath, task)
  return task
}
