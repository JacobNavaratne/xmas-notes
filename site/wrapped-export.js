// Draws slides of the goodbye slideshow as PNGs. Shared by /wrapped (save the
// slide you are on) and the admin dashboard (download the thank-you slides).
//
// A slide is redrawn as an SVG image holding its own HTML, then painted onto
// a canvas. An SVG image may not load anything from outside itself, so the
// stylesheet, both fonts and every picture go in as data URLs first.
(function () {
  const W = 1600
  const H = 900
  const script = document.currentScript

  function cssHref() {
    const link = document.getElementById('wrapped-css')
    return (link && link.href) || (script && script.getAttribute('data-css')) || '/site/wrapped.css'
  }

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

  // Safari needs pictures decoded before the SVG image is drawn, or it can
  // snapshot the slide with the data-URL pictures still blank.
  function decodeImage(url) {
    return new Promise((resolve) => {
      const img = new Image()
      img.onload = () => {
        if (img.decode) img.decode().then(resolve, resolve)
        else resolve()
      }
      img.onerror = resolve
      img.src = url
    })
  }

  let cssReady = null
  function exportCss() {
    if (!cssReady) {
      cssReady = (async () => {
        const res = await fetch(cssHref())
        if (!res.ok) throw new Error('http ' + res.status)
        // The phone layout must never apply to a saved slide.
        let css = (await res.text()).replace(/\/\* @phone-start[\s\S]*@phone-end \*\//, '')
        const urls = [...new Set([...css.matchAll(/url\((['"]?)([^'")]+)\1\)/g)].map((m) => m[2]))]
        for (const url of urls) {
          const data = await toDataUrl(url)
          css = css.split(url).join(data)
          if (/\.(png|jpe?g|gif|webp)(?:[?#]|$)/i.test(url)) await decodeImage(data)
        }
        return css
      })().catch((err) => {
        cssReady = null
        throw err
      })
    }
    return cssReady
  }

  async function slideImage(slide) {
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
        const data = await toDataUrl(img.src)
        img.setAttribute('src', data)
        await decodeImage(data)
      } catch (err) {
        img.remove()
      }
    }
    const holder = document.createElement('div')
    const style = document.createElement('style')
    style.textContent = css
    holder.append(style, clone)
    const xhtml = new XMLSerializer().serializeToString(holder)
    // Draw the SVG at 1x and scale it on the canvas instead. Safari lays out
    // CSS grids inside a scaled SVG image at 1x, leaving most of the slide
    // blank when the SVG itself is sized up to 2x.
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H +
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

  async function drawOne(slide) {
    const scale = 2
    const canvas = document.createElement('canvas')
    canvas.width = W * scale
    canvas.height = H * scale
    canvas.getContext('2d').drawImage(await slideImage(slide), 0, 0, W * scale, H * scale)
    return canvas
  }

  // Up to four on one sheet, two by two, with the ink of the card between.
  async function drawSheet(slides) {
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
      const image = await slideImage(slides[i])
      ctx.drawImage(image, gap + (i % 2) * (w + gap), gap + Math.floor(i / 2) * (h + gap), w, h)
    }
    return canvas
  }

  window.WrappedExport = { drawOne: drawOne, drawSheet: drawSheet, download: download }
})()
