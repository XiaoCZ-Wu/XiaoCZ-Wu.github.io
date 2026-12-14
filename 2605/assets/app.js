(function () {
  const app = document.getElementById('app')
  const DATA = window.SKY_DATA || { names: [], records: [], scores: [] }
  const K = {
    info: 'sky2605_info',
    scores: 'sky2605_scores',
    checkin: 'sky2605_checkin',
    modules: 'sky2605_modules',
    admin: 'sky2605_admin',
    adminToken: 'sky2605_admin_token'
  }
  const API_KEYS = {
    sky2605_info: 'info',
    sky2605_scores: 'scores',
    sky2605_checkin: 'checkin',
    sky2605_modules: 'modules'
  }
  let state = { info: [], scores: [], checkin: [], modules: {} }
  let stateRevs = { info: 0, scores: 0, checkin: 0, modules: 0 }
  let writeQueue = Promise.resolve()
  let editState = null
  let selectedIds = []
  let checkinEditState = null
  let selectedCheckinIds = []

  function $(selector, root) { return (root || document).querySelector(selector) }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)) }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch])
  }

  function toast(message) {
    const old = $('.toast')
    if (old) old.remove()
    const node = document.createElement('div')
    node.className = 'toast'
    node.textContent = message
    document.body.appendChild(node)
    setTimeout(() => node.remove(), 1800)
  }

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key)
      return raw ? JSON.parse(raw) : fallback
    } catch (err) {
      return fallback
    }
  }

  function postJson(name, value) {
    return fetch('/api/data/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value)
    }).then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status)
    })
  }

  function applyServerResult(name, result) {
    if (!result) return
    if (result.data !== undefined && Object.prototype.hasOwnProperty.call(state, name)) state[name] = result.data
    if (result.rev !== undefined) stateRevs[name] = result.rev
  }

  function syncAfterError(message) {
    toast(message)
    loadState().then(render).catch((err) => console.error(err))
  }

  function authHeaders() {
    const token = sessionStorage.getItem(K.adminToken) || ''
    const headers = { 'Content-Type': 'application/json' }
    if (token) headers.Authorization = 'Bearer ' + token
    return headers
  }

  function postArrayOp(name, op, payload) {
    return fetch('/api/data/' + name + '/' + op, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ rev: stateRevs[name], payload: payload })
    }).then((res) => res.json().then((result) => ({ res, result }))).then(({ res, result }) => {
      if (res.status === 409) {
        applyServerResult(name, result)
        throw new Error('数据已被其他人更新')
      }
      if (!res.ok) throw new Error('HTTP ' + res.status)
      applyServerResult(name, result)
      return result.data
    })
  }

  function postPublicCheckin(record) {
    return fetch('/api/checkin/public', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record)
    }).then((res) => res.json().then((result) => ({ res, result }))).then(({ res, result }) => {
      if (!res.ok) throw new Error(result.error || 'HTTP ' + res.status)
      applyServerResult('checkin', result)
      return result.data
    })
  }

  function postReplace(name, value) {
    return fetch('/api/data/' + name + '/replace', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ rev: stateRevs[name], value: value })
    }).then((res) => res.json().then((result) => ({ res, result }))).then(({ res, result }) => {
      if (res.status === 409) {
        applyServerResult(name, result)
        throw new Error('数据已被其他人更新')
      }
      if (!res.ok) throw new Error('HTTP ' + res.status)
      applyServerResult(name, result)
      return result.data
    })
  }

  function removeCheckins(ids) {
    const next = (state.checkin || []).filter((c) => ids.indexOf(c.id) < 0)
    state.checkin = next
    return postArrayOp('checkin', 'remove', { ids: ids }).catch((err) => {
      console.error(err)
      syncAfterError('清除失败，已同步最新数据')
    })
  }

  function commitArrayOps(name, previous, next, ops) {
    state[name] = next
    let queue = Promise.resolve()
    ops.forEach((entry) => { queue = queue.then(() => postArrayOp(name, entry.op, entry.payload)) })
    return queue.then(() => true).catch((err) => {
      console.error(err)
      syncAfterError('保存失败，已同步最新数据')
      return false
    })
  }

  function commitArray(name, previous, next, op, payload) {
    return commitArrayOps(name, previous, next, [{ op: op, payload: payload }])
  }

  function save(key, value) {
    const name = API_KEYS[key]
    if (!name) return false
    state[name] = value
    writeQueue = writeQueue.then(() => postReplace(name, value)).catch((err) => {
      console.error(err)
      syncAfterError('保存失败，已同步最新数据')
    })
    return true
  }

  async function loadState() {
    const res = await fetch('/api/data', { cache: 'no-store' })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const payload = await res.json()
    const data = payload.data || {}
    state = {
      info: Array.isArray(data.info) ? data.info : [],
      scores: Array.isArray(data.scores) ? data.scores : [],
      checkin: Array.isArray(data.checkin) ? data.checkin : [],
      modules: data.modules && typeof data.modules === 'object' && !Array.isArray(data.modules) ? data.modules : {}
    }
    const revs = payload.revs || {}
    stateRevs = {
      info: Number(revs.info) || 1,
      scores: Number(revs.scores) || 1,
      checkin: Number(revs.checkin) || 1,
      modules: Number(revs.modules) || 1
    }
    await migrateLocalData(payload.seeded || {}, payload.isDefault || {})
  }

  async function migrateLocalData(seeded, isDefault) {
    const pairs = [[K.info, 'info'], [K.scores, 'scores'], [K.checkin, 'checkin'], [K.modules, 'modules']]
    for (const pair of pairs) {
      if (!seeded[pair[1]] && !isDefault[pair[1]]) continue
      const value = load(pair[0], null)
      if (value == null) continue
      state[pair[1]] = value
      writeQueue = writeQueue.then(() => postReplace(pair[1], value)).catch((err) => console.error(err))
    }
    await writeQueue
  }

  function pad2(value) { return value < 10 ? '0' + value : String(value) }

  function formatDate(ts) {
    const d = new Date(ts || Date.now())
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }

  function formatDateTime(ts) {
    const d = new Date(ts || Date.now())
    return formatDate(ts) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }

  function getRecords() { return state.info || [] }

  function getScores() { return state.scores || [] }

  function getCheckins() { return state.checkin || [] }

  function getAllNames() {
    const names = []
    const add = (value) => {
      const name = String(value == null ? '' : value).trim()
      if (name && names.indexOf(name) < 0) names.push(name)
    }
    getRecords().forEach((r) => add(r.name))
    getCheckins().forEach((c) => add(c.name))
    return names
  }

  function getModules() {
    const defaults = { query: true, checkin: true, queryTitle: '信息查询', checkinTitle: '视频打卡' }
    return Object.assign(defaults, state.modules || {})
  }
  function isAdmin() { return !!window.ADMIN_ENTRY || !!sessionStorage.getItem(K.adminToken) }

  function parseStudentId(relativePath) {
    const parts = String(relativePath || '').split('/')
    for (const part of parts) {
      const m = part.match(/^(\d{4,32})(?:[_-].*)?$/)
      if (m) return m[1]
    }
    const m = String(relativePath || '').match(/\d{6,32}/)
    return m ? m[0] : ''
  }

  function parsePageNumber(relativePath, studentId) {
    const withoutId = String(relativePath || '').replace(studentId, '')
    const matches = withoutId.match(/\d{1,3}/g)
    return matches && matches.length ? parseInt(matches[matches.length - 1], 10) : 0
  }

  function parseScoreText(text) {
    const rows = []
    String(text || '').split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let parts = trimmed.split(/[\t,，]/).map((p) => p.trim())
      if (parts.length < 3) parts = trimmed.split(/\s+/)
      if (parts.length < 3) return
      const studentId = parts[0].toUpperCase()
      const subject = parts[1]
      const score = parts[2]
      if (!/^\d{4,32}$/.test(studentId) || !subject || !score) return
      if (/学号|student/i.test(studentId) || /科目|subject/i.test(subject)) return
      rows.push({ studentId, subject, score })
    })
    return rows
  }

  function pickImages(callback) {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.multiple = true
    input.setAttribute('multiple', 'multiple')
    input.style.display = 'none'
    document.body.appendChild(input)
    input.onchange = () => {
      const files = Array.prototype.slice.call(input.files || [])
      Promise.all(files.map((file) => new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve({ name: file.name, dataUrl: reader.result })
        reader.onerror = () => resolve(null)
        reader.readAsDataURL(file)
      }))).then((items) => {
        input.remove()
        callback(items.filter(Boolean))
      })
    }
    input.click()
  }

  function route() { return (location.hash || '#/home').replace(/^#\/?/, '') || 'home' }
  let navStack = [route()]

  function go(path) {
    path = path || 'home'
    if (route() !== path) navStack.push(path)
    location.hash = '#/' + path
  }

  function replace(path) {
    navStack[navStack.length - 1] = path || 'home'
    location.hash = '#/' + navStack[navStack.length - 1]
  }

  function goBack() {
    if (navStack.length > 1) {
      navStack.pop()
      location.hash = '#/' + navStack[navStack.length - 1]
    } else {
      location.hash = '#/home'
    }
  }

  function syncNavStack() {
    const current = route()
    if (navStack[navStack.length - 1] === current) return
    const index = navStack.lastIndexOf(current)
    if (index >= 0) navStack = navStack.slice(0, index + 1)
    else navStack.push(current)
  }

  function shell(title, inner) {
    const homeLink = title === '首页' ? '' : (window.ADMIN_ENTRY ? '<a class="home-link" href="/">←返回</a>' : '<a class="home-link" data-back>←返回</a>')
    return '<div class="app-layout"><main class="main"><div class="content">' + homeLink + inner + '</div></main></div>'
  }

  function homeCard(path, title) {
    return '<div class="home-card" data-go="' + path + '"><strong>' + esc(title) + '</strong><b>›</b></div>'
  }

  function homeLinkCard(href, title) {
    return '<a class="home-card" href="' + href + '" style="text-decoration:none;color:inherit"><strong>' + esc(title) + '</strong><b>›</b></a>'
  }

  function pageHome() {
    const m = getModules()
    return shell('首页',
      '<div class="home-grid tools-grid">' +
      (m.query ? homeCard('query', m.queryTitle || '信息查询') : '') +
      (m.checkin ? homeCard('checkin', m.checkinTitle || '视频打卡') : '') +
      homeLinkCard('/admin', '开发者入口') +
      '</div>')
  }

  function renderQueryResult(name, studentId) {
    const box = $('#qResult')
    const record = getRecords().find((r) => r.name === name && r.studentId === studentId)
    if (!record) { box.innerHTML = '<div class="empty">未找到该同学</div>'; return }

    const scores = getScores().filter((s) => s.studentId === record.studentId)
    const scoreHtml = scores.length
      ? '<div class="data-list">' + scores.map((s) => '<div class="data-row"><span>' + esc(s.subject) + '</span><strong>' + esc(s.score) + '</strong></div>').join('') + '</div>'
      : '<div class="empty">暂无成绩信息</div>'
    const imageHtml = record.images && record.images.length
      ? '<div class="image-grid">' + record.images.map((src) => '<img src="' + esc(src) + '" data-preview="' + esc(src) + '" alt="答题卡" />').join('') + '</div>'
      : '<div class="empty">暂无答题卡图片</div>'

    box.innerHTML = '<div class="card"><div class="card-title"><strong>' + esc(record.name) + '</strong><span class="badge">' + esc(record.studentId) + '</span></div>' +
      '<div class="cols"><div><h3>科目成绩</h3>' + scoreHtml + '</div><div><h3>答题卡图片</h3>' + imageHtml + '</div></div></div>'
    bindPreview()
  }

  function pageQuery() {
    return shell('信息查询',
      '<div class="query-layout"><div class="card query-bar">' +
      '<label>姓名<input id="qName" placeholder="请输入姓名" /></label>' +
      '<label>学号<input id="qSid" placeholder="请输入学号" /></label>' +
      '<div class="actions"><button class="btn" id="qBtn">查询</button><button class="btn ghost" id="qClear">清空</button></div></div>' +
      '<div id="qResult"></div></div>')
  }

  function bindQuery() {
    $('#qBtn').onclick = () => {
      const name = $('#qName').value.trim()
      const sid = $('#qSid').value.trim().toUpperCase()
      if (!name || !sid) { toast('请填写姓名和学号'); return }
      renderQueryResult(name, sid)
    }
    $('#qClear').onclick = () => { $('#qName').value = ''; $('#qSid').value = ''; $('#qResult').innerHTML = '' }
  }

  function pageCheckin() {
    const checked = getCheckins().map((c) => c.name)
    const options = getAllNames().map((name) =>
      '<option value="' + esc(name) + '"' + (checked.indexOf(name) >= 0 ? ' disabled' : '') + '>' + esc(name) + (checked.indexOf(name) >= 0 ? '（已完成）' : '') + '</option>'
    ).join('')
    return shell('视频打卡',
      '<div class="checkin-layout"><div class="card video-panel"><div class="video-wrap"><video id="checkinVideo" src="' + encodeURI('videos/视频.mp4') + '" controls playsinline preload="metadata"></video>' +
      '<button type="button" class="video-overlay" id="videoOverlay" aria-label="点击播放"><span class="video-overlay-icon" aria-hidden="true">▶</span><span class="video-overlay-text" id="videoOverlayText">点击播放</span></button></div>' +
      '<div class="progress-head"><span>观看进度</span><span id="progressLabel">0%</span></div>' +
      '<div class="progress-bar"><div class="progress-fill" id="progressFill"></div></div><div class="progress-tip" id="progressTip">请完整观看至 95% 以上，进度条不可拖动</div></div>' +
      '<div class="card submit-bar"><label>选择姓名<select id="nameSelect"><option value="">点击选择姓名</option>' + options + '</select></label>' +
      '<button class="btn" id="submitCheckin" disabled>提交打卡</button></div></div>')
  }

  function bindCheckin() {
    const video = $('#checkinVideo')
    const fill = $('#progressFill')
    const label = $('#progressLabel')
    const tip = $('#progressTip')
    const select = $('#nameSelect')
    const submit = $('#submitCheckin')
    const overlay = $('#videoOverlay')
    const overlayText = $('#videoOverlayText')
    let maxProgress = 0
    let lastTime = 0
    let watched = false

    function showOverlay(text) {
      overlayText.textContent = text
      overlay.setAttribute('aria-label', text)
      overlay.hidden = false
    }

    function hideOverlay() { overlay.hidden = true }

    function startVideo() {
      if (video.ended) video.currentTime = 0
      const promise = video.play()
      if (promise && promise.catch) promise.catch(() => {})
    }

    function markWatched() {
      if (watched) return
      watched = true
      maxProgress = 100
      fill.style.width = '100%'
      label.textContent = '100%'
      tip.textContent = '已完成观看，请选择姓名打卡'
      tip.className = 'progress-tip done'
      submit.disabled = !select.value
    }

    video.addEventListener('timeupdate', () => {
      if (watched || !video.duration) return
      const progress = Math.min(100, Math.floor(((video.currentTime || 0) / video.duration) * 100))
      if (progress > maxProgress) {
        const jump = progress - maxProgress
        const now = Date.now()
        const diff = lastTime ? now - lastTime : 0
        if (lastTime && diff > 0 && jump / diff > 0.05) {
          video.currentTime = (maxProgress / 100) * video.duration
          toast('请完整观看，不可拖动进度条')
        } else {
          maxProgress = progress
          fill.style.width = progress + '%'
          label.textContent = progress + '%'
        }
        lastTime = now
      }
      if (maxProgress >= 95) markWatched()
    })
    video.addEventListener('seeking', () => {
      if (watched || !video.duration) return
      const allowed = (maxProgress / 100) * video.duration
      if (video.currentTime > allowed + 1) { video.currentTime = allowed; toast('不可拖动进度条') }
    })
    overlay.onclick = () => { if (video.paused) startVideo() }
    video.addEventListener('click', () => { if (!video.paused) video.pause() })
    video.addEventListener('play', hideOverlay)
    video.addEventListener('pause', () => { showOverlay(video.ended ? '重播' : '继续播放') })
    video.addEventListener('ended', () => { markWatched(); showOverlay('重播') })
    select.onchange = () => { submit.disabled = !watched || !select.value }
    submit.onclick = () => {
      const name = select.value
      if (!name || !watched) return
      const records = getCheckins()
      if (records.some((c) => c.name === name)) { toast('该姓名已完成打卡'); return }
      submit.disabled = true
      select.disabled = true
      postPublicCheckin({ name: name }).then(() => {
        toast('打卡成功')
        const option = Array.prototype.find.call(select.options, (o) => o.value === name)
        if (option) option.textContent = name + '（已完成）'
      }).catch((err) => {
        console.error(err)
        syncAfterError('打卡保存失败，已同步最新数据')
      })
    }
  }

  function pageGate() {
    return shell('开发者验证',
      '<div class="panel"><div class="panel-body query-bar"><label>口令<input id="gatePwd" type="password" placeholder="输入密码" /></label><button class="btn" id="gateBtn">验证</button></div></div>')
  }

  function bindGate() {
    $('#gateBtn').onclick = () => {
      const value = $('#gatePwd').value.trim()
      if (!value) { toast('请输入口令'); return }
      fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: value })
      }).then((res) => res.json().then((result) => ({ res, result }))).then(({ res, result }) => {
        if (!res.ok) { toast(result.error || '口令错误'); return }
        sessionStorage.setItem(K.adminToken, result.token)
        sessionStorage.removeItem(K.admin)
        replace('admin')
      }).catch(() => toast('验证失败，请重试'))
    }
  }

  function pageAdmin() {
    return shell('管理后台',
      '<div class="home-grid tools-grid">' +
      homeCard('admin/info', '信息查询管理') +
      homeCard('admin/checkin', '视频打卡记录') +
      homeCard('admin/settings', '设置') +
      '</div>')
  }

  function pageAdminInfo() {
    const records = getRecords()
    const scores = getScores()
    return shell('信息查询管理',
      '<div class="panel"><div class="panel-top"><div class="toolbar"><button class="text-btn" id="uploadImagesBtn">上传图片</button><button class="text-btn" id="uploadScoresBtn">上传成绩</button><button class="text-btn" id="addRecordBtn">+ 新增</button><button class="text-btn" id="selectAllBtn">' + (selectedIds.length === records.length ? '取消全选' : '全选') + '</button><button class="text-btn danger" id="batchClearBtn">批量清除' + (selectedIds.length ? '（' + selectedIds.length + '）' : '') + '</button></div></div>' +
      '<table class="data-table info-table"><thead><tr><th></th><th>姓名</th><th>学号</th><th>图片</th><th>成绩</th><th>操作</th></tr></thead><tbody>' +
      records.map((r) => '<tr><td><button class="checkbox' + (selectedIds.indexOf(r.id) >= 0 ? ' checked' : '') + '" data-toggle-select="' + esc(r.id) + '">' + (selectedIds.indexOf(r.id) >= 0 ? '✓' : '') + '</button></td><td>' + esc(r.name) + '</td><td>' + esc(r.studentId) + '</td><td>' + ((r.images || []).length) + '</td><td>' + scores.filter((s) => s.studentId === r.studentId).length + '</td>' +
        '<td><button class="text-btn" data-edit-record="' + esc(r.id) + '">修改</button><button class="text-btn danger" data-clear-record="' + esc(r.id) + '">清除</button></td></tr>').join('') +
      '</tbody></table></div>')
  }

  function uploadImagesGlobal() {
    pickImages((items) => {
      if (!items.length) return
      const previous = state.info || []
      const next = previous.map((r) => Object.assign({}, r, { images: (r.images || []).slice() }))
      const updates = []
      let count = 0
      items.forEach((item) => {
        const sid = parseStudentId(item.name)
        const record = next.find((r) => r.studentId === sid)
        if (!record) return
        record.images = (record.images || []).concat(item.dataUrl)
        updates.push({ op: 'update', payload: record })
        count++
      })
      if (updates.length) commitArrayOps('info', previous, next, updates)
      if (count) toast('已上传 ' + count + ' 张')
      render()
    })
  }

  function openEditRecord(id) {
    const record = id ? getRecords().find((r) => r.id === id) : null
    editState = {
      id: record ? record.id : '',
      originalStudentId: record ? record.studentId : '',
      name: record ? record.name : '',
      studentId: record ? record.studentId : '',
      scores: getScores().filter((s) => s.studentId === (record ? record.studentId : '')).map((s) => ({ subject: s.subject, score: s.score })),
      images: record ? (record.images || []).slice() : []
    }
    renderEditModal()
  }

  function renderEditModal() {
    const old = $('.modal-mask')
    if (old) old.remove()
    const mask = document.createElement('div')
    mask.className = 'modal-mask'
    mask.innerHTML = '<div class="modal"><div class="modal-head"><strong>' + (editState.id ? '修改信息' : '新增信息') + '</strong><button class="modal-close" id="modalClose">×</button></div>' +
      '<div class="modal-body"><div class="cols"><div>' +
      '<label>姓名<input id="editName" value="' + esc(editState.name) + '" /></label>' +
      '<label>学号<input id="editSid" value="' + esc(editState.studentId) + '" /></label>' +
      '<h3>科目成绩</h3><div id="editScores">' + editState.scores.map((s, i) =>
        '<div class="score-row"><input value="' + esc(s.subject) + '" data-score-subject="' + i + '" placeholder="科目" /><input value="' + esc(s.score) + '" data-score-score="' + i + '" placeholder="分数" /><button class="text-btn danger" data-remove-score="' + i + '">清除</button></div>'
      ).join('') + '</div><button class="text-btn" id="addScore">+ 添加科目</button>' +
      '</div><div><h3>答题卡图片</h3><div class="image-grid" id="editImages">' + editState.images.map((src, i) =>
        '<div class="image-cell"><img src="' + esc(src) + '" /><button class="image-remove" data-remove-image="' + i + '">×</button></div>'
      ).join('') + '</div><button class="text-btn" id="addImage">+ 添加图片</button></div></div></div>' +
      '<div class="modal-foot"><button class="btn" id="editSave">保存</button><button class="btn ghost" id="editCancel">取消</button></div></div></div>'
    document.body.appendChild(mask)

    $('#modalClose').onclick = $('#editCancel').onclick = () => mask.remove()
    $('#editName').oninput = (e) => { editState.name = e.target.value }
    $('#editSid').oninput = (e) => { editState.studentId = e.target.value }
    $('#addScore').onclick = () => { editState.scores.push({ subject: '', score: '' }); syncEditScores(); renderEditModal() }
    $('#addImage').onclick = () => pickImages((items) => { syncEditScores(); editState.images = editState.images.concat(items.map((i) => i.dataUrl)); renderEditModal() })
    $$('[data-remove-score]', mask).forEach((btn) => {
      btn.onclick = () => { editState.scores.splice(Number(btn.dataset.removeScore), 1); syncEditScores(); renderEditModal() }
    })
    $$('[data-remove-image]', mask).forEach((btn) => {
      btn.onclick = () => { syncEditScores(); editState.images.splice(Number(btn.dataset.removeImage), 1); renderEditModal() }
    })
    $('#editSave').onclick = () => saveEditRecord(mask)
  }

  function syncEditScores() {
    $$('[data-score-subject]').forEach((input) => { editState.scores[Number(input.dataset.scoreSubject)].subject = input.value })
    $$('[data-score-score]').forEach((input) => { editState.scores[Number(input.dataset.scoreScore)].score = input.value })
  }

  function saveEditRecord(mask) {
    syncEditScores()
    const name = editState.name.trim()
    const sid = editState.studentId.trim().toUpperCase()
    if (!name || !/^[A-Z0-9_-]{4,32}$/.test(sid)) { toast('请填写正确的姓名和学号'); return }

    const previousInfo = state.info || []
    const nextInfo = previousInfo.slice()
    const infoIndex = editState.id ? nextInfo.findIndex((r) => r.id === editState.id) : -1
    const record = infoIndex >= 0
      ? Object.assign({}, nextInfo[infoIndex], { name: name, studentId: sid, images: editState.images })
      : { id: 'r' + Date.now() + '-' + Math.random().toString(16).slice(2), name: name, studentId: sid, images: editState.images, createdAt: Date.now() }
    if (infoIndex >= 0) nextInfo[infoIndex] = record
    else nextInfo.push(record)

    const previousScores = state.scores || []
    const nextScores = previousScores.filter((s) => s.studentId !== editState.originalStudentId && s.studentId !== sid)
    const scoreOps = []
    const removedKeys = previousScores
      .filter((s) => s.studentId === editState.originalStudentId || s.studentId === sid)
      .map((s) => s.studentId + '|' + s.subject)
    if (removedKeys.length) scoreOps.push({ op: 'remove', payload: { ids: removedKeys } })
    editState.scores.forEach((s) => {
      if (!s.subject.trim() || !s.score.trim()) return
      const item = { studentId: sid, subject: s.subject.trim(), score: s.score.trim(), updatedAt: Date.now() }
      nextScores.push(item)
      scoreOps.push({ op: 'append', payload: item })
    })

    const infoTask = commitArray('info', previousInfo, nextInfo, infoIndex >= 0 ? 'update' : 'append', record)
    const scoresTask = commitArrayOps('scores', previousScores, nextScores, scoreOps)
    Promise.all([infoTask, scoresTask]).then((results) => {
      if (results.some((ok) => !ok)) return
      editState = null
      mask.remove()
      toast('已保存')
      render()
    })
  }

  function bindAdminInfo() {
    $('#uploadImagesBtn').onclick = uploadImagesGlobal
    $('#uploadScoresBtn').onclick = () => go('admin/scores')
    $('#addRecordBtn').onclick = () => openEditRecord('')
    $('#selectAllBtn').onclick = () => {
      const records = getRecords()
      selectedIds = selectedIds.length === records.length ? [] : records.map((r) => r.id)
      render()
    }
    $('#batchClearBtn').onclick = () => {
      if (!selectedIds.length) { toast('请先选择记录'); return }
      if (!confirm('确定清除选中的 ' + selectedIds.length + ' 条记录的图片？清除后仅保留姓名和学号。')) return
      const previous = state.info || []
      const next = previous.map((r) => selectedIds.indexOf(r.id) >= 0 ? Object.assign({}, r, { images: [] }) : Object.assign({}, r))
      const updates = next.filter((r) => selectedIds.indexOf(r.id) >= 0).map((r) => ({ op: 'update', payload: r }))
      commitArrayOps('info', previous, next, updates)
      selectedIds = []
      toast('已清除')
      render()
    }
    $$('[data-toggle-select]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.toggleSelect
        const index = selectedIds.indexOf(id)
        if (index >= 0) selectedIds.splice(index, 1)
        else selectedIds.push(id)
        render()
      }
    })
    $$('[data-edit-record]').forEach((btn) => { btn.onclick = () => openEditRecord(btn.dataset.editRecord) })
    $$('[data-clear-record]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确定清除这条信息？')) return
        const id = btn.dataset.clearRecord
        const index = selectedIds.indexOf(id)
        if (index >= 0) selectedIds.splice(index, 1)
        const previousInfo = state.info || []
        const target = previousInfo.find((r) => r.id === id)
        const nextInfo = previousInfo.filter((r) => r.id !== id)
        commitArray('info', previousInfo, nextInfo, 'remove', { ids: [id] })
        if (target) {
          const previousScores = state.scores || []
          const nextScores = previousScores.filter((s) => s.studentId !== target.studentId)
          const keys = previousScores.filter((s) => s.studentId === target.studentId).map((s) => s.studentId + '|' + s.subject)
          if (keys.length) commitArray('scores', previousScores, nextScores, 'remove', { ids: keys })
        }
        render()
      }
    })
  }

  function pageAdminScores() {
    const scores = getScores()
    return shell('成绩导入',
      '<div class="panel"><div class="panel-body scores-editor"><textarea id="scoreText" placeholder="2615110501  数学  95"></textarea>' +
      '<div class="actions"><button class="btn ghost" id="previewScores">预览</button><button class="btn" id="importScores">导入成绩</button></div></div>' +
      '<div id="scorePreview"></div>' +
      '<table class="data-table"><thead><tr><th>学号</th><th>科目</th><th>成绩</th></tr></thead><tbody>' +
      scores.map((s) => '<tr><td>' + esc(s.studentId) + '</td><td>' + esc(s.subject) + '</td><td>' + esc(s.score) + '</td></tr>').join('') +
      '</tbody></table></div>')
  }

  function renderScorePreview(rows) {
    const box = $('#scorePreview')
    const existing = new Map()
    getScores().forEach((s) => existing.set(s.studentId + '|' + s.subject, s))
    box.innerHTML = '<div class="score-preview"><table class="data-table"><thead><tr><th>学号</th><th>科目</th><th>成绩</th><th>状态</th></tr></thead><tbody>' +
      rows.map((row) => {
        const status = existing.has(row.studentId + '|' + row.subject) ? '更新' : '新增'
        return '<tr><td>' + esc(row.studentId) + '</td><td>' + esc(row.subject) + '</td><td>' + esc(row.score) + '</td><td>' + status + '</td></tr>'
      }).join('') + '</tbody></table></div>'
  }

  function bindAdminScores() {
    $('#previewScores').onclick = () => {
      const rows = parseScoreText($('#scoreText').value)
      if (!rows.length) { toast('没有可预览的数据'); return }
      renderScorePreview(rows)
    }
    $('#importScores').onclick = () => {
      const rows = parseScoreText($('#scoreText').value)
      if (!rows.length) { toast('没有可导入的数据'); return }
      const previous = state.scores || []
      const next = previous.slice()
      const ops = []
      let added = 0, updated = 0
      rows.forEach((row) => {
        const key = row.studentId + '|' + row.subject
        const index = next.findIndex((s) => s.studentId + '|' + s.subject === key)
        if (index >= 0) {
          const item = Object.assign({}, next[index], { score: row.score, updatedAt: Date.now() })
          next[index] = item
          ops.push({ op: 'update', payload: item })
          updated++
        } else {
          const item = { studentId: row.studentId, subject: row.subject, score: row.score, createdAt: Date.now(), updatedAt: Date.now() }
          next.push(item)
          ops.push({ op: 'append', payload: item })
          added++
        }
      })
      commitArrayOps('scores', previous, next, ops)
      toast('新增 ' + added + ' 条，更新 ' + updated + ' 条')
      render()
    }
  }

  function pageAdminCheckin() {
    const records = getCheckins().slice().sort((a, b) => b.createdAt - a.createdAt)
    const validIds = records.map((c) => c.id)
    selectedCheckinIds = selectedCheckinIds.filter((id) => validIds.indexOf(id) >= 0)
    const allSelected = records.length > 0 && selectedCheckinIds.length === records.length
    return shell('视频打卡记录',
      '<div class="panel"><div class="panel-top"><div class="toolbar">' +
      '<button class="text-btn" id="addCheckinBtn">+ 添加信息</button>' +
      '<button class="text-btn" id="selectAllCheckinsBtn">' + (allSelected ? '取消全选' : '全选') + '</button>' +
      '<button class="text-btn danger" id="batchClearCheckinsBtn">批量清除' + (selectedCheckinIds.length ? '（' + selectedCheckinIds.length + '）' : '') + '</button>' +
      '<button class="text-btn" id="exportCheckins">导出名单</button>' +
      '</div></div>' +
      '<table class="data-table info-table"><thead><tr><th></th><th>姓名</th><th>时间</th><th>操作</th></tr></thead><tbody>' +
      records.map((c) => '<tr><td><button class="checkbox' + (selectedCheckinIds.indexOf(c.id) >= 0 ? ' checked' : '') + '" data-toggle-checkin="' + esc(c.id) + '">' + (selectedCheckinIds.indexOf(c.id) >= 0 ? '✓' : '') + '</button></td><td>' + esc(c.name) + '</td><td>' + formatDateTime(c.createdAt) + '</td><td><button class="text-btn" data-edit-checkin="' + esc(c.id) + '">修改</button><button class="text-btn danger" data-clear-checkin="' + esc(c.id) + '">清除</button></td></tr>').join('') +
      '</tbody></table></div>')
  }

  function openEditCheckin(id) {
    const record = id ? getCheckins().find((c) => c.id === id) : null
    checkinEditState = {
      id: record ? record.id : '',
      name: record ? record.name : '',
      createdAt: record ? record.createdAt : Date.now()
    }
    renderCheckinEditModal()
  }

  function renderCheckinEditModal() {
    const old = $('.modal-mask')
    if (old) old.remove()
    const mask = document.createElement('div')
    mask.className = 'modal-mask'
    const d = new Date(checkinEditState.createdAt || Date.now())
    const timeValue = formatDate(d) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
    mask.innerHTML = '<div class="modal"><div class="modal-head"><strong>' + (checkinEditState.id ? '修改打卡记录' : '添加打卡记录') + '</strong><button class="modal-close" id="checkinModalClose">×</button></div>' +
      '<div class="modal-body"><label>姓名<input id="checkinEditName" value="' + esc(checkinEditState.name) + '" placeholder="请输入姓名" /></label>' +
      '<label>打卡时间<input id="checkinEditTime" type="datetime-local" value="' + timeValue + '" /></label></div>' +
      '<div class="modal-foot"><button class="btn" id="checkinEditSave">保存</button><button class="btn ghost" id="checkinEditCancel">取消</button></div></div>'
    document.body.appendChild(mask)
    $('#checkinModalClose').onclick = $('#checkinEditCancel').onclick = () => { checkinEditState = null; mask.remove() }
    $('#checkinEditSave').onclick = () => saveCheckinEdit(mask)
  }

  function saveCheckinEdit(mask) {
    const name = $('#checkinEditName').value.trim()
    const timeValue = $('#checkinEditTime').value
    if (!name) { toast('请填写姓名'); return }
    const createdAt = timeValue ? new Date(timeValue).getTime() : Date.now()
    if (isNaN(createdAt)) { toast('打卡时间格式错误'); return }
    const records = getCheckins()
    const editId = checkinEditState.id
    if (records.some((c) => c.name === name && c.id !== editId)) { toast('该姓名已有打卡记录'); return }
    const previous = state.checkin || []
    const next = previous.slice()
    const index = editId ? next.findIndex((c) => c.id === editId) : -1
    const record = index >= 0
      ? Object.assign({}, next[index], { name: name, createdAt: createdAt })
      : { id: 'c' + Date.now() + '-' + Math.random().toString(16).slice(2), name: name, createdAt: createdAt }
    if (index >= 0) next[index] = record
    else next.push(record)
    state.checkin = next
    postArrayOp('checkin', index >= 0 ? 'update' : 'append', index >= 0 ? record : [record]).catch((err) => {
      console.error(err)
      syncAfterError('保存失败，已同步最新数据')
    })
    checkinEditState = null
    mask.remove()
    toast('已保存')
    render()
  }

  function bindAdminCheckin() {
    $('#addCheckinBtn').onclick = () => openEditCheckin('')
    $('#selectAllCheckinsBtn').onclick = () => {
      const records = getCheckins()
      selectedCheckinIds = selectedCheckinIds.length === records.length ? [] : records.map((c) => c.id)
      render()
    }
    $('#batchClearCheckinsBtn').onclick = () => {
      if (!selectedCheckinIds.length) { toast('请先选择记录'); return }
      if (!confirm('确定清除选中的 ' + selectedCheckinIds.length + ' 条打卡记录？')) return
      removeCheckins(selectedCheckinIds.slice())
      selectedCheckinIds = []
      render()
    }
    $('#exportCheckins').onclick = () => {
      const checkedNames = getCheckins().map((c) => c.name)
      const allNames = getAllNames()
      const pendingNames = allNames.filter((name) => checkedNames.indexOf(name) < 0)
      if (!checkedNames.length && !pendingNames.length) { toast('暂无数据'); return }
      const text = '已打卡（' + checkedNames.length + '）：\n' + checkedNames.join('\n') +
        '\n\n未打卡（' + pendingNames.length + '）：\n' + pendingNames.join('\n')
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => toast('已复制名单（含未打卡）'))
      else toast('当前浏览器不支持自动复制')
    }
    $$('[data-toggle-checkin]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.toggleCheckin
        const index = selectedCheckinIds.indexOf(id)
        if (index >= 0) selectedCheckinIds.splice(index, 1)
        else selectedCheckinIds.push(id)
        render()
      }
    })
    $$('[data-edit-checkin]').forEach((btn) => { btn.onclick = () => openEditCheckin(btn.dataset.editCheckin) })
    $$('[data-clear-checkin]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确定清除这条打卡记录？')) return
        const id = btn.dataset.clearCheckin
        selectedCheckinIds = selectedCheckinIds.filter((item) => item !== id)
        removeCheckins([id])
        render()
      }
    })
  }

  function pageAdminSettings() {
    const m = getModules()
    return shell('设置',
      '<div class="panel"><div class="settings-list">' +
      '<div class="switch-row"><input class="module-title" id="modQueryTitle" value="' + esc(m.queryTitle || '信息查询') + '" /><input id="modQuery" type="checkbox" ' + (m.query ? 'checked' : '') + ' /></div>' +
      '<div class="switch-row"><input class="module-title" id="modCheckinTitle" value="' + esc(m.checkinTitle || '视频打卡') + '" /><input id="modCheckin" type="checkbox" ' + (m.checkin ? 'checked' : '') + ' /></div>' +
      '</div><div class="panel-top"><button class="btn" id="saveModules">保存</button></div></div>')
  }

  function bindAdminSettings() {
    $('#saveModules').onclick = () => {
      const modules = {
        query: $('#modQuery').checked,
        checkin: $('#modCheckin').checked,
        queryTitle: $('#modQueryTitle').value.trim() || '信息查询',
        checkinTitle: $('#modCheckinTitle').value.trim() || '视频打卡'
      }
      save(K.modules, modules)
      toast('设置已保存')
    }
  }

  function bindPreview() {
    $$('[data-preview]').forEach((img) => {
      img.onclick = () => {
        const box = document.createElement('div')
        box.className = 'lightbox'
        box.innerHTML = '<img src="' + esc(img.dataset.preview) + '" />'
        box.onclick = () => box.remove()
        document.body.appendChild(box)
      }
    })
  }

  function bindRoute(name) {
    const map = {
      query: bindQuery,
      checkin: bindCheckin,
      'admin/gate': bindGate,
      'admin/info': bindAdminInfo,
      'admin/scores': bindAdminScores,
      'admin/checkin': bindAdminCheckin,
      'admin/settings': bindAdminSettings
    }
    if (map[name]) map[name]()
  }

  function render() {
    const name = route()
    if (name.indexOf('admin') === 0 && name !== 'admin/gate' && !isAdmin()) { window.location.href = '/admin'; return }
    const pages = {
      home: pageHome,
      query: pageQuery,
      checkin: pageCheckin,
      'admin/gate': pageGate,
      admin: pageAdmin,
      'admin/info': pageAdminInfo,
      'admin/scores': pageAdminScores,
      'admin/checkin': pageAdminCheckin,
      'admin/settings': pageAdminSettings
    }
    app.innerHTML = (pages[name] || pageHome)()
    bindRoute(name)
    window.scrollTo(0, 0)
  }

  document.addEventListener('click', (event) => {
    const goEl = event.target.closest('[data-go]')
    if (goEl) { go(goEl.dataset.go); return }
    if (event.target.closest('[data-back]')) goBack()
  })

  window.addEventListener('hashchange', () => {
    syncNavStack()
    render()
  })

  loadState().then(() => render()).catch((err) => {
    console.error(err)
    app.innerHTML = shell('数据加载失败', '<div class="card"><div class="empty">无法读取本地数据文件，请先运行 start.bat 启动网页服务。</div></div>')
  })
})()
