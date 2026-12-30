import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = String(pkg.version)
const productName = String(pkg.productName || pkg.name)

const outputDir = join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release')
const signedApk = join(outputDir, 'app-release.apk')
const unsignedApk = join(outputDir, 'app-release-unsigned.apk')

if (!existsSync(signedApk)) {
  if (existsSync(unsignedApk)) {
    console.error(
      '[android-release] 只找到未签名 APK，请先配置 android/keystore.properties 与 keystore（见 docs/android-build.md）'
    )
  } else {
    console.error('[android-release] 找不到 Release APK，请先执行 npm run android:apk:release')
  }
  process.exit(1)
}

const releaseDir = join(root, 'release')
mkdirSync(releaseDir, { recursive: true })

// 标准命名：<产品名>-v<版本>-<构建类型>.apk
const fileName = `${productName}-v${version}-release.apk`
const target = join(releaseDir, fileName)
copyFileSync(signedApk, target)

const sha256 = createHash('sha256').update(readFileSync(target)).digest('hex').toUpperCase()
const shaFile = `${target}.sha256`
writeFileSync(shaFile, `${sha256}  *${fileName}\n`, 'utf8')

const sizeMb = (statSync(target).size / 1024 / 1024).toFixed(1)
console.log(`[android-release] 已签名 APK：${target}（${sizeMb} MB）`)
console.log(`[android-release] SHA-256：${sha256}`)
console.log(`[android-release] 校验文件：${shaFile}`)
