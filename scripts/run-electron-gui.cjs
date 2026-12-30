const { spawnSync } = require('node:child_process')
const electron = require('electron')

const env = { ...process.env }
// 允许以 GUI 模式启动 Electron（即使当前 shell 设置了 ELECTRON_RUN_AS_NODE）
delete env.ELECTRON_RUN_AS_NODE

const result = spawnSync(electron, process.argv.slice(2), {
  cwd: process.cwd(),
  env,
  stdio: 'inherit'
})
if (result.error) {
  console.error(result.error)
  process.exit(1)
}
process.exit(result.status ?? 1)
