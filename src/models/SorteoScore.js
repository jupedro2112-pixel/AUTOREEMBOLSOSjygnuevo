// #915: puntaje de un jugador en un sorteo y período (lo recalcula `_sorteoTick` cada hora; lo apostado sale de JUGAYGANA, `royalty-statistics`, por jugador y en ronda).
// Entran TODOS los clientes con al menos una carga real en el período (ranking "del general"); `joined` dice si está anotado (sólo los
// anotados pueden ganar). Único por (key, periodKey, userId).
const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  key: { type: String, required: true },
  periodKey: { type: String, required: true },    // mensual: 'YYYY-MM' · gran: 'YYYY-MM-DD_YYYY-MM-DD'
  userId: { type: String, required: true },
  username: { type: String, required: true },
  points: { type: Number, default: 0 },           // total (base + extras)
  basePts: { type: Number, default: 0 },          // por lo apostado con plata real
  dayPts: { type: Number, default: 0 },           // gran: +N por cada día con cargas >= mínimo
  missionPts: { type: Number, default: 0 },       // gran: +% por semanas con misiones
  weekPts: { type: Number, default: 0 },          // #981: +N por cada semana con K días con carga
  wageredCounted: { type: Number, default: 0 },   // #981: apostado que contó (con el techo diario)
  activeWeeks: { type: Number, default: 0 },
  streakWeeks: { type: Number, default: 0 },
  cum: { type: mongoose.Schema.Types.Mixed, default: null }, // #981: { 'YYYY-MM-DD': apostado acumulado del período a ese día } ⇒ apuesta por día
  // Adaptación JUGAYGANA (#128): lo apostado se pide por jugador (royalty-statistics), en ronda. `statAt` = última lectura buena,
  // `statUntil` = hasta cuándo cubría (>= fin del período ⇒ lectura FINAL), `segs` = tramos ya cerrados { 'YYYY-MM-DD': apostado }.
  statAt: { type: Date, default: null },
  statUntil: { type: Date, default: null },
  segs: { type: mongoose.Schema.Types.Mixed, default: null },
  // #128b: `statTryAt` = último INTENTO de lectura (bien o mal: ordena la cola), `statFails` = fallas seguidas (3 ⇒ se reintenta cada 6 h),
  // `noJg` = sin id de JUGAYGANA (se reintenta una vez por día; no frena la huella), `segMax` = lo más alto leído de cada tramo
  // (un 0 donde antes hubo apostado se descarta como lectura fallida).
  statTryAt: { type: Date, default: null },
  statFails: { type: Number, default: 0 },
  noJg: { type: Boolean, default: false },
  segMax: { type: mongoose.Schema.Types.Mixed, default: null },
  // #129b (mudanza): sólo para un jugador MUDADO a jugaygana.io — { plat:'partner', oldWag, oldFinal, oldTryAt, oldFails, newWag, bonusApi }.
  //   oldWag = lo apostado en la JUGAYGANA vieja dentro del período (nunca baja) · oldFinal = ya no hay nada que leer en la vieja ·
  //   newWag = lo apostado en jugaygana.io · bonusApi = bonos otorgados que informa jugaygana.io. Quien nunca se mudó no lo tiene.
  stat: { type: mongoose.Schema.Types.Mixed, default: null },
  tickets: { type: Number, default: 0 },          // #981: tickets emitidos (total) y por origen
  ticketsPlay: { type: Number, default: 0 },
  ticketsDays: { type: Number, default: 0 },
  ticketsMilestones: { type: Number, default: 0 },
  wagered: { type: Number, default: 0 },          // apostado bruto (stats)
  realShare: { type: Number, default: 1 },        // cargas / (cargas + regalos y bonos acreditados por la app) del período
  deposits: { type: Number, default: 0 },         // cantidad de cargas reales en el período
  depositTotal: { type: Number, default: 0 },
  depositDays: { type: Number, default: 0 },      // días con cargas >= mínimo (gran)
  missionWeeks: { type: Number, default: 0 },
  joined: { type: Boolean, default: false },
  eligible: { type: Boolean, default: false },    // anotado + carga real en el período
  firstDepositAt: { type: Date, default: null },  // desempate
  updatedAt: { type: Date, default: Date.now }
});
schema.index({ key: 1, periodKey: 1, userId: 1 }, { unique: true });
schema.index({ key: 1, periodKey: 1, points: -1, wagered: -1, firstDepositAt: 1 }); // #271b: mismo orden que el ranking (_sorteoSort)
module.exports = mongoose.models['SorteoScore'] || mongoose.model('SorteoScore', schema);
