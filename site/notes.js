// The /notes page. Two modes, decided by the body class the server rendered:
//  - notes-auth-page: sign in with Hack Club Auth or a Slack DM code.
//  - notes-app-page: fetch /api/notes/mine and show what this person has
//    received. Before the unlock clock the server sends no note bodies at
//    all, so the client only ever has what the person may already see.
!(function () {
  'use strict'

  function $(id) {
    return document.getElementById(id)
  }

  function show(el) {
    if (el) el.classList.remove('hidden')
  }
  function hide(el) {
    if (el) el.classList.add('hidden')
  }

  function esc(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {} }).then(function (data) {
        return { ok: res.ok, data: data }
      })
    })
  }

  // ---- note body rendering: Slack markup to safe HTML ----

  // Code spans and fences are pulled out before anything else touches the
  // text, so their contents can never be read as mentions or markup. Each
  // placeholder is restored (with its own escaping) at the very end.
  function renderBody(raw, names) {
    var blocks = []
    var inlines = []
    var text = String(raw || '').replace(/```([\s\S]*?)```/g, function (_, code) {
      blocks.push(code.replace(/^\n/, '').replace(/\n$/, ''))
      return '\u0000B' + (blocks.length - 1) + '\u0000'
    }).replace(/`([^`\n]+)`/g, function (_, code) {
      inlines.push(code)
      return '\u0000I' + (inlines.length - 1) + '\u0000'
    })

    var out = esc(text)

    // Mentions, on the escaped text (the angle brackets are entities now).
    out = out.replace(/&lt;@([UW][A-Z0-9]+)(?:\|([^&]*))?&gt;/g, function (_, id, label) {
      var name = (names && names[id]) || label || 'someone'
      return '<span class="notes-mention">@' + esc(name) + '</span>'
    })
    out = out.replace(/&lt;#([CG][A-Z0-9]+)(?:\|([^&]*))?&gt;/g, function (_, id, label) {
      var name = label || 'channel'
      return '<span class="notes-mention channel">#' + esc(name) + '</span>'
    })
    out = out.replace(/&lt;!subteam\^[SA][A-Z0-9]+(?:\|([^&]*))?&gt;/g, function (_, label) {
      return '<span class="notes-mention">@' + esc(label || 'group') + '</span>'
    })
    out = out.replace(/&lt;!(here|channel|everyone)(?:\|([^&]*))?&gt;/g, function (_, kind) {
      return '<span class="notes-mention">@' + kind + '</span>'
    })

    // Links. Only http(s) ever becomes an anchor; everything else stays text.
    out = out.replace(/&lt;(https?:\/\/[^&\s|]+)\|([^&]*?)&gt;/g, function (_, href, label) {
      return '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>'
    })
    out = out.replace(/&lt;(https?:\/\/[^&\s]+)&gt;/g, function (_, href) {
      return '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(href) + '</a>'
    })

    // Slack character markup. Word-boundary guarded so snake_case words and
    // file_names survive untouched. The marks must hug the text and wrap at
    // least one letter, digit or emoji: "* * *" and "_|_" are ASCII art, not
    // markup.
    out = out.replace(/(^|[\s(\[])\*(?=\S)(?=[^*\n]*[\p{L}\p{N}\p{Extended_Pictographic}])([^*\n]*?\S)\*(?=[\s.,!?;:)\]]|$)/gmu, '$1<strong>$2</strong>')
    out = out.replace(/(^|[\s(\[])_(?=\S)(?=[^_\n]*[\p{L}\p{N}\p{Extended_Pictographic}])([^_\n]*?\S)_(?=[\s.,!?;:)\]]|$)/gmu, '$1<em>$2</em>')
    out = out.replace(/(^|[\s(\[])~(?=\S)(?=[^~\n]*[\p{L}\p{N}\p{Extended_Pictographic}])([^~\n]*?\S)~(?=[\s.,!?;:)\]]|$)/gmu, '$1<s>$2</s>')

    // Emoji, last so it never runs inside a restored code block.
    out = out.replace(/:([a-zA-Z0-9_+-]{2,}):/g, function (whole, name) {
      return '<img class="notes-emoji" src="https://cachet.hackclub.com/emojis/' +
        encodeURIComponent(name) + '/r" alt="" data-fallback="' + esc(whole) + '">'
    })

    // Restore code. The stored code text has not been escaped yet.
    out = out.replace(/\u0000B(\d+)\u0000/g, function (_, i) {
      return '<pre><code>' + esc(blocks[Number(i)]) + '</code></pre>'
    })
    out = out.replace(/\u0000I(\d+)\u0000/g, function (_, i) {
      return '<code>' + esc(inlines[Number(i)]) + '</code>'
    })

    // The body is shown with white-space: pre-wrap, so the indentation and
    // runs of spaces that ASCII art is made of survive. The line breaks still
    // become <br>, so a stale stylesheet cannot run the lines together.
    return out.replace(/\n/g, '<br>')
  }

  // Emojis come from a third-party cache; if one 404s, show the :name: text.
  document.addEventListener('error', function (event) {
    var img = event.target
    if (img && img.tagName === 'IMG' && img.dataset.fallback) {
      var span = document.createElement('span')
      span.textContent = img.dataset.fallback
      img.replaceWith(span)
    }
  }, true)

  function fmtTime(iso) {
    var d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    return d.toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    })
  }

  function senderLine(note) {
    var label = note.anonymous ? 'someone anonymous' : note.sender
    return '<div class="notes-card-from"><span class="notes-from-emoji" aria-hidden="true">' +
      (note.anonymous ? '🎅' : '💌') + '</span><span>' + esc(label) + '</span></div>'
  }

  // ---- signed-out page ----

  function initAuthPage() {
    var startForm = $('notes-start-form')
    var verifyForm = $('notes-verify-form')
    var errorEl = $('notes-error')
    var slackId = ''

    function fail(message) {
      errorEl.textContent = message
      show(errorEl)
    }

    $('notes-code-toggle').addEventListener('click', function () {
      show(startForm)
      hide($('notes-code-toggle'))
      $('notes-slack-id').focus()
    })

    startForm.addEventListener('submit', function (event) {
      event.preventDefault()
      hide(errorEl)
      slackId = $('notes-slack-id').value.trim()
      var btn = $('notes-start-btn')
      btn.disabled = true
      postJson('/api/card/auth/start', { slackId: slackId }).then(function (res) {
        btn.disabled = false
        if (!res.ok) return fail(res.data.error || 'could not send a code.')
        hide(startForm)
        show(verifyForm)
        $('notes-code').focus()
      })
    })

    verifyForm.addEventListener('submit', function (event) {
      event.preventDefault()
      hide(errorEl)
      var btn = $('notes-verify-btn')
      btn.disabled = true
      postJson('/api/card/auth/verify', { slackId: slackId, code: $('notes-code').value.trim() })
        .then(function (res) {
          if (!res.ok) {
            btn.disabled = false
            return fail(res.data.error || 'that code did not work.')
          }
          window.location.reload()
        })
    })

    $('notes-back-btn').addEventListener('click', function () {
      hide(verifyForm)
      hide(errorEl)
      show(startForm)
      $('notes-slack-id').focus()
    })
  }

  // ---- signed-in page ----

  function renderLocked(data) {
    var when = ''
    try {
      when = new Date(data.unlockAt).toLocaleString(undefined, {
        weekday: 'long', month: 'long', day: 'numeric',
        hour: 'numeric', minute: '2-digit',
      })
    } catch (e) { /* leave the time off rather than show nonsense */ }
    var waiting = Number(data.waiting) || 0
    return '<section class="notes-locked">' +
      '<div class="notes-locked-emoji" aria-hidden="true">🎁</div>' +
      '<h2>not open yet</h2>' +
      '<p>your notes unlock on christmas morning, your time.</p>' +
      (when ? '<p>they open <span class="notes-unlock-time">' + esc(when) + '</span></p>' : '') +
      '<p>' + (waiting === 1 ? 'one note is waiting for you.' : waiting + ' notes are waiting for you.') + '</p>' +
      '</section>'
  }

  function cardHtml(note, names) {
    return '<article class="notes-card">' +
      senderLine(note) +
      '<div class="notes-card-when">' + esc(fmtTime(note.sentAt)) + '</div>' +
      '<div class="notes-card-body">' + renderBody(note.body, names) + '</div>' +
      '</article>'
  }

  function renderDeck(data) {
    var notes = Array.isArray(data.notes) ? data.notes : []
    var waiting = Number(data.waiting) || 0

    var track = '<div class="notes-track-wrap"><div class="notes-track" id="notes-track">' +
      notes.map(function (note) { return cardHtml(note, data.names) }).join('') +
      '</div></div>' +
      '<p class="notes-counter" id="notes-counter"></p>' +
      '<div class="notes-dots" id="notes-dots">' +
      notes.map(function (_, i) {
        return '<button type="button" class="notes-dot" data-index="' + i + '" aria-label="note ' + (i + 1) + '"></button>'
      }).join('') +
      '</div>' +
      (waiting > 0
        ? '<p class="notes-waiting">' + (waiting === 1 ? 'one more note is still on its way 🎁' : waiting + ' more notes are still on their way 🎁') + '</p>'
        : '')

    return { html: track, count: notes.length }
  }

  function initAppPage() {
    var body = $('notes-body')
    // The body starts empty, so every failure needs something to say: a
    // network hiccup or a server error would otherwise leave "your notes"
    // above a blank page.
    body.innerHTML = '<section class="notes-locked"><div class="notes-locked-emoji" aria-hidden="true">⏳</div>' +
      '<h2>loading your notes…</h2></section>'
    fetch('/api/notes/mine').then(function (res) {
      if (res.status === 401) {
        window.location.reload()
        return null
      }
      return res.json()
    }).then(function (data) {
      if (!data || !data.ok) {
        body.innerHTML = '<section class="notes-locked"><div class="notes-locked-emoji" aria-hidden="true">😢</div>' +
          '<h2>could not load your notes</h2><p>refresh the page, or sign in again.</p></section>'
        return
      }
      $('notes-who').textContent = data.user && data.user.name
        ? 'notes for ' + data.user.name
        : 'your notes'

      if (!data.unlocked) {
        body.innerHTML = renderLocked(data)
        return
      }
      if (!(Array.isArray(data.notes) && data.notes.length > 0)) {
        body.innerHTML = '<section class="notes-locked"><div class="notes-locked-emoji" aria-hidden="true">🎄</div>' +
          '<h2>nothing here yet</h2><p>notes you receive will show up here.</p></section>'
        return
      }

      var deck = renderDeck(data)
      body.innerHTML = deck.html

      var track = $('notes-track')
      var counter = $('notes-counter')
      var dots = Array.prototype.slice.call(document.querySelectorAll('.notes-dot'))
      var cards = Array.prototype.slice.call(track.children)

      function activate(index) {
        counter.textContent = (index + 1) + ' / ' + cards.length
        dots.forEach(function (dot, i) {
          dot.classList.toggle('active', i === index)
        })
      }

      dots.forEach(function (dot) {
        dot.addEventListener('click', function () {
          cards[Number(dot.dataset.index)].scrollIntoView({
            behavior: 'smooth', inline: 'center', block: 'nearest',
          })
        })
      })

      var current = -1
      function onScroll() {
        var mid = track.scrollLeft + track.clientWidth / 2
        var best = 0
        var bestDist = Infinity
        cards.forEach(function (card, i) {
          var dist = Math.abs(card.offsetLeft + card.offsetWidth / 2 - mid)
          if (dist < bestDist) {
            bestDist = dist
            best = i
          }
        })
        if (best !== current) {
          current = best
          activate(best)
        }
      }
      track.addEventListener('scroll', onScroll, { passive: true })
      activate(0)
    }).catch(function () {
      body.innerHTML = '<section class="notes-locked"><div class="notes-locked-emoji" aria-hidden="true">😢</div>' +
        '<h2>could not load your notes</h2><p>refresh the page, or sign in again.</p></section>'
    })

    $('notes-logout').addEventListener('click', function () {
      postJson('/api/card/auth/logout', {}).then(function () {
        window.location.reload()
      })
    })
  }

  if (document.body.classList.contains('notes-auth-page')) initAuthPage()
  else if (document.body.classList.contains('notes-app-page')) initAppPage()
})()
