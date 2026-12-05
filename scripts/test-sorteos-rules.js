// #128 (réplica #271 de BUFFALOGIROX, adaptada a JUGAYGANA): reglas puras de los sorteos (puntos con techo diario, constancia, tickets, hitos, sorteo por semilla). node scripts/test-sorteos-rules.js
const R = require('../src/services/sorteos'); const assert = require('assert');
const cfg = R.normalize(null); const m = cfg.mensual, g = cfg.gran;
assert.strictEqual(cfg.requirements.phone, true); assert.strictEqual(m.prizes[0].mode, 'tickets'); assert.strictEqual(m.prizes[1].mode, 'ranking');
// constante: 30 días × $5.000 cargados y $20.000 apostados por día
const days = {}; for (let i = 1; i <= 30; i++) days['2026-11-' + String(i).padStart(2, '0')] = { wag: 20000, dep: 5000 };
const c = R.computePoints(m, { days, depositTotal: 150000, bonusGranted: 0, deposits: 30 });
assert.strictEqual(c.basePts, 600, '20 pts × 30 días'); assert.strictEqual(c.dayPts, 300); assert.ok(c.weekPts >= 200, 'semanas activas: ' + c.weekPts); assert.strictEqual(c.tickets.play, 0, '20 pts/día < 50 ⇒ sin tickets de juego');
assert.strictEqual(c.tickets.days, 30); assert.strictEqual(c.tickets.milestones, 3, '10 cargas ⇒ +3'); assert.strictEqual(c.tickets.total, 33);
// ballena: 1 noche de $3.000.000 apostados, 1 carga
const w = R.computePoints(m, { days: { '2026-11-10': { wag: 3000000, dep: 500000 } }, depositTotal: 500000, bonusGranted: 0, deposits: 1 });
assert.strictEqual(w.basePts, 300, 'techo diario $300.000'); assert.strictEqual(w.tickets.play, 6, 'máx 6 tickets/día'); assert.strictEqual(w.tickets.total, 7);
assert.ok(c.points > w.points, 'la constancia gana al pico: ' + c.points + ' vs ' + w.points);
// bonos no suman (realShare)
const b = R.computePoints(m, { days: { '2026-11-10': { wag: 100000, dep: 100000 } }, depositTotal: 100000, bonusGranted: 50000, deposits: 1 });
assert.strictEqual(b.realShare, 0.667); assert.strictEqual(b.basePts, 66);
// gran: hitos y racha de 4 semanas
const gd = {}; for (let i = 1; i <= 28; i++) gd['2026-12-' + String(i).padStart(2, '0')] = { wag: 60000, dep: i % 2 ? 10000 : 0 };
const gg = R.computePoints(g, { days: gd, depositTotal: 140000, bonusGranted: 0, deposits: 14, missionWeeks: 2, weeksElapsed: 4 });
assert.strictEqual(gg.streakWeeks, 4, 'racha: ' + JSON.stringify(gg)); assert.deepStrictEqual(gg.tickets.got, { firstDeposit: 1, tenDeposits: 5, fourWeeks: 5 }); assert.strictEqual(gg.tickets.play, 28, '60 pts/día ⇒ 1 ticket/día'); assert.strictEqual(gg.missionPts, 0, '#271: sin misiones en esta app');
// sorteo por semilla: determinista, en rango, salto al siguiente
const seed = R.newSeed(); assert.strictEqual(R.commitHash(seed).length, 64);
const n1 = R.drawNumber(seed, 'mensual:2026-11:main', 20000); assert.ok(n1 >= 1 && n1 <= 20000); assert.strictEqual(R.drawNumber(seed, 'mensual:2026-11:main', 20000), n1);
assert.strictEqual(R.drawNumber(seed, 'mensual:2026-11:main', 20000, 1), (n1 % 20000) + 1); assert.notStrictEqual(R.drawNumber(seed, 'otro', 20000), n1 === 1 ? 2 : 1, 'distinto sorteo');
assert.strictEqual(R.drawNumber(seed, 'x', 0), 0); assert.strictEqual(R.drawNumber('a', 'b', 1), 1);
// quincenales dentro del período
const p = R.periodOf(g, new Date('2026-12-20T15:00:00Z')); const mids = R.midDrawDates(g, p, new Date('2026-12-20T15:00:00Z'));
assert.strictEqual(mids.length, 3); assert.strictEqual(mids[0].status, 'due'); assert.strictEqual(mids[1].status, 'soon');
// bases
const t = R.terms(cfg, 'gran', new Date('2026-12-20T15:00:00Z')); const all = t.map((x) => x.t + ' ' + x.d).join('\n');
for (const s of ['Tickets (1° premio)', 'se SORTEA entre todos los tickets', 'Sorteos quincenales', 'sha256', 'celular verificado', 'misma chance', '48 h después', '$300.000 por día', '+5 por 4 semanas seguidas']) assert.ok(all.includes(s), 'bases: ' + s);
assert.ok(!/undefined|NaN/.test(all));
const rt = R.rulesText(m); assert.ok(rt.pts.includes('1 punto por cada $1.000') && rt.tickets.includes('+3 por 10 cargas'));
// #271: llaves, reference FIJA por premio (idempotencia del pago), bases sin la marca de otra app, explicación de Soporte
assert.strictEqual(R.drawKey('mensual', '2026-11', 'main'), 'mensual:2026-11:main'); assert.strictEqual(R.drawKey('gran', 'P', 'mid', '2026-12-15'), 'gran:P:mid:2026-12-15');
assert.strictEqual(R.extraKey('mensual', '2026-11'), 'mensual:2026-11');
const r1 = R.prizeRef('mensual', '2026-12', 'extra', null, 'u-1'); assert.strictEqual(r1, R.prizeRef('mensual', '2026-12', 'extra', null, 'u-1'), 'misma reference al reintentar');
assert.ok(/^vip-srt-/.test(r1)); assert.notStrictEqual(r1, R.prizeRef('mensual', '2026-12', 'extra', null, 'u-2')); assert.notStrictEqual(r1, R.prizeRef('mensual', '2027-01', 'extra', null, 'u-1'));
assert.notStrictEqual(R.prizeRef('gran', 'P', 'mid', '2026-12-15', 'u'), R.prizeRef('gran', 'P', 'mid', '2026-12-31', 'u'));
const tb = R.terms(cfg, 'mensual', new Date('2026-12-20T15:00:00Z'), 'MiSala').map((x) => x.t + ' ' + x.d).join('\n');
assert.ok(!/PICA|Telegram/i.test(tb), 'bases sin PICA ROJA ni Telegram'); assert.ok(!/undefined|NaN/.test(tb));
assert.strictEqual(R.normalize({ payout: { rolloverX: 999 } }).payout, undefined, 'JUGAYGANA no tiene rollover: el campo no existe'); assert.strictEqual(R.normalize({}).nudge.enabled, true);
assert.strictEqual(R.normalize({}).requirements.telegram, false, 'Comunidad apagada de fábrica'); assert.strictEqual(R.normalize({ requirements: { telegram: true } }).requirements.telegram, true, '#128b: el requisito Comunidad se puede prender (usa el link de la sección Comunidad)'); assert.strictEqual(R.normalize({ requirements: { telegram: 'si' } }).requirements.telegram, false);
{ const on = R.normalize({ requirements: { telegram: true } }); assert.ok(/Comunidad/.test(R.terms(on, 'mensual', new Date('2026-12-15T15:00:00Z'), 'VIPCARGAS').map((x) => x.d).join(' ')) && /Comunidad/.test(R.explainVars(on, new Date('2026-12-15T15:00:00Z')).requisitos), 'con el requisito prendido las Bases lo dicen'); }
// #128b: tiempos coherentes — la huella automática sale entre FREEZE_H y FINAL_WAIT_H después del cierre, y la semilla (revealAt) siempre >= 12 h después
{ assert.strictEqual(R.FINAL_WAIT_H, 24); for (const h of [0, 12, 23]) { const s0 = Object.assign({}, R.normalize({}).mensual, { publishHour: h }); const p0 = R.periodOfKey(s0, '2026-12', new Date('2027-01-05T00:00:00Z')); assert.ok(p0.revealAt.getTime() >= p0.end.getTime() + (R.FINAL_WAIT_H + R.MIN_GAP_H) * 3600000, 'revealAt >= cierre + 24 h + 12 h (hora ' + h + ')'); }
  const tt0 = R.terms(R.normalize({}), 'mensual', new Date('2026-12-15T15:00:00Z'), 'VIPCARGAS').map((x) => x.d).join(' '); assert.ok(/entre 6 y 24 h después del cierre/.test(tt0), 'las Bases dicen cuándo sale la huella de verdad'); }
