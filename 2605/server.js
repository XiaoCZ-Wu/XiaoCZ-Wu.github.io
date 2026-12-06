const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const root = __dirname
const port = 9000
const dataDir = path.join(root, 'data')
const maxBodySize = 200 * 1024 * 1024

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4'
}

const DATA_FILES = {
  info: { file: 'info.json', type: 'array' },
  scores: { file: 'scores.json', type: 'array' },
  checkin: { file: 'checkin.json', type: 'array' },
  modules: { file: 'modules.json', type: 'object' }
}

function readDefaults() {
  try {
    const src = fs.readFileSync(path.join(root, 'assets', 'data.js'), 'utf8')
    const start = src.indexOf('{')
    const end = src.lastIndexOf('}')
    if (start < 0 || end <= start) return {}
    return JSON.parse(src.slice(start, end + 1))
  } catch (err) {
    return {}
  }
}

function defaultFor(name) {
  if (name === 'modules') {
    return { query: true, checkin: true, queryTitle: '信息查询', checkinTitle: '视频打卡' }
  }
  const defaults = readDefaults()
  if (name === 'info') return defaults.records || []
  if (name === 'scores') return defaults.scores || []
  return []
}

function ensureDataFiles() {
  fs.mkdirSync(dataDir, { recursive: true })
  const seeded = {}
  Object.keys(DATA_FILES).forEach((name) => {
    const file = path.join(dataDir, DATA_FILES[name].file)
    seeded[name] = !fs.existsSync(file)
    if (seeded[name]) {
      fs.writeFileSync(file, JSON.stringify(defaultFor(name), null, 2), 'utf8')
    }
    const revFile = path.join(dataDir, '.' + name + '.rev')
    if (!fs.existsSync(revFile)) fs.writeFileSync(revFile, '1', 'utf8')
  })
  return seeded
}

let seededFlags = ensureDataFiles()

function revPath(name) {
  return path.join(dataDir, '.' + name + '.rev')
}

function readRev(name, callback) {
  fs.readFile(revPath(name), 'utf8', (err, text) => {
    if (err) return callback(err)
    const value = parseInt(text, 10)
    callback(null, isNaN(value) || value < 1 ? 1 : value)
  })
}

function readRevSync(name) {
  try {
    const value = parseInt(fs.readFileSync(revPath(name), 'utf8'), 10)
    return isNaN(value) || value < 1 ? 1 : value
  } catch (err) {
    return 1
  }
}

function writeRev(name, value, callback) {
  const file = revPath(name)
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(16).slice(2) + '.tmp'
  fs.writeFile(tmp, String(value), 'utf8', (err) => {
    if (err) return callback(err)
    fs.rename(tmp, file, (renameErr) => {
      if (renameErr) fs.unlink(tmp, () => callback(renameErr))
      else callback(null)
    })
  })
}

function sendJson(res, status, value, extraHeaders) {
  const body = JSON.stringify(value)
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  }
  if (extraHeaders) Object.assign(headers, extraHeaders)
  res.writeHead(status, headers)
  res.end(body)
}

function readJson(name, callback) {
  const file = path.join(dataDir, DATA_FILES[name].file)
  fs.readFile(file, 'utf8', (err, text) => {
    if (err) return callback(err)
    try {
      callback(null, JSON.parse(text))
    } catch (parseErr) {
      callback(parseErr)
    }
  })
}

function writeJson(name, value, callback) {
  const file = path.join(dataDir, DATA_FILES[name].file)
  const tmp = path.join(dataDir, '.' + path.basename(file) + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(16).slice(2) + '.tmp')
  fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8', (err) => {
    if (err) return callback(err)
    fs.rename(tmp, file, (renameErr) => {
      if (renameErr) fs.unlink(tmp, () => callback(renameErr))
      else callback(null)
    })
  })
}

function readBody(req, callback) {
  let done = false
  const chunks = []
  let size = 0
  req.on('data', (chunk) => {
    if (done) return
    size += chunk.length
    if (size > maxBodySize) {
      done = true
      callback(new Error('请求体过大'))
      req.destroy()
      return
    }
    chunks.push(chunk)
  })
  req.on('end', () => {
    if (done) return
    done = true
    callback(null, Buffer.concat(chunks).toString('utf8'))
  })
  req.on('error', (err) => {
    if (done) return
    done = true
    callback(err)
  })
}

