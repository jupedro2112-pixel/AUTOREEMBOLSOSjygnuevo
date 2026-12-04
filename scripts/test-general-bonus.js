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
  jugayganaMovements: { getUserBalance: () => (S.balanceHang ? new Promise(() => {}) : Promise.resolve(S.balance)) },
  jugaygana: {
    creditUserBalanceVerified: (...a) => { S.creditCalls++; S.creditArgs = a; return typeof S.credit === 'function' ? S.credit() : Promise.resolve(S.credit); },
    errToString: (e) => String(e && e.message ? e.message : e)
  },
  _recordAppliedBonusTx: async (o) => { S.txs.push(o); return { id: 'tx' }; },
  _emitAdminOnlyChatNote: async (uid, un, txt) => { S.notes.push(txt); },
  _alertMoneyAmbiguous: async (c, uid, un, amt) => { S.alerts.push({ c, amt }); }
};
vm.createContext(ctx);
const constM = /const GENERAL_DEPOSIT_BONUS_DEFAULT = (\{[^\n]*\});/.exec(src);
t('existe GENERAL_DEPOSIT_BONUS_DEFAULT', !!constM);
vm.runInContext('const GENERAL_BONUS_BALANCE_TIMEOUT_MS = 3000;\nconst GENERAL_DEPOSIT_BONUS_DEFAULT = ' + constM[1] + ';\n' +
  ['_generalBonusUntilMs', 'getGeneralDepositBonusConfig', '_generalBonusAmount', '_generalBonusRuleText', '_peekAutoBonusCompetitor',
    '_generalBonusPlan', '_applyGeneralBonusOnDeposit', '_loteCfgFor', '_loteBonusAmount', '_hgcashFirstBonusAmount', '_argMinuteOfDay',
    '_inDailyWindow', '_rouletteHasAppInstalled'].map(cut).join('\n') +
  '\nthis.api = { _generalBonusUntilMs, getGeneralDepositBonusConfig, _generalBonusAmount, _peekAutoBonusCompetitor, _generalBonusPlan, _applyGeneralBonusOnDeposit, GENERAL_DEPOSIT_BONUS_DEFAULT };', ctx);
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
  t('no hay rollover en JUGAYGANA (el campo no existe en la config)', !('rolloverX' in c));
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

  // ── enganche en los llamadores (estático) ──
  const dI = src.indexOf("app.post('/api/admin/deposit'");
  const dep = src.slice(dI, src.indexOf("app.get('/api/admin/balance/:username'", dI));
  t('manual: el plan se decide ANTES de la carga', dep.indexOf('_generalBonusPlan(') > 0 && dep.indexOf('_generalBonusPlan(') < dep.indexOf('jugaygana.depositToUser('));
  t('manual: el general reemplaza al bonus menor del cajero (no se cargan los dos)', /if \(_gbWin && bonusRequested\) \{[\s\S]{0,300}bonus = 0; bonusRequested = false;/.test(dep) && dep.indexOf('if (_gbWin && bonusRequested)') < dep.indexOf('jugaygana.creditUserBalance('));
  t('manual: ruleta / historia / lote NO corren si ganó el general', /if \(!bonusRequested && !_gbWin\) \{\s*try \{\s*const _rCtx/.test(dep) && dep.includes('if (!bonusRequested && !_gbWin && !_rouletteBusy) {') && dep.includes('if (!bonusRequested && !_gbWin && !_rouletteBusy && !_storyBusy) {'));
  t('manual: el general no gasta la promo, la ruleta, la historia ni el fueguito', dep.includes('!_loteClaim && !_rouletteClaim && !_storyClaim && !_generalClaim) {\n        try {\n          await PromoBonus.findOneAndUpdate(') && dep.includes('bonusActuallyApplied && !_loteClaim && !_rouletteClaim && !_storyClaim && !_generalClaim) {'));
  t('manual: no se duplica la Transaction del bono (general ni historia)', dep.includes('bonusJgResult?.success && !_loteClaim && !_rouletteClaim && !_storyClaim && !_generalClaim'));
  t('manual: el toast "reintentá el bonus" solo con fallo LIMPIO del general', dep.includes("_gbReplacedAgent > 0 && _generalStatus === 'failed'"));
  t('manual: el aviso "sin general por saldo" sale aunque vaya otro bono', /if \(_gbPlan && _gbPlan\.skippedNote\) _emitAdminOnlyChatNote/.test(dep));
  const hI = src.indexOf('async function hgcashAutoCarga(');
  const hg = src.slice(hI, src.indexOf('\nasync function ', hI + 10));
  t('hgcash: el plan se decide ANTES de la carga y después del candado de la transferencia', hg.indexOf('_generalBonusPlan(') > hg.indexOf('HgcashCharge.create(') && hg.indexOf('_generalBonusPlan(') < hg.indexOf('jugaygana.depositToUser('));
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
      jugaygana: { creditUserBalanceVerified: async () => { H.creditCalls++; return typeof H.credit === 'function' ? H.credit() : H.credit; }, errToString: (e) => String(e) },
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
