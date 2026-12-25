// Admin dashboard SPA (served only after Hack Club Auth or Slack code sign-in).
(function () {
  const root = document.documentElement
  const saved = localStorage.getItem('xmas-theme')
  if (saved === 'light' || saved === 'dark') root.dataset.theme = saved
  const themeBtn = document.getElementById('theme-toggle')
  const themeIcon = document.getElementById('theme-icon')
  function darkNow() {
    if (root.dataset.theme === 'dark') return true
    if (root.dataset.theme === 'light') return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }
  function paintTheme() {
    if (themeIcon) themeIcon.textContent = darkNow() ? '☀' : '☾'
  }
  paintTheme()
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const next = darkNow() ? 'light' : 'dark'
      root.dataset.theme = next
      localStorage.setItem('xmas-theme', next)
      paintTheme()
    })
  }

  // --- Cachet profiles -----------------------------------------------------
  // Profile info comes from /users/<slack-id>; avatars come from
  // /users/<slack-id>/r (Cachet redirects that to the Slack avatar).
  const CACHET_USERS = 'https://cachet.hackclub.com/users/'
  const PROFILE_TTL_MS = 6 * 60 * 60 * 1000
  const PROFILE_STORE_KEY = 'xmas-cachet-profiles'
  const SLACK_ID_RE = /^[UW][A-Z0-9]{8,}$/
  const profileCache = new Map()
  const profilePending = new Map()
  const profileQueue = []
  let profileActive = 0
  let profileSaveTimer = null

  function avatarUrl(id) {
    return id ? CACHET_USERS + encodeURIComponent(id) + '/r' : ''
  }
  function loadSavedProfiles() {
    try {
      const raw = localStorage.getItem(PROFILE_STORE_KEY)
      if (!raw) return
      const saved = JSON.parse(raw)
      if (!saved || saved.expires < Date.now() || !saved.data) return
      for (const [id, p] of Object.entries(saved.data)) if (p) profileCache.set(id, p)
    } catch (err) {}
  }
  function saveProfilesSoon() {
    if (profileSaveTimer) return
    profileSaveTimer = setTimeout(() => {
      profileSaveTimer = null
      try {
        const data = {}
        let n = 0
        for (const [id, p] of profileCache) {
          if (!p || n >= 600) continue
          data[id] = p
          n++
        }
        localStorage.setItem(PROFILE_STORE_KEY, JSON.stringify({ expires: Date.now() + PROFILE_TTL_MS, data }))
      } catch (err) {}
    }, 400)
  }
  function profileName(p, fallback) {
    if (!p) return fallback || ''
    return p.displayName || p.realName || fallback || ''
  }
  function profileMeta(p, id) {
    if (!p) return id || ''
    const parts = []
    if (p.realName && p.realName !== p.displayName) parts.push(p.realName)
    if (p.pronouns) parts.push(p.pronouns)
    if (id) parts.push(id)
    return parts.join(' · ')
  }
  function applyProfile(id, p) {
    if (!SLACK_ID_RE.test(id)) return
    document.querySelectorAll(`[data-pname="${id}"]`).forEach((el) => {
      const text = profileName(p, el.dataset.fallback || el.textContent || id)
      if (text) el.textContent = text
    })
    document.querySelectorAll(`[data-pmeta="${id}"]`).forEach((el) => {
      el.textContent = profileMeta(p, id)
    })
  }
  function pumpProfiles() {
    while (profileActive < 8 && profileQueue.length > 0) {
      const job = profileQueue.shift()
      profileActive++
      ;(async () => {
        let p = null
        try {
          const ctrl = new AbortController()
          const timer = setTimeout(() => ctrl.abort(), 6000)
          const res = await fetch(CACHET_USERS + encodeURIComponent(job.id), { signal: ctrl.signal })
          clearTimeout(timer)
          if (res.ok) {
            const j = await res.json()
            if (j && typeof j === 'object') {
              p = {
                displayName: String(j.displayName || ''),
                realName: String(j.realName || ''),
                pronouns: String(j.pronouns || ''),
              }
            }
          }
        } catch (err) {
          p = null
        }
        job.id && profileCache.set(job.id, p)
        if (p) saveProfilesSoon()
        applyProfile(job.id, p)
        job.waiters.forEach((fn) => { try { fn(p) } catch (err) {} })
      })().finally(() => {
        profileActive--
        pumpProfiles()
      })
    }
  }
  function loadProfile(id) {
    if (!id || !SLACK_ID_RE.test(id)) return Promise.resolve(null)
    if (profileCache.has(id)) {
      const p = profileCache.get(id)
      applyProfile(id, p)
      return Promise.resolve(p)
    }
    if (profilePending.has(id)) return profilePending.get(id)
    const promise = new Promise((resolve) => {
      profileQueue.push({ id, waiters: [resolve] })
      pumpProfiles()
    }).then((p) => {
      profilePending.delete(id)
      applyProfile(id, p)
      return p
    })
    profilePending.set(id, promise)
    return promise
  }
  function loadProfiles(ids) {
    const unique = [...new Set((ids || []).filter((id) => id && SLACK_ID_RE.test(id)))]
    unique.forEach((id) => { loadProfile(id) })
  }
  function hydrateVisibleProfiles() {
    const d = state.data
    if (!d) return
    const ids = new Set()
    if (d.user && d.user.userId) ids.add(d.user.userId)
    if (state.section === 'people') {
      for (const p of filteredPeople(d).slice(0, ROW_CAP)) ids.add(p.user_id)
    } else if (state.section === 'notes') {
      for (const n of filteredNotes(d).slice(0, ROW_CAP)) {
        ids.add(n.sender_id)
        ids.add(n.recipient_id)
      }
    } else if (state.section === 'deliveries') {
      for (const n of (d.deliveries || {}).recent || []) {
        ids.add(n.recipient_id)
        if (!n.anonymous) ids.add(n.sender_id)
      }
    } else if (state.section === 'cards') {
      for (const g of (d.cards || {}).recent || []) ids.add(g.user_id)
    } else if (state.section === 'bulk') {
      for (const g of d.bulkGroups || []) ids.add(g.sender_id)
    } else if (state.section === 'activity') {
      for (const a of d.audit || []) if (a.actor_id) ids.add(a.actor_id)
    }
    loadProfiles([...ids])
  }
  loadSavedProfiles()
  document.addEventListener('error', (e) => {
    const el = e.target
    if (el && el.tagName === 'IMG' && el.classList.contains('avatar-img')) el.classList.add('broken')
  }, true)

  const SECTION_META = {
    overview: ['Overview', 'A quiet snapshot of the whole event.'],
    notes: ['Notes', 'Every note, newest first. Approve, reject or retract.'],
    deliveries: ['Deliveries', 'The Christmas Day send: what landed, what is waiting, what failed.'],
    cards: ['Cards', 'Printed PDF cards generated from the public card maker.'],
    bulk: ['Bulk notes', 'Grouped private-access sends. Each group approves or rejects together.'],
    people: ['People', 'Who is taking part, who is banned, and who can see what.'],
    settings: ['Settings', 'Schedule, what people can do, limits and Hack Club AI review.'],
    wrapped: ['Wrapped', 'The goodbye slideshow: release it, and change its words and credits.'],
    activity: ['Activity', 'Recent admin actions and the bot debug log.'],
    backups: ['Backups', 'Download a full export or CSV slices. Orchard also backs up Postgres daily.'],
    orchard: ['Orchard', 'Runtime and deployment stats for this Orchard app.'],
  }

  // Search covers every row; only this many are drawn so typing stays quick.
  const ROW_CAP = 500
  function capNote(total) {
    return total > ROW_CAP ? `<p class="muted small">Showing the first ${num(ROW_CAP)} of ${num(total)}. Search to narrow the list.</p>` : ''
  }

  const state = {
    data: null,
    section: 'overview',
    notesQuery: '',
    notesStatus: '',
    peopleQuery: '',
    busy: false,
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  }
  function num(n) {
    return new Intl.NumberFormat('en-GB').format(Number(n || 0))
  }
  function fmtDate(iso) {
    if (!iso) return '—'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return String(iso)
    return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  }
  function fmtDay(iso) {
    if (!iso) return '—'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return String(iso)
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  }
  function fmtUptime(seconds) {
    const s = Number(seconds || 0)
    if (s < 60) return s + 's'
    const m = Math.floor(s / 60)
    if (m < 60) return m + 'm'
    const h = Math.floor(m / 60)
    if (h < 24) return h + 'h ' + (m % 60) + 'm'
    return Math.floor(h / 24) + 'd ' + (h % 24) + 'h'
  }
  function isoToLocalInput(iso) {
    const d = new Date(iso)
    if (!iso || Number.isNaN(d.getTime())) return ''
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  function statusInfo(status) {
    switch (status) {
      case 'pending': return ['Pending', 'badge-amber']
      case 'approved': return ['Approved', 'badge-green']
      case 'sent': return ['Delivered', 'badge-green']
      case 'rejected': return ['Rejected', 'badge-red']
      case 'held': return ['Held', 'badge']
      case 'withdrawn': return ['Withdrawn', 'badge']
      case 'cancelled': return ['Cancelled', 'badge']
      default: return [status || '—', 'badge']
    }
  }
  function statusBadge(status) {
    const [label, cls] = statusInfo(status)
    return `<span class="badge ${cls}">${esc(label)}</span>`
  }
  function bulkBadge(status) {
    switch (status) {
      case 'pending_review': return '<span class="badge badge-amber">Waiting for review</span>'
      case 'approved': return '<span class="badge badge-green">Approved</span>'
      case 'rejected': return '<span class="badge badge-red">Rejected</span>'
      case 'submitting': return '<span class="badge badge-amber">Sending…</span>'
      case 'failed': return '<span class="badge badge-red">Failed</span>'
      default: return `<span class="badge">${esc(status)}</span>`
    }
  }
  function aiBadge(n) {
    if (!n || n.ai_score == null || !n.ai_decision) return '<span class="muted small">—</span>'
    const dec = n.ai_decision
    const cls = dec === 'approved' ? 'badge-green' : dec === 'rejected' ? 'badge-red' : dec === 'returned' ? 'badge' : 'badge-blue'
    const label = dec === 'approved' ? 'auto-approved' : dec === 'rejected' ? 'auto-rejected' : dec === 'returned' ? 'returned' : 'flagged'
    return `<span class="badge badge-ai" title="${esc(n.ai_note || '')}">🤖 Hack Club AI ${esc(n.ai_score)}/10 · ${esc(label)}</span>`
  }
  function noteAi(n) {
    if (!n || n.ai_score == null) return null
    return n
  }
  function bulkAi(data, gid) {
    const n = (data.notes || []).find((x) => x.bulk_group === gid && x.ai_score != null)
    return n || null
  }

  function toast(msg, isError) {
    const rootEl = document.getElementById('toast-root')
    const el = document.createElement('div')
    el.className = 'toast' + (isError ? ' error' : '')
    el.textContent = msg
    rootEl.appendChild(el)
    setTimeout(() => el.remove(), 3200)
  }

  async function api(url, opts) {
    const res = await fetch(url, { credentials: 'same-origin', ...opts })
    if (res.redirected && new URL(res.url).pathname !== '/admin') {
      window.location.href = '/login?next=/admin'
      throw new Error('Not signed in')
    }
    if (res.status === 401) {
      window.location.href = '/login?next=/admin'
      throw new Error('Not signed in')
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) throw new Error(data.error || 'Request failed (' + res.status + ')')
    return data
  }
  async function post(url, body) {
    return api(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    })
  }

  const modalRoot = document.getElementById('modal-root')
  function closeModal() {
    modalRoot.classList.add('hidden')
    modalRoot.innerHTML = ''
  }
  function openModal(opts) {
    const actions = (opts.actions || [])
      .map((a, i) => `<button type="button" class="btn ${a.cls || 'btn-secondary'}" data-modal-action="${i}">${esc(a.label)}</button>`)
      .join('')
    modalRoot.innerHTML = `<div class="modal-card" role="document">
      <div class="modal-head"><h2>${esc(opts.title || '')}</h2><button type="button" class="modal-close" data-modal-close aria-label="Close">×</button></div>
      <div class="modal-body">${opts.html || ''}</div>
      ${actions ? `<div class="modal-actions">${actions}</div>` : ''}
    </div>`
    modalRoot.classList.remove('hidden')
    const card = modalRoot.querySelector('.modal-card')
    modalRoot.querySelectorAll('[data-modal-close]').forEach((b) => b.addEventListener('click', closeModal))
    ;(opts.actions || []).forEach((a, i) => {
      const btn = card.querySelector(`[data-modal-action="${i}"]`)
      if (btn) btn.addEventListener('click', () => a.onClick && a.onClick(card))
    })
    modalRoot.onclick = (e) => { if (e.target === modalRoot) closeModal() }
    if (opts.onMount) opts.onMount(card)
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal() })

  async function loadData() {
    try {
      const res = await fetch('/admin/api/data', { credentials: 'same-origin', cache: 'no-store' })
      if (res.redirected && new URL(res.url).pathname !== '/admin') {
        window.location.href = '/login?next=/admin'
        return false
      }
      if (!res.ok) throw new Error('http ' + res.status)
      state.data = await res.json()
      render()
      return true
    } catch (err) {
      document.getElementById('content').innerHTML = `<div class="card panel"><h2>Couldn't load the dashboard</h2><p class="muted">${esc(err.message || String(err))}</p><button class="btn btn-secondary" id="reload-btn" type="button">Try again</button></div>`
      // No inline handler: the page's content security policy blocks them.
      document.getElementById('reload-btn').addEventListener('click', () => location.reload())
      return false
    }
  }
  async function reload() {
    await loadData()
  }

  function renderHeader() {
    const [title, desc] = SECTION_META[state.section] || SECTION_META.overview
    document.getElementById('section-title').textContent = title
    document.getElementById('section-desc').textContent = desc
    document.querySelectorAll('#side-nav .nav-item').forEach((b) => {
      b.classList.toggle('active', b.dataset.section === state.section)
    })
    // On phones the tab strip scrolls horizontally; keep the active tab in
    // view when a section is chosen from elsewhere (deep links, overview
    // buttons) or the strip was left scrolled.
    const activeTab = document.querySelector('#side-nav .nav-item.active')
    if (activeTab && activeTab.scrollIntoView) activeTab.scrollIntoView({ block: 'nearest', inline: 'center' })
    if (state.data && state.data.user) {
      const u = state.data.user
      const baseRole = u.isOwner ? 'Owner' : 'Admin'
      const avatar = document.getElementById('user-avatar')
      if (avatar && u.userId) {
        avatar.classList.remove('broken')
        if (avatar.getAttribute('src') !== avatarUrl(u.userId)) avatar.src = avatarUrl(u.userId)
      }
      document.getElementById('user-name').textContent = u.label || u.userId
      document.getElementById('user-role').textContent = baseRole
      loadProfile(u.userId).then((p) => {
        if (!p || !state.data || !state.data.user || state.data.user.userId !== u.userId) return
        const nameEl = document.getElementById('user-name')
        const roleEl = document.getElementById('user-role')
        if (nameEl) nameEl.textContent = profileName(p, u.label || u.userId)
        if (roleEl) roleEl.textContent = [p.pronouns, baseRole].filter(Boolean).join(' · ')
      })
    }
  }

  function render() {
    renderHeader()
    const c = document.getElementById('content')
    const d = state.data
    if (!d) return
    if (state.section === 'overview') c.innerHTML = viewOverview(d)
    else if (state.section === 'notes') { c.innerHTML = viewNotes(d); bindNotes() }
    else if (state.section === 'deliveries') { c.innerHTML = viewDeliveries(d); bindDeliveries() }
    else if (state.section === 'cards') { c.innerHTML = viewCards(d); bindCards() }
    else if (state.section === 'bulk') { c.innerHTML = viewBulk(d); bindBulk() }
    else if (state.section === 'people') { c.innerHTML = viewPeople(d); bindPeople() }
    else if (state.section === 'settings') { c.innerHTML = viewSettings(d); bindSettings() }
    else if (state.section === 'wrapped') { c.innerHTML = viewWrapped(d); bindWrapped(d) }
    else if (state.section === 'activity') c.innerHTML = viewActivity(d)
    else if (state.section === 'backups') c.innerHTML = viewBackups(d)
    else if (state.section === 'orchard') c.innerHTML = viewOrchard(d)
    hydrateVisibleProfiles()
  }

  function slackPermalink(channel, ts) {
    if (!channel || !ts) return ''
    const clean = String(ts).replace(/\./g, '')
    if (!/^\d+$/.test(clean)) return ''
    return `https://hackclub.slack.com/archives/${encodeURIComponent(channel)}/p${clean}`
  }

  function noteSlackLinks(n, d) {
    const channels = (d && d.channels) || {}
    const out = []
    const review = slackPermalink(n.review_channel || channels.review, n.review_ts)
    if (review) out.push(`<a href="${esc(review)}" target="_blank" rel="noopener">Slack card ↗</a>`)
    const feed = slackPermalink(channels.help, n.feed_ts)
    if (feed) out.push(`<a href="${esc(feed)}" target="_blank" rel="noopener">#xmas-notes line ↗</a>`)
    return out.join('<span class="muted"> · </span>')
  }

  function summaryKv(rows) {
    return `<div class="kv-list">${rows.map(([k, v]) => `<div class="k">${esc(k)}</div><div class="v">${v}</div>`).join('')}</div>`
  }

  function detailNoteList(notes, emptyText) {
    const all = notes || []
    if (all.length === 0) return `<div class="empty-state">${esc(emptyText || 'Nothing here.')}</div>`
    const rows = all.slice(0, 40).map((n) => {
      const links = noteSlackLinks(n, state.data)
      const sender = n.sender_label || n.sender_id
      const recipient = n.recipient_label || n.recipient_id
      const when = n.sent_at
        ? ` · sent ${esc(fmtDate(n.sent_at))}`
        : n.send_at && n.status === 'approved'
          ? ` · due ${esc(fmtDate(n.send_at))}`
          : ''
      const thanked = n.thanked_at ? ` · 💜 ${esc(fmtDate(n.thanked_at))}` : ''
      return `<div class="detail-row">
        <div class="detail-row-main">
          <div class="detail-row-title"><span class="mono muted">#${esc(n.id)}</span> ${statusBadge(n.status)} ${n.anonymous ? '<span class="badge">anon</span>' : ''}${n.bulk_group ? ` <span class="badge badge-gold">bulk #${esc(n.bulk_group)}</span>` : ''}${n.reply_to ? ` <span class="badge">reply to #${esc(n.reply_to)}</span>` : ''}</div>
          <div class="detail-row-meta"><span data-pname="${esc(n.sender_id)}" data-fallback="${esc(sender)}">${esc(sender)}</span> → <span data-pname="${esc(n.recipient_id)}" data-fallback="${esc(recipient)}">${esc(recipient)}</span> · ${esc(fmtDate(n.created_at))}${when}${thanked}</div>
          <div class="detail-row-body">${esc(n.body || '')}</div>
        </div>
        <div class="detail-row-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-detail-note="${esc(n.id)}">Details</button>
          ${links}
        </div>
      </div>`
    }).join('')
    const more = all.length > 40 ? `<p class="muted small">Showing first 40 of ${num(all.length)}. Open the section for the rest.</p>` : ''
    return `<div class="detail-list">${rows}</div>${more}`
  }

  function bindDetailNotes(notes) {
    const card = modalRoot.querySelector('.modal-card')
    if (!card) return
    card.querySelectorAll('[data-detail-note]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation()
      const n = (state.data.notes || []).find((x) => String(x.id) === b.dataset.detailNote)
      if (n) openNoteModal(n)
    }))
    card.querySelectorAll('[data-detail-bulk]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation()
      closeModal()
      state.section = 'bulk'
      render()
    }))
    card.querySelectorAll('[data-detail-card]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation()
      const g = ((state.data.cards || {}).recent || []).find((x) => String(x.id) === b.dataset.detailCard)
      if (g) openCardGenerationModal(g)
    }))
    const ids = new Set()
    for (const n of notes || []) { ids.add(n.sender_id); ids.add(n.recipient_id) }
    loadProfiles([...ids])
  }

  function openCardGenerationModal(g) {
    const url = String(g.url || '')
    const notes = Array.isArray(g.notes) ? g.notes : []
    const notesHtml = notes.length
      ? `<div class="detail-list">${notes.map((n) => `<div class="detail-card-note"><div class="detail-row-title">${n.anonymous ? '<span class="badge">anonymous</span>' : `<strong>${esc(n.sender || '—')}</strong>`}</div><div class="note-detail-body" style="margin:8px 0 0">${esc(n.body || '')}</div></div>`).join('')}</div>`
      : `<div class="empty-state">${g.note_count ? esc(String(g.note_count)) + ' notes — snapshot not available.' : 'No notes on this card.'}</div>`
    openModal({
      title: `Card #${g.generation}`,
      html: `${url ? `<div class="panel-actions" style="margin:0 0 12px"><a class="btn btn-primary" href="${esc(url)}" target="_blank" rel="noopener">Open card PDF ↗</a></div>` : ''}
        ${summaryKv([
          ['Maker', personLine(g.user_id, g.user_label)],
          ['To', esc(g.to_name || '—')],
          ['Options', esc(optionsLine(g.options) || '—')],
          ['Notes', esc(String(g.note_count ?? notes.length))],
          ['Generated', esc(fmtDate(g.created_at))],
          ['Card URL', url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>` : '—'],
        ])}
        <h3 class="detail-h">Notes on this card</h3>${notesHtml}`,
      actions: [{ label: 'Close', cls: 'btn-ghost', onClick: closeModal }],
      onMount() { loadProfiles([g.user_id]) },
    })
  }

  function openCardDetail(key) {
    const d = state.data
    if (!d) return
    const s = d.stats || {}
    const counts = s.counts || {}
    const dl = d.deliveries || { sent: 0, sentToday: 0, waiting: 0, overdue: 0, thanks: 0, failed24h: 0, recent: [] }
    const o = d.orchard || {}
    const c = d.cards || { generations: 0, makers: 0, recent: [] }
    const allNotes = d.notes || []
    const go = (section, status) => {
      closeModal()
      state.section = section
      if (section === 'notes') { state.notesStatus = status || ''; state.notesQuery = '' }
      render()
    }
    let title = ''
    let html = ''
    const actions = []
    let bindNotes = []
    let profileIds = []

    if (key === 'notes-written') {
      title = 'Notes written'
      bindNotes = allNotes
      html = summaryKv([
        ['Total notes', num(s.total)],
        ['Senders', num(s.senders)],
        ['Recipients', num(s.recipients)],
        ['By status', Object.entries(counts).sort().map(([k, v]) => `${statusBadge(k)} <span class="tabular">${num(v)}</span>`).join(' ') || '—'],
      ]) + `<h3 class="detail-h">Recent notes</h3>` + detailNoteList(allNotes, 'No notes yet.')
      actions.push({ label: 'Open all notes', cls: 'btn-secondary', onClick: () => go('notes', '') })
    } else if (key === 'waiting-review') {
      title = 'Waiting for review'
      const pending = allNotes.filter((n) => n.status === 'pending')
      const pendingBulk = (d.bulkGroups || []).filter((g) => g.status === 'pending_review')
      bindNotes = pending
      const bulkHtml = pendingBulk.length
        ? `<h3 class="detail-h">Bulk groups waiting</h3><div class="detail-list">${pendingBulk.map((g) => {
            const first = allNotes.find((n) => n.bulk_group === g.id)
            return `<div class="detail-row"><div class="detail-row-main"><div class="detail-row-title"><span class="mono muted">#${esc(g.id)}</span> ${bulkBadge(g.status)} <span class="badge">${esc(g.note_count)} notes</span></div><div class="detail-row-meta">${personLine(g.sender_id, first && first.sender_label)} · ${esc(fmtDate(g.created_at))}</div><div class="detail-row-body">${esc(g.body || '')}</div></div><div class="detail-row-actions"><button type="button" class="btn btn-secondary btn-sm" data-detail-bulk="${esc(g.id)}">Open bulk group</button></div></div>`
          }).join('')}</div>`
        : ''
      html = summaryKv([
        ['Pending notes total', num(counts.pending || 0)],
        ['Pending notes in view', num(pending.length)],
        ['Bulk groups waiting', num(pendingBulk.length)],
      ]) + bulkHtml + `<h3 class="detail-h">Pending notes</h3>` + detailNoteList(pending, 'No pending notes.')
      actions.push({ label: 'Open pending notes', cls: 'btn-secondary', onClick: () => go('notes', 'pending') })
    } else if (key === 'approved-ready') {
      title = 'Approved / ready'
      const approved = allNotes.filter((n) => n.status === 'approved')
      bindNotes = approved
      html = summaryKv([
        ['Approved / delivered total', num(s.approved)],
        ['Approved, awaiting delivery', num(counts.approved || 0)],
        ['Delivered', num(counts.sent || 0)],
      ]) + `<h3 class="detail-h">Approved notes</h3>` + detailNoteList(approved, 'No approved notes waiting.')
      actions.push({ label: 'Open approved notes', cls: 'btn-secondary', onClick: () => go('notes', 'approved') })
    } else if (key === 'rejected') {
      title = 'Rejected'
      const rejected = allNotes.filter((n) => ['rejected', 'withdrawn', 'held', 'cancelled'].includes(n.status))
      bindNotes = rejected
      html = summaryKv([
        ['Rejected', num(counts.rejected || 0)],
        ['Withdrawn', num(counts.withdrawn || 0)],
        ['Held', num(counts.held || 0)],
        ['Cancelled', num(counts.cancelled || 0)],
      ]) + `<h3 class="detail-h">Rejected &amp; withdrawn notes</h3>` + detailNoteList(rejected, 'Nothing rejected or withdrawn.')
      actions.push({ label: 'Open rejected notes', cls: 'btn-secondary', onClick: () => go('notes', 'rejected') })
    } else if (key === 'delivered') {
      title = 'Delivered notes'
      const sent = allNotes.filter((n) => n.status === 'sent').sort((a, b) => String(b.sent_at || '').localeCompare(String(a.sent_at || '')))
      bindNotes = sent
      html = summaryKv([
        ['Delivered total', num(dl.sent)],
        ['Delivered today', num(dl.sentToday)],
        ['Thank-yous', num(dl.thanks)],
      ]) + `<h3 class="detail-h">Delivered notes</h3>` + detailNoteList(sent, 'Nothing delivered yet.')
      actions.push({ label: 'Open delivered notes', cls: 'btn-secondary', onClick: () => go('notes', 'sent') })
    } else if (key === 'waiting-send') {
      title = 'Waiting to send'
      const waiting = allNotes.filter((n) => n.status === 'approved').sort((a, b) => String(a.send_at || '').localeCompare(String(b.send_at || '')))
      bindNotes = waiting
      html = summaryKv([
        ['Waiting to send', num(dl.waiting)],
        ['Past their send time', num(dl.overdue)],
      ]) + `<h3 class="detail-h">Approved notes waiting</h3>` + detailNoteList(waiting, 'Nothing waiting to send.')
      actions.push({ label: 'Open approved notes', cls: 'btn-secondary', onClick: () => go('notes', 'approved') })
    } else if (key === 'thank-yous') {
      title = 'Thank-yous'
      const thanked = allNotes.filter((n) => n.thanked_at).sort((a, b) => String(b.thanked_at || '').localeCompare(String(a.thanked_at || '')))
      bindNotes = thanked
      html = summaryKv([
        ['Thank-yous', num(dl.thanks)],
        ['Recent rows shown', num(thanked.length)],
      ]) + `<h3 class="detail-h">Notes people said thanks for</h3>` + detailNoteList(thanked, 'No thank-yous yet.')
      actions.push({ label: 'Open all notes', cls: 'btn-secondary', onClick: () => go('notes', '') })
    } else if (key === 'send-failures') {
      title = 'Send failures'
      const failures = (d.debug || []).filter((r) => r.what === 'deliver failed')
      html = summaryKv([
        ['Failures in last 24h', num(dl.failed24h)],
        ['Logged failures shown', num(failures.length)],
      ]) + `<h3 class="detail-h">Delivery errors</h3>` +
        (failures.length === 0
          ? '<div class="empty-state">No delivery failures logged.</div>'
          : failures.map((r) => `<div class="log-line"><div class="log-head"><span class="mono">${esc(r.at ? String(r.at).slice(0, 19).replace('T', ' ') : '')}</span><strong>${esc(r.what)}</strong></div><div class="log-detail">${esc(r.detail || '')}</div></div>`).join('')) +
        `<p class="muted small">The debug log keeps the latest entries only.</p>`
      actions.push({ label: 'Open activity log', cls: 'btn-secondary', onClick: () => go('activity') })
    } else if (key === 'cards-generated') {
      title = 'Cards generated'
      const recent = c.recent || []
      profileIds = recent.map((g) => g.user_id)
      const rows = recent.map((g) => `<div class="detail-row"><div class="detail-row-main"><div class="detail-row-title"><span class="mono muted">#${esc(g.generation)}</span> <span class="muted small">by</span> <span data-pname="${esc(g.user_id)}" data-fallback="${esc(g.user_label)}">${esc(g.user_label)}</span></div><div class="detail-row-meta">${g.to_name ? 'to ' + esc(g.to_name) + ' · ' : ''}${esc(optionsLine(g.options))} · ${esc(fmtDate(g.created_at))}</div></div><div class="detail-row-actions"><button type="button" class="btn btn-secondary btn-sm" data-detail-card="${esc(g.id)}">Details</button>${g.url ? `<a href="${esc(g.url)}" target="_blank" rel="noopener">Open card PDF ↗</a>` : ''}</div></div>`).join('')
      html = summaryKv([
        ['Cards generated', num(c.generations)],
        ['People making cards', num(c.makers)],
      ]) + `<h3 class="detail-h">Recent generations</h3>` + (recent.length ? `<div class="detail-list">${rows}</div>` : '<div class="empty-state">No cards generated yet.</div>')
    } else if (key === 'card-makers') {
      title = 'People making cards'
      const recent = c.recent || []
      const byMaker = new Map()
      for (const g of recent) {
        const cur = byMaker.get(g.user_id)
        if (cur) cur.count++
        else byMaker.set(g.user_id, { user_id: g.user_id, label: g.user_label, count: 1, latest: g })
      }
      const makers = [...byMaker.values()]
      profileIds = makers.map((m) => m.user_id)
      const rows = makers.map((m) => `<div class="detail-row"><div class="detail-row-main"><div class="detail-row-title">${personLine(m.user_id, m.label)}</div><div class="detail-row-meta">${num(m.count)} recent card${m.count === 1 ? '' : 's'} · latest ${esc(fmtDate(m.latest.created_at))}</div></div><div class="detail-row-actions"><button type="button" class="btn btn-secondary btn-sm" data-detail-card="${esc(m.latest.id)}">Details</button>${m.latest.url ? `<a href="${esc(m.latest.url)}" target="_blank" rel="noopener">Open latest card PDF ↗</a>` : ''}</div></div>`).join('')
      html = summaryKv([
        ['People making cards', num(c.makers)],
        ['Generations total', num(c.generations)],
        ['Recent makers listed', num(makers.length)],
      ]) + `<h3 class="detail-h">Recent makers</h3>` + (makers.length ? `<div class="detail-list">${rows}</div>` : '<div class="empty-state">No card makers yet.</div>') + `<p class="muted small">Counts are from the latest ${num(recent.length)} card generations.</p>`
    } else if (key.startsWith('orchard')) {
      const orchardTitles = {
        'orchard-deployment': 'Deployment',
        'orchard-memory': 'Memory',
        'orchard-cpu': 'CPU',
        'orchard-postgres': 'Postgres',
        'orchard-uptime': 'Uptime',
      }
      title = orchardTitles[key] || 'Orchard runtime'
      html = summaryKv([
        ['Status', `<span class="badge badge-green">${esc(o.status)}</span>`],
        ['Deployment', esc(o.deployment)],
        ['Build tag', `<span class="mono">${esc(o.buildTag)}</span>`],
        ['Pod', `<span class="mono">${esc(o.pod)}</span>`],
        ['Node', `<span class="mono">${esc(o.node)}</span>`],
        ['Uptime', esc(fmtUptime(o.uptimeSeconds))],
        ['Memory', `${esc(o.memoryMB)} / ${esc(o.memoryLimitMB)} MB (${esc(o.memoryPct)}%)`],
        ['CPU', `${esc(o.cpuPct)}% · request ${esc(o.cpuRequestMilli)}m`],
        ['Postgres', `${esc(o.dbSizeMB)} MB · ${esc(o.dbLatencyMs)} ms query`],
        ['Requests since start', num(o.requestsSinceStart)],
        ['Health endpoint', '<a href="/status.json" target="_blank" rel="noopener">/status.json ↗</a>'],
      ]) + `<p class="muted small">Live from this container; refresh for newer numbers.</p>`
      actions.push({ label: 'Refresh stats', cls: 'btn-secondary', onClick: async () => { closeModal(); await reload(); toast('Refreshed') } })
    } else {
      return
    }

    actions.push({ label: 'Close', cls: 'btn-ghost', onClick: closeModal })
    openModal({
      title,
      html,
      actions,
      onMount() {
        bindDetailNotes(bindNotes)
        if (profileIds.length) loadProfiles(profileIds)
      },
    })
  }

  function viewOverview(d) {
    const s = d.stats
    const counts = s.counts || {}
    const ai = (d.notes || []).filter((n) => n.ai_score != null)
    const aiApproved = ai.filter((n) => n.ai_decision === 'approved').length
    const aiFlagged = ai.filter((n) => n.ai_decision === 'flagged').length
    const aiRejected = ai.filter((n) => n.ai_decision === 'rejected').length
    const o = d.orchard
    const dl = d.deliveries || { sent: 0, sentToday: 0, waiting: 0, overdue: 0, thanks: 0, failed24h: 0, recent: [] }
    return `
      <div class="grid-4">
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="notes-written"><div class="stat-label">Notes written</div><div class="stat-value">${num(s.total)}</div><div class="stat-sub">${num(s.senders)} senders · ${num(s.recipients)} recipients</div></div>
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="waiting-review"><div class="stat-label">Waiting for review</div><div class="stat-value">${num(counts.pending || 0)}</div><div class="stat-sub">${num(d.bulkGroups.filter((g) => g.status === 'pending_review').length)} bulk groups waiting</div></div>
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="approved-ready"><div class="stat-label">Approved / ready</div><div class="stat-value">${num(s.approved)}</div><div class="stat-sub">${num(counts.approved || 0)} approved · ${num(counts.sent || 0)} delivered</div></div>
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="rejected"><div class="stat-label">Rejected</div><div class="stat-value">${num(counts.rejected || 0)}</div><div class="stat-sub">${num(counts.withdrawn || 0)} withdrawn · ${num(counts.held || 0)} held</div></div>
      </div>
      <div class="grid-2" style="margin-top:12px">
        <div class="card panel">
          <div class="panel-head"><div><h2>Event</h2><p class="muted small">Schedule and quick actions</p></div><span class="badge ${s.schedule.phase === 'open' ? 'badge-green' : s.schedule.phase === 'paused' ? 'badge-amber' : 'badge'}">${esc(s.schedule.phase)}</span></div>
          <div class="kv-list">
            <div class="k">Submissions open</div><div class="v">${esc(fmtDate(s.schedule.submissionsOpen))}</div>
            <div class="k">Submissions close</div><div class="v">${esc(fmtDate(s.schedule.submissionsClose))}</div>
            <div class="k">Admins close</div><div class="v">${s.schedule.adminClose ? esc(fmtDate(s.schedule.adminClose)) : '<span class="muted">with everyone</span>'}</div>
            <div class="k">Review closes</div><div class="v">${esc(fmtDate(s.schedule.reviewClose))}</div>
            <div class="k">Delivery</div><div class="v">25 December · local midnight</div>
            <div class="k">Bulk private access</div><div class="v">${esc((d.settings.bulk_access || '').split(/[\s,]+/).filter(Boolean).length)} people</div>
          </div>
          <div class="panel-actions">
            <button class="btn btn-secondary btn-sm" id="ov-cron">Run cron now</button>
            <button class="btn btn-secondary btn-sm" id="ov-notes">Open notes</button>
            <button class="btn btn-secondary btn-sm" id="ov-settings">Settings</button>
          </div>
        </div>
        <div class="card panel">
          <div class="panel-head"><div><h2>Hack Club AI first pass</h2><p class="muted small">Model: ${esc(d.settings.ai_model || '—')} · ${d.settings.ai_review_enabled === '1' ? 'enabled' : 'disabled'}</p></div><span class="badge badge-ai">🤖</span></div>
          <div class="kv-list">
            <div class="k">Reviewed by AI</div><div class="v">${num(ai.length)}</div>
            <div class="k">Auto-approved (≤ ${esc(d.settings.ai_auto_approve_max || '4')})</div><div class="v">${num(aiApproved)}</div>
            <div class="k">Flagged for a human</div><div class="v">${num(aiFlagged)}</div>
            <div class="k">Auto-rejected (≥ ${esc(d.settings.ai_auto_reject_min || '9')})</div><div class="v">${num(aiRejected)}</div>
          </div>
        </div>
      </div>
      <div class="card panel" style="margin-top:12px">
        <div class="panel-head"><div><h2>Deliveries</h2><p class="muted small">The Christmas Day send: what has landed and what is stuck</p></div><span class="badge ${d.deliveries && d.deliveries.overdue > 0 ? 'badge-amber' : 'badge-green'}">${d.deliveries && d.deliveries.overdue > 0 ? num(d.deliveries.overdue) + ' overdue' : 'on track'}</span></div>
        <div class="grid-4">
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="delivered"><span class="mini-label">Delivered</span><span class="mini-value">${num(dl.sent)}</span><span class="mini-sub">${num(dl.sentToday)} today</span></div>
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="waiting-send"><span class="mini-label">Waiting to send</span><span class="mini-value">${num(dl.waiting)}</span><span class="mini-sub">${num(dl.overdue)} past their send time</span></div>
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="thank-yous"><span class="mini-label">Thank-yous</span><span class="mini-value">${num(dl.thanks)}</span><span class="mini-sub">recipients pressed the button</span></div>
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="send-failures"><span class="mini-label">Send failures</span><span class="mini-value">${num(dl.failed24h)}</span><span class="mini-sub">in the last 24 hours</span></div>
        </div>
        ${dl.recent.length === 0 ? '<div class="empty-state">Nothing delivered yet.</div>' : `<div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>To</th><th>From</th><th>Delivered</th><th>Thanks</th></tr></thead><tbody>${dl.recent.map((n) => `<tr data-note="${esc(n.id)}"><td data-label="#">#${esc(n.id)}</td><td data-label="To">${personLine(n.recipient_id, n.recipient_label)}</td><td data-label="From">${n.anonymous ? '<span class="muted">someone</span>' : personLine(n.sender_id, n.sender_label)}</td><td data-label="Delivered">${esc(fmtDate(n.sent_at))}</td><td data-label="Thanks">${n.thanked_at ? '💜 ' + esc(fmtDate(n.thanked_at)) : '—'}</td></tr>`).join('')}</tbody></table></div>`}
      </div>
      <div class="card panel" style="margin-top:12px">
        <div class="panel-head"><div><h2>Orchard runtime</h2><p class="muted small">${esc(o.deployment)} · ${esc(o.buildTag)} · ${esc(o.pod)}</p></div><span class="badge badge-green">${esc(o.status)}</span></div>
        <div class="grid-4">
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="orchard-memory"><span class="mini-label">Memory</span><span class="mini-value">${o.memoryMB} / ${o.memoryLimitMB} MB</span><span class="mini-sub">${o.memoryPct}% of limit</span></div>
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="orchard-cpu"><span class="mini-label">CPU</span><span class="mini-value">${o.cpuPct}%</span><span class="mini-sub">100m request</span></div>
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="orchard-postgres"><span class="mini-label">Postgres</span><span class="mini-value">${o.dbSizeMB} MB</span><span class="mini-sub">${o.dbLatencyMs} ms query</span></div>
          <div class="mini-stat clickable-card" role="button" tabindex="0" data-card-detail="orchard-uptime"><span class="mini-label">Uptime</span><span class="mini-value">${fmtUptime(o.uptimeSeconds)}</span><span class="mini-sub">${esc(o.node)}</span></div>
        </div>
      </div>`
  }

  function attachOverview() {
    const cron = document.getElementById('ov-cron')
    if (cron) cron.addEventListener('click', async () => {
      cron.disabled = true; cron.textContent = 'Running cron…'
      try { await post('/admin/api/cron'); toast('Cron run finished'); await reload() }
      catch (err) { toast(err.message, true); cron.disabled = false; cron.textContent = 'Run cron now' }
    })
    const n = document.getElementById('ov-notes')
    if (n) n.addEventListener('click', () => { state.section = 'notes'; render() })
    const st = document.getElementById('ov-settings')
    if (st) st.addEventListener('click', () => { state.section = 'settings'; render() })
    document.querySelectorAll('#content tr[data-note]').forEach((tr) => tr.addEventListener('click', () => {
      const n = (state.data.notes || []).find((x) => String(x.id) === tr.dataset.note)
      if (n) openNoteModal(n)
    }))
  }

  function viewDeliveries(d) {
    const dl = d.deliveries || { sent: 0, sentToday: 0, waiting: 0, overdue: 0, thanks: 0, failed24h: 0, daily: [], recent: [] }
    const daily = dl.daily || []
    const maxDay = Math.max(1, ...daily.map((x) => x.n))
    return `
      <div class="grid-4">
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="delivered"><div class="stat-label">Delivered</div><div class="stat-value">${num(dl.sent)}</div><div class="stat-sub">${num(dl.sentToday)} today</div></div>
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="waiting-send"><div class="stat-label">Waiting to send</div><div class="stat-value">${num(dl.waiting)}</div><div class="stat-sub">${num(dl.overdue)} overdue</div></div>
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="thank-yous"><div class="stat-label">Thank-yous</div><div class="stat-value">${num(dl.thanks)}</div><div class="stat-sub">recipients pressed the button</div></div>
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="send-failures"><div class="stat-label">Send failures</div><div class="stat-value">${num(dl.failed24h)}</div><div class="stat-sub">in the last 24 hours</div></div>
      </div>
      ${daily.length === 0 ? '' : `<div class="card panel" style="margin-top:12px"><div class="panel-head"><div><h2>Delivered per day</h2><p class="muted small">Last seven days, UTC days.</p></div></div><div class="table-wrap"><table class="data"><thead><tr><th>Day</th><th>Delivered</th><th></th></tr></thead><tbody>${daily.map((x) => `<tr><td data-label="Day">${esc(x.day)}</td><td data-label="Delivered">${num(x.n)}</td><td data-label=""><div style="background:var(--accent,#4ade80);height:8px;border-radius:4px;min-width:2px;width:${Math.round((x.n / maxDay) * 100)}%"></div></td></tr>`).join('')}</tbody></table></div></div>`}
      <div class="card panel" style="margin-top:12px">
        <div class="panel-head"><div><h2>Recent deliveries</h2><p class="muted small">Newest first</p></div></div>
        ${dl.recent.length === 0 ? '<div class="empty-state">Nothing delivered yet.</div>' : `<div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>To</th><th>From</th><th>Delivered</th><th>Thanks</th></tr></thead><tbody>${dl.recent.map((n) => `<tr data-note="${esc(n.id)}"><td data-label="#">#${esc(n.id)}</td><td data-label="To">${personLine(n.recipient_id, n.recipient_label)}</td><td data-label="From">${n.anonymous ? '<span class="muted">someone</span>' : personLine(n.sender_id, n.sender_label)}</td><td data-label="Delivered">${esc(fmtDate(n.sent_at))}</td><td data-label="Thanks">${n.thanked_at ? '💜 ' + esc(fmtDate(n.thanked_at)) : '—'}</td></tr>`).join('')}</tbody></table></div>`}
      </div>
      <div class="card panel" style="margin-top:12px">
        <div class="panel-head"><div><h2>Send failures</h2><p class="muted small">Cron delivery errors, newest first</p></div></div>
        ${(d.debug || []).filter((r) => r.what === 'deliver failed').length === 0 ? '<div class="empty-state">No delivery failures logged.</div>' : (d.debug || []).filter((r) => r.what === 'deliver failed').map((r) => `<div class="log-line"><div class="log-head"><span class="mono">${esc(r.at ? String(r.at).slice(0, 19).replace('T', ' ') : '')}</span><strong>${esc(r.what)}</strong></div><div class="log-detail">${esc(r.detail || '')}</div></div>`).join('')}
      </div>`
  }

  function bindDeliveries() {
    document.querySelectorAll('#content tr[data-note]').forEach((tr) => tr.addEventListener('click', () => {
      const n = (state.data.notes || []).find((x) => String(x.id) === tr.dataset.note)
      if (n) openNoteModal(n)
    }))
  }

  function viewCards(d) {
    const c = d.cards || { generations: 0, makers: 0, recent: [] }
    return `
      <div class="grid-4">
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="cards-generated"><div class="stat-label">Cards generated</div><div class="stat-value">${num(c.generations)}</div><div class="stat-sub">public PDFs from the card maker</div></div>
        <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="card-makers"><div class="stat-label">People making cards</div><div class="stat-value">${num(c.makers)}</div><div class="stat-sub">signed in to the card maker</div></div>
      </div>
      <div class="card panel" style="margin-top:12px">
        <div class="panel-head"><div><h2>Recent generations</h2><p class="muted small">Newest first · click a row for details and the card link</p></div></div>
        ${c.recent.length === 0 ? '<div class="empty-state">No cards generated yet.</div>' : `<div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>Maker</th><th>To</th><th>Options</th><th>Generated</th><th>Card</th></tr></thead><tbody>${c.recent.map((g) => `<tr data-card-generation="${esc(g.id)}" class="clickable" tabindex="0"><td data-label="#">#${esc(g.id)}</td><td data-label="Maker">${personLine(g.user_id, g.user_label)}</td><td data-label="To">${esc(g.to_name || '—')}</td><td data-label="Options"><span class="muted small">${esc(optionsLine(g.options))}</span></td><td data-label="Generated">${esc(fmtDate(g.created_at))}</td><td data-label="Card">${g.url ? `<a href="${esc(g.url)}" target="_blank" rel="noopener">Open PDF ↗</a>` : '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>`}
      </div>`
  }

  function bindCards() {
    document.querySelectorAll('#content tr[data-card-generation]').forEach((tr) => {
      const open = () => {
        const g = ((state.data.cards || {}).recent || []).find((x) => String(x.id) === tr.dataset.cardGeneration)
        if (g) openCardGenerationModal(g)
      }
      tr.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('a,button')) return
        open()
      })
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() }
      })
    })
  }

  function optionsLine(options) {
    if (!options || typeof options !== 'object') return ''
    const parts = []
    if (options.paper) parts.push(String(options.paper).toUpperCase())
    if (options.style) parts.push(String(options.style) + ' style')
    if (options.noteStyle) parts.push(String(options.noteStyle) + ' notes')
    if (options.textSize && options.textSize !== 'auto') parts.push(String(options.textSize) + ' text')
    if (options.resolution) parts.push(String(options.resolution) + ' DPI')
    return parts.join(' · ')
  }

  function filteredNotes(d) {
    const q = state.notesQuery.trim().toLowerCase()
    return (d.notes || []).filter((n) => {
      if (state.notesStatus && n.status !== state.notesStatus) return false
      if (!q) return true
      return [n.id, n.sender_label, n.sender_id, n.recipient_label, n.recipient_id, n.body, n.status, n.ai_note]
        .filter(Boolean).join(' ').toLowerCase().includes(q)
    })
  }

  function personLine(id, label, cls) {
    const fallback = label || id || ''
    return `<span class="person-line"><img class="avatar-img ${cls || 'sm'}" src="${esc(avatarUrl(id))}" alt="" loading="lazy"><span><span class="person-name" data-pname="${esc(id)}" data-fallback="${esc(fallback)}">${esc(fallback)}</span><span class="person-meta" data-pmeta="${esc(id)}">${esc(id)}</span></span></span>`
  }

  function noteRow(n) {
    const bulk = n.bulk_group ? `<span class="badge badge-gold">Bulk #${esc(n.bulk_group)}</span>` : ''
    const sender = n.sender_label || n.sender_id
    const recipient = n.recipient_label || n.recipient_id
    return `<tr data-note="${esc(n.id)}" class="clickable">
      <td data-label="#" class="cell-nowrap mono muted">#${esc(n.id)}</td>
      <td data-label="From → to"><div class="person-cell"><img class="avatar-img sm" src="${esc(avatarUrl(n.sender_id))}" alt="" loading="lazy"><div class="person-text"><div><span class="person-name" data-pname="${esc(n.sender_id)}" data-fallback="${esc(sender)}">${esc(sender)}</span>${n.anonymous ? ' <span class="badge">anon</span>' : ''}</div><div class="muted small">→ <span data-pname="${esc(n.recipient_id)}" data-fallback="${esc(recipient)}">${esc(recipient)}</span></div></div></div></td>
      <td data-label=""><div class="cell-body">${esc(n.body || '')}</div>${bulk}</td>
      <td data-label="Status">${statusBadge(n.status)}</td>
      <td data-label="Hack Club AI">${aiBadge(n)}</td>
      <td data-label="Created" class="cell-nowrap muted small">${esc(fmtDate(n.created_at))}</td>
    </tr>`
  }

  function viewNotes(d) {
    const rows = filteredNotes(d)
    return `
      <div class="toolbar">
        <input class="input" id="notes-search" placeholder="Search notes, people, ids…" value="${esc(state.notesQuery)}">
        <select class="input" id="notes-status" style="max-width:180px">
          ${['', 'pending', 'approved', 'sent', 'rejected', 'held', 'withdrawn', 'cancelled'].map((s) => `<option value="${s}" ${state.notesStatus === s ? 'selected' : ''}>${s ? statusInfo(s)[0] : 'All statuses'}</option>`).join('')}
        </select>
        <span class="muted small">${num(rows.length)} of ${num(d.notes.length)} notes</span>
      </div>
      <div class="table-wrap">
        ${rows.length === 0 ? '<div class="empty-state">No notes match that filter.</div>' : `<table class="data"><thead><tr><th>#</th><th>From → to</th><th>Note</th><th>Status</th><th>Hack Club AI</th><th>Created</th></tr></thead><tbody>${rows.slice(0, ROW_CAP).map(noteRow).join('')}</tbody></table>`}
      </div>
      ${capNote(rows.length)}`
  }

  function bindNotes() {
    const search = document.getElementById('notes-search')
    if (search) search.addEventListener('input', () => { state.notesQuery = search.value; const c = document.getElementById('content'); c.innerHTML = viewNotes(state.data); bindNotes(); hydrateVisibleProfiles(); const el = document.getElementById('notes-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length) })
    const sel = document.getElementById('notes-status')
    if (sel) sel.addEventListener('change', () => { state.notesStatus = sel.value; render() })
    document.querySelectorAll('#content tr[data-note]').forEach((tr) => tr.addEventListener('click', () => {
      const n = state.data.notes.find((x) => String(x.id) === tr.dataset.note)
      if (n) openNoteModal(n)
    }))
  }

  function openNoteModal(n) {
    const isBulk = Boolean(n.bulk_group)
    const actions = []
    if (!isBulk) {
      if (n.status === 'pending') {
        actions.push({ label: 'Approve', cls: 'btn-primary', onClick: () => doNoteAction(n.id, 'approve') })
        actions.push({ label: 'Reject…', cls: 'btn-danger', onClick: () => openRejectModal(n, 'note') })
      }
      if (n.status === 'approved') actions.push({ label: 'Retract…', cls: 'btn-danger', onClick: () => openRetractModal(n) })
      // The AI can auto-approve or auto-reject; when it got one wrong this is
      // the only way back to a human decision.
      if ((n.status === 'approved' || n.status === 'rejected') && (n.ai_decision === 'approved' || n.ai_decision === 'rejected')) {
        actions.push({ label: 'Return to manual review', cls: 'btn-secondary', onClick: () => doNoteAction(n.id, 'return_to_manual') })
      }
    } else {
      actions.push({ label: `Open bulk group #${n.bulk_group}`, cls: 'btn-secondary', onClick: () => { closeModal(); state.section = 'bulk'; render() } })
    }
    actions.push({ label: 'Close', cls: 'btn-ghost', onClick: closeModal })
    const slackLinks = noteSlackLinks(n, state.data)
    openModal({
      title: `Note #${n.id}`,
      html: `
        <div class="tag-row" style="margin-bottom:10px">${statusBadge(n.status)} ${n.anonymous ? '<span class="badge">anonymous</span>' : ''} ${n.bulk_group ? `<span class="badge badge-gold">bulk #${esc(n.bulk_group)}</span>` : ''} ${aiBadge(n)}</div>
        <div class="note-detail-body">${esc(n.body || '')}</div>
        <div class="kv-list">
          <div class="k">From</div><div class="v">${personLine(n.sender_id, n.sender_label)}</div>
          <div class="k">To</div><div class="v">${personLine(n.recipient_id, n.recipient_label)}</div>
          <div class="k">Created</div><div class="v">${esc(fmtDate(n.created_at))}</div>
          ${slackLinks ? `<div class="k">Slack links</div><div class="v">${slackLinks}</div>` : ''}
          <div class="k">Reviewed</div><div class="v">${esc(n.reviewed_by || '—')} ${n.reviewed_at ? '· ' + esc(fmtDate(n.reviewed_at)) : ''}</div>
          ${n.reject_reason ? `<div class="k">Reject reason</div><div class="v">${esc(n.reject_reason)}${n.reject_detail ? ' — ' + esc(n.reject_detail) : ''}</div>` : ''}
          ${n.ai_score != null ? `<div class="k">Hack Club AI review</div><div class="v">badness ${esc(n.ai_score)}/10 (${esc(n.ai_decision)})${n.ai_note ? ' — ' + esc(n.ai_note) : ''}<div class="muted small">${esc(n.ai_model || '')}</div></div>` : ''}
          ${n.sent_at ? `<div class="k">Delivered</div><div class="v">${esc(fmtDate(n.sent_at))}</div>` : ''}
        </div>`,
      actions,
    })
    loadProfiles([n.sender_id, n.recipient_id])
  }

  async function doNoteAction(id, action, body) {
    try {
      await post(`/admin/api/notes/${id}/${action}`, body || {})
      closeModal()
      toast('Saved')
      await reload()
    } catch (err) { toast(err.message, true) }
  }
  function openRejectModal(target, kind) {
    openModal({
      title: kind === 'bulk' ? 'Reject bulk group' : 'Reject note',
      html: `<div class="form-stack">
        <label class="field"><span>Reason</span>
          <select class="input" id="reject-reason">
            <option value="unkind">Unkind</option>
            <option value="spam">Spam</option>
            <option value="other">Other</option>
          </select>
        </label>
        <label class="field"><span>Detail (shown to the sender)</span><textarea class="input" id="reject-detail" placeholder="Why is this being rejected?"></textarea></label>
      </div>`,
      actions: [
        { label: 'Cancel', cls: 'btn-ghost', onClick: closeModal },
        { label: 'Reject', cls: 'btn-danger', onClick: async () => {
          const reason = document.getElementById('reject-reason').value
          const detail = document.getElementById('reject-detail').value.trim()
          if (reason === 'other' && !detail) return toast('Write a short reason.', true)
          try {
            if (kind === 'bulk') await post(`/admin/api/bulk/${target.id}/reject`, { reason, detail })
            else await post(`/admin/api/notes/${target.id}/reject`, { reason, detail })
            closeModal(); toast('Rejected'); await reload()
          } catch (err) { toast(err.message, true) }
        } },
      ],
    })
  }
  function openRetractModal(n) {
    openModal({
      title: 'Retract approval',
      html: `<p class="muted">Sends the note back to pending and removes its public feed line.</p>
        <label class="field" style="margin-top:10px"><span>Reason</span><textarea class="input" id="retract-reason" placeholder="Why is this being retracted?"></textarea></label>`,
      actions: [
        { label: 'Cancel', cls: 'btn-ghost', onClick: closeModal },
        { label: 'Retract', cls: 'btn-danger', onClick: async () => {
          const reason = document.getElementById('retract-reason').value.trim()
          if (!reason) return toast('Write a short reason.', true)
          try { await post(`/admin/api/notes/${n.id}/retract`, { reason }); closeModal(); toast('Retracted'); await reload() }
          catch (err) { toast(err.message, true) }
        } },
      ],
    })
  }

  function viewBulk(d) {
    const groups = d.bulkGroups || []
    const apps = d.bulkApplications || []
    const appsPanel = apps.length
      ? `<div class="card panel" style="margin-bottom:16px">
          <div class="panel-head"><div><h2>Access applications</h2><p class="muted small">People asking for private bulk access. Approving adds them to the bulk access list; the applicant gets a DM with the outcome.</p></div></div>
          ${apps.map((a) => `
            <div class="bulk-meta" style="align-items:center;margin-bottom:10px">
              <span>Applicant</span>
              ${personLine(a.user_id, (d.people || []).find((p) => p.user_id === a.user_id)?.label)}
              ${a.reason ? `<span class="muted small">“${esc(String(a.reason).slice(0, 200))}”</span>` : ''}
              <span style="flex:1"></span>
              <button class="btn btn-primary btn-sm" data-app-approve="${a.id}">Approve</button>
              <button class="btn btn-danger btn-sm" data-app-reject="${a.id}">Reject</button>
            </div>`).join('')}
        </div>`
      : ''
    if (!groups.length && !apps.length) return '<div class="card panel"><div class="empty-state">No bulk notes yet.</div></div>'
    return appsPanel + groups.map((g) => {
      const notes = (d.notes || []).filter((n) => n.bulk_group === g.id)
      const ai = bulkAi(d, g.id)
      const senderLabel = (notes[0] && notes[0].sender_label) || g.sender_id
      const recipients = notes.map((n) => `<span class="badge">${esc(n.recipient_label || n.recipient_id)}</span>`).join('')
      const actions = []
      if (g.status === 'pending_review') {
        actions.push(`<button class="btn btn-primary btn-sm" data-bulk-approve="${g.id}">Approve all ${g.note_count}</button>`)
        actions.push(`<button class="btn btn-danger btn-sm" data-bulk-reject="${g.id}">Reject all ${g.note_count}</button>`)
      } else if (ai && (g.status === 'approved' || g.status === 'rejected') && (ai.ai_decision === 'approved' || ai.ai_decision === 'rejected')) {
        actions.push(`<button class="btn btn-secondary btn-sm" data-bulk-manual="${g.id}">Return to manual review</button>`)
      }
      return `<div class="card bulk-card">
        <div class="bulk-head">
          <div class="tag-row">${bulkBadge(g.status)} <span class="badge">${esc(g.note_count)} notes</span> ${ai ? aiBadge(ai) : ''}</div>
          <span class="muted small">${esc(fmtDate(g.created_at))}</span>
        </div>
        <div class="bulk-meta"><span>From</span>${personLine(g.sender_id, senderLabel)}${g.anonymous === 1 ? '<span>· anonymous publicly</span>' : ''}${g.approved_by ? `<span>· decided by ${esc(g.approved_by === 'ai' ? 'AI' : g.approved_by)}</span>` : ''}</div>
        <div class="bulk-body">${esc(g.body)}</div>
        <div class="recipient-list">${recipients}</div>
        ${ai && ai.ai_note ? `<p class="muted small" style="margin:10px 0 0">🤖 Hack Club AI note: ${esc(ai.ai_note)}</p>` : ''}
        ${g.reject_reason ? `<p class="muted small" style="margin:10px 0 0">Rejected: ${esc(g.reject_reason)}${g.reject_detail ? ' — ' + esc(g.reject_detail) : ''}</p>` : ''}
        ${actions.length ? `<div class="panel-actions">${actions.join('')}</div>` : ''}
      </div>`
    }).join('')
  }

  function bindBulk() {
    document.querySelectorAll('[data-app-approve]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true
      try { await post(`/admin/api/bulk-applications/${b.dataset.appApprove}/approve`); toast('Approved — the applicant now has bulk access'); await reload() }
      catch (err) { toast(err.message, true); b.disabled = false }
    }))
    document.querySelectorAll('[data-app-reject]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true
      try { await post(`/admin/api/bulk-applications/${b.dataset.appReject}/reject`); toast('Rejected — the applicant has been told'); await reload() }
      catch (err) { toast(err.message, true); b.disabled = false }
    }))
    document.querySelectorAll('[data-bulk-approve]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true
      try { await post(`/admin/api/bulk/${b.dataset.bulkApprove}/approve`); toast('Approved all notes in the group'); await reload() }
      catch (err) { toast(err.message, true); b.disabled = false }
    }))
    document.querySelectorAll('[data-bulk-reject]').forEach((b) => b.addEventListener('click', () => {
      const g = state.data.bulkGroups.find((x) => String(x.id) === b.dataset.bulkReject)
      if (g) openRejectModal(g, 'bulk')
    }))
    document.querySelectorAll('[data-bulk-manual]').forEach((b) => b.addEventListener('click', async () => {
      b.disabled = true
      try { await post(`/admin/api/bulk/${b.dataset.bulkManual}/return_to_manual`); toast('Back in manual review'); await reload() }
      catch (err) { toast(err.message, true); b.disabled = false }
    }))
  }

  function filteredPeople(d) {
    const q = state.peopleQuery.trim().toLowerCase()
    if (!q) return d.people || []
    return (d.people || []).filter((p) => [p.label, p.user_id, p.banned_reason].filter(Boolean).join(' ').toLowerCase().includes(q))
  }
  function viewPeople(d) {
    const rows = filteredPeople(d)
    return `
      <div class="toolbar">
        <input class="input" id="people-search" placeholder="Search people or ids…" value="${esc(state.peopleQuery)}">
        <span class="muted small">${num(rows.length)} of ${num(d.people.length)} people</span>
      </div>
      <div class="table-wrap">
        ${rows.length === 0 ? '<div class="empty-state">Nobody matches that search.</div>' : `<table class="data"><thead><tr><th>Person</th><th>Flags</th><th>First seen</th><th>Actions</th></tr></thead><tbody>${rows.slice(0, ROW_CAP).map((p) => {
          const owner = p.is_owner
          const flags = [
            p.is_admin ? '<span class="badge badge-green">Admin</span>' : '',
            owner ? '<span class="badge badge-gold">Owner</span>' : '',
            p.opted_out ? '<span class="badge badge-amber">Opted out</span>' : '',
            p.banned ? `<span class="badge badge-red" title="${esc(p.banned_reason || '')}">Banned</span>` : '',
            p.demo ? '<span class="badge badge-blue">Demo</span>' : '',
          ].filter(Boolean).join(' ')
          const acts = []
          if (!owner) {
            if (p.banned) acts.push(`<button class="btn btn-secondary btn-sm" data-person="unban" data-id="${esc(p.user_id)}">Unban</button>`)
            else acts.push(`<button class="btn btn-secondary btn-sm" data-person="ban" data-id="${esc(p.user_id)}">Ban…</button>`)
            acts.push(p.is_admin
              ? `<button class="btn btn-secondary btn-sm" data-person="remove_admin" data-id="${esc(p.user_id)}">Remove admin</button>`
              : `<button class="btn btn-secondary btn-sm" data-person="make_admin" data-id="${esc(p.user_id)}">Make admin</button>`)
            acts.push(p.opted_out
              ? `<button class="btn btn-secondary btn-sm" data-person="opt_in" data-id="${esc(p.user_id)}">Opt in</button>`
              : `<button class="btn btn-secondary btn-sm" data-person="opt_out" data-id="${esc(p.user_id)}">Opt out</button>`)
          }
          const label = p.label || p.user_id
          return `<tr><td data-label=""><div class="person-cell"><img class="avatar-img" src="${esc(avatarUrl(p.user_id))}" alt="" loading="lazy"><div class="person-text"><div class="person-name" data-pname="${esc(p.user_id)}" data-fallback="${esc(label)}">${esc(label)}</div><div class="person-meta" data-pmeta="${esc(p.user_id)}">${esc(p.user_id)}</div>${p.banned && p.banned_reason ? `<div class="muted small">Reason: ${esc(p.banned_reason)}</div>` : ''}</div></div></td><td data-label="Flags"><div class="tag-row">${flags || '<span class="muted small">—</span>'}</div></td><td data-label="First seen" class="muted small cell-nowrap">${esc(fmtDay(p.first_seen))}</td><td data-label="Actions"><div class="cell-actions">${acts.join('') || '<span class="muted small">—</span>'}</div></td></tr>`
        }).join('')}</tbody></table>`}
      </div>
      ${capNote(rows.length)}`
  }
  function bindPeople() {
    const search = document.getElementById('people-search')
    if (search) search.addEventListener('input', () => { state.peopleQuery = search.value; document.getElementById('content').innerHTML = viewPeople(state.data); bindPeople(); hydrateVisibleProfiles(); const el = document.getElementById('people-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length) })
    document.querySelectorAll('[data-person]').forEach((b) => b.addEventListener('click', () => {
      const action = b.dataset.person
      const id = b.dataset.id
      if (action === 'ban') {
        openModal({
          title: 'Ban person',
          html: `<p class="muted">Banning rejects their active notes and stops them sending.</p><label class="field" style="margin-top:10px"><span>Reason (they see it)</span><input class="input" id="ban-reason" placeholder="Why are they being banned?"></label>`,
          actions: [
            { label: 'Cancel', cls: 'btn-ghost', onClick: closeModal },
            { label: 'Ban', cls: 'btn-danger', onClick: async () => {
              const reason = document.getElementById('ban-reason').value.trim()
              if (!reason) return toast('Write a reason.', true)
              try { await post(`/admin/api/people/${id}/ban`, { reason }); closeModal(); toast('Banned'); await reload() }
              catch (err) { toast(err.message, true) }
            } },
          ],
        })
      } else {
        b.disabled = true
        post(`/admin/api/people/${id}/${action}`).then(async () => { toast('Saved'); await reload() }).catch((err) => { toast(err.message, true); b.disabled = false })
      }
    }))
  }

  function viewSettings(d) {
    const s = d.settings || {}
    const people = d.people || []
    const bulkIds = (s.bulk_access || '').split(/[\s,]+/).filter(Boolean)
    const bulkNames = bulkIds.map((id) => {
      const p = people.find((x) => x.user_id === id)
      return `<span class="badge badge-gold">${esc(p ? p.label : id)}</span>`
    }).join('')
    const check = (name, label, hint) => `<label class="check-row"><input type="checkbox" name="${name}" ${s[name] === '1' ? 'checked' : ''}><span>${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></label>`
    return `
      <form id="settings-form">
        <div class="card panel">
          <div class="panel-head"><div><h2>Schedule</h2><p class="muted small">Shown in your local timezone.</p></div></div>
          <div class="settings-grid">
            <label class="field"><span>Submissions open</span><input class="input" type="datetime-local" name="submissions_open" value="${esc(isoToLocalInput(s.submissions_open))}"></label>
            <label class="field"><span>Submissions close</span><input class="input" type="datetime-local" name="submissions_close" value="${esc(isoToLocalInput(s.submissions_close))}"></label>
            <label class="field"><span>Admin submissions close</span><input class="input" type="datetime-local" name="admin_close" value="${esc(isoToLocalInput(s.admin_close))}"><small class="hint">Optional: admins can keep submitting until this later time. Empty = admins stop with everyone.</small></label>
            <label class="field"><span>Review closes</span><input class="input" type="datetime-local" name="review_close" value="${esc(isoToLocalInput(s.review_close))}"></label>
            <label class="field"><span>New Year notes open</span><input class="input" type="datetime-local" name="new_year_open" value="${esc(isoToLocalInput(s.new_year_open))}"><small class="hint">Optional, in your own timezone. From this time anyone can send notes again, reviewed as usual. Each person can send until midnight on 1 January on their own clock, then nobody can, admins included. Empty = New Year notes never open.</small></label>
            <label class="field"><span>Heads-up at</span><input class="input" type="datetime-local" name="heads_up_at" value="${esc(isoToLocalInput(s.heads_up_at))}"></label>
          </div>
        </div>
        <div class="card panel">
          <div class="panel-head"><div><h2>What people can do</h2><p class="muted small">Private access only controls who sees the Bulk tab.</p></div></div>
          <div class="settings-grid">
            <div style="display:flex;flex-direction:column;gap:8px">
              ${check('submissions_paused', 'Pause submissions')}
              ${check('allow_anonymous', 'Allow anonymous notes')}
              ${check('allow_withdraw', 'Allow withdrawing after approval')}
              ${check('allow_edit', 'Allow editing a note after sending it in')}
              ${check('allow_late', 'Allow late notes', 'After the close, notes are still taken until it is 25 December for the recipient. Review stays open for them until then.')}
              ${check('queue_nudge', 'Nudge the review channel when notes wait too long')}
              ${check('demo_on', 'Demo mode')}
            </div>
            <div style="display:flex;flex-direction:column;gap:14px">
              <label class="field"><span>Who may send notes (Slack IDs)</span><input class="input" name="sender_allowlist" value="${esc(s.sender_allowlist || '')}" placeholder="Empty = everyone"><small class="hint">Space or comma separated member IDs.</small></label>
              <label class="field"><span>Bulk notes — private access (Slack IDs)</span><input class="input" name="bulk_access" value="${esc(s.bulk_access || '')}" placeholder="Add member IDs here"><small class="hint">Normal members never see the Bulk tab unless they are listed here.</small>
                <div class="people-chips">${bulkNames || '<span class="muted small">Nobody has private access yet.</span>'}</div>
              </label>
            </div>
          </div>
        </div>
        <div class="card panel">
          <div class="panel-head"><div><h2>Limits</h2><p class="muted small">Active notes (pending, approved, sent) per cap.</p></div></div>
          <div class="settings-grid">
            <label class="field"><span>Per sender → recipient pair</span><input class="input" type="number" inputmode="numeric" min="1" name="cap_pair" value="${esc(s.cap_pair || '')}"></label>
            <label class="field"><span>Per sender</span><input class="input" type="number" inputmode="numeric" min="1" name="cap_sender" value="${esc(s.cap_sender || '')}"></label>
            <label class="field"><span>Per recipient</span><input class="input" type="number" inputmode="numeric" min="1" name="cap_recipient" value="${esc(s.cap_recipient || '')}"></label>
          </div>
        </div>
        <div class="card panel">
          <div class="panel-head"><div><h2>Hack Club AI review</h2><p class="muted small">Hack Club AI first pass. Auto-approve at or below, auto-reject at or above.</p></div><span class="badge badge-ai">🤖</span></div>
          <div class="settings-grid">
            ${check('ai_review_enabled', 'Enable AI first-pass review', 'Requires the HACKCLUB_AI_API_KEY secret on Orchard.')}
            <label class="field"><span>Model</span><input class="input mono" name="ai_model" value="${esc(s.ai_model || 'mistralai/mistral-nemo')}"></label>
            <label class="field"><span>Auto-approve max badness (1–10)</span><input class="input" type="number" inputmode="numeric" min="1" max="10" name="ai_auto_approve_max" value="${esc(s.ai_auto_approve_max || '4')}"></label>
            <label class="field"><span>Auto-reject min badness (1–10)</span><input class="input" type="number" inputmode="numeric" min="1" max="10" name="ai_auto_reject_min" value="${esc(s.ai_auto_reject_min || '9')}"></label>
          </div>
        </div>
        <div class="card panel">
          <div class="panel-head"><div><h2>Channel ping</h2><p class="muted small">How the bot pings the #xmas-notes channel when you send one from here or the app home. A ping posts once with a single @channel (or @here) token, sent so the token lands as a real mention.</p></div></div>
          <div class="settings-grid">
            <label class="field"><span>Ping</span><select class="input" name="ping_mention">
              <option value=""${s.ping_mention === '' ? ' selected' : ''}>no @ping — message only</option>
              <option value="channel"${s.ping_mention !== '' && s.ping_mention !== 'here' ? ' selected' : ''}>@channel — everyone in the channel</option>
              <option value="here"${s.ping_mention === 'here' ? ' selected' : ''}>@here — active members only</option>
            </select></label>
            <label class="field"><span>Ping style</span><select class="input" name="ping_style">
              <option value="inline"${s.ping_style !== 'separate' ? ' selected' : ''}>built into the message text</option>
              <option value="separate"${s.ping_style === 'separate' ? ' selected' : ''}>a separate @ping after the message</option>
            </select></label>
            <label class="check-row"><input type="checkbox" name="ping_thread_emoji" ${s.ping_thread_emoji === '1' ? 'checked' : ''}><span>send a :thread: emoji line after the message</span></label>
          </div>
          <div class="form-actions"><button class="btn btn-secondary" type="button" id="send-ping-btn">Ping the channel</button></div>
        </div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">Save settings</button></div>
      </form>`
  }

  function bindSettings() {
    const form = document.getElementById('settings-form')
    if (!form) return
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const fd = new FormData(form)
      const body = {}
      for (const key of ['submissions_open', 'submissions_close', 'review_close', 'heads_up_at']) {
        const v = String(fd.get(key) || '')
        if (!v) return toast('Fill in all schedule times.', true)
        body[key] = new Date(v).toISOString()
      }
      const adminClose = String(fd.get('admin_close') || '')
      body.admin_close = adminClose ? new Date(adminClose).toISOString() : ''
      const newYearOpen = String(fd.get('new_year_open') || '')
      body.new_year_open = newYearOpen ? new Date(newYearOpen).toISOString() : ''
      for (const key of ['submissions_paused', 'allow_anonymous', 'allow_withdraw', 'allow_edit', 'allow_late', 'queue_nudge', 'demo_on', 'ai_review_enabled']) {
        body[key] = fd.get(key) ? '1' : '0'
      }
      body.sender_allowlist = String(fd.get('sender_allowlist') || '')
      body.bulk_access = String(fd.get('bulk_access') || '')
      for (const key of ['cap_pair', 'cap_sender', 'cap_recipient', 'ai_auto_approve_max', 'ai_auto_reject_min']) {
        body[key] = Number(fd.get(key))
      }
      body.ai_model = String(fd.get('ai_model') || '')
      body.ping_mention = String(fd.get('ping_mention') || '')
      body.ping_style = String(fd.get('ping_style') || 'inline')
      body.ping_thread_emoji = fd.get('ping_thread_emoji') ? '1' : '0'
      const btn = form.querySelector('button[type=submit]')
      btn.disabled = true; btn.textContent = 'Saving…'
      try { await post('/admin/api/settings', body); toast('Settings saved'); await reload() }
      catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Save settings' }
    })
    const pingBtn = document.getElementById('send-ping-btn')
    if (pingBtn) {
      pingBtn.addEventListener('click', () => {
        // The test ping uses the format exactly as set on this page, saved or not.
        const mention = form.querySelector('[name="ping_mention"]').value
        const style = form.querySelector('[name="ping_style"]').value
        const threadEmoji = form.querySelector('[name="ping_thread_emoji"]').checked
        openModal({
          title: 'Send a ping to #xmas-notes',
          html: `
            <div class="toolbar toolbar-md">
              <button type="button" class="btn btn-secondary btn-sm" data-md="*" title="Bold"><b>B</b></button>
              <button type="button" class="btn btn-secondary btn-sm" data-md="_" title="Italic"><i>i</i></button>
              <button type="button" class="btn btn-secondary btn-sm" data-md="~" title="Strikethrough"><s>S</s></button>
              <button type="button" class="btn btn-secondary btn-sm" data-md="code" title="Code">&lt;/&gt;</button>
              <button type="button" class="btn btn-secondary btn-sm" data-md="link" title="Link">link</button>
            </div>
            <label class="field"><span>Message</span><textarea class="input" id="ping-message" rows="5" maxlength="2000" placeholder="what should the channel hear?"></textarea><small class="hint">slack formatting (mrkdwn) works: *bold*, _italic_, ~strike~, \`code\`, &lt;https://example.com|link&gt;.</small></label>
            <label class="field"><span>Link (optional)</span><input class="input" id="ping-link" placeholder="https://…"><small class="hint">a link to the note, thread or message this ping is about — it shows as an "open the message" line under the text.</small></label>
            <small class="hint">posted as the bot. the ping format follows the settings on this page, a small italic "sent from the admin dashboard" line is added at the end, and one @channel (or @here) token rides with the message.</small>`,
          actions: [
            {
              label: 'Send ping',
              cls: 'btn-primary',
              onClick: async (card) => {
                const btn = card.querySelector('[data-modal-action="0"]')
                const text = String(card.querySelector('#ping-message').value || '').trim()
                const link = String(card.querySelector('#ping-link').value || '').trim()
                if (!text) { toast('Write a message to send.', true); return }
                if (link && !/^https?:\/\/\S+$/.test(link)) { toast('That link does not look like a web address.', true); return }
                btn.disabled = true; btn.textContent = 'Sending…'
                try {
                  const r = await post('/admin/api/ping', { message: text, mention, style, threadEmoji, link })
                  toast(r.messages > 1 ? `Ping sent — ${r.messages} messages in #xmas-notes` : 'Ping sent to #xmas-notes')
                  closeModal()
                } catch (err) {
                  toast(err.message, true)
                  btn.disabled = false; btn.textContent = 'Send ping'
                }
              },
            },
          ],
          onMount(card) {
            const el = card.querySelector('#ping-message')
            for (const btn of card.querySelectorAll('[data-md]')) {
              btn.addEventListener('click', () => {
                const kind = btn.dataset.md
                const s = el.selectionStart, e = el.selectionEnd
                const sel = el.value.slice(s, e)
                let before, after
                if (kind === 'code') { before = '`'; after = '`' }
                else if (kind === 'link') {
                  if (sel.startsWith('http')) { before = '<'; after = '|message>' }
                  else { before = '<https://'; after = `|${sel || 'message'}>` }
                } else { before = kind; after = kind }
                el.value = el.value.slice(0, s) + before + sel + after + el.value.slice(e)
                el.focus()
                const c = s + before.length
                el.setSelectionRange(c, c + sel.length)
              })
            }
            el.focus()
          },
        })
      })
    }
  }

  // --- the goodbye slideshow ---
  // A credit is typed as one line: name | role | link | Slack ID.
  function creditLine(c) {
    return [c.name, c.role, c.url, c.slackId].map((v) => v || '').join(' | ').replace(/( \| )+$/, '')
  }
  function parseCreditLine(text) {
    const parts = String(text || '').split('|').map((v) => v.trim())
    return { name: parts[0] || '', role: parts[1] || '', url: parts[2] || '', slackId: parts[3] || '' }
  }

  function viewWrapped(d) {
    const w = d.wrapped || {}
    const copy = w.copy || { text: {}, makers: [], host: {} }
    const fields = w.fields || []
    const groups = []
    for (const f of fields) {
      let g = groups.find((x) => x.slide === f.slide)
      if (!g) { g = { slide: f.slide, fields: [] }; groups.push(g) }
      g.fields.push(f)
    }
    const input = (f) => `<label class="field"><span>${esc(f.label)}</span><input class="input" name="text.${esc(f.key)}" maxlength="${esc(f.max)}" value="${esc(copy.text[f.key] || '')}" placeholder="${esc(f.fallback)}"></label>`
    return `
      <div class="card panel">
        <div class="panel-head">
          <div><h2>Release</h2><p class="muted small">${w.released
            ? 'The slideshow is out: anyone can open /wrapped, and the home page links to it.'
            : 'Not released yet. Only signed-in admins can open /wrapped (as a preview); for everyone else the page does not exist, and the home page does not mention it.'}</p></div>
          <span class="badge ${w.released ? 'badge-green' : 'badge-gold'}">${w.released ? 'Released' : 'Hidden'}</span>
        </div>
        <div class="panel-actions">
          <a class="btn btn-secondary" href="/wrapped" target="_blank" rel="noopener">${w.released ? 'Open the slideshow' : 'Open the preview'}</a>
          ${w.released
            ? '<button class="btn btn-danger" type="button" id="wrapped-release" data-to="0">Take it back down</button>'
            : '<button class="btn btn-primary" type="button" id="wrapped-release" data-to="1">Release to everyone</button>'}
        </div>
      </div>
      <div class="card panel" style="margin-top:12px">
        <div class="panel-head"><div><h2>The thank-you message</h2><p class="muted small">The four slides made for the goodbye message: the wrap, the numbers, the leaderboards and the credits. Each download is a PNG drawn right now from the live numbers and the saved words below, whether or not the slideshow is released.</p></div></div>
        <div class="panel-actions">
          <button class="btn btn-primary" type="button" data-wrapped-dl="all">Download all four on one sheet</button>
          <button class="btn btn-secondary" type="button" data-wrapped-dl="wrap">1 · That's a wrap</button>
          <button class="btn btn-secondary" type="button" data-wrapped-dl="numbers">2 · The numbers</button>
          <button class="btn btn-secondary" type="button" data-wrapped-dl="boards">3 · Leaderboards</button>
          <button class="btn btn-secondary" type="button" data-wrapped-dl="credits">4 · Credits</button>
        </div>
      </div>
      <form id="wrapped-form">
        ${groups.map((g) => `
        <div class="card panel" style="margin-top:12px">
          <div class="panel-head"><div><h2>${esc(g.slide)}</h2></div></div>
          <div class="settings-grid">${g.fields.map(input).join('')}</div>
        </div>`).join('')}
        <div class="card panel" style="margin-top:12px">
          <div class="panel-head"><div><h2>Credits</h2><p class="muted small">One person per line: <span class="mono">name | role | link | Slack ID</span>. The link and the Slack ID (for their profile picture) are optional.</p></div></div>
          <div class="settings-grid">
            <label class="field"><span>Makers (up to ${esc(w.maxMakers || 4)})</span><textarea class="input mono" name="makers" rows="4" spellcheck="false">${esc((copy.makers || []).map(creditLine).join('\n'))}</textarea></label>
            <label class="field"><span>Host</span><input class="input mono" name="host" value="${esc(creditLine(copy.host || {}))}" spellcheck="false"><small class="hint">The card design credit to Trulle123 (CC BY-SA 4.0) and the reviewer list are not editable: the licence asks for the first, and the second comes from who actually reviewed.</small></label>
          </div>
        </div>
        <p class="muted small" style="margin-top:10px">Numbers and leaderboards are counted live and cannot be edited here. An empty box goes back to its default. Titles, headings and the sign-off are set in the card's serif face, which has no % &amp; · " + @ # (those fall back to a plain font). Long text can overflow its tile, so check the preview after saving; open slideshows pick up changes within about half a minute.</p>
        <div class="form-actions">
          <button class="btn btn-ghost" type="button" id="wrapped-reset"${w.customised ? '' : ' disabled'}>Reset to defaults</button>
          <button class="btn btn-primary" type="submit">Save words and credits</button>
        </div>
      </form>`
  }

  // The four slides of the thank-you message, drawn here from the same deck
  // /wrapped shows (wrapped-export.js does the drawing).
  const THANK_YOU_SLIDES = ['wrap', 'numbers', 'boards', 'credits']
  async function downloadThankYou(button) {
    const which = button.getAttribute('data-wrapped-dl')
    const label = button.textContent
    const all = [...document.querySelectorAll('[data-wrapped-dl]')]
    all.forEach((b) => { b.disabled = true })
    button.textContent = 'Drawing…'
    try {
      const exporter = window.WrappedExport
      if (!exporter) throw new Error('The export script did not load. Refresh and try again.')
      const data = await api('/api/public/wrapped/deck')
      const host = document.createElement('div')
      host.innerHTML = data.html || ''
      const pick = (id) => host.querySelector('[data-slide="' + id + '"]')
      if (which === 'all') {
        const slides = THANK_YOU_SLIDES.map(pick).filter(Boolean)
        if (slides.length !== THANK_YOU_SLIDES.length) throw new Error('The slides did not load.')
        await exporter.download(await exporter.drawSheet(slides), 'christmas-notes-thank-you.png')
      } else {
        const slide = pick(which)
        if (!slide) throw new Error('That slide did not load.')
        const n = THANK_YOU_SLIDES.indexOf(which) + 1
        await exporter.download(await exporter.drawOne(slide), 'christmas-notes-thank-you-' + n + '-' + which + '.png')
      }
      toast('Saved')
    } catch (err) {
      toast((err && err.message) || 'Could not draw the slides here. Chrome or Firefox on a computer works best.', true)
    } finally {
      all.forEach((b) => { b.disabled = false })
      button.textContent = label
    }
  }

  function bindWrapped(d) {
    const w = d.wrapped || {}
    document.querySelectorAll('[data-wrapped-dl]').forEach((b) => b.addEventListener('click', () => downloadThankYou(b)))
    const releaseBtn = document.getElementById('wrapped-release')
    if (releaseBtn) {
      releaseBtn.addEventListener('click', () => {
        const on = releaseBtn.getAttribute('data-to') === '1'
        openModal({
          title: on ? 'Release the slideshow?' : 'Take the slideshow down?',
          html: on
            ? '<p class="muted">Everyone will be able to open /wrapped, and the home page will link to it. The leaderboards on it name the top senders and top recipients.</p>'
            : '<p class="muted">/wrapped goes back to admins only and the home page stops linking to it. Pictures people already saved stay saved.</p>',
          actions: [
            { label: 'Cancel', cls: 'btn-ghost', onClick: closeModal },
            { label: on ? 'Release' : 'Take it down', cls: on ? 'btn-primary' : 'btn-danger', onClick: async () => {
              try { await post('/admin/api/wrapped/release', { released: on }); closeModal(); toast(on ? 'Released' : 'Taken down'); await reload() }
              catch (err) { toast(err.message, true) }
            } },
          ],
        })
      })
    }
    const form = document.getElementById('wrapped-form')
    if (!form) return
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const text = {}
      for (const f of w.fields || []) {
        const el = form.querySelector(`[name="text.${f.key}"]`)
        if (el) text[f.key] = el.value
      }
      const makers = form.querySelector('[name="makers"]').value.split('\n').map((l) => l.trim()).filter(Boolean).map(parseCreditLine)
      const host = parseCreditLine(form.querySelector('[name="host"]').value)
      const btn = form.querySelector('button[type=submit]')
      btn.disabled = true; btn.textContent = 'Saving…'
      try { await post('/admin/api/wrapped/copy', { text, makers, host }); toast('Slideshow saved'); await reload() }
      catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Save words and credits' }
    })
    const resetBtn = document.getElementById('wrapped-reset')
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        openModal({
          title: 'Reset the slideshow words?',
          html: '<p class="muted">Every heading, caption and credit goes back to its default. Whether it is released does not change.</p>',
          actions: [
            { label: 'Cancel', cls: 'btn-ghost', onClick: closeModal },
            { label: 'Reset', cls: 'btn-danger', onClick: async () => {
              try { await post('/admin/api/wrapped/copy', { reset: true }); closeModal(); toast('Back to defaults'); await reload() }
              catch (err) { toast(err.message, true) }
            } },
          ],
        })
      })
    }
  }

  function viewActivity(d) {
    const audit = d.audit || []
    const debug = d.debug || []
    return `<div class="grid-2">
      <div class="card panel">
        <div class="panel-head"><div><h2>Audit log</h2><p class="muted small">Admin actions, newest first</p></div></div>
        ${audit.length === 0 ? '<div class="empty-state">Nothing logged yet.</div>' : audit.map((r) => `<div class="audit-row"><span class="audit-time">${esc(fmtDate(r.created_at))}</span><span><span class="audit-actor"><img class="avatar-img sm" src="${esc(avatarUrl(r.actor_id))}" alt="" loading="lazy"><strong data-pname="${esc(r.actor_id || '')}" data-fallback="${esc(r.actor_id || '')}">${esc(r.actor_id)}</strong></span> ${esc(r.action)} ${r.target ? `<span class="mono">${esc(r.target)}</span>` : ''}${r.detail ? ` <span class="muted">${esc(r.detail)}</span>` : ''}</span></div>`).join('')}
      </div>
      <div class="card panel">
        <div class="panel-head"><div><h2>Debug log</h2><p class="muted small">Latest bot diagnostics</p></div></div>
        ${debug.length === 0 ? '<div class="empty-state">No debug entries.</div>' : debug.map((r) => `<div class="log-line"><div class="log-head"><span class="mono">${esc(r.at ? String(r.at).slice(0, 19).replace('T', ' ') : '')}</span><strong>${esc(r.what)}</strong></div><div class="log-detail">${esc(r.detail || '')}</div></div>`).join('')}
      </div>
    </div>`
  }

  function viewBackups() {
    return `<div class="grid-2">
      <div class="card panel">
        <div class="panel-head"><div><h2>Download a backup</h2><p class="muted small">Full JSONL export of every app table, including notes and people.</p></div><span class="badge badge-green">Admin only</span></div>
        <div class="panel-actions">
          <a class="btn btn-primary" href="/admin/api/backup">Download full backup (JSONL)</a>
        </div>
      </div>
      <div class="card panel">
        <div class="panel-head"><div><h2>CSV exports</h2><p class="muted small">Quick slices for spreadsheets.</p></div></div>
        <div class="panel-actions">
          <a class="btn btn-secondary" href="/admin/api/export.csv?table=notes">Notes CSV</a>
          <a class="btn btn-secondary" href="/admin/api/export.csv?table=people">People CSV</a>
          <a class="btn btn-secondary" href="/admin/api/export.csv?table=bulk_groups">Bulk groups CSV</a>
        </div>
      </div>
    </div>
    <div class="card panel" style="margin-top:12px">
      <div class="panel-head"><div><h2>Orchard backups</h2></div></div>
      <p class="muted">Orchard's managed Postgres also takes a daily backup around 03:20 UTC. This page's download is an app-level snapshot you can take at any time.</p>
    </div>`
  }

  function viewOrchard(d) {
    const o = d.orchard
    return `<div class="grid-4">
      <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="orchard-deployment"><div class="stat-label">Deployment</div><div class="stat-value" style="font-size:20px">${esc(o.status)}</div><div class="stat-sub">${esc(o.deployment)}</div></div>
      <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="orchard-memory"><div class="stat-label">Memory</div><div class="stat-value" style="font-size:20px">${o.memoryMB} / ${o.memoryLimitMB} MB</div><div class="meter"><span style="width:${Math.min(100, o.memoryPct)}%"></span></div><div class="stat-sub">${o.memoryPct}% of limit</div></div>
      <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="orchard-cpu"><div class="stat-label">CPU</div><div class="stat-value" style="font-size:20px">${o.cpuPct}%</div><div class="stat-sub">request ${o.cpuRequestMilli}m</div></div>
      <div class="card stat-card clickable-card" role="button" tabindex="0" data-card-detail="orchard-postgres"><div class="stat-label">Postgres</div><div class="stat-value" style="font-size:20px">${o.dbSizeMB} MB</div><div class="stat-sub">${o.dbLatencyMs} ms query</div></div>
    </div>
    <div class="card panel" style="margin-top:12px">
      <div class="panel-head"><div><h2>Orchard runtime</h2><p class="muted small">Live from this container</p></div><span class="badge badge-green">${esc(o.status)}</span></div>
      <div class="kv-list">
        <div class="k">Build tag</div><div class="v mono">${esc(o.buildTag)}</div>
        <div class="k">Pod</div><div class="v mono">${esc(o.pod)}</div>
        <div class="k">Node</div><div class="v mono">${esc(o.node)}</div>
        <div class="k">Uptime (process)</div><div class="v">${esc(fmtUptime(o.uptimeSeconds))}</div>
        <div class="k">Requests since start</div><div class="v tabular">${num(o.requestsSinceStart)}</div>
        <div class="k">Database size</div><div class="v tabular">${o.dbSizeMB} MB</div>
        <div class="k">Health endpoint</div><div class="v"><a href="/status.json" target="_blank" rel="noopener">/status.json ↗</a></div>
      </div>
      <div class="panel-actions"><button class="btn btn-secondary btn-sm" id="orchard-refresh">Refresh stats</button></div>
    </div>`
  }

  // bind overview buttons after insertion too
  const originalRender = render
  window.addEventListener('DOMContentLoaded', () => {})
  document.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'orchard-refresh') reload()
    if (!e.target || !e.target.closest) return
    if (e.target.closest('a,button,input,select,textarea')) return
    const card = e.target.closest('[data-card-detail]')
    if (card) openCardDetail(card.dataset.cardDetail)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    if (!e.target || !e.target.closest) return
    const card = e.target.closest('[data-card-detail]')
    if (!card) return
    e.preventDefault()
    openCardDetail(card.dataset.cardDetail)
  })

  // nav + global buttons
  document.querySelectorAll('#side-nav .nav-item').forEach((b) => {
    // The content observer below binds the overview buttons.
    b.addEventListener('click', () => { state.section = b.dataset.section; render() })
  })
  document.getElementById('refresh-btn').addEventListener('click', async () => { await reload(); toast('Refreshed') })
  document.getElementById('logout-btn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {})
    window.location.href = '/login'
  })

  // Hook overview bindings whenever overview renders
  const contentEl = document.getElementById('content')
  const observer = new MutationObserver(() => { if (state.section === 'overview') attachOverview() })
  observer.observe(contentEl, { childList: true })

  loadData()
})()
