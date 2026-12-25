// /wrapped: slide navigation, "save as PNG" and sign-in for the goodbye slideshow.
// The slides themselves are plain HTML from the server (orchard/wrapped.ts);
// while the page is open it asks for them again and swaps in what changed.
(function () {
  const deck = document.getElementById('w-deck')
  const stage = document.getElementById('w-stage')
  if (!deck || !stage) return
  let slides = [...deck.querySelectorAll('.slide')]
  const dots = [...document.querySelectorAll('.w-dot')]
  const prev = document.getElementById('w-prev')
  const next = document.getElementById('w-next')
  const status = document.getElementById('w-status')
  const phone = window.matchMedia('(max-width: 760px)')
  const W = 1600
  const H = 900
  let index = 0

  // --- background music: loops at a default 50%, with a small volume slider ---
  const music = document.getElementById('w-music')
  const musicToggle = document.getElementById('w-music-toggle')
  const musicVolume = document.getElementById('w-music-volume')
  const musicPct = document.getElementById('w-music-pct')
  let musicPausedByUser = false

  function paintMusic() {
    if (!musicToggle) return
    const playing = !!music && !music.paused
    musicToggle.textContent = playing ? '❚❚' : '▶'
    musicToggle.setAttribute('aria-label', playing ? 'Pause music' : 'Play music')
    musicToggle.setAttribute('aria-pressed', playing ? 'true' : 'false')
  }

  if (music) {
    music.loop = true
    let savedVolume = 50
    try {
      const raw = localStorage.getItem('wrapped-music-volume')
      if (raw !== null) {
        const parsed = Number(raw)
        if (Number.isFinite(parsed)) savedVolume = Math.max(0, Math.min(100, parsed))
      }
    } catch (err) {}
    const setVolume = (value) => {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
      music.volume = clamped / 100
      if (musicVolume) musicVolume.value = String(clamped)
      if (musicPct) musicPct.textContent = clamped + '%'
      try {
        localStorage.setItem('wrapped-music-volume', String(clamped))
      } catch (err) {}
    }
    setVolume(savedVolume)
    if (musicVolume) {
      musicVolume.addEventListener('input', () => setVolume(musicVolume.value))
    }
    const tryPlay = () => {
      if (!music.paused || musicPausedByUser) return
      const attempt = music.play()
      if (attempt && attempt.catch) attempt.catch(() => {})
    }
    music.addEventListener('play', paintMusic)
    music.addEventListener('pause', paintMusic)
    if (musicToggle) {
      musicToggle.addEventListener('click', (e) => {
        e.stopPropagation()
        if (music.paused) {
          musicPausedByUser = false
          const attempt = music.play()
          if (attempt && attempt.catch) attempt.catch(() => {})
        } else {
          musicPausedByUser = true
          music.pause()
        }
      })
    }
    // Try to start straight away. If the browser blocks autoplay, the first
    // interaction anywhere on the page starts it instead.
    tryPlay()
    document.addEventListener(
      'pointerdown',
      (e) => {
        const target = e.target
        if (target && target.closest && target.closest('.w-music')) return
        tryPlay()
      },
      true
    )
    document.addEventListener(
      'keydown',
      (e) => {
        const target = e.target
        if (target && target.closest && target.closest('.w-music')) return
        tryPlay()
      },
      true
    )
    paintMusic()
  }

  // --- faces that did not load fall back to the initial underneath ---
  function markBroken(img) {
    if (img && img.tagName === 'IMG' && img.closest('.av, .em')) img.classList.add('broken')
  }
  document.addEventListener('error', (e) => markBroken(e.target), true)
  function checkFaces() {
    deck.querySelectorAll('.av img, .em img').forEach((img) => {
      if (img.complete && img.naturalWidth === 0) markBroken(img)
    })
  }
  checkFaces()

  // --- the deck: one slide at a time, scaled to fit the window ---
  function fit() {
    if (phone.matches) {
      deck.style.transform = ''
      return
    }
    const scale = Math.min(stage.clientWidth / W, stage.clientHeight / H)
    deck.style.transform = 'scale(' + Math.max(0.1, scale) + ')'
  }

  function show(i, quiet) {
    index = Math.max(0, Math.min(slides.length - 1, i))
    slides.forEach((s, n) => {
      const on = n === index
      s.classList.toggle('is-active', on)
      // A slide that was swapped in place skips its entrance until it is left.
      if (!on) s.classList.remove('is-settled')
      if (phone.matches) s.removeAttribute('aria-hidden')
      else s.setAttribute('aria-hidden', on ? 'false' : 'true')
    })
    dots.forEach((d, n) => {
      d.classList.toggle('is-active', n === index)
      if (n === index) d.setAttribute('aria-current', 'true')
      else d.removeAttribute('aria-current')
    })
    if (prev) prev.disabled = index === 0
    if (next) next.disabled = index === slides.length - 1
    if (!quiet) {
      try {
        history.replaceState(null, '', '#' + slides[index].getAttribute('data-slide'))
      } catch (err) {}
    }
  }

  function fromHash() {
    const id = (location.hash || '').slice(1)
    const at = slides.findIndex((s) => s.getAttribute('data-slide') === id)
    return at >= 0 ? at : 0
  }

  if (prev) prev.addEventListener('click', () => show(index - 1))
  if (next) next.addEventListener('click', () => show(index + 1))
  dots.forEach((d) => d.addEventListener('click', () => show(Number(d.getAttribute('data-go')) || 0)))
  document.addEventListener('keydown', (e) => {
    if (phone.matches || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'ArrowRight' || e.key === 'PageDown') show(index + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') show(index - 1)
    else if (e.key === 'Home') show(0)
    else if (e.key === 'End') show(slides.length - 1)
    else return
    e.preventDefault()
  })
  let touch = null
  stage.addEventListener(
    'touchstart',
    (e) => {
      const t = e.changedTouches[0]
      touch = t ? { x: t.clientX, y: t.clientY } : null
    },
    { passive: true }
  )
  stage.addEventListener(
    'touchend',
    (e) => {
      const t = e.changedTouches[0]
      if (!touch || !t || phone.matches) return
      const dx = t.clientX - touch.x
      const dy = t.clientY - touch.y
      touch = null
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) show(index + (dx < 0 ? 1 : -1))
    },
    { passive: true }
  )
  window.addEventListener('hashchange', () => show(fromHash(), true))
  window.addEventListener('resize', fit)
  phone.addEventListener('change', () => {
    fit()
    show(index, true)
  })
  fit()
  let landing = fromHash()
  try {
    const back = sessionStorage.getItem('wrapped-return')
    if (back) {
      sessionStorage.removeItem('wrapped-return')
      const at = slides.findIndex((s) => s.getAttribute('data-slide') === back)
      if (at >= 0 && !location.hash) landing = at
    }
  } catch (err) {}
  show(landing, landing === fromHash())

  // --- save as PNG (the drawing itself is in wrapped-export.js) ---
  const exporter = window.WrappedExport

  function say(text) {
    if (status) status.textContent = text
  }

  let busy = false
  async function save(button, name, draw) {
    if (busy) return
    busy = true
    const label = button.textContent
    button.disabled = true
    button.textContent = 'drawing…'
    say('')
    try {
      if (document.fonts && document.fonts.ready) await document.fonts.ready
      if (!exporter) throw new Error('the export script did not load')
      await exporter.download(await draw(), name)
      say('saved ' + name)
    } catch (err) {
      say('could not save a png here (' + ((err && err.message) || 'unknown error') + '). chrome or firefox on a computer works best.')
    } finally {
      busy = false
      button.disabled = false
      button.textContent = label
    }
  }

  function fileName(slide) {
    return 'christmas-notes-wrapped-' + slide.getAttribute('data-slide') + '.png'
  }

  const saveBtn = document.getElementById('w-save')
  if (saveBtn) saveBtn.addEventListener('click', () => save(saveBtn, fileName(slides[index]), () => exporter.drawOne(slides[index])))
  // The per-slide buttons live inside the deck, which can be swapped out.
  deck.addEventListener('click', (e) => {
    const target = e.target && e.target.closest ? e.target : null
    if (!target) return
    const button = target.closest('[data-save]')
    if (button) {
      const slide = slides.find((s) => s.getAttribute('data-slide') === button.getAttribute('data-save'))
      if (slide) save(button, fileName(slide), () => exporter.drawOne(slide))
      return
    }
    const copy = target.closest('[data-copy]')
    if (copy) return copyStats(copy)
    // Signing in sends you away and back: come back to your own slide.
    if (target.closest('[data-signin]')) {
      try { sessionStorage.setItem('wrapped-return', 'you') } catch (err) {}
      return
    }
    if (target.closest('[data-slack-code]')) openSignin()
  })

  async function copyStats(button) {
    const label = button.textContent
    try {
      await navigator.clipboard.writeText(button.getAttribute('data-copy') || '')
      button.textContent = 'copied!'
    } catch (err) {
      button.textContent = 'could not copy'
    }
    setTimeout(() => { button.textContent = label }, 1800)
  }

  // --- signing in with a Slack code, for your own slide ---
  const signin = document.getElementById('w-signin')
  const startForm = document.getElementById('w-code-start')
  const verifyForm = document.getElementById('w-code-verify')
  const signinError = document.getElementById('w-signin-error')
  let slackId = ''
  let signingIn = false

  function signinFail(message) {
    if (!signinError) return
    signinError.textContent = message
    signinError.hidden = !message
  }
  function openSignin() {
    if (!signin || !startForm || !verifyForm) return
    signingIn = true
    signinFail('')
    signin.hidden = false
    startForm.hidden = false
    verifyForm.hidden = true
    const input = document.getElementById('w-slack-id')
    if (input) input.focus()
  }
  async function postJson(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, data: data }
  }
  if (signin && startForm && verifyForm) {
    startForm.addEventListener('submit', async (e) => {
      e.preventDefault()
      signinFail('')
      slackId = document.getElementById('w-slack-id').value.trim()
      if (!slackId) return
      const btn = startForm.querySelector('button[type=submit]')
      btn.disabled = true
      try {
        const res = await postJson('/api/card/auth/start', { slackId: slackId })
        if (!res.ok) return signinFail(res.data.error || 'could not send a code.')
        startForm.hidden = true
        verifyForm.hidden = false
        document.getElementById('w-code').focus()
      } catch (err) {
        signinFail('could not send a code just now. try again in a moment.')
      } finally {
        btn.disabled = false
      }
    })
    verifyForm.addEventListener('submit', async (e) => {
      e.preventDefault()
      signinFail('')
      const code = document.getElementById('w-code').value.trim()
      if (!/^\d{6}$/.test(code)) return signinFail('enter the 6-digit code from Slack.')
      const btn = verifyForm.querySelector('button[type=submit]')
      btn.disabled = true
      try {
        const res = await postJson('/api/card/auth/verify', { slackId: slackId, code: code })
        if (!res.ok || !res.data.ok) return signinFail(res.data.error || 'that code did not work.')
        try { history.replaceState(null, '', '#you') } catch (err) {}
        location.reload()
      } catch (err) {
        signinFail('could not check that code just now.')
      } finally {
        btn.disabled = false
      }
    })
    document.getElementById('w-code-back').addEventListener('click', () => {
      signinFail('')
      verifyForm.hidden = true
      startForm.hidden = false
    })
    document.getElementById('w-signin-close').addEventListener('click', () => {
      signin.hidden = true
      signingIn = false
    })
  }

  // --- staying current ---
  // The numbers move for as long as people reply and say thanks, and an admin
  // can change the words from the dashboard. While the tab is in view, ask
  // every so often whether the deck has changed, and swap it in if so.
  const REFRESH_MS = 20000
  let version = deck.getAttribute('data-version') || ''
  let checking = false

  async function refresh() {
    if (checking || busy || signingIn || document.visibilityState !== 'visible') return
    checking = true
    try {
      const res = await fetch('/api/public/wrapped/deck?v=' + encodeURIComponent(version), {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      // Taken back down by an admin: reloading shows what everyone else sees.
      if (res.status === 404) return location.reload()
      if (!res.ok) return
      const data = await res.json()
      if (!data || !data.changed || typeof data.html !== 'string' || busy) return
      deck.innerHTML = data.html
      version = data.version || ''
      deck.setAttribute('data-version', version)
      slides = [...deck.querySelectorAll('.slide')]
      show(index, true)
      if (slides[index]) slides[index].classList.add('is-settled')
      checkFaces()
    } catch (err) {
      // offline or mid-deploy: the next round tries again
    } finally {
      checking = false
    }
  }

  if (version) {
    setInterval(refresh, REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
  }
})()
