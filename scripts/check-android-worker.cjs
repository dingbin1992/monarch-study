const { app, BrowserWindow } = require('electron')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const webDir = path.join(root, 'out-android')
const profileDir = path.join(root, '.tmp', 'android-smoke-profile')
fs.rmSync(profileDir, { recursive: true, force: true })
app.setPath('userData', profileDir)

const assetsDir = path.join(webDir, 'assets')
const workerFile = fs.readdirSync(assetsDir).find((name) => /^worker-entry-.*\.js$/.test(name))
if (!workerFile) {
  console.error('worker-entry chunk not found')
  process.exit(1)
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.db': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent((request.url || '/').split('?')[0])
  if (pathname === '/smoke.html') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><meta charset="utf-8"><title>smoke</title><body>smoke</body>')
    return
  }
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const filePath = path.resolve(webDir, relative)
  if (!filePath.startsWith(webDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    response.writeHead(404)
    response.end('not found')
    return
  }
  response.writeHead(200, {
    'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
  })
  fs.createReadStream(filePath).pipe(response)
})

const timeout = setTimeout(() => {
  console.error('SMOKE TIMEOUT')
  app.exit(1)
}, 300000)

app.whenReady().then(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: { contextIsolation: true, sandbox: false }
  })
  win.webContents.on('console-message', (...args) => {
    const message = args
      .slice(1)
      .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
      .join(' ')
    console.log('[renderer]', message)
  })
  try {
    await win.loadURL(`http://127.0.0.1:${port}/smoke.html`)
  } catch (error) {
    console.error('SMOKE load failed', error)
    clearTimeout(timeout)
    server.close()
    app.exit(1)
    return
  }

  const script = `
    (async () => {
      const workerUrl = '/assets/${workerFile}';
      const name = '冒烟测试-' + Date.now();
      const createWorker = () => new Worker(workerUrl, { type: 'module', name: 'study-db-smoke' });
      const rpc = (worker, id, channel, payload) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout ' + channel)), 180000);
        const onMessage = (event) => {
          if (!event.data || event.data.id !== id) return;
          clearTimeout(timer);
          worker.removeEventListener('message', onMessage);
          resolve(event.data.response);
        };
        worker.addEventListener('message', onMessage);
        worker.postMessage({ id, type: 'invoke', channel, payload });
      });

      const w1 = createWorker();
      try {
        const userList0 = await rpc(w1, 1, 'user:list');
        const userCreate = await rpc(w1, 2, 'user:create', { name, grade: 3, pin: '1234' });
        const userId = userCreate.data && userCreate.data.id;
        const verifyPin = userId ? await rpc(w1, 3, 'user:verify-pin', { id: userId, pin: '1234' }) : null;
        const subjects = await rpc(w1, 4, 'subject:list', { grade: 3 });
        const english = await rpc(w1, 5, 'english:words', { grade: 3 });
        const characters = await rpc(w1, 6, 'character:list', { grade: 1 });
        const stroke = await rpc(w1, 7, 'character:stroke-data', { char: '一' });
        const wrong = userId ? await rpc(w1, 8, 'wrong:summary', { userId }) : null;
        const stats = userId ? await rpc(w1, 9, 'stats:overview', { userId }) : null;
        const incentive = userId ? await rpc(w1, 10, 'incentive:overview', { userId }) : null;
        const practiceCreateRes = userId
          ? await rpc(w1, 20, 'practice:create', {
              userId,
              subjectId: 2,
              grade: 3,
              types: ['calculation'],
              difficulties: [1, 2, 3],
              count: 5,
              mode: 'random'
            })
          : null;
        const session = practiceCreateRes && practiceCreateRes.data;
        const firstQuestion = session && session.paper && session.paper.questions && session.paper.questions[0];
        const practiceAnswerRes = firstQuestion
          ? await rpc(w1, 21, 'practice:answer', {
              userId,
              recordId: session.record.id,
              questionId: firstQuestion.questionId,
              answer: firstQuestion.question.answer
            })
          : null;
        const practiceFinishRes = session
          ? await rpc(w1, 22, 'practice:finish', {
              userId,
              recordId: session.record.id,
              durationSec: 35
            })
          : null;
        const practiceListRes = userId ? await rpc(w1, 23, 'practice:list', { userId, limit: 5 }) : null;
        const printRequest = {
          userId,
          source: { kind: 'hanzi', grade: 1, grid: 'tian', limit: 4, charsPerRow: 2, cellsPerChar: 4 },
          options: { size: 'A4', orientation: 'portrait', parts: ['student'], header: {} }
        };
        const printBuildRes = userId ? await rpc(w1, 24, 'print:build', printRequest) : null;
        const printPreviewRes = userId ? await rpc(w1, 25, 'print:preview', printRequest) : null;
        const printToken = printPreviewRes && printPreviewRes.data && printPreviewRes.data.token;
        const printPayloadRes = printToken ? await rpc(w1, 26, 'print:payload', { token: printToken }) : null;
        const printReadyRes = printToken ? await rpc(w1, 27, 'print:ready', { token: printToken }) : null;
        const printMetaRes = printToken ? await rpc(w1, 28, 'android:internal:print-meta', { token: printToken }) : null;
        w1.terminate();

        const w2 = createWorker();
        const listAfter = await rpc(w2, 11, 'user:list');
        const persisted = (listAfter.data || []).find((item) => item.name === name);
        const verifyAfter = persisted ? await rpc(w2, 12, 'user:verify-pin', { id: persisted.id, pin: '1234' }) : null;
        w2.terminate();

        const summary = {
          worker: workerUrl,
          userList0: { code: userList0.code, count: (userList0.data || []).length, message: userList0.message },
          userCreate: { code: userCreate.code, id: userId, message: userCreate.message },
          verifyPin: verifyPin && { code: verifyPin.code, valid: verifyPin.data && verifyPin.data.valid, message: verifyPin.message },
          subjects: { code: subjects.code, count: (subjects.data || []).length, message: subjects.message },
          english: { code: english.code, count: (english.data || []).length, message: english.message },
          characters: { code: characters.code, count: (characters.data || []).length, message: characters.message },
          stroke: { code: stroke.code, bytes: stroke.data && stroke.data.data ? stroke.data.data.length : 0, message: stroke.message },
          wrong: wrong && { code: wrong.code, summary: wrong.data, message: wrong.message },
          stats: stats && { code: stats.code, hasData: Boolean(stats.data), message: stats.message },
          incentive: incentive && { code: incentive.code, hasData: Boolean(incentive.data), message: incentive.message },
          practiceCreate: practiceCreateRes && { code: practiceCreateRes.code, recordId: session && session.record && session.record.id, questionCount: session && session.paper && session.paper.questions && session.paper.questions.length, message: practiceCreateRes.message },
          practiceAnswer: practiceAnswerRes && { code: practiceAnswerRes.code, isCorrect: practiceAnswerRes.data && practiceAnswerRes.data.isCorrect, message: practiceAnswerRes.message },
          practiceFinish: practiceFinishRes && { code: practiceFinishRes.code, hasResult: Boolean(practiceFinishRes.data), message: practiceFinishRes.message },
          practiceList: practiceListRes && { code: practiceListRes.code, count: (practiceListRes.data || []).length, message: practiceListRes.message },
          printBuild: printBuildRes && { code: printBuildRes.code, sections: printBuildRes.data && printBuildRes.data.sections && printBuildRes.data.sections.length, title: printBuildRes.data && printBuildRes.data.title, message: printBuildRes.message },
          printPreview: printPreviewRes && { code: printPreviewRes.code, hasToken: Boolean(printToken), message: printPreviewRes.message },
          printPayload: printPayloadRes && { code: printPayloadRes.code, title: printPayloadRes.data && printPayloadRes.data.title, message: printPayloadRes.message },
          printReady: printReadyRes && { code: printReadyRes.code, ready: printReadyRes.data && printReadyRes.data.ready, message: printReadyRes.message },
          printMeta: printMetaRes && { code: printMetaRes.code, title: printMetaRes.data && printMetaRes.data.title, message: printMetaRes.message },
          afterRestart: { code: listAfter.code, count: (listAfter.data || []).length, found: Boolean(persisted), verify: verifyAfter && verifyAfter.data }
        };
        const checks = {
          userListEmpty: userList0.code === 200 && (userList0.data || []).length === 0,
          userCreated: userCreate.code === 200 && Boolean(userId),
          pinValid: Boolean(verifyPin && verifyPin.code === 200 && verifyPin.data.valid),
          subjects: subjects.code === 200 && (subjects.data || []).length > 0,
          english: english.code === 200 && (english.data || []).length > 0,
          characters: characters.code === 200 && (characters.data || []).length > 0,
          stroke: stroke.code === 200 && stroke.data && typeof stroke.data.data === 'string' && stroke.data.data.length > 0,
          wrong: wrong && wrong.code === 200,
          stats: stats && stats.code === 200,
          incentive: incentive && incentive.code === 200,
          practiceCreated: Boolean(practiceCreateRes && practiceCreateRes.code === 200 && firstQuestion),
          practiceAnswered: Boolean(practiceAnswerRes && practiceAnswerRes.code === 200),
          practiceFinished: Boolean(practiceFinishRes && practiceFinishRes.code === 200 && practiceFinishRes.data),
          practiceListed: Boolean(practiceListRes && practiceListRes.code === 200 && (practiceListRes.data || []).length > 0),
          printBuilt: Boolean(printBuildRes && printBuildRes.code === 200 && printBuildRes.data && Array.isArray(printBuildRes.data.sections)),
          printJob: Boolean(printPreviewRes && printPreviewRes.code === 200 && printToken),
          printPayload: Boolean(printPayloadRes && printPayloadRes.code === 200 && printPayloadRes.data && printPayloadRes.data.title),
          printReady: Boolean(printReadyRes && printReadyRes.code === 200 && printReadyRes.data && printReadyRes.data.ready === true),
          printMeta: Boolean(printMetaRes && printMetaRes.code === 200 && printMetaRes.data && printMetaRes.data.title),
          persistedAfterRestart: listAfter.code === 200 && Boolean(persisted) && Boolean(verifyAfter && verifyAfter.data && verifyAfter.data.valid)
        };
        return { ok: Object.values(checks).every(Boolean), checks, summary };
      } catch (error) {
        w1.terminate();
        return { ok: false, error: String(error && error.stack || error) };
      }
    })();
  `
  try {
    const result = await win.webContents.executeJavaScript(script)
    console.log('SMOKE RESULT')
    console.log(JSON.stringify(result, null, 2))
    clearTimeout(timeout)
    server.close()
    app.exit(result && result.ok ? 0 : 1)
  } catch (error) {
    console.error('SMOKE FAILED', error)
    clearTimeout(timeout)
    server.close()
    app.exit(1)
  }
})

app.on('window-all-closed', () => {
  // keep process alive until explicit app.exit
})
