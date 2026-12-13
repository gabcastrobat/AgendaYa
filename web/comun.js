// Utilidades compartidas: cliente de Supabase y manejo de fechas en hora de Colombia.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

export const ZONA = 'America/Bogota';   // UTC-5 todo el año (Colombia no tiene horario de verano)
const OFFSET = '-05:00';

// "2026-12-21" de hoy en Colombia, sin importar la zona del celular
export function hoyCO() {
  return fechaCO(new Date());
}
export function fechaCO(date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(date).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function sumarDias(fecha, n) {
  const [y, m, d] = fecha.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
export function diaSemana(fecha) {          // 0 = domingo … 6 = sábado
  const [y, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
// Instante UTC (ISO) de una fecha + hora local de Colombia
export function instanteCO(fecha, hhmm) {
  return new Date(`${fecha}T${hhmm}:00${OFFSET}`).toISOString();
}
export function rangoDiaCO(fecha) {
  return [instanteCO(fecha, '00:00'), instanteCO(sumarDias(fecha, 1), '00:00')];
}

// Hora de un instante, mostrada en Colombia: "8:30 a. m."
export const fmtHora = iso => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(iso)).split(':');
  return fmtHoraCorta(`${h}:${m}`);
};
export const hhmmCO = iso =>
  new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
export const fmtHoraCorta = hhmm => {
  const [h, m] = hhmm.split(':').map(Number);
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
};
export const fmtFechaLarga = fecha => {
  const [y, m, d] = fecha.split('-').map(Number);
  const t = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
    .format(new Date(Date.UTC(y, m - 1, d)));
  return t.charAt(0).toUpperCase() + t.slice(1);     // "Lunes, 21 de diciembre"
};
export const fmtFechaDeInstante = iso => fmtFechaLarga(fechaCO(new Date(iso)));
export const fmtPrecio = n =>
  new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n);
export const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
export const DIAS_CORTOS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

// Escapar texto que escribió otra persona antes de meterlo en HTML
export const esc = s => String(s ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const $ = (sel, root = document) => root.querySelector(sel);

export function toast(msg, tipo = '') {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg;
  t.className = 'toast show ' + tipo;
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = 'toast ' + tipo), 3200);
}

// Mensajes de error que entiende un cliente
export function mensajeError(error) {
  const m = error?.message || String(error);
  if (m.includes('HORA_NO_DISPONIBLE')) return 'Esa hora se acaba de ocupar. Elige otra, por favor.';
  if (m.includes('CELULAR_INVALIDO')) return 'Revisa el celular: debe tener 10 dígitos y empezar por 3.';
  if (m.includes('NOMBRE_INVALIDO')) return 'Escribe tu nombre.';
  if (error?.code === '23P01' || m.includes('cita_sin_cruces')) return 'Ya hay una cita o bloqueo en ese rango.';
  if (error?.code === '23505') return 'Ese valor ya existe, prueba con otro.';
  if (m.includes('Failed to fetch')) return 'Sin conexión. Revisa tu internet e intenta de nuevo.';
  return 'Algo falló: ' + m;
}
