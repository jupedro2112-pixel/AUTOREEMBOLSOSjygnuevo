#!/usr/bin/env node
/**
 * #127 Bono general de carga (réplica #267/#268/#270 de BUFFALOGIROX) — test en frío: sin red, sin Mongo, sin node_modules.
 * Recorta de server.js las funciones reales del bono general (fecha de fin, cálculo, config, "va el mayor", revisión de saldo y
 * crédito en JUGAYGANA) y las corre en un sandbox con dobles; además verifica que los dos llamadores (carga manual y carga
 * automática del banco) sigan enganchados como corresponde.
 * Uso: node scripts/test-general-bonus.js
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
function cut(name) {
  const re = new RegExp('(^|\\n)(async )?function ' + name.replace(/\$/g, '\\$') + '\\(');
  const m = re.exec(src);
  if (!m) throw new Error('no encontré ' + name);
  const i = m.index + (m[1] ? 1 : 0);
  // salta la lista de parámetros (puede tener {…} por defecto) y busca la llave del cuerpo
  let p = 0, k = src.indexOf('(', i);
  for (; k < src.length; k++) { if (src[k] === '(') p++; else if (src[k] === ')') { p--; if (!p) break; } }
  let d = 0;
  for (let j = src.indexOf('{', k); j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}') { d--; if (!d) return src.slice(i, j + 1); } }
  throw new Error('sin cierre: ' + name);
}
let ok = 0, bad = 0;
const t = (name, cond) => { if (cond) ok++; else { bad++; console.log('✗ ' + name); } };

// ───────────── sandbox ─────────────
const S = { cfg: null, fresh: null, promo: null, balance: null, balanceHang: false, credit: null, creditCalls: 0, notes: [], alerts: [], txs: [], deviceFree: true, peekThrows: false };
const lean = (v) => ({ select() { return this; }, sort() { return this; }, lean: async () => { if (S.peekThrows) throw new Error('db caída'); return typeof v === 'function' ? v() : v; } });
const ctx = {
  console, Date, Math, Number, String, Object, Promise, JSON, Intl, Array, isFinite,
  setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 30)), // acelera las pausas y el tope de 3 s
  logger: { info() {}, warn() {}, error() {} },
  getConfig: async (k, d) => (k === 'generalDepositBonus' ? S.cfg : d),
  getHgcashAppBonusConfig: async () => ({ firstEnabled: true, firstPct: 100, firstCapARS: 5000, firstExcessPct: 20, allEnabled: true, allPct: 20 }),
  HGCASH_APP_BONUS_20_UNTIL: new Date('2026-08-31T23:59:59.999-03:00'),
  DAILY_PCT_TTL_MS: 24 * 3600 * 1000,
  _hgcashAppBonusCfgCache: { firstCapARS: 5000, firstExcessPct: 20 },
  User: { findOne: () => lean(() => S.fresh) },
  PromoBonus: { findOne: () => lean(() => S.promo) },
  _installBonusDeviceFree: async () => S.deviceFree,
  // #129b (mudanza): el saldo previo se lee por la FACHADA (`plat.getUserBalance`: para un usuario de la JUGAYGANA vieja devuelve lo
  // mismo que `jugayganaMovements.getUserBalance`). El doble es el de antes, colgado de `plat`; el cliente directo ya no se puede usar.
  jugayganaMovements: { getUserBalance: () => { throw new Error('el bono general lee el saldo por plat.getUserBalance (#129b)'); } },
  bonusRollover: require('../src/utils/bonusRollover'),
  girox: { getPlatformConfig: async () => { S.pcfgCalls = (S.pcfgCalls || 0) + 1; if (S.pcfg === 'throw') throw new Error('red'); return S.pcfg ? { success: true, config: S.pcfg } : { success: false }; } },
  // #129 (mudanza): el bono se acredita por la FACHADA (`plat.creditUserBalanceVerified`: para un usuario de la JUGAYGANA vieja
  // llama a `jugaygana.creditUserBalanceVerified` con los mismos argumentos). El stub es el mismo de antes, colgado de `plat`.
  plat: {
    getUserBalance: (u) => { S.balanceAsked = u; return S.balanceHang ? new Promise(() => {}) : (S.balance === 'reject' ? Promise.reject(new Error('db')) : Promise.resolve(S.balance)); },
    creditUserBalanceVerified: (...a) => { S.creditCalls++; S.creditArgs = a; return typeof S.credit === 'function' ? S.credit() : Promise.resolve(S.credit); }
  },
  jugaygana: {
    errToString: (e) => String(e && e.message ? e.message : e)
  },
  _recordAppliedBonusTx: async (o) => { S.txs.push(o); return { id: 'tx' }; },
  uuidv4: () => 'tx-' + (S.realTx ? S.realTx.length : 0), Transaction: { create: async (d) => { (S.realTx = S.realTx || []).push(d); return d; }, updateOne: async (f, u) => { (S.traces = S.traces || []).push({ f, u }); return { matchedCount: 1 }; } },
  _emitAdminOnlyChatNote: async (uid, un, txt) => { S.notes.push(txt); },
  _alertMoneyAmbiguous: async (c, uid, un, amt, err, pf) => { S.alerts.push({ c, amt, pf }); }
};
vm.createContext(ctx);
const constM = /const GENERAL_DEPOSIT_BONUS_DEFAULT = (\{[^\n]*\});/.exec(src);
t('existe GENERAL_DEPOSIT_BONUS_DEFAULT', !!constM);
vm.runInContext('const GENERAL_BONUS_BALANCE_TIMEOUT_MS = 3000;\nconst GENERAL_DEPOSIT_BONUS_DEFAULT = ' + constM[1] + ';\n' +
  ['_generalBonusUntilMs', 'getGeneralDepositBonusConfig', '_generalBonusAmount', '_generalBonusRuleText', '_peekAutoBonusCompetitor',
    '_generalBonusPlan', '_applyGeneralBonusOnDeposit', '_generalBonusTrace', '_generalBonusPartnerAdjust', '_loteCfgFor', '_loteBonusAmount', '_hgcashFirstBonusAmount', '_argMinuteOfDay',
    '_inDailyWindow', '_rouletteHasAppInstalled', '_giftMetaFields'].map(cut).join('\n') + '\nconst _recordAppliedBonusTxReal = ' + cut('_recordAppliedBonusTx').replace('async function _recordAppliedBonusTx(', 'async function (') + ';' +
  '\nthis.api = { _generalBonusUntilMs, getGeneralDepositBonusConfig, _generalBonusAmount, _peekAutoBonusCompetitor, _generalBonusPlan, _applyGeneralBonusOnDeposit, GENERAL_DEPOSIT_BONUS_DEFAULT, _recordAppliedBonusTxReal };', ctx);
const A = ctx.api;

(async () => {
  // ── fecha de fin ──
  const until = A._generalBonusUntilMs;
  t('fin del día 30-nov en hora argentina', until('2026-11-30') === Date.UTC(2026, 11, 1, 3, 0, 0) - 1);
  t('el último minuto del día todavía vale', new Date('2026-12-01T02:59:00Z').getTime() < until('2026-11-30'));
  t('pasada la medianoche argentina ya no vale', new Date('2026-12-01T03:00:00Z').getTime() > until('2026-11-30'));
  t('31 de noviembre no existe', until('2026-11-31') === null);
  t('30 de febrero no existe', until('2026-02-30') === null);
  t('29-feb de año bisiesto existe', until('2028-02-29') !== null);
  t('mes 13 no existe', until('2026-13-01') === null);
  t('texto roto', until('30/11/2026') === null && until('') === null && until(null) === null);
  t('31 de diciembre vale', until('2026-12-31') === Date.UTC(2027, 0, 1, 3, 0, 0) - 1);

  // ── cálculo ──
  const bonus = A._generalBonusAmount;
  t('20% sin tope', bonus(10000, { pct: 20, capArs: 0, excessPct: 0 }) === 2000);
  t('20% hasta 50.000 y 5% del resto', bonus(100000, { pct: 20, capArs: 50000, excessPct: 5 }) === 12500);
  t('con tope y resto en 0 el bono se frena en el tope', bonus(100000, { pct: 20, capArs: 50000, excessPct: 0 }) === 10000);
  t('carga menor al tope', bonus(1000, { pct: 20, capArs: 50000, excessPct: 5 }) === 200);
  t('se redondea para abajo (pesos enteros)', bonus(999, { pct: 15, capArs: 0, excessPct: 0 }) === 149);
  t('carga 0 o inválida no da bono', bonus(0, { pct: 20, capArs: 0, excessPct: 0 }) === 0 && bonus('x', { pct: 20, capArs: 0, excessPct: 0 }) === 0);

  // ── config ──
  const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const past = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  S.cfg = null;
  let c = await A.getGeneralDepositBonusConfig();
  t('sin config: APAGADO', c.active === false && c.enabled === false);
  S.cfg = { enabled: true, pct: 20, capArs: 0, excessPct: 0, untilDate: past };
  c = await A.getGeneralDepositBonusConfig();
  t('fecha vencida: no activo (se apaga solo)', c.enabled === true && c.active === false);
  S.cfg = { enabled: true, pct: 20, capArs: 0, excessPct: 0, untilDate: null };
  t('sin fecha: no activo', (await A.getGeneralDepositBonusConfig()).active === false);
  S.cfg = { enabled: true, pct: 20, capArs: 0, excessPct: 0, untilDate: future, maxBalanceArs: 'x', rolloverX: 5 };
  c = await A.getGeneralDepositBonusConfig();
  t('con fecha futura: activo', c.active === true && c.pct === 20);
  t('saldo máximo inválido ⇒ 0 (no mira)', c.maxBalanceArs === 0);
  t('#129b rollover propio del bono general (solo jugaygana.io): se lee de la config', c.rolloverX === 5);
  S.cfg = { enabled: true, pct: 20, untilDate: future };
  t('#129b sin rollover propio ⇒ null (= el del flujo bonoAuto)', (await A.getGeneralDepositBonusConfig()).rolloverX === null && A.GENERAL_DEPOSIT_BONUS_DEFAULT.rolloverX === null);
  S.cfg = { enabled: true, pct: 20, untilDate: future, rolloverX: 7 };
  t('#129b rollover fuera de las opciones del panel ⇒ null', (await A.getGeneralDepositBonusConfig()).rolloverX === null);
  S.cfg = { enabled: true, pct: 20, untilDate: future, rolloverX: 0 };
  t('#129b rollover 0 = sin rollover (válido)', (await A.getGeneralDepositBonusConfig()).rolloverX === 0);
  S.cfg = { enabled: true, pct: 900, untilDate: future };
  t('% fuera de rango ⇒ el de fábrica', (await A.getGeneralDepositBonusConfig()).pct === 20);

  // ── "va el mayor" ──
  const user = { id: 'u1', username: 'pepe', jugayganaUserId: 7 };
  const base = () => { S.fresh = { id: 'u1', username: 'pepe' }; S.promo = null; S.balance = null; S.balanceHang = false; S.peekThrows = false; S.deviceFree = true; S.notes = []; S.alerts = []; S.txs = []; S.creditCalls = 0; };
  base(); S.cfg = { enabled: false, pct: 20, untilDate: future };
  let p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('apagado ⇒ no gana', p.win === false && p.active === false);
  base(); S.cfg = { enabled: true, pct: 20, capArs: 0, excessPct: 0, untilDate: future };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('sin otros bonos ⇒ gana el general ($2.000)', p.win === true && p.amount === 2000);
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual', agentBonus: 3000 });
  t('bonus del cajero MAYOR ⇒ va el del cajero', p.win === false && p.beat.kind === 'agent');
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual', agentBonus: 2000 });
  t('empate con el cajero ⇒ queda el del cajero', p.win === false);
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual', agentBonus: 500 });
  t('bonus del cajero menor ⇒ va el general en su lugar', p.win === true && p.beat.amount === 500);
  base(); S.fresh = { id: 'u1', username: 'pepe', dailyRoulettePendingPct: 50, dailyRouletteWonAt: new Date() };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('ruleta 50% (con tope 5.000 + 20%) = $3.500 > general ⇒ va la ruleta', p.win === false && p.beat.kind === 'roulette' && p.beat.amount === 3500);
  base(); S.fresh = { id: 'u1', username: 'pepe', dailyRoulettePendingPct: 10, dailyRouletteWonAt: new Date() };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('ruleta 10% ($1.000) < general ⇒ gana el general', p.win === true && p.beat.kind === 'roulette');
  base(); S.fresh = { id: 'u1', username: 'pepe', dailyRoulettePendingPct: 90, dailyRouletteWonAt: new Date(Date.now() - 30 * 3600000) };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('ruleta vencida no cuenta', p.win === true && p.beat.kind === null);
  base(); S.fresh = { id: 'u1', username: 'pepe', storyBonus: { pct: 30, expiresAt: new Date(Date.now() + 3600000) } };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('historia 30% ($3.000) > general ⇒ va la historia', p.win === false && p.beat.kind === 'story');
  base(); S.promo = { percent: 15, applyFromMin: null, applyToMin: null };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('lote 15% ($1.500) < general ⇒ gana el general', p.win === true && p.beat.kind === 'lote' && p.beat.amount === 1500);
  base(); S.promo = { percent: 40, capARS: 0, capExcessPct: 0 };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('lote 40% con tope propio "sin tope" ($4.000) > general ⇒ va el lote', p.win === false && p.beat.amount === 4000);
  base(); S.fresh = { id: 'u1', username: 'pepe', fcmTokenContext: 'standalone', installBonus100Pending: true };
  p = await A._generalBonusPlan(user, 10000, { origin: 'hgcash' });
  t('hgcash: 100% de primera carga con app ($6.000) > general ⇒ va el de la app', p.win === false && p.beat.kind === 'app' && p.beat.amount === 6000);
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('manual: el bono app no compite (no existe en la carga manual)', p.win === true);
  base(); S.fresh = { id: 'u1', username: 'pepe', fcmTokenContext: 'standalone', installBonusClaimed: true };
  p = await A._generalBonusPlan(user, 10000, { origin: 'hgcash' });
  t('hgcash: cupón ya usado y la promo 20% vencida ⇒ gana el general', p.win === true && p.beat.kind === null);
  base(); S.peekThrows = true;
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('no se pueden leer los otros bonos ⇒ NO va el general (queda la cascada de siempre)', p.win === false);

  // ── #268 saldo máximo ──
  base(); S.cfg = { enabled: true, pct: 20, capArs: 0, excessPct: 0, untilDate: future, maxBalanceArs: 500 };
  S.balance = { success: true, balance: 800 };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('saldo $800 ≥ $500 ⇒ sin general + nota', p.win === false && /tenía \$800/.test(p.skippedNote || ''));
  S.balance = { success: true, balance: 499 };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('saldo $499 < $500 ⇒ va el general sin nota', p.win === true && !p.skippedNote && !p.uncheckedNote);
  S.balanceHang = true;
  const t0 = Date.now();
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('JUGAYGANA no responde a tiempo ⇒ va CON el bono y deja aviso', p.win === true && /SIN revisar el saldo/.test(p.uncheckedNote || '') && Date.now() - t0 < 2000);
  S.balanceHang = false; S.balance = { success: false, error: 'html' };
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('saldo ilegible ⇒ va CON el bono y deja aviso', p.win === true && !!p.uncheckedNote);
  S.balance = { success: true, balance: 9999 }; S.cfg.maxBalanceArs = 0;
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual' });
  t('saldo máximo 0 ⇒ no mira el saldo', p.win === true && !p.skippedNote);
  S.cfg.maxBalanceArs = 500;
  p = await A._generalBonusPlan(user, 10000, { origin: 'manual', agentBonus: 5000 });
  t('el saldo solo se mira si el general iba a ganar', p.win === false && !p.skippedNote);

  // ── crédito en JUGAYGANA ──
  const plan = { win: true, amount: 2000, pct: 20, rule: '20% de la carga', beat: { kind: 'lote', amount: 1500 } };
  base(); S.credit = { success: true, data: { transfer_id: 'T1' } };
  let r = await A._applyGeneralBonusOnDeposit({ user, amount: 10000, plan, origin: 'hgcash', depositTxId: 'D1', movementId: 'M1' });
  t('crédito OK ⇒ applied + Transaction general_deposit con el monto del bono', r.applied && r.status === 'applied' && S.txs.length === 1 && S.txs[0].kind === 'general_deposit' && S.txs[0].bonusAmount === 2000 && S.txs[0].depositTxId === 'D1');
  t('se acredita con creditUserBalanceVerified UNA vez, en pesos (×100 lo hace el cliente)', S.creditCalls === 1 && S.creditArgs[0] === 'pepe' && S.creditArgs[1] === 2000 && S.creditArgs[2] === 7);
  t('la nota dice que el otro bono NO se usó', S.notes.some((n) => /NO se usó/.test(n)));
  base(); S.credit = { success: false, ambiguous: true, error: 'timeout' };
  r = await A._applyGeneralBonusOnDeposit({ user, amount: 10000, plan, origin: 'manual', admin: { username: 'caj', role: 'depositor' } });
  t('AMBIGUO ⇒ alerta 🛑, sin reintento ni Transaction', r.status === 'ambiguous' && !r.applied && S.alerts.length === 1 && S.creditCalls === 1 && S.txs.length === 0);
  base(); S.credit = () => Promise.reject(new Error('socket hang up'));
  r = await A._applyGeneralBonusOnDeposit({ user, amount: 10000, plan, origin: 'manual' });
  t('excepción del cliente ⇒ se trata como AMBIGUO', r.status === 'ambiguous' && S.alerts.length === 1 && S.creditCalls === 1);
  base(); S.credit = { success: false, error: 'saldo insuficiente del agente' };
  r = await A._applyGeneralBonusOnDeposit({ user, amount: 10000, plan, origin: 'manual' });
  t('fallo LIMPIO ⇒ failed + nota "aplicalo a mano", sin alerta', r.status === 'failed' && S.alerts.length === 0 && S.notes.some((n) => /NO se pudo acreditar/.test(n)) && S.creditCalls === 1);

  // ── #129b MUDANZA: un usuario MUDADO a jugaygana.io (y el de la vieja EXACTAMENTE igual) ──
  {
    const mud = { id: 'u2', username: 'mudado', jugayganaUserId: 9, platform: 'partner' };
    const old = { id: 'u1', username: 'pepe', jugayganaUserId: 7, platform: 'jugaygana' };
    base(); S.pcfg = null; S.pcfgCalls = 0; S.cfg = { enabled: true, pct: 20, capArs: 0, excessPct: 0, untilDate: future, maxBalanceArs: 500, rolloverX: 5 };
    // de la vieja: no se consulta jugaygana.io; el saldo sale de la fachada; el rollover propio viaja en el plan (la fachada lo ignora en la vieja)
    S.balance = { success: true, balance: 100 };
    let q = await A._generalBonusPlan(old, 10000, { origin: 'manual' });
    t('#129b vieja: gana igual que siempre, sin consultar la config de jugaygana.io', q.win === true && q.amount === 2000 && S.pcfgCalls === 0 && S.balanceAsked === 'pepe' && !q.clipNote && !q.belowMinNote);
    S.balance = null; q = await A._generalBonusPlan(old, 10000, { origin: 'manual' });
    t('#129b vieja: la nota "SIN revisar" es la de siempre (JUGAYGANA)', q.win === true && /\(JUGAYGANA no respondió a tiempo o no informó el saldo\)\. El bono solo corresponde con saldo menor a \$500: si querés, revisalo en JUGAYGANA\.$/.test(q.uncheckedNote || ''));
    // mudado: saldo por la fachada
    S.balance = { success: true, balance: 800, available: 0, platform: 'partner' };
    q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: saldo de jugaygana.io ≥ tope ⇒ sin general + nota', q.win === false && /tenía \$800/.test(q.skippedNote || '') && S.balanceAsked === 'mudado');
    S.balance = { success: true, balance: 0, available: 0, migrating: true, platform: 'migrating' };
    q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b cuenta MUDÁNDOSE: el saldo no es confiable ⇒ va CON el bono y "SIN revisar" (nunca como $0 ni como saldo alto)', q.win === true && !q.skippedNote && /la cuenta se está mudando de plataforma/.test(q.uncheckedNote || ''));
    S.balance = { success: true, balance: 99999, migrating: true };
    q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b cuenta MUDÁNDOSE con "saldo" alto: tampoco se saltea el bono por ese número', q.win === true && !q.skippedNote && !!q.uncheckedNote);
    S.balance = 'reject'; q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: lectura que falla ⇒ va CON el bono y avisa (jugaygana.io)', q.win === true && /jugaygana\.io no respondió/.test(q.uncheckedNote || ''));
    S.balanceHang = true; const tq = Date.now(); q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' }); S.balanceHang = false;
    t('#129b mudado: mismo tope de 3 s en la lectura de saldo', q.win === true && !!q.uncheckedNote && Date.now() - tq < 2000);
    // límites de bono de jugaygana.io (bonus.fixed_min / fixed_max)
    S.balance = { success: true, balance: 10 }; S.pcfg = { bonus: { fixed_min: 3000, fixed_max: 50000, multipliers: [1, 3, 5, 10] } };
    q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: bono menor al mínimo de jugaygana.io ⇒ sin general + nota', q.win === false && q.amount === 0 && /menor al mínimo de bono que acepta jugaygana\.io \(\$3\.000\)/.test(q.belowMinNote || ''));
    q = await A._generalBonusPlan(old, 10000, { origin: 'manual' });
    t('#129b vieja: esos límites NO aplican', q.win === true && q.amount === 2000 && !q.belowMinNote);
    S.pcfg = { bonus: { fixed_min: 100, fixed_max: 1500, multipliers: [1, 3, 5, 10] } };
    q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: bono mayor al máximo ⇒ se recorta al máximo + nota', q.win === true && q.amount === 1500 && /como máximo \$1\.500 de bono/.test(q.clipNote || ''));
    q = await A._generalBonusPlan(mud, 10000, { origin: 'manual', agentBonus: 1800 });
    t('#129b mudado: recortado ya no supera al bonus del cajero ⇒ queda el del cajero', q.win === false && !q.clipNote);
    S.balance = { success: true, balance: 800 }; q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: salteado por saldo ⇒ sin nota de recorte', q.win === false && !!q.skippedNote && !q.clipNote);
    S.pcfg = 'throw'; S.balance = { success: true, balance: 10 }; q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: config de jugaygana.io ilegible ⇒ se manda como está', q.win === true && q.amount === 2000 && !q.clipNote);
    // rollover propio ajustado al permitido
    S.pcfg = { bonus: { fixed_min: 0, fixed_max: 0, multipliers: [10, 20] } }; q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: rollover propio x5 no permitido ⇒ el permitido más cercano hacia arriba (x10)', q.win === true && q.rolloverX === 10);
    S.pcfg = { bonus: { multipliers: [1, 3, 5, 10] } }; q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' });
    t('#129b mudado: rollover propio x5 permitido ⇒ x5', q.rolloverX === 5);
    S.cfg.rolloverX = 0; q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' }); t('#129b rollover propio 0 ⇒ 0 (sin rollover)', q.win === true && q.rolloverX === 0);
    delete S.cfg.rolloverX; q = await A._generalBonusPlan(mud, 10000, { origin: 'manual' }); t('#129b sin rollover propio ⇒ null (decide el flujo bonoAuto)', q.win === true && q.rolloverX === null);
    // usuario sin el campo `platform` (el llamador no lo trajo) ⇒ se lee
    S.fresh = { id: 'u2', username: 'mudado', platform: 'partner' }; S.pcfg = { bonus: { fixed_min: 3000 } };
    q = await A._generalBonusPlan({ id: 'u2', username: 'mudado' }, 10000, { origin: 'manual' });
    t('#129b sin `platform` en el objeto ⇒ se lee del User (mudado: aplica el mínimo)', q.win === false && !!q.belowMinNote);
    S.pcfg = null;
    // crédito: por la fachada, con reference estable, descripción que empieza por el TIPO y el rollover propio
    base(); S.credit = { success: true, platform: 'partner', creditedAs: 'bonus', rolloverApplied: 5, mergedOld: 4000, mergedTotal: 6000, data: {} };
    const planM = { win: true, amount: 2000, pct: 20, rule: '20% de la carga', beat: { kind: null, amount: 0 }, rolloverX: 5 };
    let rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: planM, origin: 'hgcash', depositTxId: 'D9', movementId: 'M9' });
    const op = S.creditArgs[3] || {};
    t('#129b crédito por la fachada: reference estable + rolloverFlow bonoAuto + rollover propio', S.creditCalls === 1 && S.creditArgs[0] === 'mudado' && S.creditArgs[1] === 2000 && op.reference === 'vip-genbono-D9' && op.rolloverFlow === 'bonoAuto' && op.rolloverX === 5);
    t('#129b la descripción empieza por el TIPO en mayúsculas', /^BONO general de carga — 20% \(20% de la carga\) sobre una carga de \$10\.000 \(carga automática\)$/.test(op.description || ''));
    t('#129b UNIFICADO: el monto contable es el PEDIDO, nunca mergedTotal', rr.applied && rr.amount === 2000 && S.txs[0].bonusAmount === 2000 && rr.credit && rr.credit.mergedTotal === 6000);
    t('#129b la Transaction recibe _giftMetaFields(resultado)', S.txs[0].giftMeta && S.txs[0].giftMeta.creditedAs === 'bonus' && S.txs[0].giftMeta.mergedBonus === 4000);
    const realTx = await A._recordAppliedBonusTxReal(S.txs[0]);
    t('#129b _recordAppliedBonusTx guarda creditedAs / mergedBonus en la metadata', realTx && realTx.amount === 2000 && realTx.metadata.source === 'general_deposit_bonus' && realTx.metadata.creditedAs === 'bonus' && realTx.metadata.mergedBonus === 4000 && realTx.metadata.movementId === 'M9');
    base(); S.credit = { success: true, data: { transfer_id: 'T2' } };
    rr = await A._applyGeneralBonusOnDeposit({ user: old, amount: 10000, plan: Object.assign({}, planM, { rolloverX: null }), origin: 'manual', depositTxId: 'D8' });
    t('#129b vieja: sin rollover propio no se manda `rolloverX`; la Transaction no lleva campos de regalo', rr.applied && !('rolloverX' in (S.creditArgs[3] || {})) && JSON.stringify(S.txs[0].giftMeta) === '{}');
    const oldTx = await A._recordAppliedBonusTxReal(S.txs[0]);
    t('#129b vieja: metadata de la Transaction igual que antes', JSON.stringify(Object.keys(oldTx.metadata).sort()) === JSON.stringify(['appliedOnDeposit', 'depositAmount', 'depositTxId', 'label', 'pct', 'source']));
    base(); S.credit = { success: false, code: 'migrating', migrating: true, error: 'La cuenta se está actualizando' };
    rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: planM, origin: 'manual', depositTxId: 'D7' });
    t('#129b `code:migrating` ⇒ fallo común (no se movió nada): nota "aplicalo a mano", sin alerta ni reintento', rr.status === 'failed' && !rr.applied && S.alerts.length === 0 && S.creditCalls === 1 && S.txs.length === 0 && S.notes.some((n) => /NO se pudo acreditar/.test(n)));
    base(); S.credit = { success: false, ambiguous: true, platform: 'partner', error: 'jugaygana.io no confirmó' };
    rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: planM, origin: 'manual', depositTxId: 'D6' });
    t('#129b AMBIGUO en jugaygana.io ⇒ alerta 🛑, sin reintento ni Transaction', rr.status === 'ambiguous' && S.alerts.length === 1 && S.creditCalls === 1 && S.txs.length === 0);
    base(); S.credit = { success: true, duplicate: true, platform: 'partner', creditedAs: 'bonus', rolloverApplied: 5, data: {} };
    rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: planM, origin: 'manual', depositTxId: 'D5' });
    t('#129b `duplicate` (jugaygana.io ya lo tenía con esa reference) ⇒ aplicado, sin volver a pedir', rr.applied && rr.amount === 2000 && S.creditCalls === 1);

    // ── #129d (M2): el plan se armó con el usuario en la VIEJA y la propia carga lo MUDÓ ⇒ los límites de jugaygana.io se aplican al acreditar
    const planOld = { win: true, amount: 2000, pct: 20, rule: '20% de la carga', beat: { kind: null, amount: 0 }, rolloverX: 5, partner: false };
    const wasOld = { id: 'u3', username: 'recienmudado', jugayganaUserId: 11, platform: 'jugaygana' }; // lo que el llamador leyó ANTES de la carga
    base(); S.fresh = { id: 'u3', username: 'recienmudado', platform: 'partner' }; S.pcfg = { bonus: { fixed_min: 3000 } }; S.credit = { success: true, platform: 'partner', data: {} };
    rr = await A._applyGeneralBonusOnDeposit({ user: wasOld, amount: 10000, plan: planOld, origin: 'manual', depositTxId: 'DM1' });
    t('#129d M2 mudado POR la carga + bono menor al mínimo de jugaygana.io ⇒ no se acredita, nota interna, sin alerta', !rr.applied && rr.status === 'failed' && S.creditCalls === 0 && S.alerts.length === 0 && S.notes.some((n) => /se mudó a jugaygana\.io con esta carga/.test(n) && /mínimo/.test(n)));
    base(); S.fresh = { id: 'u3', username: 'recienmudado', platform: 'partner' }; S.pcfg = { bonus: { fixed_min: 0, fixed_max: 1500, multipliers: [10, 20] } }; S.credit = { success: true, platform: 'partner', data: {} };
    rr = await A._applyGeneralBonusOnDeposit({ user: wasOld, amount: 10000, plan: planOld, origin: 'manual', depositTxId: 'DM2' });
    t('#129d M2 mudado POR la carga + bono mayor al máximo ⇒ se recorta al máximo (monto contable = lo acreditado) y avisa', rr.applied && rr.amount === 1500 && S.creditArgs[1] === 1500 && S.txs[0].bonusAmount === 1500 && S.notes.some((n) => /máximo de bono/.test(n)));
    t('#129d M2 el rollover propio se ajusta al permitido por jugaygana.io (x5 → x10)', (S.creditArgs[3] || {}).rolloverX === 10);
    base(); S.fresh = { id: 'u3', username: 'recienmudado', platform: 'partner' }; S.pcfg = 'throw'; S.credit = { success: true, platform: 'partner', data: {} };
    rr = await A._applyGeneralBonusOnDeposit({ user: wasOld, amount: 10000, plan: planOld, origin: 'manual', depositTxId: 'DM3' });
    t('#129d M2 config de jugaygana.io ilegible ⇒ se manda como está (igual que el plan)', rr.applied && rr.amount === 2000 && (S.creditArgs[3] || {}).rolloverX === 5);
    base(); S.fresh = { id: 'u1', username: 'pepe', platform: 'jugaygana' }; S.pcfg = { bonus: { fixed_min: 3000, fixed_max: 1500 } }; S.pcfgCalls = 0; S.credit = { success: true, data: {} };
    rr = await A._applyGeneralBonusOnDeposit({ user: old, amount: 10000, plan: planOld, origin: 'manual', depositTxId: 'DM4' });
    t('#129d M2 sigue en la VIEJA ⇒ nada cambia (ni se consulta la config de jugaygana.io)', rr.applied && rr.amount === 2000 && S.pcfgCalls === 0);
    base(); S.fresh = { id: 'u2', username: 'mudado', platform: 'partner' }; S.pcfgCalls = 0; S.credit = { success: true, platform: 'partner', data: {} };
    rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: Object.assign({}, planOld, { partner: true }), origin: 'manual', depositTxId: 'DM5' });
    t('#129d M2 plan armado ya como mudado ⇒ no se ajusta dos veces', rr.applied && rr.amount === 2000 && S.pcfgCalls === 0);
    S.pcfg = null;
    // ── #129d (B6): rastro durable en la Transaction de la carga + reference en la alerta
    base(); S.traces = []; S.credit = { success: false, ambiguous: true, platform: 'partner', error: 'jugaygana.io no confirmó' };
    rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: Object.assign({}, planM, { partner: true }), origin: 'hgcash', depositTxId: 'DB6', movementId: 'MB6' });
    let tr = S.traces[0] && S.traces[0].u.$set['metadata.generalBonus'];
    t('#129d B6 AMBIGUO ⇒ metadata.generalBonus { status, amount, reference } en la carga', rr.status === 'ambiguous' && S.traces.length === 1 && S.traces[0].f.id === 'DB6' && tr.status === 'ambiguous' && tr.amount === 2000 && tr.reference === 'vip-genbono-DB6');
    t('#129d B6 la alerta lleva la reference y la plataforma', S.alerts.length === 1 && /ref vip-genbono-DB6/.test(S.alerts[0].c) && S.alerts[0].pf === 'partner');
    base(); S.traces = []; S.credit = { success: false, error: 'rechazado' };
    rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: Object.assign({}, planM, { partner: true }), origin: 'hgcash', depositTxId: 'DB7', movementId: 'MB7' });
    tr = S.traces[0] && S.traces[0].u.$set['metadata.generalBonus'];
    t('#129d B6 fallo LIMPIO ⇒ rastro `failed` en la carga', rr.status === 'failed' && tr && tr.status === 'failed' && tr.amount === 2000);
    // ── #129d (B2): en la carga por banco la reference sale de la llave de la transferencia, no del id de la corrida
    base(); S.credit = { success: true, platform: 'partner', data: {} };
    rr = await A._applyGeneralBonusOnDeposit({ user: mud, amount: 10000, plan: Object.assign({}, planM, { partner: true }), origin: 'hgcash', depositTxId: 'uuid-de-esta-corrida', movementId: 'MB2', refBase: 'hg-a1-MB2' });
    t('#129d B2 reference estable por transferencia (`refBase`)', (S.creditArgs[3] || {}).reference === 'vip-genbono-hg-a1-MB2');
  }

  // ── enganche en los llamadores (estático) ──
  const dI = src.indexOf("app.post('/api/admin/deposit'");
  const dep = src.slice(dI, src.indexOf("app.get('/api/admin/balance/:username'", dI));
  t('manual: el plan se decide ANTES de la carga', dep.indexOf('_generalBonusPlan(') > 0 && dep.indexOf('_generalBonusPlan(') < dep.indexOf('plat.depositToUser(') && dep.indexOf('plat.depositToUser(') > 0 && !dep.includes('jugaygana.depositToUser('));
  t('manual: el general reemplaza al bonus menor del cajero (no se cargan los dos)', /if \(_gbWin && bonusRequested\) \{[\s\S]{0,300}bonus = 0; bonusRequested = false;/.test(dep) && dep.indexOf('if (_gbWin && bonusRequested)') < dep.indexOf('plat.creditUserBalance(') && dep.indexOf('plat.creditUserBalance(') > 0 && !dep.includes('jugaygana.creditUserBalance('));
  t('manual: ruleta / historia / lote NO corren si ganó el general', /if \(!bonusRequested && !_gbWin\) \{\s*try \{\s*const _rCtx/.test(dep) && dep.includes('if (!bonusRequested && !_gbWin && !_rouletteBusy && !_autoBonusAmbiguous) {') && dep.includes('if (!bonusRequested && !_gbWin && !_rouletteBusy && !_storyBusy && !_autoBonusAmbiguous) {')); // #129d (B1): la condición sumó `!_autoBonusAmbiguous` (más estricta)
  t('#129d B1 manual: un % de ruleta / historia AMBIGUO frena los bonos automáticos siguientes', /else if \(_rRes && _rRes\.status === 'ambiguous'\) \{\s*_autoBonusAmbiguous = 'roulette';/.test(dep) && /else if \(_sRes && _sRes\.status === 'ambiguous'\) \{\s*_autoBonusAmbiguous = 'story';/.test(dep));
  t('manual: el general no gasta la promo, la ruleta, la historia ni el fueguito', dep.includes('!_loteClaim && !_rouletteClaim && !_storyClaim && !_generalClaim) {\n        try {\n          await PromoBonus.findOneAndUpdate(') && dep.includes('bonusActuallyApplied && !_loteClaim && !_rouletteClaim && !_storyClaim && !_generalClaim) {'));
  t('manual: no se duplica la Transaction del bono (general ni historia)', dep.includes('bonusJgResult?.success && !_loteClaim && !_rouletteClaim && !_storyClaim && !_generalClaim'));
  t('manual: el toast "reintentá el bonus" solo con fallo LIMPIO del general', dep.includes("_gbReplacedAgent > 0 && _generalStatus === 'failed'"));
  t('manual: el aviso "sin general por saldo" sale aunque vaya otro bono', /if \(_gbPlan && _gbPlan\.skippedNote\) _emitAdminOnlyChatNote/.test(dep));
  const hI = src.indexOf('async function hgcashAutoCarga(');
  const hg = src.slice(hI, src.indexOf('\nasync function ', hI + 10));
  t('hgcash: el plan se decide ANTES de la carga y después del candado de la transferencia', hg.indexOf('_generalBonusPlan(') > hg.indexOf('HgcashCharge.create(') && hg.indexOf('_generalBonusPlan(') < hg.indexOf('plat.depositToUser(') && hg.indexOf('plat.depositToUser(') > 0 && !hg.includes('jugaygana.depositToUser('));
  t('hgcash: con el general NO se llama al bono app', /if \(!_hgGbWin\) \{\s*try \{ appBonus = await _hgcashApplyAppBonus/.test(hg));
  t('hgcash: con el general (aplicado o no) se bloquea el resto de la cascada', /blockOthers: true \}\s*: \{ applied: false, amount: 0, pct: 0, kind: null, blockOthers: true \}/.test(hg) && hg.includes('if (!appBonus.applied && !appBonus.blockOthers) { // #127'));
  t('hgcash: el general se aplica DESPUÉS de dejar la carga acreditada', hg.indexOf('charged = true') < hg.indexOf('_applyGeneralBonusOnDeposit('));
  t('los dos llamadores avisan cuando el bono salió sin revisar el saldo', (src.match(/uncheckedNote\)/g) || []).length >= 2);
  const _toMs = /const GENERAL_BONUS_BALANCE_TIMEOUT_MS = (\d+)/.exec(src);
  t('#268 el tope de espera de la revisión de saldo no pasa de 3 s', !!_toMs && Number(_toMs[1]) <= 3000);
  t('el POST es solo del admin general', /app\.post\('\/api\/admin\/general-deposit-bonus'[\s\S]{0,200}req\.user\.role !== 'admin'/.test(src));
  t('el POST exige fecha y limita a 3 meses y el tope', /obligatorio para activarlo/.test(src) && /92 \* 24 \* 3600 \* 1000/.test(src) && /capArs > 100000000\) return res\.status\(400\)/.test(src));
  t('las rutas van DESPUÉS de authMiddleware (TDZ)', src.indexOf("app.get('/api/admin/general-deposit-bonus'") > src.indexOf('const authMiddleware = '));
  t('los textos al cliente son comandos /sys_* sembrados', (src.match(/name: '\/sys_deposit_general_bonus'/g) || []).length === 1 && (src.match(/name: '\/sys_general_bonus_late'/g) || []).length === 1);
  // ── #127b correcciones de la auditoría ──
  t('#127b manual: el bono de HISTORIA no consume el premio del fueguito', /bonusActuallyApplied && !_loteClaim && !_rouletteClaim && !_storyClaim && !_generalClaim\) \{[^\n]*\n\s*try \{\n\s*const fireClear = await FireStreak\.updateOne/.test(dep));
  t('#127b manual: la respuesta informa el estado del general y el bonus reemplazado', dep.includes("generalBonusStatus: _generalClaim ? 'applied' : (_generalBusy ? 'pending'") && dep.includes('replacedAgentBonus: _gbReplacedAgent > 0 ? _gbReplacedAgent : 0'));
  const pI = src.indexOf("app.post('/api/admin/general-deposit-bonus'");
  const post = src.slice(pI, src.indexOf('\napp.', pI + 10));
  t('#127b POST: APAGAR se guarda ANTES de validar % / tope (nunca falla por un valor fuera de rango)',
    post.indexOf('if (b.enabled !== true) {') > 0 && post.indexOf('if (b.enabled !== true) {') < post.indexOf("El % del bono tiene que estar") &&
    /if \(b\.enabled !== true\) \{[\s\S]{0,200}getGeneralDepositBonusConfig\(\);\s*await setConfig\('generalDepositBonus', \{ enabled: false, pct: cur\.pct, capArs: cur\.capArs, excessPct: cur\.excessPct/.test(post) &&
    post.indexOf("if (req.user.role !== 'admin')") < post.indexOf('if (b.enabled !== true) {'));
  const adm = fs.readFileSync(path.join(__dirname, '..', 'public', 'adminprivado2026', 'admin.js'), 'utf8');
  const dpI = adm.indexOf("fetch(`${API_URL}/api/admin/deposit`");
  const dpBlk = adm.slice(dpI, adm.indexOf("hideModal('depositModal')", dpI));
  t('#127b panel: el toast de la carga usa el bono REAL (data.generalBonus) y no afirma el tipeado si el general sigue pendiente',
    dpBlk.includes('data.generalBonus && Number(data.generalBonus.amount) > 0') && dpBlk.includes('formatMoney(amount + _gAmt)') &&
    /_gbSt === 'pending' \|\| _gbSt === 'ambiguous' \|\| _gbSt === 'unknown'/.test(dpBlk) &&
    dpBlk.indexOf('data.generalBonus &&') < dpBlk.indexOf('formatMoney(amount + bonus)') && dpBlk.indexOf("_gbSt === 'failed'") < dpBlk.indexOf('formatMoney(amount + bonus)'));
  const gbL = adm.slice(adm.indexOf('async function loadGeneralDepositBonusCfg'), adm.indexOf('async function saveGeneralDepositBonusCfg'));
  t('#127b panel: la card del bono general queda en SOLO LECTURA para quien no es admin general',
    /const ro = currentAdmin\?\.role !== 'admin';/.test(gbL) && gbL.includes("el.disabled = ro") && gbL.includes("sb.style.display = ro ? 'none' : ''") &&
    /async function saveGeneralDepositBonusCfg\(\) \{\s*if \(currentAdmin\?\.role !== 'admin'\)/.test(adm));
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'adminprivado2026', 'index.html'), 'utf8');
  t('#127b panel: el botón de guardar y la nota de solo lectura existen en el HTML', html.includes('id="gbSaveBtn"') && html.includes('id="gbReadOnlyNote"'));

  // #127b hgcash: un bono app AMBIGUO frena la cascada (blockOthers) — se corre la función real con dobles.
  {
    const H = { credit: null, creditCalls: 0, alerts: [], notes: [], updates: 0, txs: 0, txThrows: false };
    const hctx = {
      console, Date, Math, Number, String, Object, Promise,
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)),
      logger: { info() {}, warn() {}, error() {} },
      HGCASH_APP_BONUS_DEFAULTS: {}, HGCASH_APP_BONUS_SKIP_BALANCE_ARS: 5000,
      HGCASH_APP_BONUS_20_UNTIL: new Date('2026-08-31T23:59:59.999-03:00'),
      getHgcashAppBonusConfig: async () => ({ firstEnabled: true, firstPct: 100, firstCapARS: 5000, firstExcessPct: 20, allEnabled: false, allPct: 20 }),
      _rouletteHasAppInstalled: () => true,
      _installBonusDeviceFree: async () => false,
      _hgcashFirstBonusAmount: (a) => Math.min(a, 5000),
      User: { findOneAndUpdate: async () => ({ id: 'u1' }), updateOne: async () => { H.updates++; } },
      Transaction: { create: async () => { if (H.txThrows) throw new Error('mongo caído'); H.txs++; } },
      uuidv4: () => 'id',
      plat: { creditUserBalanceVerified: async () => { H.creditCalls++; return typeof H.credit === 'function' ? H.credit() : H.credit; } }, // #129: por la fachada
      _giftMetaFields: () => ({}), // #129: marca de jugaygana.io en la Transaction (vacía para la JUGAYGANA vieja)
      jugaygana: { errToString: (e) => String(e) },
      _alertMoneyAmbiguous: async (...a) => { H.alerts.push(a); },
      _emitAdminOnlyChatNote: async (u, n, txt) => { H.notes.push(txt); }
    };
    vm.createContext(hctx);
    vm.runInContext(cut('_hgcashApplyAppBonus') + '\nthis.fn = _hgcashApplyAppBonus;', hctx);
    const hu = { id: 'u1', username: 'pepe', jugayganaUserId: 1 };
    const reset = (c) => { H.credit = c; H.creditCalls = 0; H.alerts = []; H.notes = []; H.updates = 0; H.txs = 0; H.txThrows = false; };
    reset({ success: false, ambiguous: true, error: 'timeout' });
    let hr = await hctx.fn(hu, 3000, null);
    t('#127b hgcash: bono app AMBIGUO ⇒ blockOthers + alerta 🛑, sin reintento y sin devolver el cupón',
      hr.applied === false && hr.blockOthers === true && H.alerts.length === 1 && H.creditCalls === 1 && H.updates === 0);
    reset(() => Promise.reject(new Error('socket hang up')));
    hr = await hctx.fn(hu, 3000, null);
    t('#127b hgcash: excepción del cliente en el bono app ⇒ AMBIGUO ⇒ blockOthers', hr.blockOthers === true && H.alerts.length === 1 && H.creditCalls === 1);
    reset({ success: true, data: { transfer_id: 't1' } }); H.txThrows = true;
    hr = await hctx.fn(hu, 3000, null);
    t('#127b hgcash: excepción DESPUÉS de acreditar el bono app ⇒ blockOthers (no se suma otro bono)', hr.applied === false && hr.blockOthers === true && H.creditCalls === 1);
    reset({ success: false, error: 'rechazado' });
    hr = await hctx.fn(hu, 3000, null);
    t('#127b hgcash: fallo LIMPIO del bono app ⇒ sin blockOthers (sigue la cascada) y el cupón vuelve', !hr.blockOthers && hr.applied === false && H.updates === 1 && H.alerts.length === 0);
    reset({ success: true, data: { transfer_id: 't2' } });
    hr = await hctx.fn(hu, 3000, null);
    t('#127b hgcash: bono app OK ⇒ applied', hr.applied === true && hr.amount === 3000 && H.txs === 1);
  }
  const hgC = hg.slice(hg.indexOf('try { appBonus = await _hgcashApplyAppBonus'));
  t('#127b hgcash: ruleta e historia miran blockOthers y el lote también', (hgC.match(/if \(!appBonus\.applied && !appBonus\.blockOthers\)/g) || []).length >= 2 && hgC.includes('(appBonus.applied || appBonus.blockOthers) ? { claimed: false }'));

  const dups = (src.match(/^(async )?function [A-Za-z0-9_$]+/gm) || []).map((s) => s.split(' ').pop());
  t('ninguna función declarada dos veces en server.js', new Set(dups).size === dups.length);

  console.log(`\n${bad ? '❌' : '✅'} bono general: ${ok} OK, ${bad} con error`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('💥', e); process.exit(1); });
