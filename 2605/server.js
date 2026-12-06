const http = require('http')
const fs = require('fs')
const path = require('path')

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
  })
  return seeded
}

let seededFlags = ensureDataFiles()

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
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

function pathname(req) {
  try {
    return decodeURIComponent((req.url || '/').split('?')[0])
  } catch (err) {
    return '/'
  }
}

function handleApi(req, res, urlPath) {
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
          Object.keys(DATA_FILES).forEach((key) => {
            isDefault[key] = JSON.stringify(data[key]) === JSON.stringify(defaultFor(key))
          })
          sendJson(res, 200, { data, seeded: flags, isDefault })
        }
      })
    })
    return true
  }

  const match = urlPath.match(/^\/api\/data\/(info|scores|checkin|modules)$/)
  if (match && req.method === 'POST') {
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
