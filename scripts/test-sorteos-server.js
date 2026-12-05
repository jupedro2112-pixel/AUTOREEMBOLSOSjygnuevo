// #128 SORTEOS (réplica #271 → #271d de BUFFALOGIROX, adaptada a JUGAYGANA): ejecuta el bloque de server.js (entre '// ===== #271 SORTEOS'
// y '// ===== fin #271 SORTEOS =====') con modelos, Config y JUGAYGANA simulados, moviendo el reloj. Cubre lo mismo que el test de origen
// (interruptor APAGADO, interruptor de adentro, motor con tickets idempotentes, celular verificado, inscripción, sorteos sin adelantar,
// lista congelada, mes que cerró, SORTEO EXTRA, multicuenta por banco, explicación, aviso semanal, activación, lock que descansa…) y lo
// propio de esta app:
//   · lo APOSTADO se lee de JUGAYGANA jugador por jugador (royalty-statistics → totalBets): tope por pasada, corte tras fallas seguidas,
//     falla de UN jugador ⇒ ese jugador queda con lo guardado (los demás se actualizan), JUGAYGANA caída ⇒ nada se borra, tramos de 31
//     días con caché de los cerrados, y la huella del 1° premio ESPERA la lectura final de todos;
//   · los bonos/regalos de la proporción salen de las Transaction locales;
//   · PAGO sin reference idempotente: `sending` antes de mandar → `credited` → Transaction `srt-<ref>` → `paid`; rechazo limpio ⇒ se puede
//     reintentar; AMBIGUO / excepción / intento a medias / "acreditado sin anotar" ⇒ premio BLOQUEADO (payErr VERIFICAR + alerta, sin
//     `credited`, sin volver a llamar a JUGAYGANA); RESOLUCIÓN sólo del admin general: "no entró" libera, "ya entró" marca pagado sin acreditar.
// #128b (auditoría): regalos guardados sólo con username (C1) · UNA cola global entre sorteos, anotados primero (C2/P4) · jugador que falla
//   pasa al final y "sin id" no corta el motor (P1) · un 0 donde había apostado es lectura fallida (P2) · lectura final >= cierre + 3 h (P3)
//   · la huella espera sólo a los ANOTADOS y como mucho 24 h; a mano avisa (C4) · "Recalcular" en segundo plano (C3) · acreditado sin
//   poder anotar ⇒ bloqueado + alerta (C5) · "no entró" no antes de 20 min (P5) · error no explícito ⇒ VERIFICAR (P6) · anotarse durante
//   la pasada (C6) · titulares propios y CUIT normalizado (C8) · requisito Comunidad con el link de la sección Comunidad (C9).
const fs = require('fs'); const vm = require('vm'); const assert = require('assert');
const R = require('../src/services/sorteos');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
const a = src.indexOf('// ===== #271 SORTEOS'); const b = src.indexOf('// ===== fin #271 SORTEOS =====');
if (a < 0 || b < 0) throw new Error('bloque no encontrado'); const block = src.slice(a, b);
// --- mocks
function q(data) { const o = { select: () => o, sort: () => o, limit: () => o, skip: () => o, lean: () => o, catch: () => o, then: (res, rej) => Promise.resolve().then(() => (typeof data === 'function' ? data() : data)).then(res, rej) }; return o; }
const store = { entries: [], scores: [], tickets: [], counters: {}, config: {}, pushes: [], notes: [], msgs: [], txs: [], credits: [], stories: [], batches: [], bank: [], alerts: [] };
const flags = { sorteos: false, stories: false }; let cfgReadFails = false; let txFail = 0;
const users = [{ id: 'u1', username: 'lalodj', role: 'user', jugayganaUserId: 101, phone: '', fcmToken: 't', fcmTokenContext: 'standalone', fcmTokens: [] }, { id: 'u2', username: 'juanperez22', role: 'user', jugayganaUserId: 102, phone: '+5491155551234', fcmToken: null, fcmTokens: [] }, { id: 'u3', username: 'nuevito', role: 'user', fcmTokens: [] }];
const DEPS = [{ _id: 'u1', n: 4, total: 150000, first: new Date('2026-12-10T15:00:00Z'), username: 'lalodj' }, { _id: 'u2', n: 1, total: 20000, first: new Date('2026-12-12T15:00:00Z'), username: 'juanperez22' }];
const DAYS = [{ _id: { u: 'u1', d: '2026-12-10' }, total: 50000 }, { _id: { u: 'u1', d: '2026-12-11' }, total: 50000 }, { _id: { u: 'u1', d: '2026-12-12' }, total: 50000 }, { _id: { u: 'u2', d: '2026-12-12' }, total: 20000 }];
// regalos/bonos locales del período, como los devuelve el $group REAL: los reembolsos y el bono manual NO guardan userId (sólo username, y puede venir
// con otras mayúsculas); el resto sí. lalodj recibió $20.000 con userId + $30.000 sólo con username = $50.000.
const GIFTS = [{ _id: { u: 'u1', n: 'lalodj' }, total: 20000 }, { _id: { u: null, n: 'LaloDJ ' }, total: 30000 }, { _id: { n: 'otrocliente' }, total: 999999 }];
const Transaction = { aggregate: async (pipe) => { const t = JSON.stringify(pipe); if (t.includes('fire_reward')) store.giftPipe = pipe; return t.includes('$dateToString') ? DAYS : (t.includes('fire_reward') ? GIFTS : DEPS); },
  findOne: (f) => q(() => f.$or ? (store.txs.find((t) => f.$or.some((o) => (o.id && t.id === o.id) || (o['metadata.sorteoRef'] && t.metadata.sorteoRef === o['metadata.sorteoRef']))) || null) : f['metadata.sorteoRef'] ? (store.txs.find((t) => t.metadata.sorteoRef === f['metadata.sorteoRef']) || null) : (DEPS.some((d) => d._id === f.userId) ? { _id: 1 } : null)),
  create: async (d) => { if (txFail > 0) { txFail--; throw new Error('base caída'); } if (store.txs.some((t) => t.id === d.id)) throw Object.assign(new Error('E11000 id'), { code: 11000 }); store.txs.push(d); return d; }, distinct: async () => ['u1', 'u2', 'u3'] };
const User = { updateOne: async (f, u) => { const x = users.find((y) => y.id === f.id); if (x && !x.jugayganaUserId) { Object.assign(x, u.$set); return { modifiedCount: 1 }; } return { modifiedCount: 0 }; }, findOne: (f) => q(() => users.find((u) => u.id === f.id) || null),
  find: (f) => q(() => users.filter((u) => (!f.id || !f.id.$in || f.id.$in.includes(u.id)) && (f.$or ? (u.isBlocked === true || (Array.isArray(u.fraudFlags) && u.fraudFlags.length > 0) || (u.role && u.role !== 'user')) : (u.role === 'user' && !u.isBlocked)))) };
const cmp = (x, y) => (x instanceof Date || y instanceof Date ? new Date(x).getTime() - new Date(y).getTime() : (x < y ? -1 : x > y ? 1 : 0));
const match = (s, f) => Object.keys(f).every((k) => { const v = f[k]; if (k === '$or') return v.some((o) => match(s, o)); if (v && typeof v === 'object' && !(v instanceof Date) && !(v instanceof RegExp)) { if ('$gt' in v && !(s[k] != null && cmp(s[k], v.$gt) > 0)) return false; if ('$gte' in v && !(s[k] != null && cmp(s[k], v.$gte) >= 0)) return false; if ('$lt' in v && !(s[k] != null && cmp(s[k], v.$lt) < 0)) return false; if ('$lte' in v && !(s[k] != null && cmp(s[k], v.$lte) <= 0)) return false; if ('$ne' in v && s[k] === v.$ne) return false; if ('$in' in v && !v.$in.includes(s[k])) return false; if ('$nin' in v && v.$nin.includes(s[k])) return false; return true; } if (v instanceof RegExp) return v.test(String(s[k] || '')); return s[k] === v; });
const SorteoEntry = { find: (f) => q(() => store.entries.filter((e) => match(e, f))), countDocuments: async (f) => store.entries.filter((e) => match(e, f)).length, distinct: async (fld, f) => store.entries.filter((e) => match(e, f)).map((e) => e[fld]),
  findOneAndUpdate: (f, u) => q(() => { let e = store.entries.find((x) => x.userId === f.userId && x.key === f.key); if (!e) { e = Object.assign({}, f, u.$setOnInsert); store.entries.push(e); } Object.assign(e, u.$set); return e; }) };
const SorteoScore = { find: (f) => q(() => store.scores.filter((s) => match(s, f)).sort((x, y) => y.points - x.points)), findOne: (f) => q(() => store.scores.find((s) => match(s, f)) || null), countDocuments: async (f) => store.scores.filter((s) => match(s, f)).length,
  updateMany: (f) => q(() => { for (const s of store.scores) if (match(s, f)) { s.joined = true; s.eligible = s.deposits >= 1; } return {}; }),
  aggregate: async (pipe) => { const m = pipe[0].$match; const rows = store.scores.filter((s) => match(s, m)); const g = {}; for (const s of rows) { const k = String(!!s.joined); g[k] = g[k] || { _id: !!s.joined, n: 0, days: 0, deps: 0, total: 0, weeks: 0, tickets: 0 }; const o = g[k]; o.n++; o.days += s.depositDays || 0; o.deps += s.deposits || 0; o.total += s.depositTotal || 0; o.weeks += s.activeWeeks || 0; o.tickets += s.tickets || 0; } return Object.values(g).map((o) => Object.assign(o, { days: o.days / o.n, deps: o.deps / o.n, total: o.total / o.n, weeks: o.weeks / o.n, tickets: o.tickets / o.n })); },
  bulkWrite: async (ops) => { for (const op of ops) { const u = op.updateOne; let s = store.scores.find((x) => match(x, u.filter)); if (!s) { s = Object.assign({}, u.filter, u.update.$setOnInsert || {}); store.scores.push(s); } Object.assign(s, u.update.$set); } } };
const SorteoTicket = { countDocuments: async (f) => store.tickets.filter((t) => match(t, f)).length, find: (f) => q(() => store.tickets.filter((t) => match(t, f)).sort((x, y) => x.n - y.n)), findOne: (f) => q(() => store.tickets.find((t) => match(t, f)) || null),
  insertMany: async (docs) => { for (const d of docs) { if (store.tickets.some((t) => t.key === d.key && t.periodKey === d.periodKey && (t.n === d.n || (t.userId === d.userId && t.seq === d.seq)))) throw Object.assign(new Error('E11000 dup ticket'), { code: 11000 }); store.tickets.push(Object.assign({}, d)); } },
  aggregate: async (pipe) => { const m = pipe[0].$match; const byUser = typeof pipe[1].$group._id === 'object'; const g = {}; for (const t of store.tickets.filter((t) => match(t, m))) { const k = byUser ? t.userId + '|' + t.reason : t.reason; g[k] = (g[k] || 0) + 1; } return Object.keys(g).map((k) => (byUser ? { _id: { u: k.split('|')[0], r: k.split('|')[1] }, n: g[k] } : { _id: k, n: g[k] })); } };
const SorteoCounter = { findOneAndUpdate: (f, u) => q(() => { const k = f.key + ':' + f.periodKey; store.counters[k] = (store.counters[k] || 0) + u.$inc.next; return { key: f.key, periodKey: f.periodKey, next: store.counters[k] }; }) };
const BankMovement = { find: (f) => q(() => store.bank.filter((m) => match(m, f))) };
// JUGAYGANA simulada. `jg.bets(username)` = total_bets del rango pedido; `jg.failFor` = usuarios cuya consulta falla; `jg.down` = todo falla.
const jg = { calls: 0, asked: [], failFor: new Set(), zeroFor: new Set(), noTotals: false, down: false, onAsk: null, resolves: 0, lookupErr: false, noSession: false, bets: null, onCredit: null, credit: [], creditCalls: 0,
  getUserNetwinForDateRange: async () => { throw new Error('los sorteos NO usan getUserNetwinForDateRange (#128b): usan getUserWageredForDateRange'); },
  // la función de sorteos del servicio: estricta (sin `totals` ⇒ success:false) y sin logs
  getUserWageredForDateRange: async (username, jgId, from, to) => { jg.calls++; jg.asked.push({ username, jgId, from, to, label: 'sorteo' }); if (jg.onAsk) await jg.onAsk(username);
    if (jg.noSession) return { success: false, error: 'No hay sesión válida en JUGAYGANA.' }; if (jg.down || jg.failFor.has(username)) return { success: false, error: 'HTTP 503' }; if (jg.bets) return { success: true, totalBets: jg.bets(username, from, to), noCurrency: false }; if (jg.noTotals) return { success: false, error: 'respuesta sin totales' };
    if (jg.zeroFor.has(username)) return { success: true, totalBets: 0, noCurrency: true }; return { success: true, totalBets: username === 'lalodj' ? 1200000 : 50000, noCurrency: false }; } };
// creditUserBalanceVerified: cada llamada consume un modo de `jg.credit` ('fail' rechazo limpio · 'ambiguous' · 'throw'); sin modo = OK.
const jugaygana = { errToString: (e) => (typeof e === 'string' ? e : (e && e.message) || JSON.stringify(e)),
  // búsqueda tri-estado del id (M1): `found` / `not_found` / `error` (HTML, timeout…)
  lookupUserOrError: async (username) => { jg.resolves++; if (jg.lookupErr) return { status: 'error', error: 'API bloqueada (HTML)' }; if (username === 'nuevito') return { status: 'found', user: { id: 103, username: 'Nuevito' } }; if (username === 'casiigual') return { status: 'found', user: { id: 555, username: 'casiigual2' } }; return { status: 'not_found' }; },
  creditUserBalanceVerified: async (username, amount, jgId) => { jg.creditCalls++; const mode = jg.credit.shift() || 'ok'; if (jg.onCredit) await jg.onCredit();
    if (mode === 'sessAfterHtml') return { success: false, error: 'Sesión inválida en JUGAYGANA', hadAmbiguousAttempt: true }; // intento 1 HTML, intento 3 sesión inválida
    if (mode === 'fail') return { success: false, error: 'Sesión inválida en JUGAYGANA' }; // rechazo EXPLÍCITO (limpio)
    if (mode === 'biz') return { success: false, error: 'Saldo de agente insuficiente' }; // texto libre: no se puede distinguir de un corte ⇒ VERIFICAR
    if (mode === 'net') return { success: false, error: 'timeout of 15000ms exceeded' };
    if (mode === 'ambiguous') return { success: false, ambiguous: true, error: 'JUGAYGANA no confirmó el crédito (HTML/Cloudflare) y no se pudo verificar por saldo' };
    if (mode === 'throw') throw new Error('socket hang up');
    store.credits.push({ username, amount, jgId }); return mode === 'balance' ? { success: true, verifiedByBalance: true, data: { verifiedByBalance: true } } : { success: true, data: { transfer_id: 'tr-' + store.credits.length } }; } };
// #129b jugaygana.io simulada + fachada. `px.stats(username, from, to)` = { wagered, bonusGranted } del rango; `px.credit` = modos del
// próximo crédito ('ambiguous' · 'reject' · 'throw'; sin modo = OK); la reference deduplica (`duplicate:true`, no vuelve a acreditar).
const px = { flow: 0, cutoff: false, wouldMigrate: false, statCalls: [], statsDown: false, stats: null, credit: [], credits: [], refs: new Map(), creditCalls: 0, facade: [] };
const plat = {
  readsOldPlay: (u, from) => { if (!u || px.cutoff) return false; if (u.jugayganaUserId == null) return false; const m = u.platformMigratedAt ? new Date(u.platformMigratedAt) : null; return !m || new Date(from) < m; },
  wouldMigrate: async () => px.wouldMigrate,
  getPartnerPlayStats: async (names, from, to, label) => { px.statCalls.push({ names: names.slice(), from, to, label }); if (px.statsDown) return { success: false, error: 'HTTP 503', players: {} }; const players = {}; for (const n of names) { const v = px.stats ? px.stats(n, from, to) : null; if (v) players[n] = v; } return { success: true, players }; },
  creditUserBalanceVerified: async (username, amount, jgId, opts) => {
    px.facade.push({ username, amount, jgId, opts }); const u = users.find((x) => x.username === username);
    if (u && u.platformMigrating === true) return { success: false, error: 'La cuenta se está actualizando', code: 'migrating', migrating: true };
    if (!u || u.platform !== 'partner') { if (!(opts && opts.noRetryAfterAmbiguous === true)) throw new Error('un premio SIEMPRE pide noRetryAfterAmbiguous'); return jugaygana.creditUserBalanceVerified(username, amount, jgId, { noRetryAfterAmbiguous: true }); }
    px.creditCalls++; const mode = px.credit.shift() || 'ok';
    if (mode === 'throw') throw new Error('socket hang up');
    if (mode === 'ambiguous') return { success: false, ambiguous: true, platform: 'partner', code: 'unknown', error: 'jugaygana.io no confirmó el crédito' };
    if (mode === 'reject') return { success: false, platform: 'partner', code: 'player_blocked', httpStatus: 422, error: 'Jugador bloqueado' };
    const ref = opts && opts.reference; if (!ref) throw new Error('premio en jugaygana.io SIN reference');
    if (px.refs.has(ref)) return { success: true, duplicate: true, platform: 'partner', creditedAs: 'bonus', rolloverApplied: px.flow, data: {} };
    px.refs.set(ref, amount); px.credits.push({ username, amount, ref, description: opts.description, rolloverFlow: opts.rolloverFlow });
    return Object.assign({ success: true, duplicate: false, platform: 'partner', creditedAs: px.flow > 0 ? 'bonus' : 'wager', rolloverApplied: px.flow, data: {} }, mode === 'merge' ? { mergedOld: 4000, mergedTotal: amount + 4000 } : {});
  } };