function validValue(name, value) {
  const type = DATA_FILES[name].type
  if (type === 'array') return Array.isArray(value)
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

const arrayQueues = { info: Promise.resolve(), scores: Promise.resolve(), checkin: Promise.resolve(), modules: Promise.resolve() }

function withArrayLock(name, task) {
  arrayQueues[name] = arrayQueues[name].then(() => new Promise((resolve) => {
    try {
      task((err, data, rev) => resolve({ err, data, rev }))
    } catch (err) {
      resolve({ err })
    }
  }))
  return arrayQueues[name]
}

function itemKey(name, item) {
  if (!item) return ''
  if (name === 'scores') return item.studentId + '|' + item.subject
  return item.id || ''
}

function checkRev(name, expectedRev, done, next) {
  readRev(name, (err, currentRev) => {
    if (err) return done(err)
    if (expectedRev != null && expectedRev !== currentRev) {
      return readJson(name, (readErr, data) => done({ conflict: true, rev: currentRev, data: readErr ? null : data }))
    }
    next(currentRev)
  })
}

function finishWrite(name, value, currentRev, done) {
  const nextRev = currentRev + 1
  writeJson(name, value, (err) => {
    if (err) return done(err)
    writeRev(name, nextRev, (revErr) => done(revErr, value, nextRev))
  })
}

function applyArrayOp(name, op, payload, expectedRev, callback) {
  withArrayLock(name, (done) => {
    checkRev(name, expectedRev, done, (currentRev) => {
      readJson(name, (err, records) => {
        if (err) return done(err)
        if (!Array.isArray(records)) records = []
        if (op === 'append') {
          const items = Array.isArray(payload) ? payload : [payload]
          items.forEach((item) => {
            const key = itemKey(name, item)
            if (!key) return
            if (!records.some((r) => itemKey(name, r) === key)) records.push(item)
          })
        } else if (op === 'update') {
          const key = itemKey(name, payload)
          if (!key) return done(new Error('缺少标识'))
          const index = records.findIndex((r) => itemKey(name, r) === key)
          if (index >= 0) records[index] = payload
          else records.push(payload)
        } else if (op === 'remove') {
          const ids = payload && Array.isArray(payload.ids) ? payload.ids : []
          records = records.filter((r) => ids.indexOf(itemKey(name, r)) < 0)
        }
        finishWrite(name, records, currentRev, done)
      })
    })
  }).then((result) => callback(result.err, result.data, result.rev))
}

function applyReplace(name, value, expectedRev, callback) {
  withArrayLock(name, (done) => {
    checkRev(name, expectedRev, done, (currentRev) => finishWrite(name, value, currentRev, done))
  }).then((result) => callback(result.err, result.data, result.rev))
}

function applyPublicCheckin(record, callback) {
  withArrayLock('checkin', (done) => {
    readJson('info', (infoErr, info) => {
      if (infoErr) return done(infoErr)
      const name = String(record && record.name || '').trim()
      const allowed = Array.isArray(info) && info.some((r) => r && r.name === name)
      if (!allowed) return done({ badRequest: true, message: '姓名不在名单中' })
      readRev('checkin', (revErr, currentRev) => {
        if (revErr) return done(revErr)
        readJson('checkin', (err, records) => {
          if (err) return done(err)
          if (!Array.isArray(records)) records = []
          if (records.some((c) => c.name === name)) return done({ conflict: true, message: '该姓名已完成打卡' })
          records.push({ id: 'c' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'), name: name, createdAt: Date.now() })
          finishWrite('checkin', records, currentRev, done)
        })
      })
    })
  }).then((result) => callback(result.err, result.data, result.rev))
}

function pathname(req) {
  try {
    return decodeURIComponent((req.url || '/').split('?')[0])
  } catch (err) {
    return '/'
  }
}

const CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+-=[]{}|;:,.<>?'
const adminTokens = new Map()

function todayPassword() {
  const d = new Date()
  const dateStr = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
  let h = 2166136261
  for (let i = 0; i < dateStr.length; i++) {
    h ^= dateStr.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  let x = h || 1
  let result = ''
  for (let i = 0; i < 100; i++) {
    x ^= x << 13; x >>>= 0
    x ^= x >>> 17
    x ^= x << 5; x >>>= 0
    result += CHARSET[x % CHARSET.length]
  }
  return result
}

function requestToken(req) {
  const header = req.headers.authorization || ''
  if (header.indexOf('Bearer ') === 0) return header.slice(7)
  const cookies = (req.headers.cookie || '').split(';')
  for (const item of cookies) {
    const pair = item.trim()
    if (pair.indexOf('sky2605_admin=') === 0) return decodeURIComponent(pair.slice('sky2605_admin='.length))
  }
  return ''
}

function hasAuth(req) {
  const token = requestToken(req)
  const expiresAt = adminTokens.get(token)
  return !!token && !!expiresAt && expiresAt > Date.now()
}

function requireAuth(req, res) {
  if (hasAuth(req)) return true
  sendJson(res, 401, { error: '未授权' })
  return false
}

function handleApi(req, res, urlPath) {
  if (urlPath === '/api/auth/login' && req.method === 'POST') {
    readBody(req, (err, text) => {
      if (err) return sendJson(res, 413, { error: err.message })
      let value
      try {
        value = JSON.parse(text)
      } catch (parseErr) {
        return sendJson(res, 400, { error: 'JSON 格式错误' })
      }
      if (!value || value.password !== todayPassword()) return sendJson(res, 401, { error: '口令错误' })
      const token = crypto.randomBytes(24).toString('hex')
      const expiresAt = Date.now() + 12 * 60 * 60 * 1000
      adminTokens.set(token, expiresAt)
      const cookie = 'sky2605_admin=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200'
      sendJson(res, 200, { ok: true, token, expiresAt }, { 'Set-Cookie': cookie })
    })
    return true
  }

  if (urlPath === '/api/checkin/public' && req.method === 'POST') {
    readBody(req, (err, text) => {
      if (err) return sendJson(res, 413, { error: err.message })
      let value
      try {
        value = JSON.parse(text)
      } catch (parseErr) {
        return sendJson(res, 400, { error: 'JSON 格式错误' })
      }
      applyPublicCheckin(value, (opErr, data, rev) => {
        if (opErr && opErr.badRequest) return sendJson(res, 400, { error: opErr.message })
        if (opErr && opErr.conflict) return sendJson(res, 409, { error: opErr.message })
        if (opErr) return sendJson(res, 500, { error: '打卡保存失败' })
        sendJson(res, 200, { ok: true, data, rev })
      })
    })
    return true
  }

  if (urlPath === '/api/data' && req.method === 'GET') {
    const data = {}
    const flags = Object.assign({}, seededFlags)
    let pending = Object.keys(DATA_FILES).length
    let failed = null
    Object.keys(DATA_FILES).forEach((name) => {
      readJson(name, (err, value) => {
        if (err) failed = err
        else data[name] = value
        pending -= 1
        if (pending === 0) {
          if (failed) {
            seededFlags = Object.assign({}, flags, seededFlags)
            return sendJson(res, 500, { error: '读取数据文件失败' })
          }
          seededFlags = {}
          const isDefault = {}
          const revs = {}
          Object.keys(DATA_FILES).forEach((key) => {
            isDefault[key] = JSON.stringify(data[key]) === JSON.stringify(defaultFor(key))
            revs[key] = readRevSync(key)
          })
          sendJson(res, 200, { data, seeded: flags, isDefault, revs })
        }
      })
    })
    return true
  }

  const opMatch = urlPath.match(/^\/api\/data\/(info|scores|checkin)\/(append|update|remove)$/)
  if (opMatch && req.method === 'POST') {
    if (!requireAuth(req, res)) return true
    const target = opMatch[1]
    readBody(req, (err, text) => {
      if (err) return sendJson(res, 413, { error: err.message })
      let value
      try {
        value = JSON.parse(text)
      } catch (parseErr) {
        return sendJson(res, 400, { error: 'JSON 格式错误' })
      }
      const wrapped = value && Object.prototype.hasOwnProperty.call(value, 'rev') && Object.prototype.hasOwnProperty.call(value, 'payload')
      const expectedRev = wrapped ? (value.rev == null ? null : Number(value.rev)) : null
      const payload = wrapped ? value.payload : value
      applyArrayOp(target, opMatch[2], payload, expectedRev, (opErr, data, rev) => {
        if (opErr && opErr.conflict) return sendJson(res, 409, { error: '数据已更新', data: opErr.data, rev: opErr.rev })
        if (opErr) return sendJson(res, 500, { error: '操作数据失败' })
        sendJson(res, 200, { ok: true, data, rev })
      })
    })
    return true
  }

  const replaceMatch = urlPath.match(/^\/api\/data\/(info|scores|checkin|modules)\/replace$/)
  if (replaceMatch && req.method === 'POST') {
    if (!requireAuth(req, res)) return true
    const name = replaceMatch[1]
    readBody(req, (err, text) => {
      if (err) return sendJson(res, 413, { error: err.message })
      let value
      try {
        value = JSON.parse(text)
      } catch (parseErr) {
        return sendJson(res, 400, { error: 'JSON 格式错误' })
      }
      const wrapped = value && Object.prototype.hasOwnProperty.call(value, 'rev') && Object.prototype.hasOwnProperty.call(value, 'value')
      const expectedRev = wrapped ? (value.rev == null ? null : Number(value.rev)) : null
      const payload = wrapped ? value.value : value
      if (!validValue(name, payload)) return sendJson(res, 400, { error: '数据类型错误' })
      applyReplace(name, payload, expectedRev, (opErr, data, rev) => {
        if (opErr && opErr.conflict) return sendJson(res, 409, { error: '数据已更新', data: opErr.data, rev: opErr.rev })
        if (opErr) return sendJson(res, 500, { error: '写入数据文件失败' })
        sendJson(res, 200, { ok: true, data, rev })
      })
    })
    return true
  }

  const match = urlPath.match(/^\/api\/data\/(info|scores|checkin|modules)$/)
  if (match && req.method === 'POST') {
    if (!requireAuth(req, res)) return true
    const name = match[1]
    readBody(req, (err, text) => {
      if (err) return sendJson(res, 413, { error: err.message })
      let value
      try {
        value = JSON.parse(text)
      } catch (parseErr) {
        return sendJson(res, 400, { error: 'JSON 格式错误' })
      }
      if (!validValue(name, value)) return sendJson(res, 400, { error: '数据类型错误' })
      writeJson(name, value, (writeErr) => {
        if (writeErr) return sendJson(res, 500, { error: '写入数据文件失败' })
        sendJson(res, 200, { ok: true })
      })
    })
    return true
  }

  if (urlPath === '/admin/login' && req.method === 'GET') {
    sendFile(path.join(root, 'gate.html'), req, res)
    return true
  }

  if (urlPath === '/admin' && req.method === 'GET') {
    sendFile(path.join(root, hasAuth(req) ? 'admin.html' : 'gate.html'), req, res)
    return true
  }

  if (urlPath.indexOf('/api/') === 0) {
    sendJson(res, 404, { error: 'not found' })
    return true
  }
  return false
}

function resolvePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0])
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const fullPath = path.resolve(root, relative)
  if (fullPath !== root && !fullPath.startsWith(root + path.sep)) return null
  return fullPath
}

function sendFile(filePath, req, res) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }

    const ext = path.extname(filePath).toLowerCase()
    const contentType = MIME[ext] || 'application/octet-stream'
    const range = req.headers.range

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-')
      const start = parseInt(parts[0], 10)
      const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1
      if (isNaN(start) || isNaN(end) || start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` })
        res.end()
        return
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType
      })
      fs.createReadStream(filePath, { start, end }).pipe(res)
      return
    }

    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes'
    })
    fs.createReadStream(filePath).pipe(res)
  })
}

const server = http.createServer((req, res) => {
  const urlPath = pathname(req)
  if (handleApi(req, res, urlPath)) return
  const filePath = resolvePath(req.url || '/')
  if (!filePath) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('forbidden')
    return
  }
  sendFile(filePath, req, res)
})

server.listen(port, () => {
  console.log(`2605 网页已启动：http://127.0.0.1:${port}`)
  console.log(`目录：${root}`)
  console.log(`数据目录：${dataDir}`)
  console.log('关闭此窗口即可停止。')
})
