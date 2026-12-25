// /wrapped — the interactive Christmas Notes 2026 wrap-up. Polls the public
// aggregate stats API, never note contents, and asks for login only to show
// the signed-in person their own numbers. Cachet emojis/avatars are loaded
// lazily; anything missing falls back to text or an initial.
(function () {
  'use strict'

  var $ = function (id) { return document.getElementById(id) }
  var CACHET_EMOJI = 'https://cachet.hackclub.com/emojis/'
  var CACHET_USER = 'https://cachet.hackclub.com/users/'
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  var loading = false
  var lastData = null
  var lastKey = ''
  var countState = {}

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }
  function num(value) {
    return new Intl.NumberFormat('en-GB').format(Math.round(Number(value || 0)))
  }
  function pct(value) {
    return (Number(value || 0)).toFixed(1) + '%'
  }
  function avg(value, digits) {
    return (Number(value || 0)).toFixed(digits == null ? 1 : digits)
  }
  function show(el) { if (el) el.classList.remove('hidden') }
  function hide(el) { if (el) el.classList.add('hidden') }

  function formatDate(day) {
    if (!day) return '—'
    var d = new Date(day + 'T00:00:00Z')
    if (isNaN(d.getTime())) return String(day)
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  }
  function shortDay(day) {
    if (!day) return ''
    var d = new Date(day + 'T00:00:00Z')
    if (isNaN(d.getTime())) return String(day)
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  }
  function hourLabel(hour) {
    var h = String(hour || '').padStart(2, '0')
    return h ? h + ':00 UTC' : '—'
  }

  // ---- emoji / avatar helpers -------------------------------------------
  function emojiHtml(e) {
    if (!e) return ''
    if (e.kind === 'custom' && e.name) {
      var name = String(e.name)
      return '<img class="wrapped-emoji-img" src="' + CACHET_EMOJI + encodeURIComponent(name) +
        '/r" alt=":' + esc(name) + ':" loading="lazy" data-emoji-fallback=":' + esc(name) + ':">'
    }
    return '<span class="wrapped-unicode-emoji">' + esc(e.char || e.key || '') + '</span>'
  }
  function emojiText(e) {
    if (!e) return ''
    return e.kind === 'custom' ? ':' + e.name + ':' : String(e.char || e.key || '')
  }
  function avatarHtml(userId, name) {
    var initial = String(name || '?').trim().charAt(0).toUpperCase() || '?'
    var img = userId
      ? '<img src="' + CACHET_USER + encodeURIComponent(userId) + '/r" alt="" loading="lazy">'
      : ''
    return '<span class="wrapped-avatar">' + esc(initial) + img + '</span>'
  }
  document.addEventListener('error', function (event) {
    var img = event.target
    if (!img || img.tagName !== 'IMG') return
    if (img.dataset && img.dataset.emojiFallback) {
      var span = document.createElement('span')
      span.className = 'wrapped-unicode-emoji wrapped-emoji-fallback'
      span.textContent = img.dataset.emojiFallback
      img.replaceWith(span)
    } else if (img.closest && img.closest('.wrapped-avatar')) {
      img.classList.add('broken')
    }
  }, true)

  // ---- animated counters -------------------------------------------------
  function runCounters(root) {
    if (!root) return
    root.querySelectorAll('[data-count]').forEach(function (el) {
      var target = Number(el.getAttribute('data-count')) || 0
      var key = el.getAttribute('data-count-key') || ''
      var format = el.getAttribute('data-count-format') || 'int'
      function render(v) {
        if (format === 'pct') return pct(v)
        if (format === 'dec1') return avg(v, 1)
        if (format === 'dec2') return avg(v, 2)
        return num(v)
      }
      var from = countState[key] == null ? 0 : countState[key]
      countState[key] = target
      if (reduced || from === target) {
        el.textContent = render(target)
        return
      }
      var started = performance.now()
      var duration = 750
      function step(now) {
        var p = Math.min(1, (now - started) / duration)
        var eased = 1 - Math.pow(1 - p, 3)
        el.textContent = render(from + (target - from) * eased)
        if (p < 1) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })
  }

  function countHtml(value, key, opts) {
    var o = opts || {}
    return '<span data-count="' + Number(value || 0) + '" data-count-key="' + esc(key) +
      '" data-count-format="' + esc(o.format || 'int') + '">' + esc(o.format === 'pct' ? pct(value) :
        o.format === 'dec1' ? avg(value, 1) : o.format === 'dec2' ? avg(value, 2) : num(value)) + '</span>'
  }

  // ---- renderers ---------------------------------------------------------
  function renderHeroStats(data) {
    var t = data.totals
    var w = data.writing
    var cards = [
      { emoji: '💌', value: t.notesDelivered, label: 'notes delivered', sub: num(t.notesWritten) + ' written all season', key: 'delivered' },
      { emoji: '🫶', value: t.deliveredRecipients, label: 'people got notes', sub: num(t.senders) + ' people wrote them', key: 'people' },
      { emoji: '💖', value: t.thankYous, label: 'thank-yous sent', sub: num(t.wishBacks) + ' wish-backs too', key: 'thanks' },
      { emoji: '🎉', value: w.totalEmojis, label: 'emojis used', sub: avg(w.averageEmojis, 2) + ' per delivered note', key: 'emojis' }
    ]
    return cards.map(function (c) {
      return '<div class="wrapped-stat-card wrapped-reveal">' +
        '<div class="wrapped-stat-emoji" aria-hidden="true">' + c.emoji + '</div>' +
        '<div class="wrapped-stat-value">' + countHtml(c.value, 'hero-' + c.key) + '</div>' +
        '<div class="wrapped-stat-label">' + esc(c.label) + '</div>' +
        '<div class="wrapped-stat-sub">' + esc(c.sub) + '</div>' +
        '</div>'
    }).join('')
  }

  function renderPersonal(p) {
    if (!p) return ''
    var top = p.topEmojis && p.topEmojis[0]
    var tiles = [
      ['notes written', p.notesWritten, 'written'],
      ['notes delivered', p.notesDelivered, 'delivered'],
      ['notes received', p.notesReceived, 'received'],
      ['people you wrote to', p.peopleWrittenTo, 'people-written'],
      ['people who wrote to you', p.peopleReceivedFrom, 'people-received'],
      ['thank-yous received', p.thankYousReceived, 'thanks-in'],
      ['thank-yous given', p.thankYousGiven, 'thanks-out'],
      ['wish-backs received', p.wishBacksReceived, 'wishes-in'],
      ['wish-backs given', p.wishBacksGiven, 'wishes-out'],
      ['replies sent', p.repliesSent, 'replies'],
      ['cards generated', p.cardsGenerated, 'cards'],
      ['characters written', p.charactersWritten, 'chars'],
      ['avg chars per note', p.averageCharacters, 'avg-chars', 'dec1'],
      ['emojis used', p.emojisUsed, 'personal-emojis'],
      ['avg emojis per note', p.averageEmojis, 'avg-emojis', 'dec2']
    ]
    var html = '<div class="wrapped-personal-head">' +
      '<div><p class="wrapped-kicker">your wrapped</p><h2>nice one, ' + esc(p.name) + ' ✨</h2>' +
      '<p class="wrapped-card-sub">Only you can see these personal numbers.</p></div>' +
      '<button type="button" class="wrapped-button wrapped-button-small wrapped-personal-copy" id="wrapped-copy-personal">copy my stats</button>' +
      '</div><div class="wrapped-personal-grid">'
    html += tiles.map(function (tile) {
      var value = countHtml(tile[1], 'p-' + tile[2], { format: tile[3] || 'int' })
      return '<div class="wrapped-personal-tile"><div class="k">' + esc(tile[0]) + '</div><div class="v">' + value + '</div></div>'
    }).join('')
    if (top) {
      html += '<div class="wrapped-personal-tile"><div class="k">your top emoji</div><div class="v">' +
        emojiHtml(top) + '<span>' + esc(emojiText(top)) + '</span></div></div>'
    }
    html += '</div>'
    if (p.waitingNotes > 0) {
      html += '<p class="wrapped-personal-empty">' + (p.waitingNotes === 1 ? 'one note is still on its way' : num(p.waitingNotes) + ' notes are still on their way') + ' 🎁</p>'
    }
    if (p.notesWritten === 0 && p.notesReceived === 0) {
      html += '<p class="wrapped-personal-empty">you were quiet this year — maybe next christmas 💌</p>'
    }
    return html
  }

  function barRow(label, value, max, key, valueText) {
    var width = max > 0 ? Math.max(2, Math.round((Number(value || 0) / max) * 100)) : 0
    return '<div class="wrapped-bar-row"><span class="wrapped-bar-label">' + esc(label) + '</span>' +
      '<div class="wrapped-bar-track"><div class="wrapped-bar-fill" style="width:' + width + '%"></div></div>' +
      '<span class="wrapped-bar-value">' + esc(valueText == null ? num(value) : valueText) + '</span></div>'
  }

  function renderBento(data) {
    var t = data.totals
    var w = data.writing
    var c = data.cards
    var m = data.moments
    var maxStatus = Math.max(1, t.notesWritten)

    var season =
      '<div class="wrapped-bento-card accent span-8 wrapped-reveal">' +
        '<div class="wrapped-card-head"><div><p class="wrapped-kicker">the season</p><h3>a whole lot of christmas</h3></div><span class="wrapped-card-emoji" aria-hidden="true">🎄</span></div>' +
        '<p class="wrapped-big">' + countHtml(t.notesDelivered, 'bento-delivered') + '<small>notes delivered</small></p>' +
        '<p class="wrapped-card-sub">' + num(t.deliveredToday) + ' arrived today · ' + num(t.notesWritten) + ' notes written by ' + num(t.senders) + ' people</p>' +
        '<div class="wrapped-bar-list">' +
          barRow('delivered', t.notesDelivered, maxStatus, 'delivered') +
          barRow('withdrawn', t.notesWithdrawn, maxStatus, 'withdrawn') +
          barRow('rejected', t.notesRejected, maxStatus, 'rejected') +
          barRow('held', t.notesHeld, maxStatus, 'held') +
        '</div>' +
      '</div>'

    var writing =
      '<div class="wrapped-bento-card span-4 wrapped-reveal">' +
        '<div class="wrapped-card-head"><div><p class="wrapped-kicker">the words</p><h3>how they were written</h3></div><span class="wrapped-card-emoji" aria-hidden="true">✍️</span></div>' +
        '<p class="wrapped-big">' + countHtml(w.averageCharacters, 'bento-avg-chars', { format: 'dec1' }) + '<small>avg characters</small></p>' +
        '<div class="wrapped-kv">' +
          '<div><span class="k">avg words</span><span class="v">' + avg(w.averageWords, 1) + '</span></div>' +
          '<div><span class="k">longest note</span><span class="v">' + num(w.longestNote) + ' chars</span></div>' +
          '<div><span class="k">total characters</span><span class="v">' + num(w.totalCharacters) + '</span></div>' +
          '<div><span class="k">notes counted</span><span class="v">' + num(w.countedNotes) + '</span></div>' +
        '</div>' +
      '</div>'

    var topMini = (w.topEmojis || []).slice(0, 5).map(function (e) {
      return '<span class="wrapped-mini-emoji">' + emojiHtml(e) + '<span>' + num(e.count) + '</span></span>'
    }).join('')
    var emojiCard =
      '<div class="wrapped-bento-card span-4 wrapped-reveal">' +
        '<div class="wrapped-card-head"><div><p class="wrapped-kicker">emoji fever</p><h3>the emoji report</h3></div><span class="wrapped-card-emoji" aria-hidden="true">😻</span></div>' +
        '<p class="wrapped-big">' + countHtml(w.totalEmojis, 'bento-emojis') + '<small>emojis used</small></p>' +
        '<div class="wrapped-kv">' +
          '<div><span class="k">avg per note</span><span class="v">' + avg(w.averageEmojis, 2) + '</span></div>' +
          '<div><span class="k">notes with emoji</span><span class="v">' + pct(w.emojiPercent) + '</span></div>' +
          '<div><span class="k">notes with emoji</span><span class="v">' + num(w.notesWithEmoji) + '</span></div>' +
          '<div><span class="k">unique top picks</span><span class="v">' + num((w.topEmojis || []).length) + '</span></div>' +
        '</div>' +
        (topMini ? '<div class="wrapped-mini-emoji-row">' + topMini + '</div>' : '') +
      '</div>'

    var thanksCard =
      '<div class="wrapped-bento-card span-4 wrapped-reveal">' +
        '<div class="wrapped-card-head"><div><p class="wrapped-kicker">the love</p><h3>thank-yous &amp; wishes</h3></div><span class="wrapped-card-emoji" aria-hidden="true">💖</span></div>' +
        '<p class="wrapped-big">' + countHtml(t.thankYous, 'bento-thanks') + '<small>thank-yous</small></p>' +
        '<div class="wrapped-kv">' +
          '<div><span class="k">wish-backs</span><span class="v">' + num(t.wishBacks) + '</span></div>' +
          '<div><span class="k">replies sent</span><span class="v">' + num(t.repliesDelivered) + '</span></div>' +
          '<div><span class="k">anonymous delivered</span><span class="v">' + pct(t.anonymousPercent) + '</span></div>' +
          '<div><span class="k">bulk notes delivered</span><span class="v">' + num(t.bulkDelivered) + '</span></div>' +
        '</div>' +
      '</div>'

    var styleLine = (c.topStyles || []).map(function (s) {
      return esc(s.style) + ' ×' + num(s.count)
    }).join(' · ') || 'no styles yet'
    var cardsCard =
      '<div class="wrapped-bento-card span-4 wrapped-reveal">' +
        '<div class="wrapped-card-head"><div><p class="wrapped-kicker">the keepsakes</p><h3>cards &amp; printers</h3></div><span class="wrapped-card-emoji" aria-hidden="true">🖨️</span></div>' +
        '<p class="wrapped-big">' + countHtml(c.generated, 'bento-cards') + '<small>cards generated</small></p>' +
        '<div class="wrapped-kv">' +
          '<div><span class="k">people made cards</span><span class="v">' + num(c.makers) + '</span></div>' +
          '<div><span class="k">images attached</span><span class="v">' + num(t.images) + '</span></div>' +
          '<div><span class="k">notes with images</span><span class="v">' + num(t.notesWithImages) + '</span></div>' +
          '<div><span class="k">favourite style</span><span class="v">' + esc(styleLine) + '</span></div>' +
        '</div>' +
      '</div>'

    var peopleCard =
      '<div class="wrapped-bento-card span-4 wrapped-reveal">' +
        '<div class="wrapped-card-head"><div><p class="wrapped-kicker">the people</p><h3>who was here</h3></div><span class="wrapped-card-emoji" aria-hidden="true">👥</span></div>' +
        '<p class="wrapped-big">' + countHtml(t.senders, 'bento-senders') + '<small>people wrote notes</small></p>' +
        '<div class="wrapped-kv">' +
          '<div><span class="k">people got notes</span><span class="v">' + num(t.deliveredRecipients) + '</span></div>' +
          '<div><span class="k">people in the mix</span><span class="v">' + num(t.recipients) + '</span></div>' +
          '<div><span class="k">anonymous written</span><span class="v">' + num(t.anonymousWritten) + '</span></div>' +
          '<div><span class="k">notes still waiting</span><span class="v">' + num(t.notesPending) + '</span></div>' +
        '</div>' +
      '</div>'

    var busiest =
      '<div class="wrapped-bento-card span-4 wrapped-reveal">' +
        '<div class="wrapped-card-head"><div><p class="wrapped-kicker">the calendar</p><h3>busiest moments</h3></div><span class="wrapped-card-emoji" aria-hidden="true">🗓️</span></div>' +
        '<p class="wrapped-big">' + (m.busiestDay ? countHtml(m.busiestDay.count, 'bento-busiest') : '—') + '<small>notes on the busiest day</small></p>' +
        '<div class="wrapped-kv">' +
          '<div><span class="k">busiest day</span><span class="v">' + esc(m.busiestDay ? formatDate(m.busiestDay.day) : '—') + '</span></div>' +
          '<div><span class="k">peak hour</span><span class="v">' + esc(m.busiestHourUtc ? hourLabel(m.busiestHourUtc.hour) : '—') + '</span></div>' +
          '<div><span class="k">delivered today</span><span class="v">' + num(t.deliveredToday) + '</span></div>' +
          '<div><span class="k">thank-you rate</span><span class="v">' + (t.notesDelivered ? pct((t.thankYous / t.notesDelivered) * 100) : '0.0%') + '</span></div>' +
        '</div>' +
      '</div>'

    return season + writing + emojiCard + thanksCard + cardsCard + peopleCard + busiest
  }

  function renderBoard(title, sub, rows, totalLabel, metaFor) {
    var html = '<div class="wrapped-board"><h3>' + esc(title) + '</h3><p class="wrapped-board-sub">' + esc(sub) + '</p>'
    if (!rows || rows.length === 0) {
      html += '<p class="wrapped-person-meta">nothing here yet.</p></div>'
      return html
    }
    html += rows.map(function (r, i) {
      var meta = metaFor ? metaFor(r, i) : (i === 0 ? 'top of the pile ✨' : totalLabel)
      return '<div class="wrapped-board-row">' +
        '<span class="wrapped-rank r' + (i + 1) + '">' + (i + 1) + '</span>' +
        avatarHtml(r.userId, r.name) +
        '<div><div class="wrapped-person-name">' + esc(r.name) + '</div>' +
        '<div class="wrapped-person-meta">' + esc(meta) + '</div></div>' +
        '<span class="wrapped-board-total">' + num(r.total) + '<small>' + esc(totalLabel) + '</small></span>' +
        '</div>'
    }).join('') + '</div>'
    return html
  }

  function renderPeople(data) {
    return renderBoard(
      'most notes received',
      'delivered notes only · anonymous replies and opted-out people excluded',
      data.topRecipients,
      'notes'
    ) + renderBoard(
      'most notes sent',
      'named notes only · anonymous notes stay off this board',
      data.topSenders,
      'notes'
    ) + renderBoard(
      'most active reviewers',
      'human review decisions · anonymous-note reviews count',
      data.topReviewers,
      'reviews',
      function (r) {
        return num(r.approved) + ' approved · ' + num(r.rejected) + ' rejected'
      }
    )
  }

  function renderEmojis(data) {
    var top = data.writing.topEmojis || []
    if (top.length === 0) return '<p class="wrapped-person-meta">not a single emoji yet — unbelievable.</p>'
    var html = top.map(function (e, i) {
      return '<div class="wrapped-emoji-crown' + (i === 0 ? ' top' : '') + '">' +
        emojiHtml(e) +
        '<span class="wrapped-emoji-name">' + esc(emojiText(e)) + '</span>' +
        '<span class="wrapped-emoji-count">× ' + num(e.count) + '</span>' +
        '</div>'
    }).join('')
    var unicode = data.writing.topUnicode || []
    if (unicode.length > 0) {
      html += '<div class="wrapped-unicode-row"><span>standard emoji podium</span>' +
        unicode.map(function (e) {
          return '<span class="wrapped-unicode-chip">' + emojiHtml(e) + '<span>' + num(e.count) + '</span></span>'
        }).join('') + '</div>'
    }
    return html
  }

  function renderTimeline(data) {
    var days = data.moments.timeline || []
    if (days.length === 0) return '<p class="wrapped-person-meta">no notes yet.</p>'
    var max = Math.max.apply(null, days.map(function (d) { return Number(d.count) || 0 }).concat([1]))
    var bars = days.map(function (d) {
      var count = Number(d.count) || 0
      var height = Math.max(2, Math.round((count / max) * 100))
      return '<div class="wrapped-day" title="' + esc(d.day) + ': ' + num(count) + ' notes">' +
        '<span class="wrapped-day-count">' + (count ? num(count) : '') + '</span>' +
        '<div class="wrapped-day-track"><div class="wrapped-day-bar" style="height:' + height + '%"></div></div>' +
        '<span class="wrapped-day-label">' + esc(shortDay(d.day)) + '</span>' +
        '</div>'
    }).join('')
    return '<div class="wrapped-timeline-bars">' + bars + '</div>' +
      '<p class="wrapped-timeline-note">notes written per day, UTC days. busiest day: ' +
      (data.moments.busiestDay ? esc(formatDate(data.moments.busiestDay.day)) + ' with ' + num(data.moments.busiestDay.count) + ' notes' : '—') + '.</p>'
  }

  function bindCopyPersonal() {
    var btn = $('wrapped-copy-personal')
    if (!btn || btn.dataset.bound === '1') return
    btn.dataset.bound = '1'
    btn.addEventListener('click', function () {
      var p = lastData && lastData.personal
      if (!p) return
      var top = p.topEmojis && p.topEmojis[0] ? emojiText(p.topEmojis[0]) : ''
      var text = 'my christmas notes wrapped 2026 💌\n' +
        p.notesWritten + ' notes written · ' + p.notesReceived + ' received · ' +
        p.thankYousGiven + ' thank-yous given · ' + p.thankYousReceived + ' received\n' +
        p.emojisUsed + ' emojis used' + (top ? ' · top emoji ' + top : '') +
        ' · ' + p.cardsGenerated + ' cards generated'
      var done = function () {
        btn.textContent = 'copied ✓'
        setTimeout(function () { btn.textContent = 'copy my stats' }, 1600)
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(function () {})
      }
    })
  }

  function setupReveal() {
    var items = document.querySelectorAll('.wrapped-reveal')
    if (!('IntersectionObserver' in window) || reduced) {
      document.body.classList.add('no-observer')
      items.forEach(function (el) { el.classList.add('is-visible') })
      return
    }
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible')
          observer.unobserve(entry.target)
        }
      })
    }, { threshold: 0.08 })
    items.forEach(function (el) { observer.observe(el) })
  }

  function renderAll(data) {
    var personal = data.personal
    var personalBox = $('wrapped-personal')
    if (personal) {
      personalBox.innerHTML = renderPersonal(personal)
      show(personalBox)
      bindCopyPersonal()
    } else {
      hide(personalBox)
    }
    $('wrapped-hero-stats').innerHTML = renderHeroStats(data)
    $('wrapped-bento').innerHTML = renderBento(data)
    $('wrapped-people').innerHTML = renderPeople(data)
    $('wrapped-emojis').innerHTML = renderEmojis(data)
    $('wrapped-timeline').innerHTML = renderTimeline(data)
    var root = $('wrapped-content')
    runCounters(root)
    root.querySelectorAll('.wrapped-reveal').forEach(function (el) {
      if (document.body.classList.contains('no-observer')) el.classList.add('is-visible')
    })
    var observerRoot = root.querySelectorAll('.wrapped-reveal:not(.is-visible)')
    if ('IntersectionObserver' in window && !reduced && observerRoot.length > 0) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible')
            io.unobserve(entry.target)
          }
        })
      }, { threshold: 0.08 })
      observerRoot.forEach(function (el) { io.observe(el) })
    } else {
      observerRoot.forEach(function (el) { el.classList.add('is-visible') })
    }
  }

  // ---- login prompt (Hack Club Auth primary, Slack code as quiet backup) --
  function setupLogin() {
    var box = $('wrapped-login')
    if (!box) return
    var dismissed = false
    try { dismissed = sessionStorage.getItem('wrapped-login-dismissed') === '1' } catch (err) {}
    if (lastData && lastData.personal) { hide(box); return }
    if (dismissed) { hide(box); return }
    show(box)
  }

  function initLoginForms() {
    var startForm = $('wrapped-start-form')
    var verifyForm = $('wrapped-verify-form')
    var toggle = $('wrapped-code-toggle')
    var dismiss = $('wrapped-login-dismiss')
    var errorEl = $('wrapped-login-error')
    if (!startForm || !verifyForm) return
    var slackId = ''
    function fail(message) {
      if (!errorEl) return
      errorEl.textContent = message
      show(errorEl)
    }
    function clearError() { hide(errorEl) }
    function postJson(url, body) {
      return fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      }).then(function (res) {
        return res.json().catch(function () { return {} }).then(function (data) {
          return { ok: res.ok, data: data }
        })
      })
    }
    if (toggle) {
      toggle.addEventListener('click', function () {
        clearError()
        show(startForm)
        hide(toggle)
        $('wrapped-slack-id').focus()
      })
    }
    if (dismiss) {
      dismiss.addEventListener('click', function () {
        try { sessionStorage.setItem('wrapped-login-dismissed', '1') } catch (err) {}
        hide($('wrapped-login'))
      })
    }
    startForm.addEventListener('submit', function (event) {
      event.preventDefault()
      clearError()
      slackId = $('wrapped-slack-id').value.trim()
      if (!slackId) return
      var btn = $('wrapped-start-btn')
      btn.disabled = true
      btn.textContent = 'sending…'
      postJson('/api/card/auth/start', { slackId: slackId }).then(function (res) {
        btn.disabled = false
        btn.textContent = 'send code in Slack'
        if (!res.ok) return fail(res.data.error || 'could not send a code.')
        hide(startForm)
        show(verifyForm)
        $('wrapped-code').focus()
      }).catch(function () {
        btn.disabled = false
        btn.textContent = 'send code in Slack'
        fail('could not send a code just now. try again in a moment.')
      })
    })
    verifyForm.addEventListener('submit', function (event) {
      event.preventDefault()
      clearError()
      var code = $('wrapped-code').value.trim()
      if (!/^\d{6}$/.test(code)) return fail('enter the 6-digit code from Slack.')
      var btn = $('wrapped-verify-btn')
      btn.disabled = true
      btn.textContent = 'checking…'
      postJson('/api/card/auth/verify', { slackId: slackId, code: code }).then(function (res) {
        if (!res.ok || !res.data.ok) {
          btn.disabled = false
          btn.textContent = 'show my wrapped'
          return fail(res.data.error || 'that code did not work.')
        }
        window.location.reload()
      }).catch(function () {
        btn.disabled = false
        btn.textContent = 'show my wrapped'
        fail('could not check that code just now.')
      })
    })
    $('wrapped-back-btn').addEventListener('click', function () {
      clearError()
      hide(verifyForm)
      show(startForm)
      $('wrapped-slack-id').focus()
    })
  }

  // ---- load + auto refresh ----------------------------------------------
  async function load(force) {
    if (loading) return
    loading = true
    var refreshBtn = $('wrapped-refresh')
    if (force && refreshBtn) refreshBtn.classList.add('spinning')
    try {
      var res = await fetch('/api/wrapped', { cache: 'no-store', credentials: 'same-origin' })
      if (!res.ok) throw new Error('http ' + res.status)
      var data = await res.json()
      if (!data || !data.ok) throw new Error('bad payload')
      lastData = data
      var key = JSON.stringify({
        totals: data.totals,
        writing: data.writing,
        cards: data.cards,
        moments: data.moments,
        topRecipients: data.topRecipients,
        topSenders: data.topSenders,
        topReviewers: data.topReviewers,
        personal: data.personal,
      })
      hide($('wrapped-loading'))
      hide($('wrapped-error'))
      show($('wrapped-content'))
      if (key !== lastKey) {
        lastKey = key
        renderAll(data)
      }
      var updated = $('wrapped-updated')
      if (updated) {
        updated.textContent = 'updated ' + new Date(data.generatedAt).toLocaleTimeString([], {
          hour: '2-digit', minute: '2-digit', second: '2-digit',
        })
      }
      setupLogin()
    } catch (err) {
      if (!lastData) {
        hide($('wrapped-loading'))
        show($('wrapped-error'))
        var updatedEl = $('wrapped-updated')
        if (updatedEl) updatedEl.textContent = 'could not load stats'
      } else {
        var el = $('wrapped-updated')
        if (el) el.textContent = 'could not refresh — showing last update'
      }
    } finally {
      loading = false
      if (refreshBtn) refreshBtn.classList.remove('spinning')
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (!document.body.classList.contains('wrapped-page')) return
    setupReveal()
    initLoginForms()
    var refreshBtn = $('wrapped-refresh')
    if (refreshBtn) refreshBtn.addEventListener('click', function () { load(true) })
    var retry = $('wrapped-retry')
    if (retry) retry.addEventListener('click', function () { load(true) })
    load(false)
    setInterval(function () {
      if (!document.hidden) load(false)
    }, 15000)
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) load(false)
    })
  })
})()