// Config: documentos { key → value } con updates por campo (`value.a.b`), condiciones ($exists / null / igualdad, también dentro de arrays) como Mongo.
const vals = (o, path) => path.split('.').reduce((acc, p) => acc.flatMap((v) => (v == null ? [undefined] : Array.isArray(v) ? v.map((x) => (x == null ? undefined : x[p])) : [v[p]])), [o]);
const setPath = (o, path, val) => { const ps = path.split('.'); let cur = o; for (let i = 0; i < ps.length - 1; i++) { if (cur[ps[i]] == null || typeof cur[ps[i]] !== 'object') cur[ps[i]] = {}; cur = cur[ps[i]]; } cur[ps[ps.length - 1]] = val; };
const unsetPath = (o, path) => { const ps = path.split('.'); const last = ps.pop(); const p = ps.reduce((v, x) => (v == null ? undefined : v[x]), o); if (p) delete p[last]; };
const condOk = (doc, filter) => Object.keys(filter).filter((k) => k !== 'key').every((k) => { if (k === '$or') return filter.$or.some((o) => condOk(doc, o)); const vs = vals({ value: doc }, k).filter((v) => v !== undefined); const c = filter[k]; if (c && typeof c === 'object' && '$exists' in c) return c.$exists ? vs.length > 0 : vs.length === 0; if (c === null) return vs.length === 0 || vs.every((v) => v === null); return vs.includes(c); });
const clone = (v) => JSON.parse(JSON.stringify(v));
const Config = {
  set: async (k, v) => { store.config[k] = clone(v); },
  create: async (d) => { if (d.key in store.config) throw Object.assign(new Error('dup'), { code: 11000 }); store.config[d.key] = clone(d.value); return d; },
  findOne: (f) => q(() => { if (cfgReadFails) throw new Error('db caída'); return f.key in store.config ? { key: f.key, value: clone(store.config[f.key]) } : null; }),
  findOneAndUpdate: (f, u) => q(() => { if (!(f.key in store.config)) return null; const cur = store.config[f.key] || {}; const doneOk = (f.$or || []).some((o) => 'value.done' in o) && cur.done === true; if (!(cur.until == null || cur.until < Date.now() || doneOk)) return null; store.config[f.key] = clone(u.$set.value); return { key: f.key }; }),
  deleteOne: async (f) => { const d = store.config[f.key]; if (d && (!f['value.owner'] || d.owner === f['value.owner'])) delete store.config[f.key]; return {}; },
  updateOne: async (f, u) => { const doc = store.config[f.key]; if (!doc) return { matchedCount: 0 }; if (f['value.owner'] && doc.owner !== f['value.owner']) return { matchedCount: 0 }; for (const [k, v] of Object.entries(u.$set || {})) setPath(store.config, f.key + '.' + k.slice(6), v); return { matchedCount: 1 }; },
  collection: { updateOne: async (filter, update, opts) => {
    const exists = filter.key in store.config; const doc = store.config[filter.key];
    if (exists && !condOk(doc, filter)) { if (opts && opts.upsert) throw Object.assign(new Error('E11000'), { code: 11000 }); return { matchedCount: 0, upsertedCount: 0 }; }
    if (!exists && !(opts && opts.upsert)) return { matchedCount: 0, upsertedCount: 0 };
    if (!exists) store.config[filter.key] = update.$setOnInsert && update.$setOnInsert.value ? clone(update.$setOnInsert.value) : {};
    for (const [k, v] of Object.entries(update.$set || {})) if (k.startsWith('value.')) setPath(store.config[filter.key], k.slice(6), clone(v));
    for (const k of Object.keys(update.$unset || {})) if (k.startsWith('value.')) unsetPath(store.config[filter.key], k.slice(6));
    for (const [k, v] of Object.entries(update.$push || {})) if (k.startsWith('value.')) { const cur = vals({ value: store.config[filter.key] }, k)[0]; setPath(store.config[filter.key], k.slice(6), (Array.isArray(cur) ? cur : []).concat([clone(v)])); }
    return { matchedCount: exists ? 1 : 0, upsertedCount: exists ? 0 : 1 };
  } } };
const timers = []; // setInterval simulado: el test dispara a mano el latido del lock del pago
const routes = {}; const reg = (m) => (p, ...h) => { routes[m + ' ' + p] = h.filter((x) => typeof x === 'function'); };
const app = { get: reg('GET'), post: reg('POST'), put: reg('PUT') };
const ctx = { require: (p) => { if (p.endsWith('SorteoEntry')) return SorteoEntry; if (p.endsWith('SorteoScore')) return SorteoScore; if (p.endsWith('SorteoTicket')) return SorteoTicket; if (p.endsWith('SorteoCounter')) return SorteoCounter; if (p.endsWith('SorteoImage')) return { findOne: () => q(null), create: async () => ({}), deleteOne: () => q(null) }; if (p.endsWith('/sorteos')) return R; return require(p); },
  app, authMiddleware: (req, res, next) => next(), adminMiddleware: (req, res, next) => next(), getConfig: async (k, d) => (k in store.config ? clone(store.config[k]) : d), Config,
  featureFlags: { isOn: async (n) => flags[n] === true },
  renderSystemCommand: async (name, fb, vars) => String(fb).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m)),
  Message: { create: async (d) => { store.msgs.push({ to: d.receiverId, content: d.content, o: { metadata: d.metadata } }); return Object.assign({ timestamp: new Date() }, d); } },
  io: { to: () => ({ emit() {} }) }, notifyAdmins() {}, sendPushIfOffline: async () => ({ sent: 0 }),
  // #129b (mudanza): la plata de los premios va por la FACHADA. Doble de `plat`: rutea por `User.platform` como la real — usuario de
  // la vieja ⇒ `jugaygana.creditUserBalanceVerified(usuario, monto, id, { noRetryAfterAmbiguous:true })` (el doble de siempre); mudado ⇒
  // `px` (jugaygana.io simulada, con reference idempotente); con candado de mudanza ⇒ `code:'migrating'` sin tocar nada.
  plat, _giftMetaFields: (r) => { if (!r || !r.success || r.platform !== 'partner') return {}; if (r.mergedOld) return { creditedAs: 'bonus', mergedBonus: Number(r.mergedOld) }; if (r.creditedAs !== 'wager' && r.creditedAs !== 'deposit') return {}; return { creditedAs: r.creditedAs }; },
  _rollNote: (c) => { const x = Math.round(Number(c && c.rolloverApplied) || 0); return x > 0 ? (c.mergedTotal ? ' Se sumó al bono que ya tenías: bono de $' + c.mergedTotal + ' con rollover x' + x + '.' : ' Entra como bono con rollover x' + x + '.') : ''; },
  getGiftRollover: async () => ({ flows: [{ key: 'sorteo', x: px.flow, effective: px.flow }] }),
  referralRevenueService: jg, resolveJugayganaUserId: async () => { throw new Error('los sorteos NO usan resolveJugayganaUserId (#128c): usan jugaygana.lookupUserOrError'); }, jugaygana,
  getHgcashConfig: async () => ({ accountName: 'CUENTA HG SRL' }), _fpCuitOf: (a) => a.cuit || null,
  _alertMoneyAmbiguous: async (ctxName, userId, username, amount, err) => { store.alerts.push({ ctx: ctxName, userId, username, amount, err }); },
  _hgAccounts: [{ titular: 'NUESTRA SA' }], _fpAccounts: [], _fpHolderOf: (a) => a.holder || '',
  _bankFromKey: (n) => { const k = String(n || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim(); return k.length >= 8 ? k : null; },
  _nameMatch: (x, y) => { const a2 = String(x || '').toUpperCase().trim(), b2 = String(y || '').toUpperCase().trim(); return a2.length >= 5 && b2.length >= 5 && (a2 === b2 || a2.includes(b2) || b2.includes(a2)); },
  Story: { exists: async () => false, create: async (d) => { store.stories.push(d); return d; } },
  BankMovement,
  getNotifCenterConfig: async () => ({ monthlyCap: 8 }),
  _createNotifBatchFromBody: async (body, by) => { store.batches.push({ body, by }); return { http: 200, body: { success: true, totals: { recipients: body.usernames.length } } }; },
  logger: { info() {}, warn(m) { store.warn = m; }, error(m) { store.err = m; } },
  Transaction, User, uuidv4: () => 'id-' + Math.random().toString(16).slice(2), crypto: require('crypto'), setTimeout: (f, ms) => { if (Number(ms) <= 1000) Promise.resolve().then(f); return 0; }, setInterval: (f, ms) => { timers.push({ f, ms, on: true }); return timers.length; }, clearInterval: (id) => { if (timers[id - 1]) timers[id - 1].on = false; }, console, Date, Math, Object, Array, JSON, Number, String, Boolean, Promise, Map, Set, RegExp, BigInt, Error, Buffer, isNaN, parseInt, parseFloat, process: { env: {} },
  sendNotificationToUsernames: async (U, names, title, body, data) => { store.pushes.push({ names, title, body, data }); return { success: true, successCount: names.length }; }, _emitAdminOnlyChatNote: async (id, u, t) => { store.notes.push(t); } };