const ev = R.explainVars(cfg, new Date('2026-12-20T15:00:00Z')); for (const k of ['puntos', 'tickets', 'mensual', 'gran', 'requisitos', 'pago', 'extra']) assert.ok(typeof ev[k] === 'string' && !/undefined|NaN/.test(ev[k]), 'explainVars.' + k);
// #271b: tiempos y reglas de publicar / revelar (sin adelantar), ganador uniforme sobre la lista, mes anterior del mensual
{ const mm = R.normalize({}).mensual; const now0 = new Date('2026-12-15T15:00:00Z'); const pc = R.periodOf(mm, now0);
  assert.ok(/no cerró/.test(R.commitBlock(mm, pc, 'main', null, now0)), 'en curso: no se publica');
  const pd = R.periodOfKey(mm, '2026-11', now0); assert.strictEqual(pd.status, 'closed'); assert.strictEqual(R.prevPeriod(mm, now0).periodKey, '2026-11');
  assert.strictEqual(R.prevPeriod(Object.assign({}, mm, { startMonth: '2026-12' }), now0), null, 'antes del inicio del programa no hay mes anterior');
  assert.ok(/6 h/.test(R.commitBlock(mm, pd, 'main', null, new Date(pd.end.getTime() + 3600000))), 'huella a +6 h');
  assert.strictEqual(R.commitBlock(mm, pd, 'main', null, new Date(pd.end.getTime() + 6 * 3600000 + 1000)), null);
  const d0 = { seedHash: 'x', committedAt: new Date(pd.end.getTime() + 6 * 3600000).toISOString() };
  assert.ok(/12 h/.test(R.revealBlock(d0, pd, 'main', null, new Date(pd.end.getTime() + 7 * 3600000))));
  assert.ok(/se revela desde/.test(R.revealBlock(d0, pd, 'main', null, new Date(pd.publishAt.getTime() + 47 * 3600000))));
  assert.strictEqual(R.revealBlock(d0, pd, 'main', null, new Date(pd.revealAt.getTime() + 1000)), null); assert.strictEqual(pd.revealAt - pd.publishAt, R.REVEAL_H * 3600000);
  assert.ok(R.revealBlock(null, pd, 'main', null, now0), 'sin huella no se revela');
  const g0 = R.normalize({}).gran; const pg = R.periodOf(g0, now0); const dm = { seedHash: 'x', committedAt: '2026-12-15T03:30:00Z' };
  assert.strictEqual(R.commitBlock(g0, pg, 'mid', '2026-12-31', now0).includes('no llegó'), true); assert.strictEqual(R.commitBlock(g0, pg, 'mid', '2026-12-15', now0), null);
  assert.ok(R.revealBlock(dm, pg, 'mid', '2026-12-15', new Date('2026-12-15T22:00:00Z')), '19 h: todavía no'); assert.strictEqual(R.revealBlock(dm, pg, 'mid', '2026-12-15', new Date('2026-12-15T23:30:00Z')), null);
  const cnt = [0, 0, 0, 0]; for (let i = 0; i < 4000; i++) cnt[R.drawIndex('s' + i, 'k', 4)]++; assert.ok(cnt.every((c) => c > 850 && c < 1150), 'uniforme: ' + cnt);
  assert.strictEqual(R.drawIndex('s', 'k', 0), -1); assert.strictEqual(R.listHash([1, 2]), R.listHash([1, 2])); assert.notStrictEqual(R.listHash([1, 2]), R.listHash([2, 1])); }
