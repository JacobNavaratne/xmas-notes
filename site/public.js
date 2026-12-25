// Public site: home/card tabs, copy buttons, and admin Slack-code login.
// The old stat cards moved to the dedicated /wrapped page (site/wrapped.js).
(function () {
  // --- copy buttons ---
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-copy]') : null
    if (!btn) return
    const text = btn.getAttribute('data-copy') || ''
    const done = () => {
      btn.classList.add('copied')
      setTimeout(() => btn.classList.remove('copied'), 1400)
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback)
    } else {
      fallback()
    }
    function fallback() {
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      let ok = false
      try { ok = document.execCommand('copy') } catch (err) { ok = false }
      area.remove()
      if (ok) { done(); return }
      btn.classList.add('copy-failed')
      btn.setAttribute('title', 'couldn’t copy — select it by hand')
      setTimeout(() => btn.classList.remove('copy-failed'), 1400)
    }
  })

  // --- home / card tabs (Wrapped is its own /wrapped route) ---
  const viewHome = document.getElementById('view-home')
  const viewCard = document.getElementById('view-card')
  const TAB_IDS = ['home', 'card']
  function activeTab() {
    const id = (location.hash || '#home').slice(1)
    return TAB_IDS.includes(id) ? id : 'home'
  }
  function paint() {
    const id = activeTab()
    document.querySelectorAll('[data-tab]').forEach((a) => {
      const on = a.getAttribute('data-tab') === id
      a.classList.toggle('active', on)
      if (on) a.setAttribute('aria-current', 'page')
      else a.removeAttribute('aria-current')
    })
    if (viewHome) viewHome.classList.toggle('hidden', id !== 'home')
    if (viewCard) viewCard.classList.toggle('hidden', id !== 'card')
  }
  function showTab(id) {
    if (!TAB_IDS.includes(id)) return
    if (location.hash !== '#' + id) location.hash = id
    paint()
    window.scrollTo(0, 0)
  }
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[data-tab]') : null
    if (!a) return
    const id = a.getAttribute('data-tab')
    if (!id || !TAB_IDS.includes(id)) return
    e.preventDefault()
    showTab(id)
  })
  if (viewHome && viewCard) {
    paint()
    window.addEventListener('hashchange', () => showTab(activeTab()))
    window.addEventListener('popstate', () => showTab(activeTab()))
  }

  // --- admin login page (Slack DM code fallback) ---
  const startForm = document.getElementById('login-start-form')
  const verifyForm = document.getElementById('login-verify-form')
  const errBox = document.getElementById('login-error')
  if (startForm && verifyForm) {
    let identity = ''
    function showError(msg) {
      errBox.textContent = msg
      errBox.classList.remove('hidden')
    }
    function clearError() {
      errBox.classList.add('hidden')
    }
    startForm.addEventListener('submit', async (e) => {
      e.preventDefault()
      clearError()
      identity = document.getElementById('login-identity').value.trim()
      if (!identity) return
      const btn = document.getElementById('login-start-btn')
      btn.disabled = true
      btn.textContent = 'sending…'
      try {
        const res = await fetch('/api/auth/start', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identity }),
        })
        if (!res.ok) throw new Error('http ' + res.status)
        startForm.classList.add('hidden')
        verifyForm.classList.remove('hidden')
        document.getElementById('login-code').focus()
      } catch (err) {
        showError('could not send a code just now. try again in a moment.')
      } finally {
        btn.disabled = false
        btn.textContent = 'send code in Slack'
      }
    })
    verifyForm.addEventListener('submit', async (e) => {
      e.preventDefault()
      clearError()
      const code = document.getElementById('login-code').value.trim()
      if (!/^\d{6}$/.test(code)) return showError('enter the 6-digit code from Slack.')
      const btn = document.getElementById('login-verify-btn')
      btn.disabled = true
      btn.textContent = 'checking…'
      try {
        const res = await fetch('/api/auth/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identity, code }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data.ok) throw new Error(data.error || 'that code did not work.')
        window.location.href = '/admin'
      } catch (err) {
        showError(err.message || 'that code did not work.')
        btn.disabled = false
        btn.textContent = 'sign in'
      }
    })
    document.getElementById('login-back-btn').addEventListener('click', () => {
      clearError()
      verifyForm.classList.add('hidden')
      startForm.classList.remove('hidden')
      document.getElementById('login-identity').focus()
    })
    const slackToggle = document.getElementById('login-slack-toggle')
    if (slackToggle) {
      slackToggle.addEventListener('click', () => {
        clearError()
        startForm.classList.remove('hidden')
        slackToggle.classList.add('hidden')
        document.getElementById('login-identity').focus()
      })
    }
  }
})()
