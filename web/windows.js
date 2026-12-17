// Retro Mac v1.1: click-in detail windows over the (unchanged) v1 dashboard.
// Classic-Mac window (striped title bar, close box, dither shadow, ~150 ms zoom-open) drawn black-on-white in v1's
// Menlo; face.js thresholds the frame to 1-bit and maps it to the active theme + tone, so windows are always native.
//   open:  click the WEATHER / TODAY / CREW panel, or keys 1 TODAY  2 CREW  3 WEATHER  4 HOUSE  5 ALERTS  6 LIMITS
//          (same key again closes, <- -> cycle while open)
//   close: Esc, the close box, a click outside the window, or 60 s without input
// Voice always wins: speech (face goes full screen) closes the window; the voice banner draws on top and the window
// dims underneath while HEARD / LISTENING / WORKING (its idle timer is paused meanwhile).
// Data: dash (ws: weather, agenda, day), crew (ws: status, since, last, hist), GET /house (read-only, 60 s cache), GET /limits.
(function () {
  const W = 512, H = 342;
  const MONO = 'Menlo, "Courier New", monospace';
  const font = (px, bold) => `${bold ? 'bold ' : ''}${px}px ${MONO}`;
  const WIN = { x: 10, y: 6, w: 486, h: 316, titleH: 20 };
  const OPEN_MS = 150, CLOSE_MS = 120, IDLE_MS = 60e3;
  const ORDER = ['today', 'crew', 'weather', 'house', 'alerts', 'limits', 'log'];
  const TAB = { today: 'TODAY', crew: 'CREW', weather: 'WEATHER', house: 'HOUSE', alerts: 'ALERTS', limits: 'LIMITS', log: 'LOG', about: 'ABOUT' };
  const SHORT = { weather: 'WX', alerts: 'ALERT' }, TINY = { today: 'DAY', weather: 'WX', alerts: 'ALRT', limits: 'LIM' };   // legend squeeze steps (Fable: 7 tabs)
  const DIM_STATES = new Set(['heard', 'listening', 'transcribing', 'working', 'error', 'failed']);
  const Z = { key: null, from: null, at: 0, closing: false, touched: 0, closeKey: null };
  let house = null, houseTry = 0;
  let limits = null, limitsTry = 0;              // GET /limits (Claude plan usage), only while LIMITS is open
  // Fable LOG window / inbox: GET /log = today's crew journal (server-side, survives restarts). Polled every 20 s while
  // open, every 90 s otherwise for the unread count in the legend. "Seen" = when the LOG window was last open.
  let jlog = null, jlogTry = 0, jlogSeen = 0, health = null, healthTry = 0;
  const mem = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
  const PERSIST = !/[?&]test(&|$)/.test(location.search);   // test pages never touch the kiosk's memory
  jlogSeen = PERSIST ? (+mem.get('rm-logseen') || 0) : 0;
  const debug = { opens: 0, closes: 0, lastClose: '' };

  // ------------------------------------------------------------------ helpers
  let PAT = null;
  function pats(ctx) {                           // 1-bit fill patterns (black on transparent), built once
    if (PAT) return PAT;
    const mk = (cells) => { const c = document.createElement('canvas'); c.width = c.height = 2; const g = c.getContext('2d');
      g.fillStyle = '#000'; cells.forEach(([x, y]) => g.fillRect(x, y, 1, 1)); return ctx.createPattern(c, 'repeat'); };
    PAT = { checker: mk([[0, 0], [1, 1]]), light: mk([[0, 0]]) };
    return PAT;
  }
  const blk = (ctx) => { ctx.fillStyle = '#000'; };
  const wht = (ctx) => { ctx.fillStyle = '#fff'; };
  function fit(ctx, text, maxW) {
    text = String(text == null ? '' : text);
    if (ctx.measureText(text).width <= maxW) return text;
    while (text.length > 1 && ctx.measureText(text + '..').width > maxW) text = text.slice(0, -1);
    return text + '..';
  }
  function wrap(ctx, text, maxW, max) {
    const words = String(text || '').split(/\s+/).filter(Boolean), lines = []; let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
    }
    if (cur) lines.push(cur);
    if (max && lines.length > max) { const rest = lines.slice(max - 1).join(' '); lines.length = max - 1; lines.push(fit(ctx, rest, maxW)); }
    return lines.map(l => fit(ctx, l, maxW));
  }
  function text(ctx, s, x, y, px, bold, align) {
    ctx.font = font(px, bold); ctx.textBaseline = 'top';
    const w = ctx.measureText(s).width;
    ctx.fillText(s, align === 'r' ? x - w : align === 'c' ? x - w / 2 : x, y);
    return w;
  }
  function box(ctx, x, y, w, h, th) { th = th || 2; ctx.fillRect(x, y, w, th); ctx.fillRect(x, y + h - th, w, th); ctx.fillRect(x, y, th, h); ctx.fillRect(x + w - th, y, th, h); }
  function dots(ctx, x, y, w) { for (let xx = x; xx < x + w; xx += 4) ctx.fillRect(xx, y, 2, 1); }
  function dashRect(ctx, r) {                    // zoom outline: 2 px dashes
    const { x, y, w, h } = r;
    for (let xx = x; xx < x + w; xx += 6) { ctx.fillRect(xx, y, 3, 2); ctx.fillRect(xx, y + h - 2, 3, 2); }
    for (let yy = y; yy < y + h; yy += 6) { ctx.fillRect(x, yy, 2, 3); ctx.fillRect(x + w - 2, yy, 2, 3); }
  }
  function check(ctx, x, y) {                    // 1-bit check mark, ~9x7
    for (let k = 0; k < 3; k++) ctx.fillRect(x + k * 2, y + 3 + k * 2, 2, 2);
    for (let k = 0; k < 4; k++) ctx.fillRect(x + 4 + k * 2, y + 5 - k * 2, 2, 2);
  }
  const RT = window.RetroTime;     // panels.js: wall clock in the server's time zone
  const clock = (ms) => RT.clock(ms);
  const hr = (ms) => RT.hr(ms);
  function dur(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return `${sec}S`;
    const m = Math.floor(sec / 60); if (m < 60) return `${m}M`;
    const h = Math.floor(m / 60); if (h < 48) return `${h}H ${m % 60}M`;
    return `${Math.floor(h / 24)}D`;
  }
  const hmm = (sec) => { sec = Math.max(0, Math.floor(sec)); const m = Math.floor(sec / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
  const inTime = (ms) => { const m = Math.max(1, Math.ceil(ms / 60e3)); return m < 60 ? `IN ${m} MIN` : `IN ${Math.floor(m / 60)}H ${m % 60}M`; };
  const mmss = (sec) => { sec = Math.max(0, Math.floor(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  function icon(ctx, kind, x, y, s, t) {
    if (!window.RetroCards || !RetroCards.drawIcon) return;
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s); RetroCards.drawIcon(ctx, kind || 'cloud', 0, 0, t); ctx.restore();
  }

  // ------------------------------------------------------------------ data
  function fetchHouse() {
    houseTry = Date.now();
    fetch('/house', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(j => { if (j && j.ok) house = j; }).catch(() => {});
  }
  function houseTick() {                         // 60 s while HOUSE/ALERTS is open, else every 5 min (badge)
    const every = Z.key === 'house' || Z.key === 'alerts' ? 60e3 : 300e3;
    if (Date.now() - houseTry > every) fetchHouse();
  }
  const attnRows = (D) => (D.agenda || []).filter(r => r.k === 'attn');
  function alertItems(D) {
    const out = [];
    const att = house && Array.isArray(house.attention) && house.attention.length ? house.attention : attnRows(D).map(r => ({ t: r.title, since: null }));
    for (const a of att) out.push({ kind: 'you', t: String(a.t || '').toUpperCase(), d: a.since ? `ON YOUR LIST SINCE ${clock(a.since * 1000)}` : 'ON YOUR LIST' });
    for (const s of (house && house.alerts) || []) out.push({ kind: 'sys', t: String(s), d: `HOUSE CHECK ${clock(house.at * 1000)}` });
    return out;
  }
  function houseDown() { return house ? (house.services || []).filter(s => !s.up).length : 0; }
  function fetchLimits() {
    limitsTry = Date.now();
    fetch('/limits', { cache: 'no-store' }).then(r => r.json()).then(j => { if (j && typeof j.ok === 'boolean') limits = j; })
      .catch(() => { if (!limits) limits = { ok: false, error: 'kiosk server unreachable' }; });
  }
  function limitsTick() { if (Z.key === 'limits' && !Z.closing && Date.now() - limitsTry > 60e3) fetchLimits(); }
  function fetchLog() {
    jlogTry = Date.now();
    fetch('/log', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(j => { if (j && j.ok) jlog = j; }).catch(() => {});
  }
  function logTick() {
    const open = Z.key === 'log' || Z.key === 'about';
    if (Date.now() - jlogTry > (open ? 20e3 : 90e3)) fetchLog();
    if (Z.key === 'log' && !Z.closing && jlog) markSeen();
  }
  function markSeen() {
    const last = jlog && jlog.entries.length ? jlog.entries[jlog.entries.length - 1].at : 0;
    if (last > jlogSeen) { jlogSeen = last; if (PERSIST) mem.set('rm-logseen', String(last)); }
  }
  const unread = () => (jlog ? jlog.entries.filter(e => e.at > jlogSeen && e.kind !== 'asked').length : 0);
  function fetchHealth() {
    healthTry = Date.now();
    fetch('/health', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(j => { if (j && j.ok) health = j; }).catch(() => {});
  }

  // ------------------------------------------------------------------ chrome
  function chrome(ctx, r, title, t) {
    const { x, y, w, h, titleH: th } = r, P = pats(ctx);
    ctx.fillStyle = P.checker; ctx.fillRect(x + 5, y + h, w, 5); ctx.fillRect(x + w, y + 5, 5, h);   // dither shadow
    wht(ctx); ctx.fillRect(x, y, w, h);
    blk(ctx); box(ctx, x, y, w, h, 2);
    for (let yy = y + 4; yy < y + th - 1; yy += 3) ctx.fillRect(x + 4, yy, w - 8, 1);                 // title stripes
    ctx.fillRect(x, y + th, w, 2);
    ctx.font = font(13, true);
    const tt = fit(ctx, title, w - 90), tw = ctx.measureText(tt).width;
    wht(ctx); ctx.fillRect(x + (w - tw) / 2 - 8, y + 3, tw + 16, th - 5);
    blk(ctx); ctx.textBaseline = 'middle'; ctx.fillText(tt, x + (w - tw) / 2, y + th / 2 + 1);
    // close box (left, classic Mac): white plate, 2 px square
    wht(ctx); ctx.fillRect(x + 7, y + 3, 21, th - 5);
    blk(ctx); box(ctx, x + 10, y + 4, 14, 13, 2);
    return { x: x + 12, y: y + th + 9, w: w - 24, h: h - th - 9 - 26 };
  }
  const CLOSE_HIT = () => ({ x: WIN.x + 2, y: WIN.y, w: 32, h: WIN.titleH + 2 });
  function footer(ctx, key, D) {
    const y = WIN.y + WIN.h - 19, x0 = WIN.x + 12, x1 = WIN.x + WIN.w - 12;
    blk(ctx); dots(ctx, x0, y - 4, x1 - x0);
    const hint = D.ptt ? 'SPACE = ASK ME ABOUT THIS' : 'SAY "ALFRED" = ASK ME ABOUT THIS';
    ctx.font = font(10, true);
    let x = x1;
    for (let i = ORDER.length - 1; i >= 0; i--) {   // tab strip, right aligned: current one inverted
      const k = ORDER[i], s = `${i + 1} ${TAB[k]}`, w = ctx.measureText(s).width;
      x -= w + 8;
      if (k === key) { blk(ctx); ctx.fillRect(x - 3, y - 1, w + 6, 13); wht(ctx); } else blk(ctx);
      ctx.textBaseline = 'top'; ctx.fillText(s, x, y + 1);
      x -= 2;
    }
    blk(ctx); ctx.font = font(10, true);
    const room = x - x0 - 10;
    const alts = D.ptt ? [hint, 'SPACE = ASK ME', 'SPACE=ASK'] : [hint, 'SAY ALFRED = ASK', 'ASK ME'];   // short forms once 7 tabs crowd it
    const fits = alts.find(s => ctx.measureText(s).width <= room);
    if (fits) {                                          // keycap plate around SPACE / the hint
      box(ctx, x0, y - 1, ctx.measureText(fits).width + 10, 13, 1); ctx.fillText(fits, x0 + 5, y + 1);
    } else ctx.fillText(fit(ctx, hint, room), x0, y + 1);
  }

  // ------------------------------------------------------------------ TODAY
  function eventsOf(D) {
    const day = D.day || {};
    return (day.events || []).map(e => ({ title: String(e.title || '').toUpperCase(), k: e.k, s: Date.parse(e.s), e: Date.parse(e.e) }))
      .filter(e => !isNaN(e.s));
  }
  function wxAt(D, ms) {
    const hs = (D.weather && D.weather.hours) || [];
    for (const h of hs) { const t0 = Date.parse(h.h); if (ms >= t0 && ms < t0 + 3600e3) return h; }
    return null;
  }
  const SCHOOL = /school|drop[- ]?off|pick[- ]?up|pickup|carpool|class|camp/i;
  function gear(h) {
    if (!h) return '';
    if (h.pop >= 40) return h.snow ? 'BOOTS + COAT' : 'UMBRELLA';
    if (h.temp <= 40) return 'WARM COAT + HAT';
    if (h.temp < 55) return 'JACKET';
    if (h.temp >= 85) return 'WATER';
    return '';
  }
  function wxShort(h) { return h ? `${h.temp}\u00b0 ${h.pop >= 30 ? h.pop + '% ' + (h.snow ? 'SNOW' : 'RAIN') : 'DRY'}` : ''; }
  function prepLines(D, evs, now) {
    const out = [];
    const runs = evs.filter(e => e.s > now - 10 * 60e3 && SCHOOL.test(e.title)).slice(0, 2);
    for (const e of runs) {
      const h = wxAt(D, e.s); if (!h) continue;
      const g = gear(h);
      out.push({ t: `${clock(e.s)} ${e.title}`, b: true }, { t: `${wxShort(h)}${g ? ' \u2192 ' + g : ''}`, hot: h.pop >= 40 });
    }
    if (!runs.length) {
      const nx = evs.find(e => e.s > now && e.k === 'event'), h = nx && wxAt(D, nx.s);
      if (h) out.push({ t: `AT ${clock(nx.s)}: ${wxShort(h)}`, b: true }, ...(gear(h) ? [{ t: '\u2192 ' + gear(h), hot: h.pop >= 40 }] : []));
      else out.push({ t: 'NO SCHOOL RUN LEFT TODAY', b: true });
    }
    for (const ln of ((D.weather && D.weather.lines) || [])) out.push({ t: ln.t, hot: !!ln.hot });
    return out;
  }
  function drawToday(ctx, c, D, t) {
    const now = Date.now(), evs = eventsOf(D), day = D.day || {};
    const live = evs.filter(e => e.k === 'event' && e.s <= now && e.e > now);
    const next = evs.find(e => e.s > now);
    let y = c.y;
    // NEXT bar
    blk(ctx); ctx.fillRect(c.x, y, c.w, 32); wht(ctx);
    let top = next ? `NEXT \u25b6 ${clock(next.s)}` : 'NEXT \u25b6';
    if (live.length) top += `   NOW: ${live[0].title} (TILL ${clock(live[0].e)})`;
    ctx.font = font(10, true); ctx.textBaseline = 'top'; ctx.fillText(fit(ctx, top, c.w - 130), c.x + 8, y + 4);
    ctx.font = font(14, true); ctx.fillText(fit(ctx, next ? next.title : evs.length ? 'NOTHING ELSE TODAY' : 'NOTHING ON THE CALENDAR', c.w - 130), c.x + 8, y + 16);
    if (next) {
      const s = hmm((next.s - now) / 1000);
      const w = text(ctx, s, c.x + c.w - 8, y + 5, 22, true, 'r');
      text(ctx, 'IN', c.x + c.w - 14 - w, y + 16, 11, true, 'r');
    } else text(ctx, clock(now), c.x + c.w - 8, y + 5, 22, true, 'r');
    y += 38;
    // timeline
    const d0 = RT.dayStart(now);
    let h0 = 7, h1 = 22;
    for (const e of evs) { h0 = Math.min(h0, RT.parts(e.s).h); h1 = Math.max(h1, Math.min(24, Math.ceil((e.e - d0) / 3600e3))); }
    const X = (ms) => c.x + 2 + Math.round(Math.max(0, Math.min(1, ((ms - d0) / 3600e3 - h0) / (h1 - h0))) * (c.w - 4));
    blk(ctx); ctx.fillRect(c.x, y + 15, c.w, 2);
    ctx.font = font(10, false); ctx.textBaseline = 'top';
    for (let hh = h0; hh <= h1; hh++) {
      const xx = X(d0 + hh * 3600e3);
      ctx.fillRect(xx, y + 17, 1, hh % 3 === 0 ? 4 : 2);
      if (hh % 3 === 0 && hh < h1) { const s = hh === 12 ? '12P' : hh === 0 || hh === 24 ? '12A' : hh > 12 ? `${hh - 12}P` : `${hh}A`; ctx.fillText(s, xx - ctx.measureText(s).width / 2, y + 22); }
    }
    const P = pats(ctx);
    for (const e of evs) {
      const a = X(e.s);
      if (e.k === 'remind') { blk(ctx); ctx.fillRect(a - 2, y + 5, 5, 5); ctx.fillRect(a - 1, y + 3, 3, 9); continue; }
      const b = Math.max(a + 3, X(e.e));
      if (e.e <= now) { ctx.fillStyle = P.checker; ctx.fillRect(a, y + 3, b - a, 11); blk(ctx); box(ctx, a, y + 3, b - a, 11, 1); }
      else if (e === next || e.s <= now) { blk(ctx); ctx.fillRect(a, y + 3, b - a, 11); }
      else { wht(ctx); ctx.fillRect(a, y + 3, b - a, 11); blk(ctx); box(ctx, a, y + 3, b - a, 11, 1); }
    }
    const nx = X(now); blk(ctx); ctx.fillRect(nx - 1, y - 1, 2, 18);
    if (Math.floor(t / 600) % 2) { ctx.fillRect(nx - 4, y - 3, 8, 2); ctx.fillRect(nx - 3, y - 1, 6, 1); }
    y += 38;
    // list (left) + prep (right)
    const bottom = c.y + c.h - 30, LW = 288, LH = 15;
    let list = evs.slice();
    const ni = next ? list.indexOf(next) : list.length;
    const cap = Math.floor((bottom - y - 4) / LH) - ((day.allday || []).length ? 1 : 0);
    let from = Math.max(0, Math.min(ni - 2, list.length - cap));
    list = list.slice(from, from + cap);
    let ly = y;
    if ((day.allday || []).length) { blk(ctx); text(ctx, fit(ctx, 'ALL DAY: ' + day.allday.join(' \u00b7 ').toUpperCase(), LW), c.x, ly, 11, true); ly += LH; }
    if (!evs.length) { blk(ctx); text(ctx, 'NO TIMED EVENTS TODAY', c.x, ly, 12, false); }
    for (const e of list) {
      const past = e.e <= now && e.k === 'event' || (e.k === 'remind' && e.s <= now), isLive = e.s <= now && e.e > now, isNext = e === next;
      blk(ctx);
      if (isNext) { ctx.fillRect(c.x - 3, ly - 2, LW + 4, LH); wht(ctx); }
      text(ctx, clock(e.s), c.x + 46, ly, 12, true, 'r');
      ctx.font = font(12, isNext); ctx.fillText(fit(ctx, (e.k === 'remind' ? '* ' : '') + e.title, LW - 56 - 58), c.x + 54, ly);
      if (past) check(ctx, c.x + LW - 14, ly + 1);
      else if (isLive) { ctx.fillRect(c.x + LW - 34, ly - 1, 32, 13); wht(ctx); text(ctx, 'NOW', c.x + LW - 18, ly + 1, 10, true, 'c'); }
      else if (isNext) text(ctx, inTime(e.s - now), c.x + LW - 3, ly, 11, true, 'r');
      ly += LH;
    }
    // prep box
    const px = c.x + LW + 12, pw = c.x + c.w - px, ph = bottom - y - 2;
    blk(ctx); box(ctx, px, y - 2, pw, ph, 2);
    ctx.fillRect(px, y - 2, pw, 15); wht(ctx); text(ctx, 'PREP', px + 7, y + 1, 11, true);
    let py = y + 17;
    ctx.font = font(11, false);
    for (const ln of prepLines(D, evs, now)) {
      ctx.font = font(11, !!(ln.b || ln.hot));
      for (const l of wrap(ctx, ln.t, pw - 16, 2)) {
        if (py + 12 > y - 2 + ph - 3) break;
        if (ln.hot) { blk(ctx); ctx.fillRect(px + 4, py - 1, pw - 8, 13); wht(ctx); } else blk(ctx);
        ctx.fillText(l, px + 8, py); py += 13;
      }
      py += 2;
    }
    // tomorrow morning
    const ty = c.y + c.h - 22;
    blk(ctx); dots(ctx, c.x, ty - 5, c.w);
    const tw = text(ctx, 'TOMORROW AM', c.x, ty + 1, 11, true);
    const tm = (day.tmr || []).map(e => `${clock(Date.parse(e.s))} ${String(e.title).toUpperCase()}`);
    const h8 = wxAt(D, RT.dayStart(RT.dayStart(now) + 36 * 3600e3) + 8 * 3600e3);   // tomorrow 8 AM, server time
    const wtxt = h8 ? `8A ${wxShort(h8)}${gear(h8) ? ' \u2192 ' + gear(h8) : ''}` : '';
    ctx.font = font(11, true); const ww = wtxt ? ctx.measureText(wtxt).width : 0;
    if (wtxt) { ctx.fillText(wtxt, c.x + c.w - ww, ty + 1); }
    ctx.font = font(11, false);
    ctx.fillText(fit(ctx, tm.length ? tm.join(' \u00b7 ') : 'NOTHING BEFORE 1 PM', c.w - tw - ww - 24), c.x + tw + 10, ty + 1);
  }

  // ------------------------------------------------------------------ CREW
  const NAMES = { alfred: 'ALFRED', scout: 'SCOUT', maker: 'MAKER' };
  const ROLE = { alfred: 'CHIEF OF STAFF', scout: 'RESEARCH', maker: 'BUILDER' };
  function drawCrewWin(ctx, c, D, t) {
    const gap = 8, cw = Math.floor((c.w - 2 * gap) / 3), now = Date.now() / 1000;
    ['alfred', 'scout', 'maker'].forEach((a, i) => {
      const m = (D.crew && D.crew[a]) || { status: 'idle', label: '' };
      const x = c.x + i * (cw + gap), y = c.y, h = c.h, active = m.status && m.status !== 'idle';
      blk(ctx); box(ctx, x, y, cw, h, 2);
      if (window.RetroCards && RetroCards.glyph) { ctx.save(); ctx.translate(x + 9, y + 7); ctx.scale(2, 2); RetroCards.glyph(ctx, m.status || 'idle', 0, 0, t, false); ctx.restore(); }
      blk(ctx); text(ctx, NAMES[a], x + 36, y + 6, 16, true);
      text(ctx, ROLE[a], x + 36, y + 25, 10, false);
      // status bar
      const sy = y + 42, since = m.since ? now - m.since : null;
      if (active) { ctx.fillRect(x + 6, sy, cw - 12, 18); wht(ctx); } else box(ctx, x + 6, sy, cw - 12, 18, 1);
      const st = (active ? (Math.floor(t / 500) % 2 ? '\u25cf ' : '\u25cb ') : '') + String(m.status || 'idle').toUpperCase();
      text(ctx, st, x + 12, sy + 4, 12, true);
      if (since != null) text(ctx, (active ? 'FOR ' : '') + (active ? mmss(since) : dur(since)), x + cw - 12, sy + 5, 10, true, 'r');
      blk(ctx);
      let yy = sy + 26;
      text(ctx, 'NOW', x + 8, yy, 10, true); yy += 13;
      ctx.font = font(12, active);
      const task = active ? (m.label || String(m.status).toUpperCase()) : 'NOTHING RIGHT NOW';
      for (const l of wrap(ctx, task, cw - 16, 2)) { ctx.fillText(l, x + 8, yy); yy += 14; }
      yy = sy + 84; dots(ctx, x + 8, yy, cw - 16); yy += 7;
      text(ctx, 'LAST DONE', x + 8, yy, 10, true); yy += 13;
      const last = m.last;
      if (last) {
        ctx.font = font(12, true);
        for (const l of wrap(ctx, last.label, cw - 16, 2)) { ctx.fillText(l, x + 8, yy); yy += 14; }
        text(ctx, `${clock(last.at * 1000)} \u00b7 ${dur(now - last.at)} AGO`, x + 8, yy, 10, false); yy += 12;
        if (last.took) { text(ctx, `TOOK ${dur(last.took)}`, x + 8, yy, 10, false); yy += 12; }
      } else { ctx.font = font(11, false); ctx.fillText('NOTHING LOGGED YET', x + 8, yy); yy += 14; }
      const hist = (m.hist || []).slice(1, 4);
      if (hist.length && yy + 30 < y + h) {
        yy += 4; dots(ctx, x + 8, yy, cw - 16); yy += 7;
        text(ctx, 'EARLIER', x + 8, yy, 10, true); yy += 13;
        for (const e of hist) {
          if (yy + 12 > y + h - 4) break;
          const tw = text(ctx, clock(e.at * 1000), x + 8, yy, 10, true);
          ctx.font = font(10, false); ctx.fillText(fit(ctx, e.label, cw - 24 - tw), x + 14 + tw, yy); yy += 12;
        }
      }
    });
  }

  // ------------------------------------------------------------------ WEATHER
  function drawWeatherWin(ctx, c, D, t) {
    const wx = D.weather; blk(ctx);
    if (!wx) { text(ctx, 'LOADING WEATHER..', c.x, c.y + 4, 14, true); return; }
    icon(ctx, wx.icon, c.x + 6, c.y + 8, 1.15, t);
    blk(ctx); ctx.font = font(44, true); ctx.textBaseline = 'alphabetic';
    const ts = `${wx.temp}\u00b0`; ctx.fillText(ts, c.x + 64, c.y + 46);
    const tx = c.x + 64 + ctx.measureText(ts).width + 10, lw = c.x + 242 - tx;
    ctx.font = font(13, true); ctx.textBaseline = 'top'; ctx.fillText(fit(ctx, wx.cond, lw), tx, c.y + 6);
    ctx.font = font(11, false);
    ctx.fillText(fit(ctx, `FEELS ${wx.feels}\u00b0`, lw), tx, c.y + 24);
    ctx.fillText(fit(ctx, `WIND ${wx.wind}${wx.gust && wx.gust > wx.wind + 4 ? '-' + wx.gust : ''} MPH`, lw), tx, c.y + 37);
    ctx.fillText(fit(ctx, `HI ${wx.hi}\u00b0 LO ${wx.lo}\u00b0`, lw), tx, c.y + 50);
    // prep box (right)
    const px = c.x + 248, pw = c.x + c.w - px, ph = 66;
    box(ctx, px, c.y, pw, ph, 2); ctx.fillRect(px, c.y, pw, 15);
    wht(ctx); text(ctx, 'WEAR / BRING', px + 7, c.y + 3, 11, true);
    let py = c.y + 19;
    for (const ln of (wx.lines || []).slice(0, 3)) {
      ctx.font = font(11, true);
      if (ln.hot) { blk(ctx); ctx.fillRect(px + 4, py - 1, pw - 8, 13); wht(ctx); } else blk(ctx);
      ctx.fillText(fit(ctx, ln.t, pw - 16), px + 8, py); py += 15;
    }
    // next 12 hours
    let y = c.y + 76;
    const hrs = Array.isArray(wx.hourly) ? wx.hourly.slice(0, 12) : [];
    blk(ctx); ctx.fillRect(c.x, y, c.w, 15); wht(ctx);
    text(ctx, 'NEXT 12 HOURS', c.x + 7, y + 3, 11, true);
    text(ctx, 'BAR = CHANCE OF RAIN   DOTS = SNOW', c.x + c.w - 7, y + 3, 10, true, 'r');
    y += 21; blk(ctx);
    const cw = c.w / Math.max(1, hrs.length), P = pats(ctx), barH = 44;
    hrs.forEach((h, i) => {
      const cx = Math.round(c.x + i * cw + cw / 2);
      if (i) { for (let yy = y; yy < y + 112; yy += 3) ctx.fillRect(Math.round(c.x + i * cw), yy, 1, 1); }
      blk(ctx);
      if (i === 0) { ctx.fillRect(cx - 15, y - 1, 30, 13); wht(ctx); text(ctx, 'NOW', cx, y + 1, 10, true, 'c'); blk(ctx); }
      else text(ctx, h.t, cx, y + 1, 10, true, 'c');
      icon(ctx, h.icon, cx - 9, y + 16, 0.4, t);
      blk(ctx); text(ctx, `${h.temp}\u00b0`, cx, y + 36, 12, true, 'c');
      const by = y + 52, pop = Math.max(0, Math.min(100, h.pop || 0)), bh = Math.round((barH - 4) * pop / 100);
      box(ctx, cx - 7, by, 14, barH, 1);
      if (bh > 0) {
        if (h.snow || h.icon === 'snow') { ctx.fillStyle = P.checker; ctx.fillRect(cx - 5, by + barH - 2 - bh, 10, bh); }
        else { blk(ctx); ctx.fillRect(cx - 5, by + barH - 2 - bh, 10, bh); }
      }
      blk(ctx); text(ctx, `${pop}%`, cx, by + barH + 3, 10, false, 'c');
    });
    // tomorrow
    const ty = c.y + c.h - 22;
    blk(ctx); dots(ctx, c.x, ty - 5, c.w);
    const nn = wx.noon;
    let x = c.x + text(ctx, 'TOMORROW NOON', c.x, ty + 1, 11, true) + 10;
    if (nn) { icon(ctx, nn.icon, x, ty - 2, 0.36, t); x += 22; blk(ctx); ctx.font = font(11, false); ctx.textBaseline = 'top'; const s = fit(ctx, `${nn.temp}\u00b0 ${nn.cond} \u00b7 ${nn.pop}% RAIN`, 210); ctx.fillText(s, x, ty + 1); }
    const days = (wx.daily || []).filter(d => d.d !== 'TODAY').slice(0, 2).map(d => `${d.d} ${d.hi}\u00b0/${d.lo}\u00b0`);
    if (days.length) { blk(ctx); text(ctx, days.join('  '), c.x + c.w, ty + 1, 11, true, 'r'); }
  }

  // ------------------------------------------------------------------ HOUSE
  function drawHouse(ctx, c, D, t) {
    blk(ctx);
    if (!house) { text(ctx, 'CHECKING THE HOUSE..', c.x, c.y + 4, 14, true); return; }
    const LW = 232;
    text(ctx, 'SERVICES', c.x, c.y, 11, true);
    let y = c.y + 15;
    for (const s of house.services || []) {
      blk(ctx);
      if (!s.up) { ctx.fillRect(c.x - 3, y - 2, LW + 6, 15); wht(ctx); }
      if (s.up) ctx.fillRect(c.x + 1, y + 2, 8, 8); else { box(ctx, c.x + 1, y + 2, 8, 8, 2); }
      text(ctx, s.name, c.x + 15, y, 12, !s.up);
      text(ctx, (s.up ? '' : '! ') + s.note, c.x + LW, y + 1, 10, !s.up, 'r');
      y += 16;
    }
    // right column: disk, mic, audit
    const x2 = c.x + LW + 18, w2 = c.x + c.w - x2;
    let ry = c.y; blk(ctx);
    text(ctx, 'DISK', x2, ry, 11, true);
    if (house.disk) {
      const dk = house.disk, used = 1 - dk.pct_free / 100;
      text(ctx, `${dk.pct_free}% FREE`, x2 + w2, ry, 11, true, 'r');
      box(ctx, x2, ry + 15, w2, 12, 2); ctx.fillRect(x2 + 3, ry + 18, Math.round((w2 - 6) * used), 6);
      text(ctx, `${dk.free_gb} GB FREE OF ${dk.total_gb} GB`, x2, ry + 31, 11, false);
    }
    ry += 50;
    text(ctx, 'MIC', x2, ry, 11, true);
    if (house.mic) {
      text(ctx, house.mic.ptt ? 'PUSH-TO-TALK ON' : 'WAKE WORD', x2 + w2, ry, 10, false, 'r');
      if (house.mic.open) { ctx.fillRect(x2, ry + 13, w2, 15); wht(ctx); }
      text(ctx, house.mic.note, x2 + 4, ry + 15, 12, true); blk(ctx);
    }
    ry += 36;
    text(ctx, 'LAST AUDIT', x2, ry, 11, true);
    const au = house.audit;
    if (au) {
      const at = au.at ? Date.parse(au.at) : null;
      text(ctx, `${at ? clock(at) : '--'} \u00b7 ${au.alert ? 'SEVERE' : au.sev || (au.ok ? 'OK' : 'FAILED')}`, x2 + w2, ry, 10, true, 'r');
      ctx.font = font(11, false); let yy = ry + 14;
      for (const l of wrap(ctx, au.line || (au.ok ? 'OK' : 'DID NOT FINISH'), w2, 3)) { ctx.fillText(l, x2, yy); yy += 13; }
    } else text(ctx, 'NO REPORT FOUND', x2, ry + 14, 11, false);
    // jobs
    y = Math.max(y, ry + 56) + 4;
    blk(ctx); dots(ctx, c.x, y - 4, c.w); y += 3;
    text(ctx, 'JOBS TODAY', c.x, y, 11, true);
    text(ctx, `CHECKED ${clock(house.at * 1000)}`, c.x + c.w, y, 10, false, 'r');
    y += 15;
    const jobs = house.jobs || [];
    const ni = Math.max(0, jobs.findIndex(j => j.st === 'NEXT'));
    const room = Math.max(1, Math.floor((c.y + c.h - 16 - y) / 14));
    const from = Math.max(0, Math.min(ni - 2, jobs.length - room));
    if (!jobs.length) { text(ctx, 'NO SCHEDULED JOBS TODAY', c.x, y, 11, false); y += 14; }
    for (const j of jobs.slice(from, from + room)) {
      blk(ctx); const nx = j.st === 'NEXT';
      if (nx) { ctx.fillRect(c.x - 3, y - 2, c.w + 6, 14); wht(ctx); }
      text(ctx, clock(j.ts * 1000), c.x + 46, y, 11, true, 'r');
      ctx.font = font(11, nx); ctx.fillText(fit(ctx, j.name, c.w - 160), c.x + 56, y);
      const st = j.st === 'NEXT' ? 'NEXT IN ' + dur(j.ts - Date.now() / 1000) : j.st === 'DONE' ? 'DONE' : j.st === 'FAIL' ? '! FAILED' : 'LATER';
      const sw = text(ctx, st, c.x + c.w, y, 11, nx || j.st === 'FAIL', 'r');
      if (j.st === 'DONE') check(ctx, c.x + c.w - sw - 14, y + 1);
      y += 14;
    }
    if (house.next_job) {
      blk(ctx); const nj = house.next_job;
      const sameDay = RT.sameDay(nj.ts * 1000, Date.now());
      const when = (sameDay ? '' : ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][RT.parts(nj.ts * 1000).dow] + ' ') + clock(nj.ts * 1000);
      ctx.font = font(11, true); ctx.textBaseline = 'top';
      ctx.fillText(fit(ctx, `NEXT JOB: ${nj.name} \u00b7 ${when} (IN ${dur(nj.ts - Date.now() / 1000)})`, c.w), c.x, c.y + c.h - 12);
    }
  }

  // ------------------------------------------------------------------ ALERTS
  function drawAlerts(ctx, c, D, t) {
    const items = alertItems(D); blk(ctx);
    if (!items.length) {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2 - 30;
      for (let k = 0; k < 4; k++) ctx.fillRect(cx - 22 + k * 5, cy - 8 + k * 5, 6, 6);          // big 1-bit check
      for (let k = 0; k < 7; k++) ctx.fillRect(cx - 2 + k * 5, cy + 7 - k * 5, 6, 6);
      text(ctx, 'ALL QUIET', cx, cy + 26, 30, true, 'c');
      text(ctx, 'NOTHING NEEDS YOU RIGHT NOW', cx, cy + 64, 12, false, 'c');
      if (house) text(ctx, `HOUSE: ALL ${(house.services || []).length} SERVICES UP`, cx, cy + 80, 11, false, 'c');
      return;
    }
    const nYou = items.filter(i => i.kind === 'you').length, nSys = items.length - nYou;
    text(ctx, `${nYou} NEED${nYou === 1 ? 'S' : ''} YOU \u00b7 ${nSys} SYSTEM`, c.x, c.y, 11, true);
    if (house) text(ctx, `CHECKED ${clock(house.at * 1000)}`, c.x + c.w, c.y, 10, false, 'r');
    let y = c.y + 16; const RH = 34;
    for (const it of items) {
      if (y + RH > c.y + c.h + 2) { blk(ctx); text(ctx, `+ ${items.length - items.indexOf(it)} MORE`, c.x, y, 11, true); break; }
      blk(ctx);
      if (it.kind === 'you') { ctx.fillRect(c.x, y, c.w, RH - 4); wht(ctx); } else box(ctx, c.x, y, c.w, RH - 4, 2);
      box(ctx, c.x + 7, y + 6, 18, 18, 2); text(ctx, '!', c.x + 16, y + 9, 13, true, 'c');
      ctx.font = font(13, true); ctx.textBaseline = 'top'; ctx.fillText(fit(ctx, it.t, c.w - 44), c.x + 34, y + 4);
      ctx.font = font(10, false); ctx.fillText(fit(ctx, it.d, c.w - 44), c.x + 34, y + 18);
      y += RH;
    }
  }

  // ------------------------------------------------------------------ LIMITS
  const LIM_NOTE = { '5-HOUR': 'ROLLING SESSION', WEEK: 'ALL MODELS', 'OPUS WK': 'OPUS ONLY', 'SONNET WK': 'SONNET ONLY' };
  const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  function resetAt(ms) {                         // "4:30P" today, "TUE 2P" / "TUE 2:30P" another day (server time)
    if (RT.sameDay(ms, Date.now())) return clock(ms);
    const p = RT.parts(ms);
    return `${DOW[p.dow]} ${p.m ? clock(ms) : hr(ms)}`;
  }
  const limRows = () => (limits && limits.ok && Array.isArray(limits.windows) ? limits.windows : []);
  const limDur = (sec) => (sec >= 48 * 3600 ? `${Math.floor(sec / 86400)}D ${Math.floor(sec / 3600) % 24}H` : dur(sec));
  function drawLimits(ctx, c, D, t) {
    blk(ctx);
    if (!limits) { text(ctx, 'CHECKING LIMITS..', c.x, c.y + 4, 14, true); return; }
    const rows = limRows();
    if (!rows.length) {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2 - 40, nc = limits.error === 'not configured';
      box(ctx, cx - 16, cy - 18, 32, 26, 2); text(ctx, '?', cx, cy - 13, 18, true, 'c');
      text(ctx, nc ? 'NOT CONFIGURED' : 'LIMITS UNAVAILABLE', cx, cy + 20, 24, true, 'c');
      ctx.font = font(12, false); let yy = cy + 56;
      const msg = nc ? 'THE CLAUDE USAGE WINDOW NEEDS HERMES' : String(limits.error || 'NO ANSWER').toUpperCase();
      for (const l of wrap(ctx, msg, c.w - 60, 2)) { text(ctx, l, cx, yy, 12, false, 'c'); yy += 15; }
      return;
    }
    const at = (limits.at || 0) * 1000, stale = Date.now() - at > 10 * 60e3;
    text(ctx, 'CLAUDE PLAN USAGE', c.x, c.y, 11, true);
    if (stale) { ctx.font = font(10, true); const s = `AS OF ${clock(at)}`, w = ctx.measureText(s).width;
      ctx.fillRect(c.x + c.w - w - 6, c.y - 2, w + 6, 14); wht(ctx); text(ctx, s, c.x + c.w - 3, c.y, 10, true, 'r'); blk(ctx); }
    else text(ctx, `CHECKED ${clock(at)}`, c.x + c.w, c.y, 10, false, 'r');
    let y = c.y + 20;
    const RH = Math.min(56, Math.floor((c.h - 44) / Math.max(1, rows.length))), BW = c.w - 104;
    rows.forEach((r, i) => {
      const used = Math.max(0, Math.min(100, Math.round(r.used || 0))), left = 100 - used, rs = r.reset ? r.reset * 1000 : null;
      blk(ctx);
      const lw = text(ctx, r.label, c.x, y, 16, true);
      if (LIM_NOTE[r.label]) text(ctx, LIM_NOTE[r.label], c.x + lw + 10, y + 5, 10, false);
      if (rs) text(ctx, `RESETS ${resetAt(rs)}`, c.x + c.w, y + 3, 11, true, 'r');
      box(ctx, c.x, y + 21, BW, 16, 2);
      if (used) ctx.fillRect(c.x + 3, y + 24, Math.round((BW - 6) * used / 100), 10);
      ctx.font = font(14, true); const ls = `${left}% LEFT`, lsw = ctx.measureText(ls).width;
      if (left <= 10) { ctx.fillRect(c.x + c.w - lsw - 8, y + 20, lsw + 8, 18); wht(ctx); }
      text(ctx, ls, c.x + c.w - 4, y + 22, 14, true, 'r'); blk(ctx);
      text(ctx, `${used}% USED`, c.x, y + 40, 10, false);
      if (rs) text(ctx, rs > Date.now() ? `IN ${limDur((rs - Date.now()) / 1000)}` : 'RESETTING', c.x + BW, y + 40, 10, false, 'r');
      if (i < rows.length - 1) dots(ctx, c.x, y + RH - 5, c.w);
      y += RH;
    });
    const by = c.y + c.h - 12;
    blk(ctx); dots(ctx, c.x, by - 5, c.w);
    ctx.font = font(10, false); ctx.textBaseline = 'top';
    ctx.fillText(fit(ctx, limits.stale ? 'BAR = USED \u00b7 LAST CHECK FAILED, SHOWING THE LAST GOOD READING' : 'BAR = USED \u00b7 YOUR CLAUDE LOGIN VIA HERMES \u00b7 RECHECKS EVERY 5 MIN', c.w), c.x, by + 1);
  }

  // ------------------------------------------------------------------ LOG (Fable: what the crew did today)
  const KIND_TAG = { done: 'DID', reply: 'SAID', failed: 'FAIL', asked: 'YOU' };
  function logRows() { return jlog ? jlog.entries.slice() : []; }
  function drawLog(ctx, c, D, t) {
    blk(ctx);
    if (!jlog) { text(ctx, 'READING THE LOG..', c.x, c.y + 4, 14, true); return; }
    const rows = logRows(), cnt = jlog.counts || {}, now = Date.now();
    // tally strip: one box per agent (jobs done + replies), like the CREW window columns
    const gap = 6, bw = Math.floor((c.w - 2 * gap) / 3);
    ['alfred', 'scout', 'maker'].forEach((a, i) => {
      const k = cnt[a] || {}, x = c.x + i * (bw + gap), n = (k.done || 0) + (k.reply || 0);
      blk(ctx); box(ctx, x, c.y, bw, 30, 2);
      text(ctx, NAMES[a], x + 7, c.y + 4, 12, true);
      text(ctx, `${k.done || 0} JOB${k.done === 1 ? '' : 'S'}`, x + 7, c.y + 17, 10, false);
      text(ctx, `${k.reply || 0} SAID`, x + bw - 7, c.y + 17, 10, false, 'r');
      if (k.failed) { ctx.fillRect(x + bw - 30, c.y + 3, 24, 12); wht(ctx); text(ctx, `${k.failed}!`, x + bw - 18, c.y + 5, 10, true, 'c'); blk(ctx); }
      else text(ctx, String(n), x + bw - 7, c.y + 3, 13, true, 'r');
    });
    let y = c.y + 38;
    if (!rows.length) {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2 - 20;
      box(ctx, cx - 18, cy - 24, 36, 30, 2); for (let k = 0; k < 4; k++) ctx.fillRect(cx - 12, cy - 18 + k * 6, 24 - k * 4, 2);   // empty page
      text(ctx, 'NOTHING LOGGED YET TODAY', cx, cy + 16, 16, true, 'c');
      text(ctx, 'JOBS, REPLIES AND FAILED TURNS LAND HERE', cx, cy + 38, 11, false, 'c');
      return;
    }
    // header + the newest entries first (the list scrolls by itself: newest at the top)
    text(ctx, `${jlog.day}  \u00b7  ${rows.length} ENTR${rows.length === 1 ? 'Y' : 'IES'}`, c.x, y, 10, true);
    const un = unread(); if (un) text(ctx, `${un} NEW SINCE YOU LOOKED`, c.x + c.w, y, 10, true, 'r');
    y += 13; dots(ctx, c.x, y, c.w); y += 5;
    const RH = 14, room = Math.floor((c.y + c.h - 4 - y) / RH), list = rows.slice(-room).reverse();
    const x1 = c.x + 44, x2 = x1 + 34, x3 = x2 + 60;
    for (const e of list) {
      const fresh = e.at > jlogSeen && e.kind !== 'asked', fail = e.kind === 'failed';
      blk(ctx);
      if (fail) { ctx.fillRect(c.x - 3, y - 2, c.w + 6, RH); wht(ctx); }
      text(ctx, clock(e.at * 1000), c.x + 40, y, 11, fresh, 'r');
      ctx.font = font(10, true);
      const tag = KIND_TAG[e.kind] || e.kind.toUpperCase();
      if (fresh && !fail) { const tw = ctx.measureText(tag).width + 6; ctx.fillRect(x1 + 2, y - 1, tw, 12); wht(ctx); ctx.fillText(tag, x1 + 5, y); blk(ctx); }
      else ctx.fillText(tag, x1 + 5, y);
      text(ctx, NAMES[e.agent] || 'ALFRED', x2 + 8, y, 10, false);
      const extra = e.kind === 'done' && e.took ? `  (${dur(e.took)})` : e.n > 1 ? `  x${e.n}` : '';
      const s = (e.kind === 'reply' || e.kind === 'asked' ? '\u201c' + e.text + '\u201d' : e.text.toUpperCase()) + extra;
      ctx.font = font(11, e.kind === 'done'); ctx.textBaseline = 'top';
      ctx.fillText(fit(ctx, s, c.x + c.w - x3 - 4), x3, y);
      y += RH;
    }
    if (rows.length > list.length) text(ctx, `+ ${rows.length - list.length} EARLIER`, c.x + c.w, c.y + c.h - 11, 10, false, 'r');
  }

  // ------------------------------------------------------------------ ABOUT (Fable easter egg: ? / Cmd+? / the apple menu)
  function macIcon(ctx, x, y) {                  // 1-bit compact Mac, 26 x 34
    blk(ctx); box(ctx, x, y, 26, 26, 2); ctx.fillRect(x, y + 26, 26, 8);
    wht(ctx); ctx.fillRect(x + 4, y + 4, 18, 14);
    blk(ctx); ctx.fillRect(x + 6, y + 7, 14, 2); ctx.fillRect(x + 6, y + 11, 9, 2);
    wht(ctx); ctx.fillRect(x + 4, y + 29, 10, 2); ctx.fillRect(x + 18, y + 28, 4, 4);
  }
  function drawAbout(ctx, c, D, t) {
    blk(ctx);
    macIcon(ctx, c.x + 6, c.y + 4);
    text(ctx, 'RETRO MAC', c.x + 46, c.y + 2, 22, true);
    text(ctx, 'A 1-BIT FACE FOR ALFRED \u00b7 SCOUT \u00b7 MAKER', c.x + 46, c.y + 26, 10, false);
    const h = health || {}, up = h.uptime != null ? dur(h.uptime) : '--', b = String(h.build || '').slice(0, 8) || '--';
    const col2 = c.x + c.w / 2 + 10;
    let y = c.y + 50; dots(ctx, c.x, y - 6, c.w);
    const kv = [['SYSTEM', 'RETRO MAC 1.1 + FABLE'], ['WEB BUILD', b.toUpperCase()], ['SERVER UP', up],
      ['DISPLAYS', String(h.clients != null ? h.clients : '--')], ['VOICES', h.voices ? `${h.voices.length} PIPER` : '--'],
      ['TALK', D.ptt ? 'SPACE = PUSH TO TALK' : 'WAKE WORD']];
    kv.forEach(([k, v], i) => { const x = i < 3 ? c.x : col2, yy = y + (i % 3) * 14; text(ctx, k, x, yy, 10, false); text(ctx, v, x + 80, yy, 11, true); });
    y += 48; dots(ctx, c.x, y, c.w); y += 7;
    // System 7 style "memory" bars: one per agent, filled by today's jobs + replies (largest = full bar)
    const cnt = (jlog && jlog.counts) || {}, tot = (a) => ((cnt[a] || {}).done || 0) + ((cnt[a] || {}).reply || 0);
    const max = Math.max(1, ...['alfred', 'scout', 'maker'].map(tot));
    text(ctx, 'TODAY', c.x, y, 10, true); text(ctx, jlog ? `${jlog.total || 0} JOURNAL ENTRIES` : 'JOURNAL LOADING..', c.x + c.w, y, 10, false, 'r');
    y += 14;
    const BX = c.x + 110, BW = c.w - 110 - 60, P = pats(ctx);
    for (const a of ['alfred', 'scout', 'maker']) {
      const n = tot(a), k = cnt[a] || {};
      blk(ctx); text(ctx, NAMES[a], c.x, y + 1, 12, true); text(ctx, ROLE[a], c.x, y + 13, 8, false);
      box(ctx, BX, y, BW, 12, 1);
      if (n) { ctx.fillStyle = P.checker; ctx.fillRect(BX + 2, y + 2, Math.round((BW - 4) * n / max), 8); blk(ctx); ctx.fillRect(BX + 2, y + 2, Math.min(BW - 4, Math.round((BW - 4) * (k.done || 0) / max)), 8); }
      text(ctx, `${k.done || 0} JOBS \u00b7 ${k.reply || 0} SAID`, c.x + c.w, y + 1, 10, false, 'r');
      if (k.failed) text(ctx, `${k.failed} FAILED`, c.x + c.w, y + 12, 9, true, 'r');
      y += 24;
    }
    text(ctx, 'BLACK = JOBS DONE   DITHER = REPLIES SPOKEN', BX, y - 4, 9, false);
    const fy = c.y + c.h - 12;
    dots(ctx, c.x, fy - 5, c.w);
    text(ctx, '\u00a9 2026 DANIEL GERSTENHABER \u00b7 MIT \u00b7 LOCAL ONLY, NOTHING LEAVES THIS MAC', c.x + c.w / 2, fy, 9, false, 'c');
  }

  // ------------------------------------------------------------------ MENU BAR (Fable: opt-in classic Mac bar, key M)
  // 14 px white strip at the very top (the v1 dashboard starts at y 18, so nothing moves): apple menu = About box,
  // menu titles open the matching window, the right side shows the real clock (New York). Off by default; the setting
  // lives in settings.json ("menubar") like theme/tone/ptt, so every display agrees.
  const MB_H = 14, MB_ITEMS = [['today', 'TODAY'], ['crew', 'CREW'], ['weather', 'WEATHER'], ['house', 'HOUSE'], ['log', 'LOG']];
  let MBHIT = [], mbClockS = '', mbClockAt = 0;
  const clockFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });
  function apple(ctx, x, y) {                    // 1-bit apple, 10 x 11 (bite on the right, leaf on top)
    ctx.fillRect(x + 5, y, 2, 2); ctx.fillRect(x + 1, y + 3, 8, 2); ctx.fillRect(x, y + 5, 10, 3); ctx.fillRect(x + 1, y + 8, 8, 2); ctx.fillRect(x + 2, y + 10, 2, 1); ctx.fillRect(x + 6, y + 10, 2, 1);
    wht(ctx); ctx.fillRect(x + 8, y + 5, 2, 2); blk(ctx);
  }
  function menubar(ctx, o) {
    MBHIT = [];
    const now = Date.now();
    if (now - mbClockAt > 1000) { mbClockAt = now; mbClockS = clockFmt.format(new Date()).replace(',', '').toUpperCase(); }
    wht(ctx); ctx.fillRect(0, 0, W, MB_H); blk(ctx); ctx.fillRect(0, MB_H - 1, W, 1);
    apple(ctx, 10, 2); MBHIT.push({ key: 'about', x: 0, y: 0, w: 28, h: MB_H + 2 });
    ctx.font = font(10, true); ctx.textBaseline = 'middle';
    let x = 30;
    const un = unread();
    for (const [key, label] of MB_ITEMS) {
      const s = key === 'log' && un ? `${label} ${un}` : label, w = ctx.measureText(s).width + 12;
      if (o.key === key) { blk(ctx); ctx.fillRect(x, 0, w, MB_H - 1); wht(ctx); } else blk(ctx);
      ctx.fillText(s, x + 6, MB_H / 2);
      MBHIT.push({ key, x, y: 0, w, h: MB_H + 2 }); x += w;
    }
    blk(ctx);
    const cw = ctx.measureText(mbClockS).width; ctx.fillText(mbClockS, W - 8 - cw, MB_H / 2);
    if (o.skin) {                                // the AOL tag moves into the bar when it is on
      const s = 'AOL', w = ctx.measureText(s).width + 8, sx = W - 8 - cw - 10 - w;
      box(ctx, sx, 1, w, MB_H - 3, 1); ctx.fillText(s, sx + 4, MB_H / 2);
      MBHIT.push({ key: 'aol', x: sx - 2, y: 0, w: w + 4, h: MB_H + 2 });
    }
  }
  const menubarHit = (x, y) => { const r = MBHIT.find(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h); return r ? r.key : null; };
  const menubarClear = () => { MBHIT = []; };

  // ------------------------------------------------------------------ titles
  function titleOf(key, D) {
    if (key === 'today') return 'TODAY' + (D.day && D.day.date ? ' - ' + D.day.date : '');
    if (key === 'crew') { const n = ['alfred', 'scout', 'maker'].filter(a => D.crew && D.crew[a] && D.crew[a].status !== 'idle').length; return n ? `CREW - ${n} BUSY` : 'CREW - ALL IDLE'; }
    if (key === 'weather') { const a = D.weather ? RT.asOf(D.weather.at) : '';
      return 'WEATHER' + (D.weather && D.weather.place ? ' - ' + D.weather.place : '') + (a ? ' - ' + a : ''); }
    if (key === 'house') { if (!house) return 'HOUSE - CHECKING..'; const n = houseDown(); return n ? `HOUSE - ${n} DOWN` : 'HOUSE - ALL SYSTEMS UP'; }
    if (key === 'limits') { if (!limits) return 'LIMITS - CHECKING..'; const r = limRows()[0];
      return r ? `LIMITS - ${r.label} ${100 - Math.max(0, Math.min(100, Math.round(r.used || 0)))}% LEFT` : limits.error === 'not configured' ? 'LIMITS - NOT CONFIGURED' : 'LIMITS - UNAVAILABLE'; }
    if (key === 'log') { if (!jlog) return 'LOG - READING..'; const n = jlog.entries.length, u = unread(); return n ? `LOG - ${n} TODAY${u ? `, ${u} NEW` : ''}` : 'LOG - QUIET DAY SO FAR'; }
    if (key === 'about') return 'ABOUT THIS MAC';
    const n = alertItems(D).length; return n ? `ALERTS - ${n}` : 'ALERTS - ALL QUIET';
  }
  const BODY = { today: drawToday, crew: drawCrewWin, weather: drawWeatherWin, house: drawHouse, alerts: drawAlerts, limits: drawLimits, log: drawLog, about: drawAbout };

  // ------------------------------------------------------------------ state machine
  const lerp = (a, b, p) => a + (b - a) * p;
  const lerpR = (a, b, p) => ({ x: Math.round(lerp(a.x, b.x, p)), y: Math.round(lerp(a.y, b.y, p)), w: Math.round(lerp(a.w, b.w, p)), h: Math.round(lerp(a.h, b.h, p)) });
  const DEFAULT_FROM = { x: 236, y: 300, w: 40, h: 20 };
  function open(key, from, t) {
    if (!BODY[key]) return;
    if (key === 'log' || key === 'about') { fetchLog(); if (key === 'about') fetchHealth(); }
    if (Z.key && !Z.closing) { Z.key = key; Z.touched = t; debug.opens++; if (key === 'house' || key === 'alerts') fetchHouse(); if (key === 'limits') fetchLimits(); return; }   // switch: instant
    Object.assign(Z, { key, from: from ? { x: from.x, y: from.y, w: from.w, h: from.h } : DEFAULT_FROM, at: t, closing: false, touched: t });
    debug.opens++;
    if (key === 'house' || key === 'alerts' || Date.now() - houseTry > 60e3) fetchHouse();
    if (key === 'limits') fetchLimits();
  }
  function close(t, why) { if (Z.key && !Z.closing) { Z.closing = true; Z.at = t; Z.closeKey = Z.key; debug.closes++; debug.lastClose = why || 'close'; } }
  function reset(why) { if (Z.key) { debug.closes++; debug.lastClose = why || 'reset'; } Z.key = null; Z.closing = false; }
  function toggle(key, from, t) { if (Z.key === key && !Z.closing) close(t, 'key'); else open(key, from, t); }
  function cycle(dir, t) { if (!isOpen()) return; const i = ORDER.indexOf(Z.key); open(ORDER[(i + dir + ORDER.length) % ORDER.length], null, t); }
  const isOpen = () => !!Z.key && !Z.closing;
  function hit(x, y) {
    if (!isOpen()) return null;
    const cb = CLOSE_HIT();
    if (x >= cb.x && x < cb.x + cb.w && y >= cb.y && y < cb.y + cb.h) return 'close';
    if (x >= WIN.x && x < WIN.x + WIN.w + 5 && y >= WIN.y && y < WIN.y + WIN.h + 5) return 'inside';
    return 'outside';
  }

  // D = { weather, agenda, day, crew, ptt }
  function draw(ctx, D, t) {
    houseTick();
    limitsTick();
    logTick();
    if (!Z.key) return;
    const vs = window.RetroBanner ? RetroBanner.state().state : 'idle', dim = DIM_STATES.has(vs);
    if (dim) Z.touched = t;                                  // voice turn in progress: never idle-close under it
    if (!Z.closing && t - Z.touched > IDLE_MS) close(t, 'idle');
    if (Z.closing) {
      const p = (t - Z.at) / CLOSE_MS;
      if (p >= 1) { Z.key = null; Z.closing = false; return; }
      blk(ctx); for (const k of [0, 0.25]) { const q = Math.min(1, p + k); dashRect(ctx, lerpR(WIN, Z.from, Math.round(q * 6) / 6)); }
      return;
    }
    const p = (t - Z.at) / OPEN_MS;
    if (p < 1) {                                             // stepped zoom outlines, classic Finder open
      blk(ctx); for (const k of [0, -0.25, -0.5]) { const q = p + k; if (q > 0) dashRect(ctx, lerpR(Z.from, WIN, Math.round(q * 6) / 6)); }
      return;
    }
    const c = chrome(ctx, WIN, titleOf(Z.key, D), t);
    ctx.save(); ctx.beginPath(); ctx.rect(WIN.x + 3, WIN.y + WIN.titleH + 2, WIN.w - 6, WIN.h - WIN.titleH - 5); ctx.clip();
    try { BODY[Z.key](ctx, c, D, t); } catch (e) { blk(ctx); text(ctx, 'COULD NOT DRAW: ' + String(e.message || e).slice(0, 40).toUpperCase(), c.x, c.y, 11, true); }
    footer(ctx, Z.key, D);
    ctx.restore();
    if (dim) { ctx.fillStyle = pats(ctx).light; ctx.fillRect(WIN.x, WIN.y, WIN.w + 5, WIN.h + 5); }
  }
  // Small live badges on the existing dashboard: attention count in the TODAY title bar, and a HOUSE plate in the
  // bottom strip (HOUSE N! now lives in the key legend). Only drawn when non-zero, never moves anything.
  function badges(ctx, rects, D) {
    const ag = rects.find(r => r.key === 'agenda'), n = attnRows(D).length;
    if (ag && n) {
      ctx.font = font(10, true); const s = `! ${n}`, w = ctx.measureText(s).width + 10, x = ag.x + ag.w - w - 12, y = ag.y + 3;
      wht(ctx); ctx.fillRect(x - 3, y, w + 6, ag.titleH - 5);
      blk(ctx); ctx.fillRect(x, y + 1, w, ag.titleH - 7); wht(ctx); ctx.textBaseline = 'middle'; ctx.fillText(s, x + 5, y + (ag.titleH - 5) / 2 + 1);
    }
  }

  // Key legend in the 18 px strip under the panels (y 327): "1 TODAY  2 CREW  3 WEATHER  4 HOUSE  5 ALERTS  6 LIMITS", clickable.
  // Carries the HOUSE N! marker (replaces the old plate) and the alert count. Abbreviates to fit left of the PTT tag (see STEPS).
  let LEG = [];
  function legend(ctx, o) {
    LEG = [];
    const down = houseDown(), na = alertItems(o.D || {}).length, nl = unread(), y = H - 15, x0 = 16, lim = W - 60;
    const cur = o.key || null;
    ctx.font = font(10, true); ctx.textBaseline = 'middle';
    const label = (i, short) => {               // short: 0 full, 1 abbreviated (WX/ALERT), 2 tiny (DAY/WX/ALRT/LIM) -- Fable: 7 tabs need the tiny step
      const k = ORDER[i], base = short === 2 ? (TINY[k] || TAB[k]) : short ? (SHORT[k] || TAB[k]) : TAB[k];
      let s = `${i + 1} ${base}`;
      if (k === 'house' && down) s += short ? '!' : ` ${down}!`;   // short: "4 HOUSE!"
      if (k === 'alerts' && na) s += ` ${na}`;
      if (k === 'log' && nl) s += ` ${nl}`;
      return s;
    };
    // Squeeze order ("1-7 no longer have a label" was the bug: an alert count or LOG unread used to overflow the tiny step and
    // fall through to bare digits). Every number keeps a word: the SPACE=TALK plate shrinks, then goes, BEFORE any label does.
    //   full/short/tiny words + SPACE=TALK, tiny + SPC=TALK, then no plate: full, short, tiny, tiny tight, tiny 9 px tight.
    // Sleep (dim): no plate, same word steps. Never bare numbers.
    const STEPS = [];
    if (o.ptt && !o.dim) {
      [0, 1, 2].forEach(m => STEPS.push({ m, plate: 'SPACE=TALK', pad: 8, gap: 10, px: 10 }));
      STEPS.push({ m: 2, plate: 'SPC=TALK', pad: 8, gap: 10, px: 10 });
    }
    [0, 1, 2].forEach(m => STEPS.push({ m, plate: '', pad: 8, gap: 10, px: 10 }));
    STEPS.push({ m: 2, plate: '', pad: 6, gap: 6, px: 10 }, { m: 2, plate: '', pad: 4, gap: 4, px: 9 });
    const total = (its, st) => its.reduce((a, s) => a + ctx.measureText(s).width + st.pad, 0) + st.gap * (its.length - 1);
    let st = STEPS[STEPS.length - 1], items = [], plateW = 0;
    for (const cand of STEPS) {
      ctx.font = font(cand.px, true);
      const its = ORDER.map((k, i) => label(i, cand.m));
      const pw = cand.plate ? ctx.measureText(cand.plate).width + 8 : 0;
      st = cand; items = its; plateW = pw;
      if (x0 + total(its, cand) + (pw ? pw + 12 : 0) <= lim) break;
    }
    ctx.font = font(st.px, true);
    let x = x0;
    items.forEach((s, i) => {
      const w = ctx.measureText(s).width + st.pad;
      if (ORDER[i] === cur) { blk(ctx); ctx.fillRect(x, y, w, 12); wht(ctx); } else blk(ctx);
      ctx.fillText(s, x + st.pad / 2, y + 7);
      LEG.push({ key: ORDER[i], x: x - 2, y: H - 17, w: w + 4, h: 17 });
      x += w + st.gap;
    });
    blk(ctx);
    if (st.plate) {
      const xx = lim - plateW - 4;
      if (xx > x) { box(ctx, xx, y, plateW, 12, 1); ctx.fillText(st.plate, xx + 4, y + 7); }
    }
    legendDbg = { step: STEPS.indexOf(st), plate: st.plate, px: st.px, items, right: Math.round(x - st.gap), lim };
  }
  let legendDbg = null;
  const legendHit = (x, y) => { const r = LEG.find(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h); return r ? r.key : null; };
  const legendClear = () => { LEG = []; };
  const busy = (t) => !!Z.key && (t - Z.at < Math.max(OPEN_MS, CLOSE_MS) + 80);
  const touch = (t) => { Z.touched = t; };
  fetchHouse();
  fetchLog();
  window.RetroWin = { open, close, reset, toggle, cycle, isOpen, key: () => (isOpen() ? Z.key : null), hit, draw, badges, legend, legendHit, legendClear, legendDbg: () => legendDbg, busy, touch,
    menubar, menubarHit, menubarClear, MB_H, unread, log: () => jlog, markSeen,
    ORDER, WIN, house: () => house, debug: () => ({ ...debug, key: Z.key, closing: Z.closing, idleMs: performance.now() - Z.touched }) };
})();