// #271c M1: la mezcla del SORTEO EXTRA NO se puede calcular con la huella pública (sha256(semilla)): usa otro dominio.
{ const crypto = require('crypto'); const L = Array.from({ length: 50 }, (_, i) => ['id' + i, 'user' + i]); let diff = 0;
  const v1 = (list, h0) => { const arr = list.slice(); let h = h0; for (let i = arr.length - 1; i > 0; i--) { if (i % 8 === 7) h = crypto.createHash('sha256').update(h).digest(); const j = h.readUInt32BE((i % 8) * 4) % (i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
  for (let k = 0; k < 20; k++) { const seed = R.newSeed(); const pub = Buffer.from(R.commitHash(seed), 'hex'); const real = R.extraShuffle(L, seed, 'mensual:2026-12');
    assert.deepStrictEqual(real, R.extraShuffle(L, seed, 'mensual:2026-12'), 'determinista'); assert.strictEqual(real.length, 50);
    if (JSON.stringify(v1(L, pub).slice(0, 10)) !== JSON.stringify(real.slice(0, 10))) diff++; }
  assert.strictEqual(diff, 20, 'con la huella sola no salen los ganadores'); assert.notStrictEqual(R.idHash('u1'), R.idHash('u2')); assert.strictEqual(R.idHash('u1').length, 16);
  assert.strictEqual(R.normalize({ mensual: { publishHour: 0 } }).mensual.publishHour, 0); assert.strictEqual(R.normalize({ mensual: { publishHour: 24 } }).mensual.publishHour, 12);
  const pm = R.periodOfKey(R.normalize({ mensual: { publishHour: 0 } }).mensual, '2026-12'); assert.strictEqual(pm.publishAt.getTime() - pm.end.getTime(), 1, 'hora 0 = medianoche');
  const dFix = { seedHash: 'x', committedAt: '2027-01-01T00:00:00Z', revealAt: '2027-01-10T00:00:00Z' }; assert.ok(/se revela desde/.test(R.revealBlock(dFix, pm, 'main', null, new Date('2027-01-05T00:00:00Z'))), 'B6: manda la hora fija del acta'); }
// #128: JUGAYGANA no tiene rollover ⇒ ni las Bases ni la explicación lo nombran; dicen de dónde salen los puntos de verdad; idHash con sal
{ for (const k of ['mensual', 'gran']) { const tt = R.terms(R.normalize({ payout: { rolloverX: 3 } }), k, new Date('2026-12-15T15:00:00Z'), 'VIPCARGAS').map((x) => x.t + ' ' + x.d).join(' ');
    assert.ok(!/rollover/i.test(tt), 'las Bases no nombran rollover (' + k + ')'); assert.ok(/se acreditan directamente en tu saldo/.test(tt), 'premio en plata: al saldo');
    assert.ok(/total de tus apuestas en el casino/.test(tt) && /regalos y bonos no suman/i.test(tt), 'las Bases dicen qué cuenta'); assert.ok(/varias veces por día/.test(tt) && !/cada hora/.test(tt), 'no promete actualización cada hora');
    assert.ok(!/plata real|1girox|BUFFALO|PICA|Comunidad|Telegram/i.test(tt), 'sin textos de otra app (' + k + ')'); assert.ok(/VIPCARGAS/.test(tt), 'marca de esta app'); }
  const ev2 = R.explainVars(R.normalize({}), new Date('2026-12-15T15:00:00Z')); assert.ok(!/rollover|plata real|Comunidad/i.test(Object.values(ev2).join(' ')), 'explicación sin rollover');
  assert.ok(R.PRIZE_CREDIT_TEXT); assert.strictEqual(R.prizeRolloverText(0, 0), R.PRIZE_CREDIT_TEXT, '#129b: sin rollover (JUGAYGANA vieja) el texto es el de siempre');
  // #129b (mudanza): el rollover de un premio lo pone el SERVER por cliente después de normalizar (sólo jugaygana.io); desde la config no se puede.
  { const base = R.normalize({}); const tOf = (payout) => R.terms(Object.assign({}, base, payout ? { payout } : {}), 'mensual', new Date('2026-12-15T15:00:00Z'), 'VIPCARGAS').map((x) => x.d).join(' ');
    assert.ok(!/rollover/i.test(tOf(null)) && !/rollover/i.test(tOf({ rolloverX: 0, rolloverIf: 0 })), 'cliente de la vieja sin mudanza: sin rollover');
    assert.ok(/ROLLOVER x5 \(para retirarlos hay que apostarlos 5 veces/.test(tOf({ rolloverX: 5, rolloverIf: 0 })), 'mudado: rollover real');
    assert.ok(/hoy tu cuenta los recibe sin rollover, pero si al momento de cobrarlo tu cuenta ya pasó a la plataforma nueva entran como regalo con ROLLOVER x3/.test(tOf({ rolloverX: 0, rolloverIf: 3 })), 'por mudarse: en condicional'); }
  assert.notStrictEqual(R.idHash('u1', 'a'), R.idHash('u1', 'b')); assert.ok(/v3/.test(R.EXTRA_METHOD)); }
console.log('✅ reglas de sorteos v2: OK · constante', c.points, 'pts /', c.tickets.total, 'tickets · pico', w.points, 'pts /', w.tickets.total, 'tickets');
