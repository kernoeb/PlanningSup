// Paste into chrome-devtools `evaluate_script`, on localhost:4444 and on planningsup.app, then compare both results.
// First set localStorage.plannings to ["<fullId>"] and reload. Same viewport on both pages.
async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const all = (selector, root = document) => [...root.querySelectorAll(selector)]
  const text = el => el.textContent.trim()
  const views = /^(?:Jour|Semaine|Mois|Agenda)/
  const count = () => ({
    grid: all('.sx__time-grid-event').length,
    month: all('.sx__month-grid-event').length,
    agenda: all('.sx__month-agenda-day__event-icon').length,
  })
  await sleep(4000)

  const out = { viewport: `${innerWidth}x${innerHeight}`, views: {} }
  const next = all('button').find(b => /suivant/i.test(`${b.getAttribute('aria-label')} ${b.title}`))
  for (let week = 0; week < 4 && count().grid < 10; week++) {
    next?.click()
    await sleep(1500)
  }

  // Week comes last, so the measures below run on it.
  for (const view of ['Jour', 'Mois', 'Agenda', 'Semaine']) {
    const selector = all('summary').find(s => views.test(text(s)))
    selector?.click()
    await sleep(250)
    const button = selector && all('button', selector.parentElement).find(b => text(b) === view)
    button?.click()
    await sleep(1300)
    out.views[view] = button ? count() : 'button not found'
  }

  // The first measure makes the browser load the font files it needs.
  const width = (value, weight) => {
    const span = document.createElement('span')
    span.textContent = value
    span.style.cssText = `position:absolute;white-space:nowrap;font:${weight} 16px 'Roboto Variable'`
    document.body.append(span)
    const px = span.getBoundingClientRect().width
    span.remove()
    return Math.round(px * 100) / 100
  }
  const samples = ['Changer de planning 08:00 - 12:00 Matière', 'éèêëàâçîïôùûüœæÉÈÀÇŒ€«»’…–·°²']
  samples.forEach(s => width(s, 400))
  await sleep(800)
  await document.fonts.ready
  out.textWidths = Object.fromEntries([400, 500, 700].map(w => [w, samples.map(s => width(s, w))]))

  const box = (el, from) => {
    const r = el.getBoundingClientRect()
    return `${el.tagName} ${[r.left - from.left, r.top - from.top, r.width, r.height].map(Math.round).join(',')}`
  }
  const events = all('.sx__time-grid-event')
  const narrowest = events.toSorted((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0]
  out.narrowestEvent = narrowest && all('*', narrowest).slice(0, 8).map(el => box(el, narrowest.getBoundingClientRect()))
  out.emptyIcons = all('svg.lucide').filter(svg => !svg.children.length).length
  return out
}
