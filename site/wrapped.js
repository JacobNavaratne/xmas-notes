// /wrapped: slide navigation and "save as PNG" for the goodbye slideshow.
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

  // --- faces that did not load fall back to the initial underneath ---
  function markBroken(img) {
    if (img && img.tagName === 'IMG' && img.closest('.av')) img.classList.add('broken')
  }
  document.addEventListener('error', (e) => markBroken(e.target), true)
  function checkFaces() {
    deck.querySelectorAll('.av img').forEach((img) => {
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
  show(fromHash(), true)

  // --- save as PNG ---
  // A slide is redrawn as an SVG image holding its own HTML, then painted onto
  // a canvas. An SVG image may not load anything from outside itself, so the
  // stylesheet, both fonts and every picture go in as data URLs first.
  const dataUrls = new Map()
  function toDataUrl(url) {
    if (!dataUrls.has(url)) {
      dataUrls.set(
        url,
        fetch(url)
          .then((res) => {
            if (!res.ok) throw new Error('http ' + res.status)
            return res.blob()
          })
          .then(
            (blob) =>
              new Promise((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(String(reader.result))
                reader.onerror = () => reject(reader.error)
                reader.readAsDataURL(blob)
              })
          )
      )
    }
    return dataUrls.get(url)
  }

  let cssReady = null
  function exportCss() {
    if (!cssReady) {
      cssReady = (async () => {
        const link = document.getElementById('wrapped-css')
        const res = await fetch(link.href)
        if (!res.ok) throw new Error('http ' + res.status)
        // The phone layout must never apply to a saved slide.
        let css = (await res.text()).replace(/\/\* @phone-start[\s\S]*@phone-end \*\//, '')
        const urls = [...new Set([...css.matchAll(/url\((['"]?)([^'")]+)\1\)/g)].map((m) => m[2]))]
        for (const url of urls) css = css.split(url).join(await toDataUrl(url))
        return css
      })().catch((err) => {
        cssReady = null
        throw err
      })
    }
    return cssReady
  }

  async function slideImage(slide, scale) {
    const css = await exportCss()
    const clone = slide.cloneNode(true)
    clone.classList.remove('is-active')
    clone.removeAttribute('id')
    clone.removeAttribute('aria-hidden')
    for (const img of [...clone.querySelectorAll('img')]) {
      if (img.classList.contains('broken')) {
        img.remove()
        continue
      }
      try {
        img.setAttribute('src', await toDataUrl(img.src))
      } catch (err) {
        img.remove()
      }
    }
    const holder = document.createElement('div')
    const style = document.createElement('style')
    style.textContent = css
    holder.append(style, clone)
    const xhtml = new XMLSerializer().serializeToString(holder)
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + W * scale + '" height="' + H * scale +
      '" viewBox="0 0 ' + W + ' ' + H + '"><foreignObject x="0" y="0" width="' + W + '" height="' + H + '">' +
      xhtml + '</foreignObject></svg>'
    const image = new Image()
    await new Promise((resolve, reject) => {
      image.onload = resolve
      image.onerror = () => reject(new Error('this browser could not draw the slide'))
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    })
    // Some browsers report the image loaded a beat before its fonts are in.
    if (image.decode) await image.decode().catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 120))
    return image
  }

  function download(canvas, name) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error('this browser could not make the png'))
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = name
        document.body.appendChild(a)
        a.click()
        a.remove()
        setTimeout(() => URL.revokeObjectURL(a.href), 30000)
        resolve()
      }, 'image/png')
    })
  }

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
      await download(await draw(), name)
      say('saved ' + name)
    } catch (err) {
      say('could not save a png here (' + ((err && err.message) || 'unknown error') + '). chrome or firefox on a computer works best.')
    } finally {
      busy = false
      button.disabled = false
      button.textContent = label
    }
  }

  async function drawOne(slide) {
    const scale = 2
    const canvas = document.createElement('canvas')
    canvas.width = W * scale
    canvas.height = H * scale
    canvas.getContext('2d').drawImage(await slideImage(slide, scale), 0, 0)
    return canvas
  }

  // All four on one sheet, two by two, with the cream of the slides between.
  async function drawAll() {
    const scale = 1.5
    const gap = 36
    const w = W * scale
    const h = H * scale
    const canvas = document.createElement('canvas')
    canvas.width = w * 2 + gap * 3
    canvas.height = h * 2 + gap * 3
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#3e2223'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    for (let i = 0; i < slides.length && i < 4; i++) {
      const image = await slideImage(slides[i], scale)
      ctx.drawImage(image, gap + (i % 2) * (w + gap), gap + Math.floor(i / 2) * (h + gap))
    }
    return canvas
  }

  function fileName(slide) {
    return 'christmas-notes-wrapped-' + (slides.indexOf(slide) + 1) + '-' + slide.getAttribute('data-slide') + '.png'
  }

  const saveBtn = document.getElementById('w-save')
  if (saveBtn) saveBtn.addEventListener('click', () => save(saveBtn, fileName(slides[index]), () => drawOne(slides[index])))
  const saveAllBtn = document.getElementById('w-save-all')
  if (saveAllBtn) saveAllBtn.addEventListener('click', () => save(saveAllBtn, 'christmas-notes-wrapped.png', drawAll))
  // The per-slide buttons live inside the deck, which can be swapped out.
  deck.addEventListener('click', (e) => {
    const button = e.target && e.target.closest ? e.target.closest('[data-save]') : null
    if (!button) return
    const slide = slides.find((s) => s.getAttribute('data-slide') === button.getAttribute('data-save'))
    if (slide) save(button, fileName(slide), () => drawOne(slide))
  })

  // --- staying current ---
  // The numbers move for as long as people reply and say thanks, and an admin
  // can change the words from the dashboard. While the tab is in view, ask
  // every so often whether the deck has changed, and swap it in if so.
  const REFRESH_MS = 20000
  let version = deck.getAttribute('data-version') || ''
  let checking = false

  async function refresh() {
    if (checking || busy || document.visibilityState !== 'visible') return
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