vm.createContext(ctx); vm.runInContext(block, ctx);
const call = async (key, req) => {
  const hs = routes[key]; if (!hs) throw new Error('ruta ' + key); let out = null, status = 200; const res = { json: (j) => { out = j; return res; }, status: (s) => { status = s; return res; }, set: () => res, setHeader() {}, end() {} };
  const rq = Object.assign({ params: {}, body: {}, query: {}, user: { userId: 'u1', username: 'lalodj', role: 'admin' } }, req || {});
  for (const h of hs) { let nxt = false; await h(rq, res, () => { nxt = true; }); if (!nxt) break; }
  return { status, out };
};
const DEP = { userId: 'd', username: 'dep', role: 'depositor' };
// #128b C3: "Recalcular" responde enseguida (202) y la pasada corre en segundo plano: el test espera a que termine.
const recalc = async (rq) => { const r = await call('POST /api/admin/sorteos/recalc', rq); await ctx._sorteoKickWait(); return r; };
(async () => {
  const RealDate = Date; let fixed = new RealDate('2026-12-15T15:00:00Z'); /* martes 12:00 ART: los dos sorteos en curso, día del 1er quincenal */
  ctx.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed.getTime(); } };
  const at = (iso) => { fixed = new RealDate(iso); };
  // --- INTERRUPTOR APAGADO (de fábrica): nada responde, nada corre
  let r = await call('GET /api/sorteos'); assert.ok(r.out.off === true && r.out.enabled === false && !r.out.sorteos.length, 'GET off');
  for (const [k, rq] of [['POST /api/sorteos/:key/join', { params: { key: 'mensual' } }], ['GET /api/admin/sorteos'], ['PUT /api/admin/sorteos'], ['POST /api/admin/sorteos/recalc'], ['POST /api/admin/sorteos/:key/pay', { params: { key: 'mensual' } }], ['POST /api/admin/sorteos/:key/pay-resolve', { params: { key: 'mensual' } }], ['POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' } }], ['POST /api/admin/sorteos/explain'], ['GET /api/admin/sorteos/stats'], ['POST /api/admin/sorteos/nudge/run'], ['GET /api/sorteos/img/:id', { params: { id: 'abcdefgh-1234' } }]]) {
    r = await call(k, rq); assert.strictEqual(r.status, 404, k); assert.strictEqual(r.out.code, 'FEATURE_OFF', k);
  }
  assert.strictEqual((await ctx._sorteoTick()).off, true); assert.strictEqual(await ctx._sorteoNudgeTick(false), null);
  assert.ok(!store.tickets.length && !store.scores.length && !store.pushes.length && !store.credits.length && !jg.calls && !jg.creditCalls, 'apagado: ni tickets, ni puntos, ni pushes, ni plata, ni consultas a JUGAYGANA');
  console.log('✔ función APAGADA: 11 rutas 404 FEATURE_OFF · GET off:true · motor y aviso quietos');
  flags.sorteos = true;
  r = await call('GET /api/sorteos'); assert.ok(r.out.enabled === false && !r.out.off, 'interruptor de adentro apagado de fábrica');
  // item 2: "Recalcular" respeta el interruptor de adentro y es sólo del admin general
  r = await recalc(); assert.strictEqual(r.status, 400); assert.ok(!store.scores.length && !store.tickets.length);
  assert.strictEqual((await ctx._sorteoTick({ manual: true })).disabled, true);
  assert.ok(store.config.srtlock_tick.until === 0 && !store.config.srtlock_tick.done, '#271d-8: pasada sin hacer nada ⇒ el lock no queda descansando'); assert.ok(!(await ctx._sorteoTick()).busy);
  r = await call('POST /api/admin/sorteos/recalc', { user: DEP }); assert.strictEqual(r.status, 403);
  // item 5: config ilegible ⇒ no se guarda nada (ni config ni foto)
  cfgReadFails = true; r = await call('PUT /api/admin/sorteos', { body: { config: { enabled: true } } }); assert.strictEqual(r.status, 503);
  r = await call('POST /api/admin/sorteos/prize-image', { body: { key: 'mensual', pos: 1, dataUrl: 'data:image/png;base64,AAAA' } }); assert.strictEqual(r.status, 503); cfgReadFails = false; assert.ok(!('sorteos' in store.config));
  r = await call('PUT /api/admin/sorteos', { body: { config: { mensual: { publishHour: 25 } } } }); assert.strictEqual(r.status, 400, 'B6: hora 0–23');
  r = await call('PUT /api/admin/sorteos', { body: { config: { enabled: true } } }); assert.ok(r.out.success && r.out.config.enabled && r.out.config.gran.comingSoon === true);
  await ctx._sorteoKickWait(); assert.ok(store.config.sorteoactivated && store.config.sorteoactivated.mensual && store.config.srtlock_tick.done === true, '#271d-8: prender "visibles" dispara una pasada');
  // B4: 1ª pasada con todo prendido = ACTIVACIÓN. El mes anterior (nov, cerró antes) no se toca; el Gran Sorteo en PRÓXIMAMENTE tampoco.
  await recalc();
  assert.ok(/antes de activar/.test(store.config.sorteodiag.runs['mensual:prev'].skipped), JSON.stringify(store.config.sorteodiag.runs));
  assert.ok(/PRÓXIMAMENTE/.test(store.config.sorteodiag.runs.gran.skipped)); assert.ok(!store.tickets.some((t) => t.key === 'gran' || t.periodKey === '2026-11') && !store.scores.some((x) => x.key === 'gran'));
  assert.ok(!Object.keys((store.config.sorteodraws || {})).some((k) => k.includes('2026-11')), 'nada de noviembre');
  assert.ok(store.config.sorteoactivated.mensual && !store.config.sorteoactivated.gran);
  // B3: el lock del motor queda "descansando": la pasada automática de otra instancia no corre; "Recalcular" sí
  assert.strictEqual((await ctx._sorteoTick()).busy, true, 'B3: pasada automática dentro de los 50 min');
  r = await call('PUT /api/admin/sorteos', { body: { config: { gran: { comingSoon: false } } } }); assert.ok(r.out.success && !r.out.config.gran.comingSoon);
  console.log('✔ recalc apagado/403 · config ilegible ⇒ 503 · hora 0–23 · activación: nov y PRÓXIMAMENTE afuera · lock que descansa');
  // --- inscripción (antes del motor): item 4 celular VERIFICADO
  users[0].phone = '+54 9 11 5555-0000'; r = await call('POST /api/sorteos/:key/join', { params: { key: 'mensual' } }); assert.strictEqual(r.status, 400); assert.ok(/celular/.test(r.out.error), r.out.error);
  users[0].phoneVerified = true; r = await call('POST /api/sorteos/:key/join', { params: { key: 'mensual' } }); assert.ok(r.out.success, JSON.stringify(r.out));
  r = await call('POST /api/sorteos/:key/join', { params: { key: 'gran' } }); assert.ok(r.out.success, JSON.stringify(r.out));
  // #128b C9: requisito "unirse a la Comunidad" (apagado de fábrica) con el link del canal de la sección Comunidad
  r = await call('GET /api/sorteos'); assert.ok(r.out.requirements.telegram === false && r.out.communityUrl === '', 'Comunidad apagada de fábrica');
  r = await call('PUT /api/admin/sorteos', { body: { config: { requirements: { telegram: true } } } }); assert.strictEqual(r.status, 400, 'sin link cargado no se puede pedir'); assert.ok(/Comunidad/.test(r.out.error));
  store.config.communityConfig = { channelUrl: 'https://t.me/canalvip', supportUrl: '' };
  r = await call('PUT /api/admin/sorteos', { body: { config: { requirements: { telegram: true } } } }); assert.ok(r.out.success && r.out.config.requirements.telegram === true); await ctx._sorteoKickWait();
  r = await call('GET /api/sorteos'); assert.ok(r.out.requirements.telegram === true && r.out.communityUrl === 'https://t.me/canalvip' && r.out.sorteos.find((x) => x.key === 'mensual').me.missing.includes('telegram'), 'con link: se pide y la app recibe el link');
  r = await call('POST /api/sorteos/:key/join', { params: { key: 'mensual' } }); assert.ok(r.status === 400 && /Comunidad/.test(r.out.error), 'sin "ya me uní" no se anota');
  r = await call('POST /api/sorteos/:key/join', { params: { key: 'mensual' }, body: { telegram: true } }); assert.ok(r.out.success && store.entries.find((e) => e.userId === 'u1' && e.key === 'mensual').telegramDeclared === true);
  delete store.config.communityConfig; r = await call('GET /api/sorteos'); assert.ok(r.out.requirements.telegram === false && !r.out.sorteos.find((x) => x.key === 'mensual').me.missing.includes('telegram'), 'se borró el link ⇒ el requisito deja de pedirse (nadie queda trabado)');
  store.config.sorteos.requirements.telegram = false;
  console.log('✔ join: 400 sin celular verificado · ok mensual y gran · Comunidad: sin link no se pide, con link se declara');
  // --- motor
  r = await recalc(); assert.ok(r.status === 202 && r.out.started === true, 'C3: responde enseguida, la pasada va en segundo plano'); const diag = store.config.sorteodiag; if (!diag || diag.lastError) throw new Error('tick: ' + JSON.stringify(diag));
  assert.ok(!diag.running && diag.stats.asked === 4 && diag.stats.queued === 2 && diag.stats.max === 400, // 2 jugadores × (hasta ayer + hasta ahora: primera lectura, B4)
    'C3: al terminar no queda "corriendo" (el mensual se leyó hace instantes al prender los sorteos: en esta pasada sólo el Gran Sorteo): ' + JSON.stringify(diag.stats));
  r = await call('GET /api/admin/sorteos'); assert.ok(r.out.diag && !r.out.diag.running && r.out.diag.runs.gran.stats.ok === 2 && r.out.times.finalWaitH === 24, JSON.stringify(r.out.diag.runs));
  const sc = (u, k, pk) => store.scores.find((s) => s.userId === u && s.key === k && (!pk || s.periodKey === pk));
  const lalo = sc('u1', 'mensual'); const juan = sc('u2', 'mensual'); const cfg = R.normalize({ enabled: true });
  const exp = R.computePoints(cfg.mensual, { days: { '2026-12-10': { wag: 0, dep: 50000 }, '2026-12-11': { wag: 0, dep: 50000 }, '2026-12-12': { wag: 0, dep: 50000 }, '2026-12-15': { wag: 1200000, dep: 0 } }, depositTotal: 150000, bonusGranted: 50000, deposits: 4 });
  assert.strictEqual(lalo.points, exp.points); assert.strictEqual(lalo.basePts, 225); assert.strictEqual(lalo.weekPts, 50); assert.strictEqual(lalo.tickets, exp.tickets.total); assert.strictEqual(lalo.ticketsPlay, 4); assert.strictEqual(lalo.ticketsDays, 3);
  assert.ok(lalo.joined && !juan.joined, 'anotado');
  const tm = () => store.tickets.filter((t) => t.key === 'mensual' && t.periodKey === '2026-12'); const nTm = tm().length;
  assert.strictEqual(nTm, lalo.tickets + juan.tickets); assert.deepStrictEqual(tm().map((t) => t.n).sort((x, y) => x - y), tm().map((_, i) => i + 1), 'numeración correlativa');
  assert.deepStrictEqual(tm().filter((t) => t.userId === 'u1').map((t) => t.seq).sort((x, y) => x - y), Array.from({ length: lalo.tickets }, (_, i) => i + 1), 'seq del cliente 1..N');
  const gran = sc('u1', 'gran'); assert.ok(gran.missionPts === 0 && gran.ticketsMilestones === 1);
  console.log('✔ tick:', lalo.points, 'pts /', lalo.tickets, 'tickets · juan', juan.points, '/', juan.tickets, '· total mensual', nTm);
  // --- #128 lo APOSTADO sale de JUGAYGANA, jugador por jugador
  assert.ok(lalo.wagered === 1200000 && lalo.realShare === 0.75 && lalo.statAt && new Date(lalo.statUntil).getTime() === fixed.getTime(), 'apostado de royalty-statistics + proporción con los regalos LOCALES (150k / 200k): C1 — $20.000 con userId + $30.000 de un reembolso guardado SÓLO con username');
  assert.strictEqual(juan.realShare, 1, 'C1: los regalos de otro username no le restan a nadie más');
  const q1 = jg.asked.find((x) => x.username === 'lalodj' && x.label === 'sorteo' && x.to.getTime() === fixed.getTime());
  assert.ok(jg.asked.some((x) => x.username === 'lalodj' && x.from.toISOString() === '2026-12-01T03:00:00.000Z' && x.to.toISOString() === '2026-12-15T02:59:59.000Z'), 'B4: primera lectura ⇒ antes se pide "hasta ayer 23:59:59 ART"');
  assert.ok(lalo.cum['2026-12-14'] === 1200000 && lalo.cum['2026-12-15'] === 1200000, 'B4: lo jugado hasta ayer queda en el día de ayer: ' + JSON.stringify(lalo.cum)); assert.ok(q1 && q1.jgId === 101 && q1.from.toISOString() === '2026-12-01T03:00:00.000Z' && q1.to.getTime() === fixed.getTime(), 'consulta: id de JUGAYGANA, desde el inicio del período (00:00 ART) hasta ahora');
  { const c0 = jg.calls; await recalc(); assert.strictEqual(jg.calls, c0, 'leído hace menos de 45 min ⇒ no se vuelve a consultar'); }
  // tope por pasada y corte tras fallas seguidas (se prueba la función con un presupuesto chico)
  { const t0 = new Date('2026-12-01T03:00:00Z'), t1 = new Date('2026-12-15T15:00:00Z');
    const P = (n, pre) => Array.from({ length: n }, (_, i) => ({ qk: 'x|' + (pre || 'p') + i, id: (pre || 'p') + i, username: (pre || 'p') + i, jugayganaUserId: pre === 'n' ? null : 900 + i, segs: null, segMax: null, statAt: t1, start: t0, until: t1 }));
    let bud = Object.assign(ctx._sorteoBudgetNew(), { left: 3 }); let c0 = jg.calls; let m3 = await ctx._sorteoStats(P(10), t1, bud, 'own'); assert.ok(m3.size === 3 && jg.calls === c0 + 3 && bud.left === 0 && [...m3.keys()].join() === 'x|p0,x|p1,x|p2' && [...m3.values()].every((x) => x.ok), 'tope por pasada: sólo los primeros (el resto, la próxima)');
    assert.ok(ctx._sorteoBudgetNew().left === 400, 'P4: tope conservador de 400 consultas por pasada');
    jg.down = true; bud = ctx._sorteoBudgetNew(); c0 = jg.calls; m3 = await ctx._sorteoStats(P(200), t1, bud, 'own'); jg.down = false;
    assert.ok([...m3.values()].every((x) => !x.ok) && bud.down === true && jg.calls - c0 === 25 && bud.fail === 25, 'JUGAYGANA caída: corta tras 25 fallas seguidas (' + (jg.calls - c0) + ' consultas, no 200)');
    // P1: "sin id de JUGAYGANA" no es "plataforma caída" — 40 seguidos sin id no cortan la pasada y los que siguen se leen
    bud = ctx._sorteoBudgetNew(); c0 = jg.calls; m3 = await ctx._sorteoStats(P(40, 'n').concat(P(2)), t1, bud, 'own');
    assert.ok(!bud.down && bud.noId === 40 && bud.ok === 2 && bud.fail === 0 && jg.calls === c0 + 2 && m3.get('x|n0').noId === true && m3.get('x|p1').ok, 'P1: ' + JSON.stringify(bud));
    // tramos: 62 días = 2 consultas; el tramo cerrado queda guardado y la próxima vez es UNA
    const g0 = new Date('2026-12-01T03:00:00Z'), g1 = new Date('2027-01-20T15:00:00Z'); assert.strictEqual(ctx._sorteoSegs(g0, g1).length, 2); assert.strictEqual(ctx._sorteoSegs(t0, t1).length, 1);
    const U1 = { id: 'u1', username: 'lalodj', jugayganaUserId: 101, statAt: new Date('2027-01-20T15:00:00Z') }; // leído hoy ⇒ sin la consulta "hasta ayer"
    c0 = jg.calls; const w1 = await ctx._sorteoWageredOf(U1, g0, g1, null, g1); assert.ok(w1.ok && w1.wagered === 2400000 && jg.calls === c0 + 2 && Object.keys(w1.segs).length === 1 && Object.keys(w1.segMax).length === 2, JSON.stringify(w1));
    c0 = jg.calls; const w2 = await ctx._sorteoWageredOf(U1, g0, g1, w1.segs, g1); assert.ok(w2.ok && w2.wagered === 2400000 && jg.calls === c0 + 1, 'tramo cerrado: no se vuelve a pedir');
    assert.strictEqual(ctx._sorteoStatCost(Object.assign({ segs: w1.segs }, U1), g0, g1, g1), 1); assert.strictEqual(ctx._sorteoStatCost(Object.assign({ segs: null }, U1, { jugayganaUserId: null }), g0, g1, g1), 3, 'costo = consultas que salen (tramos sin guardar + buscar el id)');
    const w3 = await ctx._sorteoWageredOf({ id: 'zz', username: 'sinid', jugayganaUserId: null }, t0, t1, null, t1); assert.ok(!w3.ok && w3.noId === true && /sin id/.test(w3.error), 'sin id de JUGAYGANA no se inventa nada');
    // P2: una respuesta sin totales NO es "apostó 0"; y un 0 donde ya se había leído apostado se descarta (nunca se guarda un tramo cerrado en 0 sobre un valor > 0)
    jg.noTotals = true; const w4 = await ctx._sorteoWageredOf(U1, t0, t1, null, t1); jg.noTotals = false; assert.ok(!w4.ok && /sin totales/.test(w4.error), 'P2: sin totales = lectura fallida');
    jg.zeroFor.add('lalodj'); const k0 = ctx._sorteoSegs(g0, g1)[0].k;
    const w5 = await ctx._sorteoWageredOf(U1, t0, t1, null, t1, null, null); assert.ok(w5.ok && w5.wagered === 0, 'un 0 de alguien que nunca tuvo apostado es válido (totales presentes, sin juego)');
    const w6 = await ctx._sorteoWageredOf(U1, g0, g1, null, g1, null, { [k0]: 1200000 }); jg.zeroFor.clear(); assert.ok(!w6.ok && /descartada/.test(w6.error) && !w6.segs, 'P2: 0 sobre un tramo que tenía $1.200.000 ⇒ fallida, no se guarda');
    // M1 (#128c): una FALLA de la búsqueda del id no es "no tiene id": es una lectura fallida común (cuenta para el corte, no marca noJg)
    const NOID = { id: 'zz', username: 'sinid', jugayganaUserId: null, statAt: t1 };
    jg.lookupErr = true; const wE = await ctx._sorteoWageredOf(NOID, t0, t1, null, t1); assert.ok(!wE.ok && !wE.noId && /buscar el id/.test(wE.error), 'M1: ' + JSON.stringify(wE));
    bud = ctx._sorteoBudgetNew(); m3 = await ctx._sorteoStats(P(40, 'n'), t1, bud, 'own'); jg.lookupErr = false; assert.ok(bud.down === true && bud.fail === 25 && bud.noId === 0 && m3.size === 25, 'M1: 25 búsquedas fallidas seguidas cortan la pasada (no son "sin id"): ' + JSON.stringify(bud));
    const wF = await ctx._sorteoWageredOf({ id: 'u3', username: 'nuevito', jugayganaUserId: null, statAt: t1 }, t0, t1, null, t1); assert.ok(wF.ok && users[2].jugayganaUserId === 103 && users[2].jugayganaSyncStatus === 'linked', 'M1: id encontrado ⇒ se lee y queda guardado en el User'); delete users[2].jugayganaUserId; delete users[2].jugayganaSyncStatus; delete users[2].jugayganaUsername;
    const wG = await ctx._sorteoWageredOf({ id: 'q1', username: 'casiigual', jugayganaUserId: null, statAt: t1 }, t0, t1, null, t1); assert.ok(!wG.ok && wG.noId === true, 'username que no coincide exacto = no está');
    // B6: sin sesión en JUGAYGANA ⇒ se corta al PRIMER aviso (no un login por consulta)
    jg.noSession = true; bud = ctx._sorteoBudgetNew(); c0 = jg.calls; m3 = await ctx._sorteoStats(P(50), t1, bud, 'own'); jg.noSession = false; assert.ok(bud.down === true && jg.calls === c0 + 1 && m3.size === 1, 'B6: sin sesión corta enseguida');
    // B5: el lock del motor se renueva POR TIEMPO; si ya no es de esta instancia, la pasada se corta
    { const f0 = fixed, lkBk = store.config.srtlock_tick; jg.onAsk = async () => { fixed = new RealDate(fixed.getTime() + 3 * 60000); };
      store.config.srtlock_tick = { owner: 'yo', until: 1 }; bud = ctx._sorteoBudgetNew(); m3 = await ctx._sorteoStats(P(4), t1, bud, 'yo'); assert.ok(!bud.lost && m3.size === 4 && store.config.srtlock_tick.until > fixed.getTime(), 'B5: dueño ⇒ se renueva y sigue');
      store.config.srtlock_tick = { owner: 'otra-instancia', until: 5 }; bud = ctx._sorteoBudgetNew(); m3 = await ctx._sorteoStats(P(4), t1, bud, 'yo'); assert.ok(bud.lost === true && m3.size === 1 && store.config.srtlock_tick.until === 5 && store.config.srtlock_tick.owner === 'otra-instancia', 'B5: el lock es de otro ⇒ se corta y NO se lo pisa');
      jg.onAsk = null; fixed = f0; store.config.srtlock_tick = lkBk; }
    // B4: última lectura buena de un día ART anterior ⇒ primero "hasta ayer 23:59:59 ART" (una consulta más) y eso va al día de ayer
    { const U2 = { id: 'u1', username: 'lalodj', jugayganaUserId: 101, statAt: new Date('2026-12-12T15:00:00Z') }; const yE = '2026-12-15T02:59:59.000Z';
      assert.strictEqual(ctx._sorteoYesterdayEnd(t0, t1).toISOString(), yE); assert.strictEqual(ctx._sorteoYesterdayEnd(t0, new Date('2026-12-01T10:00:00Z')), null, 'el primer día del período no hay "ayer"');
      jg.bets = (u, from, to) => (to.toISOString() === yE ? 300000 : 500000); c0 = jg.calls; const wY = await ctx._sorteoWageredOf(U2, t0, t1, null, t1); assert.ok(wY.ok && wY.wagered === 500000 && wY.yKey === '2026-12-14' && wY.wageredY === 300000 && jg.calls === c0 + 2, 'B4: ' + JSON.stringify(wY));
      assert.strictEqual(ctx._sorteoStatCost(U2, t0, t1, t1), 2, 'la consulta extra cuenta en el tope');
      c0 = jg.calls; const wT = await ctx._sorteoWageredOf(Object.assign({}, U2, { statAt: new Date('2026-12-15T04:00:00Z') }), t0, t1, null, t1); jg.bets = null; assert.ok(wT.ok && !wT.yKey && jg.calls === c0 + 1, 'leído hoy (ART) ⇒ una sola consulta'); }
    // C2 / P4: UNA cola global — anotados primero, cada grupo por "hace más que no se intenta", con parte del tope reservada al resto.
    const Q = (slot, n, o) => Array.from({ length: n }, (_, i) => Object.assign({ qk: slot + '|' + i, slot, joined: false, touch: 1000 + i, cost: 1 }, o || {}));
    let pk = ctx._sorteoQueuePick(Q('mensual:prev', 600).concat(Q('mensual', 600), Q('gran', 600)), 400); const cnt = (l, sl) => l.filter((x) => x.slot === sl).length;
    assert.ok(pk.length === 400 && cnt(pk, 'gran') > 100 && cnt(pk, 'mensual') > 100 && cnt(pk, 'mensual:prev') > 100, 'C2: el Gran Sorteo recibe lecturas aunque el mensual tenga más jugadores que el tope: ' + [cnt(pk, 'mensual:prev'), cnt(pk, 'mensual'), cnt(pk, 'gran')]);
    pk = ctx._sorteoQueuePick(Q('mensual', 900, { touch: 5000 }).concat(Q('gran', 50, { touch: 10 })), 400); assert.strictEqual(cnt(pk, 'gran'), 50, 'C2: los que hace más que no se leen van primero, sean del sorteo que sean');
    pk = ctx._sorteoQueuePick(Q('mensual', 1000, { joined: true }).concat(Q('gran', 500)), 400); assert.ok(pk.slice(0, 340).every((x) => x.joined) && pk.filter((x) => x.joined).length === 340 && pk.filter((x) => !x.joined).length === 60, 'P4: anotados primero, 15% del tope para el resto');
    pk = ctx._sorteoQueuePick(Q('mensual', 30, { joined: true }).concat(Q('gran', 500)), 400); assert.ok(pk.filter((x) => x.joined).length === 30 && pk.length === 400, 'si los anotados no llenan el tope, el resto lo usa');
    pk = ctx._sorteoQueuePick(Q('gran', 300, { cost: 3 }), 400); assert.ok(pk.length === 133 && pk.reduce((a2, x) => a2 + x.cost, 0) <= 400, 'el tope cuenta consultas HTTP (un jugador de varios tramos cuesta más)'); }
  // falla de UN jugador: ése queda con lo guardado, el otro se actualiza
  { at('2026-12-15T16:30:00Z'); jg.failFor.add('juanperez22'); const j0 = JSON.stringify([juan.cum, juan.points, juan.wagered, juan.tickets]); const jAt = juan.statAt; await recalc(); jg.failFor.clear();
    const l2 = sc('u1', 'mensual'), j2 = sc('u2', 'mensual'); assert.strictEqual(JSON.stringify([j2.cum, j2.points, j2.wagered, j2.tickets]), j0, 'el que falló conserva puntos, apostado y tickets'); assert.strictEqual(new Date(j2.statAt).getTime(), new Date(jAt).getTime()); assert.ok(new Date(j2.statTryAt).getTime() === fixed.getTime() && j2.statFails === 1 && l2.statFails === 0, 'P1: el intento fallido queda anotado (pasa al final de la cola)');
    assert.ok(new Date(l2.statAt).getTime() === fixed.getTime(), 'el otro sí se leyó'); const run = store.config.sorteodiag.runs.mensual; assert.ok(run.stats.ok >= 1 && run.stats.fail >= 1 && !run.error, JSON.stringify(run)); at('2026-12-15T15:00:00Z'); }
  // P1: quien acaba de fallar NO vuelve a ser el primero de la cola: recién se reintenta pasados 45 min; con 3 fallas seguidas, cada 6 h
  { at('2026-12-15T16:50:00Z'); let c0 = jg.asked.length; await recalc(); assert.ok(!jg.asked.slice(c0).some((x) => x.username === 'juanperez22'), 'intentado hace 20 min: no se reintenta todavía');
    at('2026-12-15T17:30:00Z'); jg.failFor.add('juanperez22'); await recalc(); at('2026-12-15T18:30:00Z'); await recalc(); assert.strictEqual(sc('u2', 'mensual').statFails, 3);
    at('2026-12-15T19:30:00Z'); c0 = jg.asked.length; await recalc(); assert.ok(!jg.asked.slice(c0).some((x) => x.username === 'juanperez22') && jg.asked.slice(c0).some((x) => x.username === 'lalodj'), '3 fallas seguidas ⇒ no se le pregunta en cada pasada (los demás sí)');
    jg.failFor.clear(); at('2026-12-16T00:31:00Z'); await recalc(); assert.ok(sc('u2', 'mensual').statFails === 0 && new Date(sc('u2', 'mensual').statAt).getTime() === fixed.getTime(), 'a las 6 h se reintenta y, si responde, vuelve a la normalidad');
    // "sin id de JUGAYGANA": se busca UNA vez por día, no en cada pasada, y no frena a los demás
    DEPS.push({ _id: 'u9', n: 1, total: 5000, first: new Date('2026-12-14T15:00:00Z'), username: 'sinid9' }); at('2026-12-16T01:00:00Z'); let r0 = jg.resolves; await recalc();
    assert.ok(jg.resolves === r0 + 2 && sc('u9', 'mensual').noJg === true && sc('u9', 'mensual').statFails === 0 && store.config.sorteodiag.stats.noId === 2 && !store.config.sorteodiag.stats.down, 'sin id: anotado, sin contar como caída (mensual + gran): ' + JSON.stringify(store.config.sorteodiag.stats));
    at('2026-12-16T01:50:00Z'); r0 = jg.resolves; const cA = jg.asked.length; await recalc(); assert.ok(jg.resolves === r0 && jg.asked.length > cA, 'P1: no se gasta una búsqueda del id en cada pasada (a los demás sí se los lee)');
    for (const x of store.scores.filter((y) => y.userId === 'u9')) x.statTryAt = new Date(fixed.getTime() - 25 * 3600000);
    at('2026-12-16T02:40:00Z'); await recalc(); assert.strictEqual(jg.resolves, r0 + 2, 'pasado un día se vuelve a buscar');
    DEPS.pop(); store.scores = store.scores.filter((x) => x.userId !== 'u9'); store.tickets = store.tickets.filter((t) => t.userId !== 'u9');
    // C6: quien se anota MIENTRAS corre la pasada (las lecturas tardan minutos) no queda pisado como "no anotado"
    at('2026-12-16T02:50:00Z'); assert.strictEqual(sc('u2', 'mensual').joined, false); Object.assign(sc('u2', 'mensual'), { statAt: new Date('2026-12-15T15:00:00Z'), statTryAt: new Date('2026-12-15T15:00:00Z') });
    jg.onAsk = async () => { if (!store.entries.some((e) => e.userId === 'u2' && e.key === 'mensual')) { store.entries.push({ key: 'mensual', userId: 'u2', username: 'juanperez22', joinedAt: new Date(fixed) }); sc('u2', 'mensual').joined = true; } };
    const cB = jg.asked.length; await recalc(); jg.onAsk = null; assert.ok(jg.asked.length > cB, 'hubo lecturas en la pasada'); assert.strictEqual(sc('u2', 'mensual').joined, true, 'C6: se anotó durante la pasada y quedó anotado');
    store.entries = store.entries.filter((e) => !(e.userId === 'u2' && e.key === 'mensual')); at('2026-12-15T15:00:00Z'); }
  console.log('✔ #128 apostado de JUGAYGANA por jugador: rango del período · sin repetir antes de 45 min · tope por pasada · corte tras fallas seguidas · tramos con caché · falla de uno no toca lo suyo');
  console.log('✔ #128b: cola global (C2) · anotados primero + reserva (P4) · sin id no corta y se busca 1 vez por día, 3 fallas ⇒ cada 6 h (P1) · sin totales / 0 sobre apostado = fallida (P2) · anotarse durante la pasada (C6)');
  // item 1: emisión idempotente — aunque se pierdan los puntajes (corte antes de guardarlos) no se duplican tickets; repetir la emisión choca
  const nAll = store.tickets.length; store.scores = []; await recalc(); assert.strictEqual(store.tickets.length, nAll, 'sin puntajes guardados no se re-emite'); assert.strictEqual(sc('u1', 'mensual').tickets, lalo.tickets);
  await assert.rejects(ctx._sorteoIssueTickets('mensual', '2026-12', 'u1', 'lalodj', ['juego'], new Date(), 1), /E11000/, 'misma seq ⇒ índice único');
  await recalc(); assert.strictEqual(tm().length, nTm, 'después del choque la próxima pasada no suma de más');
  // lock con dueño: otro no lo suelta
  const own = await ctx._sorteoLock('x', 60000); assert.ok(own); assert.strictEqual(await ctx._sorteoLock('x', 60000), null); await ctx._sorteoUnlock('x', 'otro'); assert.strictEqual(await ctx._sorteoLock('x', 60000), null); await ctx._sorteoUnlock('x', own); assert.ok(await ctx._sorteoLock('x', 60000));
  // M2: el 2°/3° se buscan ENTRE los anotados (antes: top 30 por puntos y después el filtro ⇒ podían quedar vacíos)
  for (let k = 0; k < 40; k++) store.scores.push({ key: 'mensual', periodKey: 'm2test', userId: 'x' + k, username: 'nojoin' + k, points: 10000 - k, wagered: 1, deposits: 3 });
  for (const [id, pts] of [['u1', 50], ['u2', 40], ['u3', 30]]) store.scores.push({ key: 'mensual', periodKey: 'm2test', userId: id, username: id, points: pts, wagered: 1, deposits: 1 });
  store.entries.push({ key: 'mensual', userId: 'u3', joinedAt: new Date('2026-12-01T00:00:00Z') });
  const rt = await ctx._sorteoRankTop('mensual', 'm2test', new Date('2027-01-01T00:00:00Z')); assert.deepStrictEqual(rt.map((x) => x.userId).join(), 'u1,u3', 'M2: ' + JSON.stringify(rt));
  store.scores = store.scores.filter((x) => x.periodKey !== 'm2test'); store.entries = store.entries.filter((e) => !(e.userId === 'u3' && e.key === 'mensual'));
  console.log('✔ tickets idempotentes (puntajes perdidos, seq duplicada) · lock con dueño · M2 ranking entre anotados');
  // --- quincenal del Gran Sorteo (15/12): huella sola al empezar el día; la semilla no antes de 12 h ni antes de las 20 h; panel sin semilla
  const midK = 'gran:2026-12-01_2027-01-31:mid:2026-12-15'; let mid = store.config.sorteodraws[midK]; assert.ok(mid && mid.seedHash && !mid.revealedAt && mid.count === store.tickets.filter((t) => t.key === 'gran' && t.userId === 'u1').length, 'lista congelada = tickets de anotados (sin u2)');
  r = await call('GET /api/admin/sorteos'); assert.ok(r.out.sorteos.gran.midDraws[0].draw.seedHash && !('seed' in r.out.sorteos.gran.midDraws[0].draw), 'M1: el panel no ve la semilla antes de revelar');
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'gran', step: 'reveal' }, body: { kind: 'mid', date: '2026-12-15', early: true } }); assert.strictEqual(r.status, 400); assert.ok(/12 h/.test(r.out.error), r.out.error);
  at('2026-12-15T23:30:00Z'); r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'gran', step: 'reveal' }, body: { kind: 'mid', date: '2026-12-15' } }); assert.strictEqual(r.status, 400, 'a las 20:30 todavía no pasaron 12 h');
  // B5: volver a publicar devuelve LO GUARDADO; si el acta no se pudo escribir, tira (nunca un `d` sin guardar)
  const cfgNow = R.normalize(store.config.sorteos); const pGran = R.periodOf(cfgNow.gran, new Date());
  assert.strictEqual((await ctx._sorteoDrawCommit(cfgNow, 'gran', pGran, 'mid', '2026-12-15', 'x')).seedHash, mid.seedHash);
  const realUpd0 = Config.collection.updateOne; Config.collection.updateOne = async (f, u, o) => (f.key === 'sorteodraws' && u.$set && Object.keys(u.$set).some((k) => k.includes('mid:2026-12-31')) ? { matchedCount: 0 } : realUpd0(f, u, o));
  await assert.rejects(ctx._sorteoDrawCommit(cfgNow, 'gran', pGran, 'mid', '2026-12-31', 'x'), /no se pudo guardar/); Config.collection.updateOne = realUpd0;
  // #271d-7: si el doc del registro se borró, se recrea y se reintenta una vez
  const bkDraws = store.config.sorteodraws; delete store.config.sorteodraws; assert.strictEqual(await ctx._sorteoDrawSaveIf('test:x', { a: 1 }, {}), true); assert.ok(store.config.sorteodraws['test:x']); store.config.sorteodraws = bkDraws;
  // B2: el monto del quincenal queda fijo al publicar la huella
  assert.strictEqual(mid.amount, 200000); store.config.sorteos.gran.midDraws.amount = 999;
  at('2026-12-16T04:00:00Z'); r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'gran', step: 'reveal' }, body: { kind: 'mid', date: '2026-12-15' } }); mid = r.out.draw; store.config.sorteos.gran.midDraws.amount = 200000;
  const midList = await ctx._sorteoFrozenGet(mid.frozenKey); assert.ok(store.config[mid.frozenKey].chunks === 1 && Array.isArray(store.config[mid.frozenKey + ':0'].items), 'B8: lista en partes'); assert.strictEqual(R.listHash(midList), mid.eligHash); const mi = R.drawIndex(mid.seed, midK, midList.length); assert.ok(mid.winner && mid.winner.n === midList[mi] && mid.winner.userId === 'u1' && mid.amount === 200000, 'M3 + B2: ganador = lista[índice], monto el de la huella');
  // M3: lista pública (números de ticket) con su huella
  r = await call('GET /api/sorteos/:key/frozen', { params: { key: 'gran' }, query: { kind: 'mid', periodKey: '2026-12-01_2027-01-31', date: '2026-12-15' } }); assert.ok(r.out.items.length === midList.length && R.listHash(r.out.items) === r.out.eligHash && r.out.pages === 1, JSON.stringify(r.out).slice(0, 200));
  assert.ok(!Object.keys(store.config).some((k) => k.startsWith('srtlock_reveal')), 'lock de revelado borrado');
  console.log('✔ quincenal: huella sola · 400 antes de 12 h · revelado → ticket #' + mid.winner.n + ' (posición ' + mi + ' de ' + midList.length + ')');
  // --- 1° premio del mensual: sin "adelantar" (A1)
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'commit' }, body: { early: true } }); assert.strictEqual(r.status, 400); assert.ok(/no cerró/.test(r.out.error));
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'reveal' }, body: { early: true } }); assert.strictEqual(r.status, 400);
  // M6: fechas del Gran Sorteo con tickets emitidos
  r = await call('PUT /api/admin/sorteos', { body: { config: { gran: { end: '2027-02-28' } } } }); assert.strictEqual(r.status, 400); assert.ok(/tickets emitidos/.test(r.out.error), r.out.error);
  // --- A2: cierra diciembre. u2 se anota TARDE (1/1) y no entra a la lista ni al ranking de diciembre (M2)
  at('2027-01-01T12:00:00Z'); Object.assign(users[1], { phoneVerified: true, fcmToken: 't2', fcmTokenContext: 'standalone' });
  r = await call('POST /api/sorteos/:key/join', { params: { key: 'mensual' }, user: { userId: 'u2', username: 'juanperez22', role: 'user' } }); assert.ok(r.out.success, JSON.stringify(r.out));
  // #128b P3: recién cerrado (cierre + 1 h) NO se toma la lectura "final" (lo jugado tarda horas en figurar): diciembre ni se consulta
  const decEnd = R.periodOfKey(R.normalize({}).mensual, '2026-12').end;
  { at('2027-01-01T04:00:00Z'); const c0 = jg.asked.length; const sA = JSON.stringify(store.scores.filter((x) => x.periodKey === '2026-12').map((x) => [x.userId, x.statAt, x.statTryAt])); await recalc();
    const rp = store.config.sorteodiag.runs['mensual:prev']; assert.ok(rp.stats.asked === 0 && rp.stats.enCola === 0 && jg.asked.length > c0 && store.config.sorteodiag.runs.mensual.stats.ok === 2 && JSON.stringify(store.scores.filter((x) => x.periodKey === '2026-12').map((x) => [x.userId, x.statAt, x.statTryAt])) === sA, 'P3: a +1 h del cierre no se lee diciembre (enero sí): ' + JSON.stringify(rp));
    assert.ok(rp.pendingFinal === 1 && rp.holdMain === true && rp.waitUntil === new Date(decEnd.getTime() + 24 * 3600000).toISOString() && !store.config.sorteodraws['mensual:2026-12:main'], JSON.stringify(rp)); at('2027-01-01T12:00:00Z'); }
  // #128 / C4: con el período CERRADO la huella del 1° premio espera la lectura FINAL de lo apostado de los ANOTADOS (lalodj). Que falle
  // un NO anotado (juan en diciembre) no la frena; que falle un anotado sí — hasta 24 h después del cierre.
  jg.failFor.add('lalodj'); await recalc();
  { const rp = store.config.sorteodiag.runs['mensual:prev']; assert.ok(!store.config.sorteodraws['mensual:2026-12:main'] && rp.pendingFinal === 1 && rp.holdMain === true, 'sin la lectura final del anotado no se publica la huella: ' + JSON.stringify(rp));
    assert.ok(ctx._sorteoIsFinal(sc('u2', 'mensual', '2026-12'), R.periodOfKey(R.normalize({}).mensual, '2026-12', fixed)) && new Date(sc('u2', 'mensual', '2026-12').statUntil).getTime() === decEnd.getTime(), 'lectura final = hasta el fin del período, tomada >= 3 h después del cierre');
    // a mano NO se saltea en silencio: avisa cuántos faltan (el panel pide confirmar y reenvía con force)
    r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'commit' }, body: { periodKey: '2026-12' } }); assert.ok(r.status === 409 && r.out.code === 'PENDING_FINAL' && r.out.pendingFinal === 1 && !store.config.sorteodraws['mensual:2026-12:main'], JSON.stringify(r.out));
    r = await call('GET /api/admin/sorteos'); assert.ok(r.out.sorteos.mensual.pendingFinal.length === 1 && r.out.sorteos.mensual.pendingFinal[0].periodKey === '2026-12' && r.out.sorteos.mensual.pendingFinal[0].n === 1, 'el panel ve cuántos faltan: ' + JSON.stringify(r.out.sorteos.mensual.pendingFinal));
    // tope de la espera: pasadas 24 h del cierre la huella sale igual (se prueba el paso de puntuar con el reloj corrido, sin publicar nada)
    const cfgT = R.normalize(store.config.sorteos); const pDec = R.periodOfKey(cfgT.mensual, '2026-12', fixed); const realAuto = ctx._sorteoDrawsAuto; const holds = [];
    ctx._sorteoDrawsAuto = async (c2, k2, p2, n2, o2) => { holds.push(!!(o2 && o2.holdMain)); };
    for (const iso of ['2027-01-02T02:00:00Z', '2027-01-02T03:30:00Z']) { const nowT = new RealDate(iso); const pr = await ctx._sorteoPrep(cfgT, 'mensual', nowT, pDec, 'mensual:prev'); assert.ok(pr.need && pr.need.some((x) => x.id === 'u1')); await ctx._sorteoScoreOne(cfgT, nowT, pr, new Map(), 'own'); }
    ctx._sorteoDrawsAuto = realAuto; assert.deepStrictEqual(holds, [true, false], 'C4: espera hasta cierre + 24 h; después no'); assert.ok(!store.config.sorteodraws['mensual:2026-12:main']);
    // un anotado SIN id de JUGAYGANA no frena la huella
    const l0 = sc('u1', 'mensual', '2026-12'); l0.noJg = true; assert.strictEqual(await ctx._sorteoPendingFinal('mensual', pDec), 0); l0.noJg = false; assert.strictEqual(await ctx._sorteoPendingFinal('mensual', pDec), 1); }
  jg.failFor.clear(); at('2027-01-01T13:00:00Z'); await recalc(); { const rp = store.config.sorteodiag.runs['mensual:prev']; assert.ok(rp.stats.asked === 1 && rp.stats.ok === 1 && rp.stats.enCola === 1, 'sólo se vuelve a leer a quien le faltaba la final: ' + JSON.stringify(rp)); }
  assert.ok(!store.config.sorteodiag.runs['mensual:prev'].pendingFinal && new Date(sc('u1', 'mensual', '2026-12').statUntil).getTime() === decEnd.getTime(), 'con la lectura final del anotado, la huella sale');
  { const c0 = jg.asked.length; delete store.config.srtlock_tick; await ctx._sorteoTick({ manual: true }); assert.ok(!jg.asked.slice(c0).some((x) => x.to.toISOString().startsWith('2027-01-01T02:59')), 'con la lectura final hecha, diciembre no se vuelve a consultar'); }
  const dk = 'mensual:2026-12:main'; let dm = store.config.sorteodraws[dk];
  assert.ok(dm && dm.seedHash && !dm.revealedAt, 'A2: huella automática del mes que cerró');
  const decList = await ctx._sorteoFrozenGet(dm.frozenKey); assert.ok(dm.revealAt === R.periodOfKey(cfgNow.mensual, '2026-12').revealAt.toISOString(), 'B6: hora de revelado fija en el acta'); assert.ok(decList.length === store.tickets.filter((t) => t.key === 'mensual' && t.periodKey === '2026-12' && t.userId === 'u1').length && dm.total > decList.length, 'u2 anotado tarde: sus tickets no entran');
  assert.ok(dm.rankTop.length === 1 && dm.rankTop[0].userId === 'u1', 'M5: candidatos al 2°/3° congelados (sin u2): ' + JSON.stringify(dm.rankTop));
  assert.ok(sc('u2', 'mensual', '2026-12').joined === false, 'el puntaje de diciembre no lo marca anotado');
  assert.ok(store.config.sorteodiag.runs['mensual:prev'], 'el motor corrió el mes anterior');
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'commit' }, body: { periodKey: '2026-12' } }); assert.ok(r.out.success && r.out.draw.seedHash === dm.seedHash && !('seed' in r.out.draw), 'A1: el panel opera sobre el mes cerrado, sin semilla');
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'commit' }, body: { periodKey: '2027-01' } }); assert.strictEqual(r.status, 400, 'enero no cerró');
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'commit' }, body: { periodKey: '2026-11' } }); assert.strictEqual(r.status, 400, 'B4: noviembre cerró antes de activar');
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'commit' }, body: { periodKey: '2026-10' } }); assert.strictEqual(r.status, 400, 'B8: antes del mes de inicio');
  // B8: si no se puede leer el registro de sorteos, la pasada se saltea (no re-puntúa)
  const snapA = JSON.stringify(store.scores); cfgReadFails = true; await recalc(); cfgReadFails = false; assert.strictEqual(JSON.stringify(store.scores), snapA); assert.ok(store.config.sorteodiag.lastError);
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'reveal' }, body: { periodKey: '2026-12' } }); assert.strictEqual(r.status, 400); assert.ok(/se revela/.test(r.out.error), r.out.error);
  r = await call('GET /api/admin/sorteos'); assert.ok(r.out.sorteos.mensual.period.prevKey === '2026-12' && r.out.sorteos.mensual.prevMainDraw && !('seed' in r.out.sorteos.mensual.prevMainDraw));
  // semilla automática 48 h después de la publicación
  at('2027-01-03T16:00:00Z'); await recalc(); dm = store.config.sorteodraws[dk];
  assert.ok(dm.revealedAt && dm.winner && dm.winner.n === decList[R.drawIndex(dm.seed, dk, decList.length)] && Array.isArray(dm.rank), 'revelado automático uniforme');
  assert.ok(store.pushes.some((p) => p.names[0] === 'lalodj' && /GANASTE/.test(p.title)) && store.notes.some((t) => /GANÓ/.test(t)));
  r = await call('GET /api/sorteos'); const ms = r.out.sorteos.find((s) => s.key === 'mensual'); assert.ok(ms.draws.prevMain && ms.draws.prevMain.seed && ms.draws.prevMain.winner.me, 'la app ve el sorteo del mes pasado');
  console.log('✔ A2: diciembre puntuado, huella a +6 h, semilla a +48 h, ganador #' + dm.winner.n + ' · anotado tarde afuera · 2°/3° congelados');
  // --- M2: después del cierre del Gran Sorteo no se anota nadie
  at('2027-02-02T12:00:00Z'); r = await call('POST /api/sorteos/:key/join', { params: { key: 'gran' }, user: { userId: 'u2', username: 'juanperez22', role: 'user' } }); assert.strictEqual(r.status, 400); assert.ok(/cerró/.test(r.out.error), r.out.error);
  at('2027-01-03T16:00:00Z');
  // --- M4: SORTEO EXTRA con huella, sin repetir
  Object.assign(store.config.sorteos.mensual.extra, { minDeposits: 1, winners: 1, amount: 50000 });
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2027-01' } }); assert.strictEqual(r.status, 400, 'enero no cerró');
  // #271d-4: huella del EXTRA publicada con un método viejo ⇒ se puede DESCARTAR (sin revelar ni pagar) y volver a publicar
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'discard' } }); assert.strictEqual(r.status, 404);
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'commit' } }); assert.ok(r.out.success);
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'discard' } }); assert.strictEqual(r.status, 400, 'método actual: no se descarta');
  store.config.sorteodraws['mensual:2026-12'].method = 'sha256-shuffle-v2: viejo';
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'discard' } }); assert.ok(r.out.discarded && !store.config.sorteodraws['mensual:2026-12'], JSON.stringify(r.out));
  store.bank.push({ fromKey: 'TITULAR X', matchedUserId: 'u2', matchStatus: 'auto_charged' }, { fromKey: 'TITULAR X', matchedUserId: 'u3', matchStatus: 'manual_charged' }); // B7: u2 multicuenta por banco
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'commit' } }); assert.ok(r.out.success && r.out.draw.seedHash && !('seed' in r.out.draw) && r.out.draw.count === 1, JSON.stringify(r.out));
  assert.ok(r.out.draw.excludedCount === 1 && r.out.draw.excluded[0].userId === 'u2' && r.out.draw.excluded[0].why === 'multicuenta por banco', 'B7: excluidos en el acta'); store.bank = [];
  // M3: la app ve la huella, la cantidad y la huella de la lista del EXTRA desde que se publica; "ver lista" sin userId ni usuario
  r = await call('GET /api/sorteos'); const xd = r.out.sorteos.find((x) => x.key === 'mensual').extraDraw; assert.ok(xd && xd.seedHash && xd.count === 1 && xd.eligHash && !xd.seed && !xd.revealedAt, JSON.stringify(xd));
  r = await call('GET /api/sorteos/:key/frozen', { params: { key: 'mensual' }, query: { kind: 'extra', periodKey: '2026-12' }, user: { userId: 'u3', username: 'nuevito', role: 'user' } });
  assert.ok(r.out.items.length === 1 && R.listHash(r.out.items.map((x) => x.id)) === r.out.eligHash && !JSON.stringify(r.out.items).includes('u1') && !JSON.stringify(r.out.items).includes('lalodj') && !('u' in r.out.items[0]), JSON.stringify(r.out.items));
  r = await call('GET /api/sorteos/:key/frozen', { params: { key: 'mensual' }, query: { kind: 'extra', periodKey: '2026-12' } }); assert.ok(r.out.items[0].me === true && r.out.items[0].name === 'lalodj');
  assert.notStrictEqual(r.out.items[0].id, R.idHash('u1'), '#271d-10: id con sal (no sale de un userId conocido)');
  r = await call('GET /api/sorteos/:key/frozen', { params: { key: 'mensual' }, query: { kind: 'extra', periodKey: '2026-12', page: '3' } }); assert.strictEqual(r.status, 404, '#271d-6: página fuera de rango');
  store.config.sorteos.mensual.enabled = false; r = await call('GET /api/sorteos/:key/frozen', { params: { key: 'mensual' }, query: { kind: 'extra', periodKey: '2026-12' } }); assert.strictEqual(r.status, 404, '#271d-6: sorteo apagado'); store.config.sorteos.mensual.enabled = true;
  store.config.sorteos.enabled = false; r = await call('GET /api/sorteos/:key/frozen', { params: { key: 'mensual' }, query: { kind: 'extra', periodKey: '2026-12' } }); assert.strictEqual(r.status, 404, '#271d-6: sorteos no visibles'); store.config.sorteos.enabled = true;
  assert.ok(!store.pushes.some((p) => /Saliste sorteado/.test(p.title)), 'la huella no avisa a nadie');
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'commit', redo: true } }); assert.strictEqual(r.status, 400, 'no se repite');
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'reveal' } }); assert.strictEqual(r.status, 400, 'semilla < 12 h');
  r = await call('POST /api/admin/sorteos/:key/pay', { params: { key: 'mensual' }, body: { kind: 'extra', periodKey: '2026-12', userId: 'u1' } }); assert.strictEqual(r.status, 404, 'sin revelar no se paga');
  at('2027-01-04T05:00:00Z'); const mOk = store.config.sorteodraws['mensual:2026-12'].method; store.config.sorteodraws['mensual:2026-12'].method = 'viejo';
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'reveal' } }); assert.ok(r.status === 409 && r.out.code === 'OLD_METHOD', '#271d-4: 409 claro'); store.config.sorteodraws['mensual:2026-12'].method = mOk;
  r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'reveal' } }); assert.ok(r.out.success && r.out.draw.winners.length === 1, JSON.stringify(r.out));
  const w = r.out.draw.winners[0]; const ek = 'mensual:2026-12';
  // M1: los ganadores salen de sha256(semilla|sorteo|shuffle), no de sha256(semilla) (= la huella pública)
  const exList = await ctx._sorteoFrozenGet(r.out.draw.frozenKey); assert.deepStrictEqual(r.out.draw.winners.map((x) => x.userId), R.extraShuffle(exList, r.out.draw.seed, ek).slice(0, r.out.draw.nWinners).map((x) => x[0])); assert.strictEqual(r.out.draw.method, R.EXTRA_METHOD);
  console.log('✔ M4: SORTEO EXTRA huella → (12 h) → ganadores · sin repetir · no se paga sin revelar');
  // --- PAGO en pasos (JUGAYGANA no tiene reference idempotente)
  const payReq = { params: { key: 'mensual' }, body: { kind: 'extra', periodKey: '2026-12', userId: w.userId } }; const D = () => store.config.sorteodraws[ek]; const uid = w.userId;
  const resolve = (rq, entered, user) => call('POST /api/admin/sorteos/:key/pay-resolve', Object.assign({ params: rq.params, body: Object.assign({}, rq.body, entered === undefined ? {} : { entered }) }, user ? { user } : {}));
  r = await call('POST /api/admin/sorteos/:key/pay', { params: { key: 'mensual' }, body: { kind: 'extra', periodKey: '2026-12', userId: 'nadie' } }); assert.strictEqual(r.status, 400);
  // rechazo LIMPIO (explícito: sesión inválida ⇒ no se procesó nada) ⇒ 502, sin bloqueo, se puede reintentar
  jg.credit = ['fail']; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.strictEqual(r.status, 502); const ref = r.out.ref; assert.ok(/^vip-srt-mensual-2026-12-x-/.test(ref)); assert.ok(/NO se mandó nada/.test(r.out.error) && !r.out.blocked);
  assert.ok(D().payErr[uid] && !D().payErr[uid].verify && !(D().sending || {})[uid] && !(D().blocked || {})[uid] && !(D().credited || {})[uid], 'rechazo limpio: `sending` liberado, sin bloqueo'); assert.strictEqual(store.credits.length, 0); assert.strictEqual(store.alerts.length, 0);
  // se acredita pero la Transaction falla ⇒ 502 y `credited` anotado; el reintento NO vuelve a llamar a JUGAYGANA
  txFail = 1; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.strictEqual(r.status, 502); assert.ok(!D().paid && store.txs.length === 0 && store.credits.length === 1, 'acreditado, sin registrar, sin marcar');
  assert.ok(D().credited[uid] && D().credited[uid].amount === 50000 && !(D().sending || {})[uid], '"acreditado" anotado apenas confirma (y `sending` quitado)');
  assert.ok(store.credits[0].username === 'lalodj' && store.credits[0].amount === 50000 && store.credits[0].jgId === 101, 'creditUserBalanceVerified(usuario, monto, id de JUGAYGANA)');
  const callsB = jg.creditCalls; const msgsB = store.msgs.length;
  r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.out.success && !r.out.alreadyPaid && r.out.paid.amount === 50000, JSON.stringify(r.out));
  assert.strictEqual(jg.creditCalls, callsB, 'el reintento con `credited` NO vuelve a mandar plata');
  assert.ok(store.msgs.length === msgsB + 1 && /Te acreditamos/.test(store.msgs[store.msgs.length - 1].content) && !/rollover/i.test(store.msgs[store.msgs.length - 1].content), 'avisa quien marca pagado; el aviso no habla de rollover');
  assert.strictEqual(store.txs[0].id, 'srt-' + ref, 'Transaction con id fijo');
  const fo = Transaction.findOne; Transaction.findOne = () => q(null); assert.strictEqual((await ctx._sorteoPrizeTx({ ref, user: { id: 'u1', username: 'lalodj' }, amount: 1, label: 'x', admin: {} })).id, 'srt-' + ref, 'E11000 = ya existe'); Transaction.findOne = fo; assert.strictEqual(store.txs.length, 1);
  assert.ok(!Object.keys(store.config).some((k) => k.startsWith('srtlock_pay')), 'lock del pago borrado');
  assert.ok(!D().payErr[uid], 'falla limpiada'); assert.ok(store.txs.length === 1 && store.txs[0].type === 'bonus' && store.txs[0].metadata.source === 'sorteo_prize' && store.txs[0].metadata.sorteoRef === ref && !('rolloverApplied' in store.txs[0].metadata));
  r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.out.alreadyPaid); assert.strictEqual(store.credits.length, 1);
  delete D().paid; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.out.success); assert.strictEqual(store.credits.length, 1, 'marca `paid` perdida pero `credited` puesto ⇒ no paga de nuevo'); assert.strictEqual(store.txs.length, 1);
  store.txs = []; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.out.alreadyPaid && !r.out.txMissing && store.txs.length === 1, 'ya pagado sin Transaction ⇒ se crea');
  // la marca sólo se escribe si sigue siendo el ganador registrado
  delete D().paid; const saveW = D().winners;
  const realUpd = Config.collection.updateOne; Config.collection.updateOne = async (f, u, o) => { if (u.$set && Object.keys(u.$set).some((k) => k.includes('.paid.'))) store.config.sorteodraws[ek].winners = []; return realUpd(f, u, o); };
  r = await call('POST /api/admin/sorteos/:key/pay', payReq); Config.collection.updateOne = realUpd; assert.strictEqual(r.status, 409, 'cambió el registro ⇒ no marca'); assert.ok(!D().paid);
  D().winners = saveW; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.out.success && store.credits.length === 1);
  r = await call('POST /api/admin/sorteos/:key/pay', { params: { key: 'mensual' }, body: payReq.body, user: DEP }); assert.strictEqual(r.status, 403);
  // el ganador dejó de serlo ANTES de mandar ⇒ no se manda nada
  { delete D().paid; delete D().credited; const sw = D().winners; const ru = Config.collection.updateOne; Config.collection.updateOne = async (f, u, o) => { if (u.$set && Object.keys(u.$set).some((k) => k.includes('.sending.'))) store.config.sorteodraws[ek].winners = []; return ru(f, u, o); };
    const c0 = jg.creditCalls; r = await call('POST /api/admin/sorteos/:key/pay', payReq); Config.collection.updateOne = ru; D().winners = sw; assert.ok(r.status === 409 && jg.creditCalls === c0 && !(D().sending || {})[uid], 'sin poder anotar `sending` no se manda plata');
    D().credited = { [uid]: { at: 'x', amount: 50000, ref } }; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.out.success && jg.creditCalls === c0); }
  console.log('✔ pago en pasos: rechazo limpio → reintento · acreditado+Transaction caída → reintento SIN volver a pagar · doble click · marca perdida · sólo el ganador registrado');
  // --- AMBIGUO (quincenal de $200.000): frena, alerta, bloquea; nadie lo vuelve a pagar hasta que el admin general lo resuelva
  const midReq = { params: { key: 'gran' }, body: { kind: 'mid', periodKey: '2026-12-01_2027-01-31', date: '2026-12-15', userId: mid.winner.userId } }; const M = () => store.config.sorteodraws[midK]; const mu = mid.winner.userId;
  { const c0 = jg.creditCalls, cr0 = store.credits.length, tx0 = store.txs.length, ms0 = store.msgs.length;
    jg.credit = ['ambiguous']; r = await call('POST /api/admin/sorteos/:key/pay', midReq);
    assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && r.out.blocked === true && /VERIFICAR/.test(r.out.error), JSON.stringify(r.out));
    assert.ok(M().blocked[mu] && M().blocked[mu].amount === 200000 && /VERIFICAR/.test(M().payErr[mu].error) && M().payErr[mu].verify === true, 'payErr "VERIFICAR" + bloqueo');
    assert.ok(!(M().credited || {})[mu] && !(M().paid || {})[mu], 'ambiguo: NO se marca acreditado ni pagado'); assert.ok(store.txs.length === tx0 && store.msgs.length === ms0, 'ni Transaction ni aviso al cliente');
    assert.ok(store.alerts.length === 1 && store.alerts[0].amount === 200000 && store.alerts[0].username === 'lalodj' && /sorteo/i.test(store.alerts[0].ctx), '_alertMoneyAmbiguous: ' + JSON.stringify(store.alerts));
    assert.strictEqual(jg.creditCalls, c0 + 1, 'una sola llamada: no se reintenta solo');
    // bloqueado: ni otro click, ni otro admin, ni el motor lo pagan
    for (let k = 0; k < 3; k++) { r = await call('POST /api/admin/sorteos/:key/pay', midReq); assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED', 'bloqueado'); }
    await recalc(); assert.strictEqual(jg.creditCalls, c0 + 1, 'bloqueado ⇒ nadie vuelve a llamar a JUGAYGANA'); assert.strictEqual(store.credits.length, cr0); assert.strictEqual(store.alerts.length, 1, 'sin alertas repetidas por reintentar');
    r = await call('GET /api/admin/sorteos'); assert.ok(r.out.sorteos.gran.midDraws[0].draw.blocked[mu], 'el panel ve el bloqueo');
    // RESOLUCIÓN: sólo admin general, con `entered` explícito
    r = await resolve(midReq, false, DEP); assert.strictEqual(r.status, 403, 'resolver: sólo admin general'); r = await resolve(midReq, undefined); assert.strictEqual(r.status, 400, 'hay que decir si entró o no'); assert.ok(M().blocked[mu]);
    // "no entró" ⇒ se libera y queda registrado; el reintento es a mano
    r = await resolve(midReq, false); assert.ok(r.status === 409 && r.out.code === 'SENDING_FRESH' && r.out.waitMin === 20 && /esperá 20 minutos/.test(r.out.error) && M().blocked[mu] && M().sending[mu], 'P5: el envío es de recién ⇒ "no entró" todavía no libera: ' + JSON.stringify(r.out));
    at('2027-01-04T05:12:00Z'); r = await resolve(midReq, false); assert.ok(r.status === 409 && r.out.waitMin === 8, 'P5: dice cuántos minutos faltan'); r = await call('POST /api/admin/sorteos/:key/pay', midReq); assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && jg.creditCalls === c0 + 1, 'mientras tanto sigue bloqueado');
    at('2027-01-04T05:21:00Z'); r = await resolve(midReq, false); assert.ok(r.out.success && r.out.cleared, JSON.stringify(r.out)); assert.ok(!(M().blocked || {})[mu] && !(M().sending || {})[mu] && !(M().payErr || {})[mu] && M().resolutions.length === 1 && M().resolutions[0].entered === false && M().resolutions[0].by === 'lalodj');
    assert.strictEqual(jg.creditCalls, c0 + 1, '"no entró" no manda plata: sólo destraba');
    r = await resolve(midReq, false); assert.strictEqual(r.status, 400, 'sin bloqueo no hay nada que resolver');
    // el reintento manual vuelve a fallar con una EXCEPCIÓN ⇒ también es ambiguo ⇒ bloqueado otra vez
    jg.credit = ['throw']; r = await call('POST /api/admin/sorteos/:key/pay', midReq); assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && M().blocked[mu] && !(M().credited || {})[mu] && store.alerts.length === 2 && jg.creditCalls === c0 + 2, 'excepción = ambiguo');
    // "ya entró" ⇒ pagado SIN acreditar: Transaction con id fijo + aviso + bloqueo limpio
    r = await resolve(midReq, true); assert.ok(r.out.success && r.out.paid && r.out.paid.resolved === 'entered' && r.out.paid.amount === 200000, JSON.stringify(r.out));
    assert.strictEqual(jg.creditCalls, c0 + 2, '"ya entró" NO llama a JUGAYGANA'); assert.strictEqual(store.credits.length, cr0, 'ni un peso acreditado por la app en todo el camino ambiguo');
    const mref = r.out.paid.ref; assert.ok(/-m2026-12-15-/.test(mref)); const mtx = store.txs.find((t) => t.id === 'srt-' + mref); assert.ok(mtx && mtx.amount === 200000 && mtx.metadata.resolved === 'entered' && mtx.metadata.source === 'sorteo_prize');
    assert.ok(M().paid[mu] && M().credited[mu].resolved === 'entered' && !(M().blocked || {})[mu] && !(M().sending || {})[mu] && !(M().payErr || {})[mu] && M().resolutions.length === 2 && M().resolutions[1].entered === true);
    assert.ok(/Te acreditamos \$200\.000/.test(store.msgs[store.msgs.length - 1].content), 'aviso al cliente al marcar pagado');
    r = await call('POST /api/admin/sorteos/:key/pay', midReq); assert.ok(r.out.alreadyPaid && jg.creditCalls === c0 + 2); r = await resolve(midReq, false); assert.ok(r.out.alreadyPaid, 'ya pagado: resolver no deshace nada'); assert.ok(M().paid[mu]); }
  console.log('✔ AMBIGUO: 409 PRIZE_BLOCKED + payErr VERIFICAR + alerta · sin credited · bloqueado para todos · resolver sólo admin general · "no entró" recién a los 20 min del envío (P5) · excepción = ambiguo · "ya entró" marca pagado sin acreditar');
  // --- intento A MEDIAS (el proceso murió después de mandar): `sending` sin resultado ⇒ bloquea en vez de volver a pagar
  { delete D().paid; delete D().credited; store.txs = store.txs.filter((t) => t.id !== 'srt-' + ref); D().sending = { [uid]: { at: '2027-01-04T04:00:00.000Z', by: 'otroadmin', ref, amount: 50000 } };
    const c0 = jg.creditCalls, a0 = store.alerts.length; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && jg.creditCalls === c0 && D().blocked[uid] && store.alerts.length === a0 + 1, 'envío a medias ⇒ bloqueo + alerta, sin mandar plata');
    r = await call('POST /api/admin/sorteos/:key/draw-extra', { params: { key: 'mensual' }, body: { periodKey: '2026-12', step: 'discard' } }); assert.strictEqual(r.status, 400);
    r = await resolve(payReq, false); assert.ok(r.out.cleared && !(D().sending || {})[uid] && !(D().blocked || {})[uid]);
    // P5: un `sending` huérfano de RECIÉN (el primer intento puede seguir en vuelo): pagar bloquea (nunca libera) y "no entró" espera
    D().sending = { [uid]: { at: new Date(fixed.getTime() - 5 * 60000).toISOString(), by: 'otroadmin', ref, amount: 50000 } };
    { const cx = jg.creditCalls; r = await resolve(payReq, false); assert.ok(r.status === 409 && r.out.code === 'SENDING_FRESH' && r.out.waitMin === 15 && D().sending[uid], 'P5: envío huérfano reciente no se libera');
      r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && jg.creditCalls === cx && D().sending[uid] && D().blocked[uid], 'P5: pagar con un envío reciente a medias BLOQUEA, no manda');
      r = await resolve(payReq, false); assert.strictEqual(r.status, 409, 'bloqueado, pero el envío sigue siendo reciente'); at('2027-01-04T05:40:00Z'); r = await resolve(payReq, false); assert.ok(r.out.cleared, 'pasados los 20 min se puede liberar'); }
    // P6: `success:false` SIN `ambiguous` pero con un error que no es un rechazo explícito (texto libre de la plataforma, timeout…) ⇒ VERIFICAR
    for (const mode of ['biz', 'net', 'sessAfterHtml']) { /* B3: "sesión inválida" después de un intento sin respuesta clara NO es limpio */ const cx = jg.creditCalls, ax = store.alerts.length; jg.credit = [mode]; r = await call('POST /api/admin/sorteos/:key/pay', payReq);
      assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && jg.creditCalls === cx + 1 && D().blocked[uid] && D().sending[uid] && !(D().credited || {})[uid] && D().payErr[uid].verify === true && store.alerts.length === ax + 1, 'P6 (' + mode + '): error no explícito ⇒ bloqueado + alerta, no "se puede reintentar": ' + JSON.stringify(r.out));
      r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.status === 409 && jg.creditCalls === cx + 1); at(new RealDate(fixed.getTime() + 21 * 60000).toISOString()); r = await resolve(payReq, false); assert.ok(r.out.cleared); }
    assert.ok(!ctx._sorteoCleanReject('Sesión inválida en JUGAYGANA', { hadAmbiguousAttempt: true }) && !ctx._sorteoCleanReject('No se pudo renovar la sesión', { hadAmbiguousAttempt: true }) && ctx._sorteoCleanReject('No se pudo renovar la sesión', {}), 'B3');
    assert.ok(ctx._sorteoCleanReject('Sesión inválida en JUGAYGANA') && ctx._sorteoCleanReject('Usuario no encontrado') && !ctx._sorteoCleanReject('JUGAYGANA respondió HTML/Cloudflare') && !ctx._sorteoCleanReject('socket hang up') && !ctx._sorteoCleanReject({ code: 1 }) && !ctx._sorteoCleanReject(''));
    // C5: `credited` no "matchea" porque YA estaba escrito ⇒ se relee y se sigue (Transaction + pagado), sin bloquear ni mandar de nuevo
    { const ru0 = Config.collection.updateOne; Config.collection.updateOne = async (f, u, o) => { if (u.$set && Object.keys(u.$set).some((k) => k.includes('.credited.'))) { await ru0({ key: f.key }, u, o); return { matchedCount: 0 }; } return ru0(f, u, o); };
      const cx = jg.creditCalls, ax = store.alerts.length; jg.credit = ['ok']; r = await call('POST /api/admin/sorteos/:key/pay', payReq); Config.collection.updateOne = ru0;
      assert.ok(r.out.success && r.out.paid && jg.creditCalls === cx + 1 && store.alerts.length === ax && D().paid[uid] && !(D().blocked || {})[uid], 'C5: credited ya anotado ⇒ termina de registrar: ' + JSON.stringify(r.out));
      delete D().paid; delete D().credited; store.txs = store.txs.filter((t) => t.id !== 'srt-' + ref); }
    // la plata ENTRA (confirmada por saldo) pero no se puede anotar `credited` ⇒ NO se da por no pagado: `sending` queda y bloquea
    const ru = Config.collection.updateOne; Config.collection.updateOne = async (f, u, o) => { if (u.$set && Object.keys(u.$set).some((k) => k.includes('.credited.'))) throw new Error('base caída'); return ru(f, u, o); };
    jg.credit = ['balance']; const cr0 = store.credits.length; const al0 = store.alerts.length; r = await call('POST /api/admin/sorteos/:key/pay', payReq); Config.collection.updateOne = ru;
    assert.ok(D().blocked[uid] && /SÍ se acreditó/.test(D().blocked[uid].error) && store.alerts.length === al0 + 1 && /SÍ se acreditó/.test(store.alerts[store.alerts.length - 1].err), 'C5: acreditado sin poder anotarlo ⇒ BLOQUEADO + _alertMoneyAmbiguous (se resuelve con "ya entró")');
    assert.ok(r.status === 502 && r.out.code === 'PRIZE_BLOCKED' && r.out.credited === true && store.credits.length === cr0 + 1 && D().sending[uid] && !(D().credited || {})[uid] && !D().paid, JSON.stringify(r.out));
    const c1 = jg.creditCalls; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && jg.creditCalls === c1 && store.credits.length === cr0 + 1, 'acreditado sin anotar ⇒ el próximo intento bloquea, no paga de nuevo');
    r = await resolve(payReq, false); assert.ok(r.status === 409 && r.out.code === 'SENDING_FRESH', 'recién mandado: "no entró" no se puede todavía; "ya entró" sí');
    // B1: el bloqueo SABE que la plata entró ⇒ "no entró" queda prohibido para siempre (también pasados los 20 min)
    assert.strictEqual(D().blocked[uid].entered, true); at(new RealDate(fixed.getTime() + 25 * 60000).toISOString()); r = await resolve(payReq, false); assert.ok(r.status === 400 && r.out.code === 'PRIZE_ENTERED' && D().blocked[uid] && D().sending[uid], 'B1: ' + JSON.stringify(r.out));
    r = await resolve(payReq, true); assert.ok(r.out.success && r.out.paid.resolved === 'entered' && jg.creditCalls === c1 && store.txs.some((t) => t.id === 'srt-' + ref) && !(D().sending || {})[uid] && !(D().blocked || {})[uid]);
    // si la base no deja anotar `sending`, no se manda nada (503)
    delete D().paid; delete D().credited; const ru2 = Config.collection.updateOne; Config.collection.updateOne = async (f, u, o) => { if (u.$set && Object.keys(u.$set).some((k) => k.includes('.sending.'))) throw new Error('base caída'); return ru2(f, u, o); };
    r = await call('POST /api/admin/sorteos/:key/pay', payReq); Config.collection.updateOne = ru2; assert.ok(r.status === 503 && jg.creditCalls === c1, 'sin anotar el envío no se manda plata');
    D().credited = { [uid]: { at: 'x', amount: 50000, ref } }; r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.ok(r.out.success && jg.creditCalls === c1);
    // cuenta bloqueada: no se acredita
    delete M().paid; delete M().credited; users[0].isBlocked = true; r = await call('POST /api/admin/sorteos/:key/pay', midReq); users[0].isBlocked = false; assert.ok(r.status === 400 && /bloqueada/.test(r.out.error) && jg.creditCalls === c1);
    M().credited = { [mu]: { at: 'x', amount: 200000, resolved: 'entered' } }; r = await call('POST /api/admin/sorteos/:key/pay', midReq); assert.ok(r.out.success && jg.creditCalls === c1);
    // B2: pago EN VUELO — el lock tiene latido (se renueva sólo si sigue siendo del dueño) y `pay-resolve` recibe 409 mientras tanto
    delete D().paid; delete D().credited; store.txs = store.txs.filter((t) => t.id !== 'srt-' + ref); const lk = ctx._sorteoLockKey('pay-' + ref); let inflight = null;
    jg.onCredit = async () => { const beat = timers.filter((t) => t.on && t.ms === 120000); const r1 = await resolve(payReq, true); const r2 = await resolve(payReq, false);
      const own = store.config[lk].owner; store.config[lk].until = 7; await beat[0].f(); await new Promise((res) => setImmediate(res)); const renewed = store.config[lk].until;
      store.config[lk].owner = 'otro-pedido'; store.config[lk].until = 9; await beat[0].f(); await new Promise((res) => setImmediate(res)); const stolen = store.config[lk].until !== 9 || store.config[lk].owner !== 'otro-pedido'; store.config[lk].owner = own;
      inflight = { beats: beat.length, s1: r1.status, s2: r2.status, renewed, stolen, paid: !!(D().paid || {})[uid], sending: !!(D().sending || {})[uid] }; };
    jg.credit = ['ok']; r = await call('POST /api/admin/sorteos/:key/pay', payReq); jg.onCredit = null;
    assert.ok(inflight && inflight.beats === 1 && inflight.s1 === 409 && inflight.s2 === 409 && inflight.sending && !inflight.paid, 'B2: con el envío vivo nadie puede resolver: ' + JSON.stringify(inflight));
    assert.ok(inflight.renewed > fixed.getTime() && inflight.stolen === false, 'B2: el latido renueva el lock propio y nunca pisa uno ajeno: ' + JSON.stringify(inflight));
    assert.ok(r.out.success && D().paid[uid] && !timers.some((t) => t.on && t.ms === 120000) && !(lk in store.config), 'B2: al terminar se corta el latido y se borra el lock'); }
  assert.ok(!Object.keys(store.config).some((k) => k.startsWith('srtlock_pay')), 'locks de pago borrados');
  console.log('✔ intento a medias ⇒ bloqueo · envío reciente no se libera (P5) · error no explícito ⇒ VERIFICAR (P6) · acreditado sin poder anotarlo ⇒ bloqueo + alerta → "ya entró" (C5) · sin anotar `sending` no se manda · cuenta bloqueada no cobra');
  // --- multicuenta por banco: mismo titular (nombre o CUIT) en dos cuentas ⇒ afuera; nuestro titular no cuenta; un estado sin identidad no cuenta
  const ST = { matchStatus: 'auto_charged' };
  store.bank.push(Object.assign({ fromKey: 'JUAN PEREZ', matchedUserId: 'u1' }, ST), Object.assign({ fromKey: 'JUAN PEREZ', matchedUserId: 'u2' }, ST), Object.assign({ fromKey: 'NUESTRA SA', matchedUserId: 'u1' }, ST), Object.assign({ fromKey: 'NUESTRA SA', matchedUserId: 'u3' }, ST));
  assert.deepStrictEqual([...(await ctx._sorteoBadUsers(['u1', 'u3']))].sort(), ['u1'], 'mismo titular en dos cuentas ⇒ afuera; nuestro titular no cuenta');
  store.bank = [Object.assign({ fromCUIT: '20-11111111-2', fromName: 'Ana Gomez Lopez', matchedUserId: 'u3' }, ST), Object.assign({ fromCUIT: '20-11111111-2', fromName: 'GOMEZ ANA', matchedUserId: 'u2' }, ST), { fromCUIT: '27-22222222-3', fromName: 'Otra Persona', matchedUserId: 'u1', matchStatus: 'pending' }, Object.assign({ fromCUIT: '27-22222222-3', fromName: 'Otra Persona', matchedUserId: 'u3' }, ST)];
  assert.deepStrictEqual([...(await ctx._sorteoBadUsers(['u1', 'u2', 'u3']))].sort(), ['u2', 'u3'], 'hgcash: mismo CUIT en dos cuentas (aunque el nombre venga distinto); un movimiento sin acreditar no identifica');
  // C8: CUIT guardado con y sin guiones ⇒ es el mismo titular; nuestros titulares también por `hgcash.accountName`, por la lista manual
  // `Config['ourHolders']` (comparación tolerante) y por el CUIT de una cuenta Finpro nuestra
  store.bank = [Object.assign({ fromCUIT: '20111111112', fromName: 'Ana Gomez', matchedUserId: 'u3' }, ST), Object.assign({ fromCUIT: '20-11111111-2', fromName: 'GOMEZ ANA', matchedUserId: 'u2' }, ST)];
  assert.deepStrictEqual([...(await ctx._sorteoBadUsers(['u3']))], ['u3'], 'C8: mismo CUIT con y sin guiones');
  store.config.ourHolders = ['Mi Empresa Propia']; ctx._fpAccounts.push({ holder: 'Titular Finpro Nuestro', cuit: '30-99999999-1' });
  store.bank = [Object.assign({ fromName: 'Cuenta HG S.R.L.', matchedUserId: 'u1' }, ST), Object.assign({ fromName: 'CUENTA HG SRL', matchedUserId: 'u2' }, ST), Object.assign({ fromName: 'MI EMPRESA PROPIA SA', matchedUserId: 'u1' }, ST), Object.assign({ fromName: 'mi empresa propia s.a.', matchedUserId: 'u3' }, ST),
    Object.assign({ fromCUIT: '30999999991', fromName: 'Otro Nombre Raro', matchedUserId: 'u2' }, ST), Object.assign({ fromCUIT: '30999999991', fromName: 'Otro Nombre Raro', matchedUserId: 'u3' }, ST)];
  assert.strictEqual((await ctx._sorteoBadUsers(['u1', 'u2', 'u3'])).size, 0, 'C8: accountName de hgcash, lista manual y CUIT propio no marcan multicuenta'); delete store.config.ourHolders; ctx._fpAccounts.length = 0;
  store.bank = [Object.assign({ fromName: 'Pedro Ramirez Sosa', matchedUserId: 'u1' }, ST), Object.assign({ fromName: 'Pedro Ramirez Sosa', matchedUserId: 'u1' }, ST)]; assert.strictEqual((await ctx._sorteoBadUsers(['u1'])).size, 0, 'el mismo titular cargando a UNA cuenta no es multicuenta'); store.bank = [];
  // --- explicación de Soporte + caché de la pantalla (item 6)
  r = await call('POST /api/admin/sorteos/explain', { body: { userId: 'u2' } }); assert.ok(r.out.success); const ex = store.msgs[store.msgs.length - 1]; assert.ok(ex.o.metadata.action === 'sorteos' && !/\{\w+\}|undefined|NaN/.test(ex.content));
  r = await call('GET /api/sorteos'); const top1 = r.out.sorteos.find((s) => s.key === 'mensual').top.length; store.scores.push({ key: 'mensual', periodKey: '2027-01', userId: 'zz', username: 'zzzz99', points: 99999, wagered: 1 });
  r = await call('GET /api/sorteos'); assert.strictEqual(r.out.sorteos.find((s) => s.key === 'mensual').top.length, top1, 'top cacheado'); store.scores.pop();
  // --- aviso semanal (lunes 4/1 12 h ART) como LOTE con tope: sólo a quien cargó y no se anotó (u3)
  at('2027-01-04T15:00:00Z'); const nr = await ctx._sorteoNudgeTick(false);
  assert.ok(nr && nr.candidates === 1 && store.batches.length === 1, JSON.stringify(nr)); const bb = store.batches[0].body;
  assert.ok(bb.usernames.join() === 'nuevito' && bb.giftType === 'none' && bb.dailyCap === 1 && bb.monthlyCap === 8 && bb.link === '/?open=sorteos' && bb.audienceType === 'list', JSON.stringify(bb));
  assert.strictEqual(await ctx._sorteoNudgeTick(false), null, 'misma franja: no repite'); assert.strictEqual(store.stories.length, 0);
  console.log('✔ multicuenta por banco · explicación · caché · aviso semanal como lote con tope');
  // --- JUGAYGANA caída ⇒ no se borra NADA (puntos, apostado, tickets y lecturas quedan como estaban) y el diag lo avisa
  { const pick = () => JSON.stringify(store.scores.map((x) => [x.key, x.periodKey, x.userId, x.points, x.basePts, x.wagered, x.cum, x.tickets, x.statAt])); const snap = pick(); const tk0 = store.tickets.length;
    at('2027-01-04T17:00:00Z'); jg.down = true; const c0 = jg.calls; await recalc(); jg.down = false;
    assert.ok(jg.calls > c0, 'se intentó leer'); assert.strictEqual(pick(), snap, 'JUGAYGANA caída: puntajes intactos'); assert.strictEqual(store.tickets.length, tk0);
    const dg = store.config.sorteodiag; assert.ok(dg.stats.fail > 0 && dg.stats.ok === 0 && /no respondió/.test(dg.runs.mensual.warn), JSON.stringify(dg.runs.mensual)); at('2027-01-04T15:00:00Z'); }
  // #271d-5: reiniciar activación — botón (sólo admin general) y automático si el motor no corrió un período entero
  r = await call('POST /api/admin/sorteos/:key/reactivate', { params: { key: 'gran' }, user: DEP }); assert.strictEqual(r.status, 403);
  r = await call('POST /api/admin/sorteos/:key/reactivate', { params: { key: 'gran' } }); assert.ok(r.out.success && store.config.sorteoactivated.gran === new Date(fixed).toISOString() && /panel/.test(store.config.sorteoactivated.by.gran));
  store.config.sorteoactivated.lastOk.mensual = '2026-11-20T00:00:00.000Z'; delete store.config.srtlock_tick; await recalc();
  assert.ok(store.config.sorteoactivated.mensual === new Date(fixed).toISOString() && /automático/.test(store.config.sorteoactivated.by.mensual), JSON.stringify(store.config.sorteoactivated));
  assert.ok(/antes de activar/.test(store.config.sorteodiag.runs['mensual:prev'].skipped), 'diciembre ya no se toca');
  r = await call('POST /api/admin/sorteos/:key/draw/:step', { params: { key: 'mensual', step: 'commit' }, body: { periodKey: '2026-12' } }); assert.strictEqual(r.status, 400, 'ni desde el panel');
  console.log('✔ #271d: reiniciar activación (botón 403/ok, automático tras un período sin correr)');
  // C4: una huella publicada TARDE corre la fecha de la semilla en el acta (nunca antes de huella real + 12 h); la app muestra la del acta
  { const cfgL = R.normalize(store.config.sorteos); const pL = Object.assign({}, R.periodOfKey(cfgL.mensual, '2026-12', fixed), { periodKey: '2026-09' }); assert.ok(pL.revealAt < fixed);
    const dL = await ctx._sorteoDrawCommit(cfgL, 'mensual', pL, 'main', null, 'tarde'); assert.strictEqual(dL.revealAt, new RealDate(fixed.getTime() + 12 * 3600000).toISOString(), 'revealAt = huella real + 12 h');
    assert.ok(/12 h/.test(R.revealBlock(dL, pL, 'main', null, fixed)) && R.revealBlock(dL, pL, 'main', null, new RealDate(fixed.getTime() + 12 * 3600000 + 1000)) === null); delete store.config.sorteodraws['mensual:2026-09:main']; }
  // P2 / P4: la función del servicio que usan los sorteos (se carga el archivo REAL con axios y la sesión simulados)
  { const svcSrc = fs.readFileSync(require('path').join(__dirname, '..', 'src', 'services', 'referralRevenueService.js'), 'utf8'); const logs = { info: 0, debug: 0, warn: 0, error: 0 }; let resp = null; const posts = [];
    const lg = { info() { logs.info++; }, debug() { logs.debug++; }, warn() { logs.warn++; }, error() { logs.error++; } }; const mod = { exports: {} };
    const fakeReq = (n) => (n === 'axios' ? { create: () => ({ post: async (url, body, o) => { posts.push({ url, body, headers: o.headers }); if (resp instanceof Error) throw resp; return resp; } }) } : n === 'https-proxy-agent' ? { HttpsProxyAgent: function () {} } : n.endsWith('logger') ? lg : n.endsWith('periodKey') ? { getPeriodRange: () => ({}) } : n.endsWith('jugayganaService') ? { getSessionToken: () => 'tok', ensureSession: async () => true } : {});
    vm.runInNewContext('(function (require, module, exports, process) {' + svcSrc + '\n})', { console, Date, Math, JSON, Number, String, Object, Array, Promise, Error, setTimeout })(fakeReq, mod, mod.exports, { env: {} });
    const W = mod.exports.getUserWageredForDateRange; assert.strictEqual(typeof W, 'function'); const d0 = new RealDate('2026-12-01T03:00:00Z'), d1 = new RealDate('2026-12-15T15:00:00Z'); logs.info = 0;
    const ask = async (data, status) => { resp = data instanceof Error ? data : { status: status || 200, data }; return W('lalodj', 101, d0, d1); };
    let w = await ask({ data: { totals: { ARS: { total_bets: 123456700, total_wins: 1, total_ggr: 2 } }, providers: [] } }); assert.ok(w.success && w.totalBets === 1234567 && w.noCurrency === false, JSON.stringify(w));
    assert.ok(posts[0].headers['X-Token'] === 'tok' && Object.values(posts[0].body).includes(101), 'misma consulta que el netwin: X-Token + child_user_id');
    w = await ask({ totals: { ARS: { total_bets: 0 } } }); assert.ok(w.success && w.totalBets === 0);
    w = await ask({ totals: {}, providers: [] }); assert.ok(w.success && w.totalBets === 0 && w.noCurrency === true, 'totales presentes sin ARS = no jugó (0 válido)'); w = await ask({ data: { totals: [] } }); assert.ok(w.success && w.noCurrency === true);
    for (const bad of [{}, { data: {} }, { providers: [] }, { totals: null }, { totals: { ARS: {} } }, { totals: { ARS: { total_bets: 'x' } } }, { totals: { ARS: { total_bets: -5 } } }, { success: false, totals: { ARS: { total_bets: 5 } } }, '<html>cloudflare</html>', null, []]) { w = await ask(bad); assert.ok(w.success === false && w.error, 'P2: sin totales de verdad NO es apostado 0: ' + JSON.stringify(bad) + ' → ' + JSON.stringify(w)); }
    w = await ask({ totals: { ARS: { total_bets: 5 } } }, 503); assert.ok(!w.success && /503/.test(w.error)); w = await ask(new Error('socket hang up')); assert.ok(!w.success && /hang up/.test(w.error));
    w = await W('x', null, d0, d1); assert.ok(!w.success && w.noId === true); assert.strictEqual(logs.info, 0, 'P4: la lectura de sorteos no escribe logs info por consulta');
    resp = { status: 200, data: { totals: { ARS: { total_bets: 100, total_wins: 0, total_ggr: 100 } }, providers: [] } }; const i0 = logs.info; const nw = await mod.exports.getUserNetwinForDateRange('lalodj', 101, d0, d1, 'x'); assert.ok(nw.success && nw.totalGgr === 1 && logs.info > i0, 'el netwin de reembolsos/referidos sigue igual (con sus logs)'); }
  console.log('✔ #128b servicio: getUserWageredForDateRange estricta (sin totales = fallida) y sin logs info · netwin intacto · huella tardía corre la semilla (C4)');
  flags.sorteos = false; r = await call('GET /api/sorteos'); assert.ok(r.out.off); r = await call('POST /api/admin/sorteos/:key/pay', payReq); assert.strictEqual(r.status, 404); r = await call('POST /api/admin/sorteos/:key/pay-resolve', payReq); assert.strictEqual(r.status, 404);
  assert.ok(/"metadata\.source":\{"\$ne":"sorteo_prize"\}/.test(JSON.stringify(store.giftPipe)), 'B6: el premio de un sorteo no cuenta como regalo en la proporción');
  r = await call('GET /api/admin/sorteos/diag'); assert.strictEqual(r.status, 404, 'diag liviano: también detrás del interruptor'); flags.sorteos = true; r = await call('GET /api/admin/sorteos/diag'); assert.ok(r.out.diag && r.out.diag.runs && !r.out.sorteos); flags.sorteos = false;
  console.log('✔ #128c: búsqueda del id tri-estado (M1) · ENTRÓ no se libera (B1) · latido del pago (B2) · sesión inválida tras intento dudoso (B3) · "hasta ayer" (B4) · lock por tiempo (B5) · sin sesión corta, premio ≠ regalo, diag liviano (B6)');
  console.log('✔ JUGAYGANA caída: puntajes intactos · apagar de nuevo: off');
  // ================= #129b MUDANZA: jugadores MUDADOS a jugaygana.io (y los de la vieja EXACTAMENTE igual) =================
  { flags.sorteos = true; at('2027-03-10T15:00:00Z'); // miércoles 12:00 ART, mensual 2027-03 en curso (ayer = 2027-03-09)
    users.length = 0; users.push(
      { id: 'v1', username: 'viejo1', role: 'user', jugayganaUserId: 201, fcmTokens: [] },
      { id: 'm1', username: 'mudado1', role: 'user', jugayganaUserId: 202, platform: 'partner', platformMigratedAt: new RealDate('2027-03-05T12:00:00Z'), fcmTokens: [] },
      { id: 'n1', username: 'nacido1', role: 'user', platform: 'partner', fcmTokens: [] }, // NACIÓ en jugaygana.io: sin jugayganaUserId
      { id: 'g1', username: 'mudandose', role: 'user', jugayganaUserId: 204, platformMigrating: true, fcmTokens: [] },
      { id: 'm0', username: 'mudadoantes', role: 'user', jugayganaUserId: 205, platform: 'partner', platformMigratedAt: new RealDate('2027-02-10T12:00:00Z'), fcmTokens: [] });
    DEPS.length = 0; for (const u of users) DEPS.push({ _id: u.id, n: 2, total: 100000, first: new RealDate('2027-03-02T15:00:00Z'), username: u.username });
    DAYS.length = 0; GIFTS.length = 0; store.scores = []; store.tickets = []; store.entries = [{ key: 'mensual', userId: 'm1', joinedAt: new RealDate('2027-03-03T12:00:00Z') }, { key: 'mensual', userId: 'g1', joinedAt: new RealDate('2027-03-03T12:00:00Z') }];
    const isY = (to) => new RealDate(to).getTime() < RealDate.parse('2027-03-10T03:00:00Z'); const S = (id, pk) => store.scores.find((s) => s.key === 'mensual' && s.periodKey === (pk || '2027-03') && s.userId === id);
    const oldBets = { viejo1: 400000, mudado1: 300000, mudandose: 70000 }; jg.failFor = new Set(); jg.zeroFor = new Set(); jg.noTotals = false; jg.down = false; jg.noSession = false; jg.lookupErr = false; jg.onAsk = null;
    jg.bets = (u, from, to) => (u === 'viejo1' && isY(to) ? 250000 : (oldBets[u] || 0));
    const newY = { mudado1: { wagered: 150000, bonusGranted: 0 }, nacido1: { wagered: 50000, bonusGranted: 0 } }; const newN = { mudado1: { wagered: 200000, bonusGranted: 20000 }, nacido1: { wagered: 80000, bonusGranted: 0 }, mudadoantes: { wagered: 10000, bonusGranted: 0 } };
    px.stats = (n, from, to) => (isY(to) ? newY[n] : newN[n]) || null;
    const tick = async () => { const t = await ctx._sorteoTick({ manual: true }); assert.ok(t && t.ok, 'pasada: ' + JSON.stringify(t)); return store.config.sorteodiag; };
    let a0 = jg.asked.length, rs0 = jg.resolves; let dg = await tick(); let asked = jg.asked.slice(a0);
    // la vieja: viejo1 como siempre ("hasta ayer" + "hasta ahora"); mudado1 UNA lectura final (sin "hasta ayer"); nadie más
    assert.deepStrictEqual(asked.map((x) => x.username).sort(), ['mudado1', 'viejo1', 'viejo1'], 'a la vieja sólo se le pregunta por el de la vieja y por el tramo viejo del que se mudó dentro del período: ' + JSON.stringify(asked.map((x) => x.username)));
    assert.strictEqual(asked.find((x) => x.username === 'mudado1').jgId, 202); assert.strictEqual(jg.resolves, rs0, 'a un NACIDO en jugaygana.io (sin id de la vieja) NO se le busca el id en JUGAYGANA');
    // jugaygana.io: por LOTE (2 consultas: período + "hasta ayer"), con los 3 mudados y sin el de la vieja ni el que se está mudando
    assert.strictEqual(px.statCalls.length, 2); for (const c of px.statCalls) { assert.deepStrictEqual([...c.names].sort(), ['mudado1', 'mudadoantes', 'nacido1']); assert.strictEqual(c.label, 'sorteo'); assert.strictEqual(new RealDate(c.from).toISOString(), '2027-03-01T03:00:00.000Z'); }
    assert.ok(isY(px.statCalls[1].to) && !isY(px.statCalls[0].to));
    let s = S('v1'); assert.ok(s.wagered === 400000 && s.stat == null && s.cum['2027-03-09'] === 250000 && s.cum['2027-03-10'] === 400000 && s.noJg === false, 'el de la vieja: igual que siempre, sin `stat`: ' + JSON.stringify(s));
    s = S('m1'); assert.deepStrictEqual(JSON.parse(JSON.stringify(s.stat)), { plat: 'partner', oldWag: 300000, oldFinal: true, oldTryAt: new RealDate('2027-03-10T15:00:00Z').toISOString(), oldFails: 0, newWag: 200000, bonusApi: 20000 });
    assert.ok(s.wagered === 500000 && s.cum['2027-03-09'] === 450000 && s.cum['2027-03-10'] === 500000, 'mudado a mitad del período: vieja 300.000 + nueva 200.000 (ayer: 300.000 + 150.000): ' + JSON.stringify(s.cum));
    assert.ok(Math.abs(s.realShare - 100000 / 120000) < 1e-3 && s.joined === true, 'bonos que no suman: los que informa jugaygana.io (20.000): ' + s.realShare);
    s = S('n1'); assert.ok(s.wagered === 80000 && s.stat.oldFinal === true && s.stat.oldWag === 0 && s.noJg === false && s.cum['2027-03-09'] === 50000, 'nacido en jugaygana.io: sólo la nueva, no queda como "sin id"');
    s = S('m0'); assert.ok(s.wagered === 10000 && s.stat.oldFinal === true && s.stat.oldWag === 0, 'mudado ANTES del período: la vieja ni se consulta');
    s = S('g1'); assert.ok(s && s.wagered === 0 && s.stat == null && !s.statAt, 'mudándose AHORA: no se lee nada en esta pasada (queda con lo guardado)');
    assert.ok(dg.runs.mensual.stats.partner === 3 && dg.runs.mensual.stats.migrating === 1 && dg.stats.partner.asked === 2 && dg.stats.partner.ok === 3 && dg.stats.partner.fail === 0, JSON.stringify(dg.runs.mensual.stats));
    // regalos de la app con resto UNIFICADO (#222): la cifra de la API trae 15.000 contados de más ⇒ cuenta max(20.000 − 15.000, 5.000)
    GIFTS.push({ _id: { u: 'm1', n: 'mudado1' }, total: 5000, merged: 15000 }, { _id: { u: 'v1', n: 'viejo1' }, total: 25000, merged: 0 });
    // 2 h después: el de la vieja SE MUDA (jugó un poco más antes de mudarse); jugaygana.io informa MENOS para mudado1 (no puede bajar)
    at('2027-03-10T17:00:00Z'); Object.assign(users[0], { platform: 'partner', platformMigratedAt: new RealDate('2027-03-10T16:30:00Z') });
    newN.mudado1 = { wagered: 120000, bonusGranted: 20000 }; newN.viejo1 = { wagered: 30000, bonusGranted: 0 }; oldBets.viejo1 = 100000; // lectura final de la vieja que da MENOS que lo guardado ⇒ fallida
    a0 = jg.asked.length; px.statCalls.length = 0; dg = await tick(); asked = jg.asked.slice(a0);
    // #129d (B7): se mudó hace 30 min ⇒ la lectura FINAL de la vieja todavía NO se pide (no antes de SORTEO_FINAL_AFTER_H = 3 h desde la
    // mudanza: lo último que jugó antes de mudarse tarda en figurar). Queda con lo último leído y `oldFinal` en false, sin intento contado.
    assert.deepStrictEqual(asked.map((x) => x.username), [], 'recién mudado (30 min): todavía no se pide la lectura final de la vieja'); assert.strictEqual(px.statCalls.length, 1, 'ya leídos hoy: sin "hasta ayer"'); assert.ok(px.statCalls[0].names.includes('viejo1'));
    s = S('v1'); assert.ok(s.stat.plat === 'partner' && s.stat.oldWag === 400000 && s.stat.oldFinal === false && s.stat.oldFails === 0 && !s.stat.oldTryAt && s.stat.newWag === 30000 && s.wagered === 430000, 'recién mudado: queda lo último leído de la vieja + lo de la nueva, sin lectura final todavía: ' + JSON.stringify(s.stat));
    assert.ok(Math.abs(s.realShare - 100000 / 125000) < 1e-3, 'recién mudado: regalos de la app (25.000) si son más que los de la API');
    s = S('m1'); assert.ok(s.stat.newWag === 200000 && s.wagered === 500000, 'lo apostado en jugaygana.io tampoco baja'); assert.ok(Math.abs(s.realShare - 100000 / 105000) < 1e-3, 'unificado: ' + s.realShare);
    // #129d (B7): 2 h 50 min después de la mudanza sigue siendo pronto; a las 3 h 10 min SÍ: UNA lectura final de la vieja (mudado1 ya
    // la tiene: no se repite). Da MENOS que lo guardado ⇒ fallida (el acumulado no puede bajar).
    at('2027-03-10T19:20:00Z'); a0 = jg.asked.length; await tick(); assert.strictEqual(jg.asked.length, a0, 'a 2 h 50 min de la mudanza todavía no se pide la lectura final de la vieja');
    at('2027-03-10T19:40:00Z'); a0 = jg.asked.length; await tick(); asked = jg.asked.slice(a0);
    assert.deepStrictEqual(asked.map((x) => x.username), ['viejo1'], 'pasadas 3 h de la mudanza: UNA lectura final de la vieja (mudado1 ya la tiene: no se repite)');
    s = S('v1'); assert.ok(s.stat.plat === 'partner' && s.stat.oldWag === 400000 && s.stat.oldFinal === false && s.stat.oldFails === 1 && s.stat.newWag === 30000 && s.wagered === 430000, 'lo apostado en la vieja NUNCA baja: una lectura menor es fallida (queda lo último leído) + lo de la nueva: ' + JSON.stringify(s.stat));
    // 20 min después: el tramo viejo de viejo1 se intentó hace menos de 45 min ⇒ no se repite; a 70 min sí, y ahora da más ⇒ lectura final
    at('2027-03-10T20:00:00Z'); a0 = jg.asked.length; await tick(); assert.strictEqual(jg.asked.length, a0, 'mismo freno de 45 min que la cola de siempre');
    at('2027-03-10T20:50:00Z'); oldBets.viejo1 = 450000; a0 = jg.asked.length; await tick(); assert.strictEqual(jg.asked.length, a0 + 1);
    s = S('v1'); assert.ok(s.stat.oldWag === 450000 && s.stat.oldFinal === true && s.stat.oldFails === 0 && s.wagered === 480000 && s.cum['2027-03-10'] === 480000, JSON.stringify(s.stat));
    at('2027-03-10T21:10:00Z'); a0 = jg.asked.length; await tick(); assert.strictEqual(jg.asked.length, a0, 'con la lectura final hecha, la vieja no se consulta más para un mudado');
    // jugaygana.io caída: nada se toca
    at('2027-03-10T21:25:00Z'); px.statsDown = true; const snap = JSON.stringify(['v1', 'm1', 'n1', 'm0'].map((id) => [S(id).wagered, S(id).cum, S(id).stat, S(id).points]));
    dg = await tick(); px.statsDown = false; assert.strictEqual(JSON.stringify(['v1', 'm1', 'n1', 'm0'].map((id) => [S(id).wagered, S(id).cum, S(id).stat, S(id).points])), snap, 'jugaygana.io caída: puntajes intactos');
    assert.ok(dg.stats.partner.fail === 4 && /jugaygana\.io/.test(dg.stats.partner.lastError) && /jugaygana\.io no respondió/.test(dg.runs.mensual.warn), JSON.stringify(dg.stats.partner) + ' ' + dg.runs.mensual.warn);
    // CORTE FIJO (1-ene-2027, `plat.readsOldPlay`): un mudado dentro del período ya NO lee la vieja; queda lo que se le había contado
    at('2027-03-10T21:40:00Z'); px.cutoff = true; users.push({ id: 't1', username: 'tardio', role: 'user', jugayganaUserId: 208, platform: 'partner', platformMigratedAt: new RealDate('2027-03-09T12:00:00Z'), fcmTokens: [] });
    DEPS.push({ _id: 't1', n: 1, total: 50000, first: new RealDate('2027-03-02T15:00:00Z'), username: 'tardio' }); store.scores.push({ key: 'mensual', periodKey: '2027-03', userId: 't1', username: 'tardio', points: 0, cum: { '2027-03-08': 90000 }, statAt: new RealDate('2027-03-08T15:00:00Z'), statUntil: new RealDate('2027-03-08T15:00:00Z') });
    newN.tardio = { wagered: 5000, bonusGranted: 0 }; newY.tardio = { wagered: 1000, bonusGranted: 0 }; a0 = jg.asked.length; await tick(); assert.strictEqual(jg.asked.length, a0, 'desde el corte la vieja no se consulta para un mudado');
    s = S('t1'); assert.ok(s.stat.oldFinal === true && s.stat.oldWag === 90000 && s.wagered === 95000 && s.cum['2027-03-09'] === 91000, 'queda lo ya contado de la vieja + la nueva: ' + JSON.stringify([s.stat, s.cum])); px.cutoff = false;
    // CIERRE: la huella del 1° premio espera a un ANOTADO que se está mudando; cuando termina de mudarse se le lee (vieja + nueva) y deja de esperar
    at('2027-04-01T07:30:00Z'); a0 = jg.asked.length; dg = await tick();
    assert.ok(dg.runs['mensual:prev'] && dg.runs['mensual:prev'].pendingFinal === 1 && dg.runs['mensual:prev'].holdMain === true, 'anotado mudándose ⇒ la huella espera: ' + JSON.stringify(dg.runs['mensual:prev']));
    assert.ok(S('m1').statUntil.getTime() >= RealDate.parse('2027-04-01T02:59:59Z') && !jg.asked.slice(a0).some((x) => x.username === 'mudandose'));
    assert.strictEqual(await ctx._sorteoPendingFinal('mensual', R.periodOfKey(R.normalize(store.config.sorteos).mensual, '2027-03', fixed)), 1);
    Object.assign(users.find((u) => u.id === 'g1'), { platformMigrating: false, platform: 'partner', platformMigratedAt: new RealDate('2027-04-01T08:00:00Z') }); newN.mudandose = { wagered: 0, bonusGranted: 0 };
    // #129e (matiz de B7) — dos que se mudan DESPUÉS del cierre (2027-04-01T03:00Z):
    //   · `yafinal1` ya tenía su lectura FINAL de la vieja (tomada a las 06:30, más de 3 h después del cierre) ⇒ al mudarse NO hace
    //     falta otra lectura de la vieja: no se le pregunta nunca más y no vuelve a frenar la huella;
    //   · `tope1` (sin lectura final, no anotado) se mudó a las 08:30 ⇒ la espera "3 h desde la mudanza" (hasta 11:30) tiene TOPE
    //     TOTAL a 6 h del cierre (09:00): a las 11:10 ya se le lee (antes del #129e, recién después de las 11:30).
    users.push({ id: 'y1', username: 'yafinal1', role: 'user', jugayganaUserId: 221, platform: 'partner', platformMigratedAt: new RealDate('2027-04-01T08:10:00Z'), fcmTokens: [] },
      { id: 'c1', username: 'tope1', role: 'user', jugayganaUserId: 222, platform: 'partner', platformMigratedAt: new RealDate('2027-04-01T08:30:00Z'), fcmTokens: [] });
    DEPS.push({ _id: 'y1', n: 1, total: 50000, first: new RealDate('2027-03-02T15:00:00Z'), username: 'yafinal1' }, { _id: 'c1', n: 1, total: 50000, first: new RealDate('2027-03-02T15:00:00Z'), username: 'tope1' });
    store.entries.push({ key: 'mensual', userId: 'y1', joinedAt: new RealDate('2027-03-03T12:00:00Z') });
    store.scores.push({ key: 'mensual', periodKey: '2027-03', userId: 'y1', username: 'yafinal1', points: 0, joined: true, deposits: 1, cum: { '2027-03-31': 40000 }, statAt: new RealDate('2027-04-01T06:30:00Z'), statUntil: new RealDate('2027-04-01T02:59:59.999Z') });
    oldBets.tope1 = 25000; const askedB7 = jg.asked.length;
    // #129d (B7): a 40 min de mudarse todavía NO se toma su lectura final de la vieja (la huella lo sigue esperando); pasadas 3 h, sí.
    at('2027-04-01T08:40:00Z'); a0 = jg.asked.length; dg = await tick();
    assert.ok(!jg.asked.slice(a0).some((x) => x.username === 'tope1'), '#129e: a 10 min de mudarse (y antes del tope de 6 h desde el cierre) todavía no se lee');
    s = S('y1'); assert.ok(s && s.stat && s.stat.plat === 'partner' && s.stat.oldFinal === true && s.stat.oldWag === 40000, '#129e: mudado después del cierre con lectura final previa ⇒ su parte vieja queda FINAL con lo ya leído: ' + JSON.stringify(s && s.stat)); assert.ok(!jg.asked.slice(a0).some((x) => x.username === 'mudandose'), 'recién mudado: su tramo viejo todavía no se lee');
    assert.strictEqual(await ctx._sorteoPendingFinal('mensual', R.periodOfKey(R.normalize(store.config.sorteos).mensual, '2027-03', fixed)), 1, 'la huella lo sigue esperando');
    // (el reloj queda 2 h 30 más tarde que antes del #129d: las horas fijas de las pruebas de premios de abajo se corrieron lo mismo)
    at('2027-04-01T11:10:00Z'); a0 = jg.asked.length; dg = await tick(); assert.ok(jg.asked.slice(a0).some((x) => x.username === 'mudandose' && x.jgId === 204), 'ya mudado (hace más de 3 h): se lee su tramo viejo');
    assert.ok(jg.asked.slice(a0).some((x) => x.username === 'tope1' && x.jgId === 222), '#129e: mudado a las 08:30 (después del cierre) ⇒ a las 11:10 ya se le lee: el tope total es 6 h desde el cierre, no 3 h desde CADA mudanza');
    assert.ok(!jg.asked.slice(askedB7).some((x) => x.username === 'yafinal1' && new RealDate(x.from).toISOString() === '2027-03-01T03:00:00.000Z'), '#129e: al que ya tenía la lectura final de la vieja NO se le vuelve a preguntar por el período CERRADO por haberse mudado después del cierre (por el período nuevo, abril, sí: es otra lectura)');
    s = S('c1'); assert.ok(s.stat.oldFinal === true && s.stat.oldWag === 25000, JSON.stringify(s.stat));
    s = S('g1'); assert.ok(s.stat.plat === 'partner' && s.stat.oldWag === 70000 && s.stat.oldFinal === true && s.wagered === 70000, JSON.stringify(s.stat));
    assert.strictEqual(await ctx._sorteoPendingFinal('mensual', R.periodOfKey(R.normalize(store.config.sorteos).mensual, '2027-03', fixed)), 0, 'todos los anotados con lectura final'); assert.ok(!dg.runs['mensual:prev'].holdMain);
    console.log('✔ #129b lo apostado con MUDADOS: vieja + nueva · nacido en jugaygana.io sin "sin id" · mudándose no se lee · nunca baja · lote caído no toca nada · corte fijo · la huella espera al que se muda');

    // ---- PREMIOS EN PLATA por la fachada (reference fija, rollover `sorteo`, duplicate, ambiguous, migrating)
    const dkP = 'mensual:2027-01'; const mkReq = (userId) => ({ params: { key: 'mensual' }, body: { kind: 'extra', periodKey: '2027-01', userId } }); const DP = () => store.config.sorteodraws[dkP];
    const pay = (id) => call('POST /api/admin/sorteos/:key/pay', mkReq(id)); const res2 = (id, entered) => call('POST /api/admin/sorteos/:key/pay-resolve', Object.assign(mkReq(id), { body: Object.assign({}, mkReq(id).body, { entered }) }));
    users.push({ id: 'v9', username: 'viejo9', role: 'user', jugayganaUserId: 209, fcmTokens: [] }, { id: 'd1', username: 'duplicado1', role: 'user', platform: 'partner', fcmTokens: [] }, { id: 'r1', username: 'rechazado1', role: 'user', platform: 'partner', fcmTokens: [] }, { id: 'e1', username: 'entro1', role: 'user', platform: 'partner', fcmTokens: [] }, { id: 'q1', username: 'unificado1', role: 'user', platform: 'partner', fcmTokens: [] });
    Object.assign(users.find((u) => u.id === 'g1'), { platformMigrating: true, platform: 'jugaygana' });
    store.config.sorteodraws[dkP] = { revealedAt: new RealDate('2027-02-05T15:00:00Z').toISOString(), title: 'SORTEO EXTRA', winners: ['m1', 'n1', 'g1', 'v9', 'd1', 'r1', 'e1', 'q1'].map((id) => ({ userId: id, username: users.find((u) => u.id === id).username, amount: 30000 })) };
    store.txs = []; store.alerts = []; store.credits = []; jg.credit = []; px.credit = []; px.credits = []; px.refs = new Map(); px.facade = []; px.flow = 5; const jc0 = jg.creditCalls;
    // (a) mudado: por la fachada, a jugaygana.io, con reference FIJA + flujo `sorteo` + descripción con el TIPO; nada a la vieja
    r = await pay('m1'); assert.ok(r.status === 200 && r.out.success && r.out.paid.platform === 'partner' && r.out.paid.rolloverApplied === 5, JSON.stringify(r.out));
    assert.strictEqual(jg.creditCalls, jc0, 'a un mudado NO se le acredita en la JUGAYGANA vieja'); assert.strictEqual(px.credits.length, 1);
    assert.ok(px.credits[0].username === 'mudado1' && px.credits[0].amount === 30000 && px.credits[0].ref === 'vip-srt-mensual-2027-01-x-m1' && px.credits[0].rolloverFlow === 'sorteo' && /^REGALO — Premio del sorteo — /.test(px.credits[0].description), JSON.stringify(px.credits[0]));
    assert.ok(px.facade[0].opts.noRetryAfterAmbiguous === true && px.facade[0].opts.reference === px.credits[0].ref && px.facade[0].jgId === 202);
    assert.ok(DP().credited.m1.platform === 'partner' && DP().credited.m1.rolloverApplied === 5 && !(DP().sending || {}).m1 && DP().paid.m1);
    let tx = store.txs.find((t) => t.id === 'srt-vip-srt-mensual-2027-01-x-m1'); assert.ok(tx && tx.amount === 30000 && tx.metadata.platform === 'partner' && tx.metadata.rolloverApplied === 5 && tx.metadata.source === 'sorteo_prize');
    assert.ok(/rollover x5/.test(store.msgs[store.msgs.length - 1].content) && store.msgs[store.msgs.length - 1].to === 'm1', 'el aviso al cliente dice el rollover REAL: ' + store.msgs[store.msgs.length - 1].content);
    r = await pay('m1'); assert.ok(r.out.alreadyPaid && px.credits.length === 1 && px.creditCalls === 1, 'doble click: no vuelve a la plataforma');
    // (b) de la vieja: el camino de siempre (creditUserBalanceVerified con noRetryAfterAmbiguous), sin campos de plataforma ni nota de rollover
    r = await pay('v9'); assert.ok(r.out.success && r.out.paid.platform === undefined && r.out.paid.rolloverApplied === undefined, JSON.stringify(r.out.paid)); assert.strictEqual(jg.creditCalls, jc0 + 1);
    assert.ok(store.credits.length === 1 && store.credits[0].username === 'viejo9' && store.credits[0].jgId === 209 && px.credits.length === 1); assert.ok(!('platform' in DP().credited.v9) && !/rollover/i.test(store.msgs[store.msgs.length - 1].content));
    tx = store.txs.find((t) => t.id === 'srt-vip-srt-mensual-2027-01-x-v9'); assert.deepStrictEqual(Object.keys(tx.metadata).sort(), ['date', 'kind', 'periodKey', 'resolved', 'sorteo', 'sorteoRef', 'source', 'verifiedByBalance'], 'Transaction de un premio de la vieja: la metadata de siempre');
    // (c) cuenta MUDÁNDOSE: no se manda ni se anota nada; falla común (no queda bloqueado ni alerta). Y si el candado lo ve recién la fachada, igual.
    const al0 = store.alerts.length; let f0 = px.facade.length; r = await pay('g1'); assert.ok(r.status === 502 && r.out.code === 'migrating' && px.facade.length === f0, JSON.stringify(r.out));
    assert.ok(!(DP().sending || {}).g1 && !(DP().blocked || {}).g1 && !(DP().credited || {}).g1 && DP().payErr.g1 && !DP().payErr.g1.verify && store.alerts.length === al0, 'migrating: sin intento, sin bloqueo, sin alerta');
    { const g = users.find((u) => u.id === 'g1'); const realFind = User.findOne; let first = true; // el server lo lee SIN candado y la fachada (que rutea después) ya lo ve mudándose
      User.findOne = (f) => (f.id === 'g1' && first ? (first = false, q(() => Object.assign({}, g, { platformMigrating: false }))) : realFind(f));
      f0 = px.facade.length; r = await pay('g1'); User.findOne = realFind; assert.ok(r.status === 502 && r.out.code === 'migrating' && px.facade.length === f0 + 1, JSON.stringify(r.out));
      assert.ok(!(DP().sending || {}).g1 && !(DP().blocked || {}).g1 && store.alerts.length === al0 && jg.creditCalls === jc0 + 1 && px.creditCalls === 1, '`code:migrating` de la fachada: se suelta `sending`, NO es un premio dudoso'); }
    Object.assign(users.find((u) => u.id === 'g1'), { platformMigrating: false, platform: 'partner' }); r = await pay('g1'); assert.ok(r.out.success && r.out.paid.platform === 'partner', 'terminada la mudanza se paga en la plataforma nueva');
    // (d) rechazo EXPLÍCITO de jugaygana.io ⇒ limpio: se suelta y se puede reintentar
    px.credit = ['reject']; r = await pay('r1'); assert.ok(r.status === 502 && /NO se mandó nada/.test(r.out.error) && /Jugador bloqueado/.test(r.out.error) && !(DP().sending || {}).r1 && !(DP().blocked || {}).r1 && store.alerts.length === al0, JSON.stringify(r.out));
    r = await pay('r1'); assert.ok(r.out.success);
    // (e) AMBIGUO en jugaygana.io ⇒ BLOQUEADO con la plataforma del intento; no se reintenta; "no entró" recién a los 20 min
    px.credit = ['ambiguous']; let c0 = px.creditCalls; r = await pay('n1'); assert.ok(r.status === 409 && r.out.code === 'PRIZE_BLOCKED' && /jugaygana\.io/.test(r.out.error), JSON.stringify(r.out));
    assert.ok(DP().blocked.n1.platform === 'partner' && DP().blocked.n1.rollAsk === 5 && DP().sending.n1.platform === 'partner' && !(DP().credited || {}).n1 && /VERIFICAR en jugaygana\.io/.test(DP().payErr.n1.error));
    assert.ok(store.alerts.length === al0 + 1 && /jugaygana\.io \(plataforma NUEVA\): verificar AHÍ/.test(store.alerts[al0].ctx), store.alerts[al0].ctx);
    r = await pay('n1'); assert.ok(r.status === 409 && px.creditCalls === c0 + 1 && /jugaygana\.io/.test(r.out.error), 'bloqueado: no se vuelve a llamar');
    r = await call('GET /api/admin/sorteos'); assert.ok(r.out.holdUsers && r.out.holdUsers.n1 && r.out.holdUsers.n1.platform === 'partner' && r.out.holdUsers.n1.migrating === false && r.out.prizeRollover === 5, 'el panel recibe la plataforma actual del cliente trabado y el rollover de premios: ' + JSON.stringify(r.out.holdUsers));
    r = await res2('n1', false); assert.ok(r.status === 409 && r.out.code === 'SENDING_FRESH', 'la espera de 20 min vale igual en jugaygana.io');
    at('2027-04-01T11:35:00Z'); r = await res2('n1', false); assert.ok(r.out.success && r.out.cleared && !(DP().blocked || {}).n1 && !(DP().sending || {}).n1);
    r = await pay('n1'); assert.ok(r.out.success && r.out.paid.platform === 'partner' && px.credits.filter((c) => c.username === 'nacido1').length === 1);
    // (f) DUPLICATE: el intento dudoso SÍ había entrado y el admin lo liberó por error ⇒ jugaygana.io reconoce la reference y NO acredita otra vez
    px.credit = ['ambiguous']; px.refs.set('vip-srt-mensual-2027-01-x-d1', 30000); px.credits.push({ username: 'duplicado1', amount: 30000, ref: 'vip-srt-mensual-2027-01-x-d1' });
    r = await pay('d1'); assert.strictEqual(r.status, 409); at('2027-04-01T12:00:00Z'); r = await res2('d1', false); assert.ok(r.out.cleared);
    r = await pay('d1'); assert.ok(r.out.success && r.out.paid.duplicate === true && DP().credited.d1.duplicate === true, JSON.stringify(r.out)); assert.strictEqual(px.credits.filter((c) => c.username === 'duplicado1').length, 1, 'duplicate = ya había entrado: UNA sola acreditación');
    assert.strictEqual(store.txs.filter((t) => t.metadata.sorteoRef === 'vip-srt-mensual-2027-01-x-d1').length, 1); assert.strictEqual(store.txs.find((t) => t.metadata.sorteoRef === 'vip-srt-mensual-2027-01-x-d1').metadata.duplicate, true);
    // (g) "ya entró" de un premio trabado en jugaygana.io: queda registrado en esa plataforma, sin volver a acreditar
    px.credit = ['throw']; c0 = px.credits.length; r = await pay('e1'); assert.ok(r.status === 409 && DP().blocked.e1.platform === 'partner', 'excepción = no se sabe; la plataforma es la del intento');
    r = await res2('e1', true); assert.ok(r.out.success && r.out.paid.platform === 'partner' && r.out.paid.resolved === 'entered' && r.out.paid.rolloverApplied === 5 && px.credits.length === c0, JSON.stringify(r.out));
    assert.ok(/verificó en jugaygana\.io \(plataforma NUEVA\)/.test(store.notes[store.notes.length - 1]));
    // (h) UNIFICADO con un bono activo (#222): el monto contable es el del PREMIO, nunca `mergedTotal`
    px.credit = ['merge']; r = await pay('q1'); assert.ok(r.out.success && r.out.paid.amount === 30000, JSON.stringify(r.out));
    tx = store.txs.find((t) => t.metadata.sorteoRef === 'vip-srt-mensual-2027-01-x-q1'); assert.ok(tx.amount === 30000 && tx.metadata.mergedBonus === 4000 && tx.metadata.creditedAs === 'bonus', JSON.stringify(tx.metadata)); assert.ok(DP().credited.q1.mergedTotal === 34000 && DP().credited.q1.amount === 30000);
    assert.ok(/Se sumó al bono que ya tenías/.test(store.msgs[store.msgs.length - 1].content));
    // (i) marca APARTE "la plataforma confirmó": acreditado, y la base no deja anotar NI `credited` NI el bloqueo ⇒ "No entró" queda prohibido igual
    { users.push({ id: 'k1', username: 'marca1', role: 'user', platform: 'partner', fcmTokens: [] }); DP().winners.push({ userId: 'k1', username: 'marca1', amount: 30000 });
      const ru = Config.collection.updateOne; Config.collection.updateOne = async (f, u, o) => { if (u.$set && Object.keys(u.$set).some((k) => k.includes('.credited.k1') || k.includes('.blocked.k1'))) throw new Error('base caída'); return ru(f, u, o); };
      r = await pay('k1'); Config.collection.updateOne = ru; assert.ok(r.status === 502 && r.out.credited === true && /SE ACREDITÓ en jugaygana\.io/.test(r.out.error), JSON.stringify(r.out));
      assert.ok(DP().sending.k1 && !(DP().blocked || {}).k1 && !(DP().credited || {}).k1, 'quedó sólo el intento a medias'); assert.ok(store.config['srtentered_vip-srt-mensual-2027-01-x-k1'] && store.config['srtentered_vip-srt-mensual-2027-01-x-k1'].entered === true, 'marca aparte guardada');
      at('2027-04-01T13:00:00Z'); // 1 h después (ya pasó la espera de 20 min)
      r = await res2('k1', false); assert.ok(r.status === 400 && r.out.code === 'PRIZE_ENTERED' && DP().sending.k1, '"No entró" consulta la marca: no libera');
      c0 = px.creditCalls; r = await pay('k1'); assert.ok(r.status === 409 && px.creditCalls === c0 && DP().blocked.k1.entered === true && DP().blocked.k1.platform === 'partner', 'el intento a medias con marca queda bloqueado como ENTRÓ: ' + JSON.stringify(r.out));
      r = await res2('k1', true); assert.ok(r.out.success && r.out.paid.platform === 'partner' && px.credits.filter((c) => c.username === 'marca1').length === 1);
      // OTRA instancia (sin la marca en memoria): intento a medias + marca sólo en la base
      users.push({ id: 'k2', username: 'marca2', role: 'user', platform: 'partner', fcmTokens: [] }); DP().winners.push({ userId: 'k2', username: 'marca2', amount: 30000 });
      DP().sending.k2 = { at: new RealDate('2027-04-01T11:30:00Z').toISOString(), by: 'otro', ref: 'vip-srt-mensual-2027-01-x-k2', amount: 30000, platform: 'partner', rollAsk: 5 };
      store.config['srtentered_vip-srt-mensual-2027-01-x-k2'] = { entered: true, at: DP().sending.k2.at, ref: 'vip-srt-mensual-2027-01-x-k2', amount: 30000, platform: 'partner', rollAsk: 5 };
      cfgReadFails = true; r = await res2('k2', false); cfgReadFails = false; assert.ok(r.status >= 500 && DP().sending.k2, 'si no se puede leer la base, no se resuelve nada');
      r = await res2('k2', false); assert.ok(r.status === 400 && r.out.code === 'PRIZE_ENTERED' && DP().sending.k2, 'marca en la base: "No entró" no libera');
      c0 = px.creditCalls; r = await pay('k2'); assert.ok(r.status === 409 && px.creditCalls === c0 && DP().blocked.k2.entered === true, 'pagar tampoco manda nada');
      r = await res2('k2', true); assert.ok(r.out.success && r.out.paid.platform === 'partner' && r.out.paid.rolloverApplied === 5 && px.creditCalls === c0); }
    // (j) Bases del cliente: rollover real del mudado / condicional del que se va a mudar / nada para el de la vieja sin mudanza
    const termsOf = async (userId) => { ctx._sorteoPubCacheClear && ctx._sorteoPubCacheClear(); const x = await call('GET /api/sorteos', { user: { userId, username: users.find((u) => u.id === userId).username, role: 'user' } }); return x.out.sorteos.map((so) => (so.terms || []).map((t) => t.d).join(' ')).join(' '); };
    assert.ok(/ROLLOVER x5/.test(await termsOf('m1')), 'Bases de un mudado: rollover real');
    px.wouldMigrate = false; let tv = await termsOf('v9'); assert.ok(!/rollover/i.test(tv) && /se acreditan directamente en tu saldo/.test(tv), 'Bases de uno de la vieja (sin mudanza): como siempre');
    px.wouldMigrate = true; tv = await termsOf('v9'); assert.ok(/si al momento de cobrarlo tu cuenta ya pasó a la plataforma nueva entran como regalo con ROLLOVER x5/.test(tv), 'por mudarse: en condicional'); px.wouldMigrate = false;
    px.flow = 0; assert.ok(!/rollover/i.test(await termsOf('m1')), 'sin rollover de premios (de fábrica): nadie ve la palabra');
    console.log('✔ #129b premios con MUDADOS: fachada + reference fija + flujo `sorteo` · la vieja igual que siempre · migrating no bloquea · rechazo explícito limpio · ambiguo bloquea (espera de 20 min) · duplicate = ya entró · "ya entró" · unificado (monto del premio) · marca aparte "entró" · Bases por cliente');
    flags.sorteos = false; }
  console.log('SERVER OK');
})().catch((e) => { console.error('❌', e.stack || e.message); process.exit(1); });
