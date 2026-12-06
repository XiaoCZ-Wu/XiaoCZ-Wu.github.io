(function () {
  const app = document.getElementById('app')
  const DATA = window.SKY_DATA || { names: [], records: [], scores: [] }
  const K = {
    info: 'sky2605_info',
    scores: 'sky2605_scores',
    checkin: 'sky2605_checkin',
    modules: 'sky2605_modules',
    admin: 'sky2605_admin'
  }
  const CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+-=[]{}|;:,.<>?'
  let editingRecordId = ''

  function $(selector, root) {
    return (root || document).querySelector(selector)
  }

  function $$(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector))
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch])
  }

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key)
      return raw ? JSON.parse(raw) : fallback
    } catch (err) {
      return fallback
    }
  }

  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch (err) {}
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

  function pad2(value) {
    return value < 10 ? '0' + value : String(value)
  }

  function formatDate(timestamp) {
    const d = new Date(timestamp || Date.now())
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }

  function formatDateTime(timestamp) {
    const d = new Date(timestamp || Date.now())
    return formatDate(timestamp) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  }

  function todayStr() {
    const d = new Date()
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
  }

  function todayPassword() {
    const dateStr = todayStr()
    let h = 2166136261
    for (let i = 0; i < dateStr.length; i++) {
      h ^= dateStr.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
    }
    let x = h || 1
    let result = ''
    for (let i = 0; i < 100; i++) {
      x ^= x << 13
      x >>>= 0
      x ^= x >>> 17
      x ^= x << 5
      x >>>= 0
      result += CHARSET[x % CHARSET.length]
    }
    return result
  }

  function getRecords() {
    let records = load(K.info, null)
    if (!records) {
      records = (DATA.records || []).map((item, index) => ({
        id: item.id || ('r' + (index + 1)),
        name: item.name,
        studentId: item.studentId,
        images: item.images || [],
        createdAt: item.createdAt || Date.now()
      }))
      save(K.info, records)
    }
    return records
  }

  function getScores() {
    return load(K.scores, DATA.scores || [])
  }

  function getCheckins() {
    return load(K.checkin, [])
  }

  function getModules() {
    return load(K.modules, { query: true, checkin: true })
  }

  function isAdmin() {
    return sessionStorage.getItem(K.admin) === '1'
  }

  function route() {
    return (location.hash || '#/home').replace(/^#\/?/, '') || 'home'
  }

  function go(path) {
    location.hash = '#/' + path
  }

  function shell(inner, showBack) {
    const back = showBack === false ? '' : '<button class="back" data-back>← 返回</button>'
    return '<div class="shell"><div class="topbar"><div class="brand"><span class="brand-mark">26</span>2605 工具箱</div>' + back + '</div>' + inner + '</div>'
  }

  function toolCard(path, title, desc) {
    return '<div class="tool-card" data-go="' + esc(path) + '"><div><h3>' + esc(title) + '</h3><p>' + esc(desc) + '</p></div><span class="arrow">›</span></div>'
  }

  function pageHome() {
    const modules = getModules()
    return shell(
      '<div class="hero"><h1>2605 工具箱</h1><p>信息查询、视频打卡与后台管理</p></div>' +
      '<div class="grid">' +
      (modules.query ? toolCard('query', '信息查询', '按姓名和学号查询成绩与答题卡') : '') +
      (modules.checkin ? toolCard('checkin', '视频打卡', '观看视频后完成每日打卡') : '') +
      toolCard('admin/gate', '开发者入口', '管理信息、成绩与打卡记录') +
      '</div>',
      false
    )
  }

  function renderQueryResult(name, studentId) {
    const box = $('#qResult')
    const record = getRecords().find((item) => item.name === name && item.studentId === studentId)
    if (!record) {
      box.innerHTML = '<div class="empty">未找到该同学，请确认姓名和学号</div>'
      return
    }

    const scores = getScores().filter((item) => item.studentId === record.studentId)
    const scoreHtml = scores.length
      ? '<table class="score-table"><thead><tr><th>科目</th><th>成绩</th></tr></thead><tbody>' +
        scores.map((item) => '<tr><td>' + esc(item.subject) + '</td><td>' + esc(item.score) + '</td></tr>').join('') +
        '</tbody></table>'
      : '<div class="empty">暂无成绩信息</div>'

    const imageHtml = record.images && record.images.length
      ? '<div class="image-grid">' + record.images.map((src) =>
          '<img src="' + esc(encodeURI(src)) + '" data-preview="' + esc(src) + '" alt="答题卡" />'
        ).join('') + '</div>'
      : '<div class="empty">暂无答题卡图片</div>'

    box.innerHTML =
      '<section class="card"><div class="result-head"><div class="result-name">' + esc(record.name) + '</div><span class="badge">' + esc(record.studentId) + '</span></div>' +
      '<h3>科目成绩</h3>' + scoreHtml + '<h3>答题卡图片</h3>' + imageHtml + '</section>'
    bindPreview()
  }

  function pageQuery() {
    return shell(
      '<section class="card"><h2>信息查询</h2>' +
      '<label>姓名<input id="qName" type="text" placeholder="请输入姓名" /></label>' +
      '<label>学号<input id="qSid" type="text" placeholder="请输入学号" /></label>' +
      '<div class="actions"><button class="btn" id="qBtn">查询</button><button class="btn btn-ghost" id="qClear">清空</button></div>' +
      '</section><div id="qResult"></div>'
    )
  }

  function bindQuery() {
    $('#qBtn').onclick = () => {
      const name = $('#qName').value.trim()
      const studentId = $('#qSid').value.trim().toUpperCase()
      if (!name || !studentId) {
        toast('请填写姓名和学号')
        return
      }
      renderQueryResult(name, studentId)
    }
    $('#qClear').onclick = () => {
      $('#qName').value = ''
      $('#qSid').value = ''
      $('#qResult').innerHTML = ''
    }
  }

  function pageCheckin() {
    const checked = getCheckins().map((item) => item.name)
    const options = (DATA.names || []).map((name) =>
      '<option value="' + esc(name) + '"' + (checked.indexOf(name) >= 0 ? ' disabled' : '') + '>' + esc(name) + (checked.indexOf(name) >= 0 ? '（已完成）' : '') + '</option>'
    ).join('')
    return shell(
      '<section class="card"><h2>视频打卡</h2><div class="notice">请完整观看视频至 95% 以上，拖动进度条无效。</div>' +
      '<div class="video-wrap"><video id="checkinVideo" src="' + encodeURI('videos/视频.mp4') + '" controls playsinline preload="metadata"></video></div>' +
      '<div class="progress-head"><span>观看进度</span><span id="progressLabel">0%</span></div>' +
      '<div class="progress-bar"><div class="progress-fill" id="progressFill"></div></div>' +
      '<div class="progress-tip" id="progressTip">请完整观看视频</div></section>' +
      '<section class="card"><h2>提交打卡</h2><label>选择姓名<select id="nameSelect"><option value="">点击选择姓名</option>' + options + '</select></label>' +
      '<button class="btn" id="submitCheckin" disabled>提交打卡</button></section>'
    )
  }

  function bindCheckin() {
    const video = $('#checkinVideo')
    const fill = $('#progressFill')
    const label = $('#progressLabel')
    const tip = $('#progressTip')
    const select = $('#nameSelect')
    const submit = $('#submitCheckin')
    let maxProgress = 0
    let lastTime = 0
    let watched = false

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
      const current = video.currentTime || 0
      const progress = Math.min(100, Math.floor((current / video.duration) * 100))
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
      if (video.currentTime > allowed + 1) {
        video.currentTime = allowed
        toast('不可拖动进度条')
      }
    })

    video.addEventListener('ended', markWatched)

    select.addEventListener('change', () => {
      submit.disabled = !watched || !select.value
    })

    submit.onclick = () => {
      const name = select.value
      if (!name || !watched) return
      const records = getCheckins()
      if (records.some((item) => item.name === name)) {
        toast('该姓名已完成打卡')
        return
      }
      records.push({ id: 'c' + Date.now(), name: name, createdAt: Date.now() })
      save(K.checkin, records)
      toast('打卡成功')
      submit.disabled = true
      select.disabled = true
      const option = Array.prototype.find.call(select.options, (item) => item.value === name)
      if (option) option.textContent = name + '（已完成）'
    }
  }

  function pageGate() {
    return shell(
      '<section class="card"><h2>开发者入口</h2><p class="muted">请输入当日管理口令。</p>' +
      '<label>管理口令<input id="gatePwd" type="password" placeholder="请输入口令" /></label>' +
      '<button class="btn" id="gateBtn">进入管理后台</button></section>'
    )
  }

  function bindGate() {
    $('#gateBtn').onclick = () => {
      const value = $('#gatePwd').value.trim()
      if (!value) {
        toast('请输入口令')
        return
      }
      if (value === todayPassword()) {
        sessionStorage.setItem(K.admin, '1')
        go('admin')
      } else {
        toast('口令错误')
      }
    }
  }

  function pageAdmin() {
    return shell(
      '<div class="hero"><h1>管理后台</h1><p>信息、成绩、打卡与首页设置</p></div>' +
      '<div class="grid">' +
      toolCard('admin/info', '信息查询管理', '新增、修改学生信息与图片') +
      toolCard('admin/scores', '成绩导入', '批量导入科目与成绩') +
      toolCard('admin/checkin', '打卡记录', '查看与清除打卡记录') +
      toolCard('admin/settings', '首页设置', '显示或隐藏首页模块') +
      '</div>'
    )
  }

  function pageAdminInfo() {
    const records = getRecords()
    return shell(
      '<section class="card"><h2>信息查询管理</h2>' +
      '<div class="notice">图片资源位于 2605/images 文件夹，网页端按文件名中的学号匹配。</div>' +
      '<h3 id="recordFormTitle">新增信息</h3>' +
      '<label>姓名<input id="rName" type="text" placeholder="请输入姓名" /></label>' +
      '<label>学号<input id="rSid" type="text" placeholder="请输入学号" /></label>' +
      '<div class="actions"><button class="btn" id="saveRecord">保存</button><button class="btn btn-ghost" id="resetRecord">重置</button></div>' +
      '<h3>全部信息（' + records.length + '）</h3><div class="list">' +
      (records.length ? records.map((item) =>
        '<div class="list-item"><div class="list-main"><strong>' + esc(item.name) + '</strong><span>' + esc(item.studentId) + ' · ' + ((item.images || []).length) + ' 张 · ' + formatDate(item.createdAt) + '</span></div>' +
        '<div class="row-actions"><button class="btn btn-small btn-ghost" data-edit="' + esc(item.id) + '">修改</button>' +
        '<button class="btn btn-small btn-danger" data-del="' + esc(item.id) + '">删除</button></div></div>'
      ).join('') : '<div class="empty">暂无信息</div>') +
      '</div></section>'
    )
  }

  function bindAdminInfo() {
    function resetForm() {
      editingRecordId = ''
      $('#rName').value = ''
      $('#rSid').value = ''
      $('#recordFormTitle').textContent = '新增信息'
    }

    $('#resetRecord').onclick = resetForm
    $('#saveRecord').onclick = () => {
      const name = $('#rName').value.trim()
      const studentId = $('#rSid').value.trim().toUpperCase()
      if (!name || !/^[A-Z0-9_-]{4,32}$/.test(studentId)) {
        toast('请填写正确的姓名和学号')
        return
      }
      const records = getRecords()
      if (editingRecordId) {
        const item = records.find((r) => r.id === editingRecordId)
        if (item) {
          item.name = name
          item.studentId = studentId
        }
      } else {
        if (records.some((r) => r.studentId === studentId)) {
          toast('该学号已存在')
          return
        }
        records.push({ id: 'r' + Date.now(), name, studentId, images: [], createdAt: Date.now() })
      }
      save(K.info, records)
      toast('已保存')
      resetForm()
      render()
    }

    $$('[data-edit]').forEach((btn) => {
      btn.onclick = () => {
        const item = getRecords().find((r) => r.id === btn.dataset.edit)
        if (!item) return
        editingRecordId = item.id
        $('#rName').value = item.name
        $('#rSid').value = item.studentId
        $('#recordFormTitle').textContent = '修改信息'
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    })

    $$('[data-del]').forEach((btn) => {
      btn.onclick = () => {
        if (!confirm('确定删除这条信息？')) return
        save(K.info, getRecords().filter((r) => r.id !== btn.dataset.del))
        render()
      }
    })
  }

  function parseScoreText(text) {
    const rows = []
    String(text || '').split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let parts = trimmed.split(/[\t,，]/).map((part) => part.trim())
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

  function pageAdminScores() {
    const scores = getScores()
    return shell(
      '<section class="card"><h2>成绩导入</h2><div class="notice">从 Excel 复制三列数据：学号、科目、分数。每行一条，列之间用 Tab 或逗号分隔。</div>' +
      '<label>成绩数据<textarea id="scoreText" placeholder="2615110501  数学  95"></textarea></label>' +
      '<div class="actions"><button class="btn" id="importScores">导入成绩</button></div>' +
      '<h3>当前成绩（' + scores.length + '）</h3>' +
      (scores.length ? '<table class="score-table"><thead><tr><th>学号</th><th>科目</th><th>成绩</th></tr></thead><tbody>' +
        scores.map((item) => '<tr><td>' + esc(item.studentId) + '</td><td>' + esc(item.subject) + '</td><td>' + esc(item.score) + '</td></tr>').join('') +
        '</tbody></table>' : '<div class="empty">暂无成绩</div>') +
      '</section>'
    )
  }

  function bindAdminScores() {
    $('#importScores').onclick = () => {
      const rows = parseScoreText($('#scoreText').value)
      if (!rows.length) {
        toast('没有可导入的数据')
        return
      }
      const scores = getScores()
      const map = new Map()
      scores.forEach((item) => map.set(item.studentId + '|' + item.subject, item))
      let added = 0
      let updated = 0
      rows.forEach((row) => {
        const key = row.studentId + '|' + row.subject
        if (map.has(key)) {
          Object.assign(map.get(key), { score: row.score, updatedAt: Date.now() })
          updated++
        } else {
          const item = { studentId: row.studentId, subject: row.subject, score: row.score, createdAt: Date.now(), updatedAt: Date.now() }
          map.set(key, item)
          scores.push(item)
          added++
        }
      })
      save(K.scores, scores)
      toast('新增 ' + added + ' 条，更新 ' + updated + ' 条')
      render()
    }
  }

  function pageAdminCheckin() {
    const records = getCheckins().slice().sort((a, b) => b.createdAt - a.createdAt)
    return shell(
      '<section class="card"><h2>打卡记录（' + records.length + '）</h2>' +
      '<div class="actions"><button class="btn btn-danger" id="clearCheckins">清空全部</button></div>' +
      '<h3>记录列表</h3><div class="list">' +
      (records.length ? records.map((item) =>
        '<div class="list-item"><div class="list-main"><strong>' + esc(item.name) + '</strong><span>' + formatDateTime(item.createdAt) + '</span></div>' +
        '<button class="btn btn-small btn-ghost" data-del-checkin="' + esc(item.id) + '">删除</button></div>'
      ).join('') : '<div class="empty">暂无打卡记录</div>') +
      '</div></section>'
    )
  }

  function bindAdminCheckin() {
    $('#clearCheckins').onclick = () => {
      if (!confirm('确定清空全部打卡记录？')) return
      save(K.checkin, [])
      render()
    }
    $$('[data-del-checkin]').forEach((btn) => {
      btn.onclick = () => {
        save(K.checkin, getCheckins().filter((item) => item.id !== btn.dataset.delCheckin))
        render()
      }
    })
  }

  function pageAdminSettings() {
    const modules = getModules()
    return shell(
      '<section class="card"><h2>首页设置</h2>' +
      '<label class="list-item"><span class="list-main"><strong>信息查询</strong><span>在首页显示信息查询入口</span></span><input id="modQuery" type="checkbox" style="width:auto;margin:0" ' + (modules.query ? 'checked' : '') + ' /></label>' +
      '<label class="list-item"><span class="list-main"><strong>视频打卡</strong><span>在首页显示视频打卡入口</span></span><input id="modCheckin" type="checkbox" style="width:auto;margin:0" ' + (modules.checkin ? 'checked' : '') + ' /></label>' +
      '<div class="actions"><button class="btn" id="saveModules">保存设置</button></div></section>'
    )
  }

  function bindAdminSettings() {
    $('#saveModules').onclick = () => {
      save(K.modules, { query: $('#modQuery').checked, checkin: $('#modCheckin').checked })
      toast('设置已保存')
    }
  }

  function bindPreview() {
    $$('[data-preview]').forEach((img) => {
      img.onclick = () => {
        const box = document.createElement('div')
        box.className = 'lightbox'
        box.innerHTML = '<img src="' + esc(encodeURI(img.dataset.preview)) + '" alt="预览" />'
        box.onclick = () => box.remove()
        document.body.appendChild(box)
      }
    })
  }

  function bindRoute(routeName) {
    const handlers = {
      query: bindQuery,
      checkin: bindCheckin,
      'admin/gate': bindGate,
      'admin/info': bindAdminInfo,
      'admin/scores': bindAdminScores,
      'admin/checkin': bindAdminCheckin,
      'admin/settings': bindAdminSettings
    }
    if (handlers[routeName]) handlers[routeName]()
  }

  function render() {
    const routeName = route()
    if (routeName.indexOf('admin') === 0 && routeName !== 'admin/gate' && !isAdmin()) {
      go('admin/gate')
      return
    }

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
    app.innerHTML = (pages[routeName] || pageHome)()
    bindRoute(routeName)
    window.scrollTo(0, 0)
  }

  document.addEventListener('click', (event) => {
    const goEl = event.target.closest('[data-go]')
    if (goEl) {
      go(goEl.dataset.go)
      return
    }
    if (event.target.closest('[data-back]')) {
      if (history.length > 1) history.back()
      else go('home')
    }
  })

  window.addEventListener('hashchange', render)
  render()
})()
