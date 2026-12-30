import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
if (args.length === 0) {
  console.error('用法：node scripts/run-gradle.mjs <task> [args...]，例如 assembleDebug')
  process.exit(2)
}

const androidDir = join(process.cwd(), 'android')
const wrapper = join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')
if (!existsSync(wrapper)) {
  console.error(`找不到 Gradle Wrapper：${wrapper}，请先执行 npm run android:build（或 npx cap add android）`)
  process.exit(1)
}

const result = spawnSync(wrapper, args, {
  cwd: androidDir,
  stdio: 'inherit',
  shell: process.platform === 'win32'
})
if (result.error) {
  console.error(result.error)
  process.exit(1)
}
process.exit(result.status ?? 1)
