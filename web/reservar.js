import {
  sb, $, esc, toast, mensajeError, hoyCO, sumarDias, diaSemana, fmtFechaLarga,
  fmtPrecio, fmtHoraCorta, DIAS_CORTOS,
} from './comun.js';

const DIAS_A_MOSTRAR = 21;
const st = {
  negocio: null, servicios: [], profesionales: [], diasPorProf: {},
  servicio: null, profesional: null, fecha: null, hora: null,
};

// ---------- carga inicial ----------
async function iniciar() {
  const slug = new URLSearchParams(location.search).get('n');
  if (!slug) return falla('Este enlace no tiene negocio. Pídele el enlace correcto al negocio.');

  const { data: negocio, error } = await sb.from('agenda_negocio').select('id, nombre, slug').eq('slug', slug).maybeSingle();
  if (error) return falla(mensajeError(error));
  if (!negocio) return falla('No encontramos este negocio. Revisa el enlace.');
  st.negocio = negocio;
  $('#negocio-nombre').textContent = negocio.nombre;
  document.title = `Reservar · ${negocio.nombre}`;

  const [srv, pro] = await Promise.all([
    sb.from('agenda_servicio').select('id, nombre, minutos, precio').eq('negocio_id', negocio.id).eq('activo', true).order('nombre'),
    sb.from('agenda_profesional').select('id, nombre').eq('negocio_id', negocio.id).eq('activo', true).order('nombre'),
  ]);
  if (srv.error || pro.error) return falla(mensajeError(srv.error || pro.error));
  st.servicios = srv.data;
  st.profesionales = pro.data;

  if (st.profesionales.length) {
    const { data: hor, error: e3 } = await sb.from('agenda_horario').select('profesional_id, dia_semana')
      .in('profesional_id', st.profesionales.map(p => p.id));
    if (e3) return falla(mensajeError(e3));
    for (const h of hor) (st.diasPorProf[h.profesional_id] ??= new Set()).add(h.dia_semana);
  }
  // solo se ofrecen profesionales que tienen horario
  st.profesionales = st.profesionales.filter(p => st.diasPorProf[p.id]?.size);

  if (!st.servicios.length || !st.profesionales.length)
    return falla('Este negocio todavía no tiene agenda abierta. Escríbeles directamente.');

  pintarServicios();
  irA(1);
}

function falla(msg) {
  $('#cargando').classList.add('oculto');
  const e = $('#error-general');
  e.textContent = msg;
  e.classList.remove('oculto');
}

function irA(n) {
  $('#cargando').classList.add('oculto');
  for (let i = 1; i <= 4; i++) $(`#paso-${i}`).classList.toggle('oculto', i !== n);
  document.querySelectorAll('.pasos span').forEach((s, i) => s.classList.toggle('activo', i < Math.min(n, 3)));
  scrollTo({ top: 0, behavior: 'smooth' });
}
document.querySelectorAll('[data-ir]').forEach(b => b.addEventListener('click', () => irA(+b.dataset.ir)));

// ---------- paso 1 ----------
function pintarServicios() {
  $('#servicios').innerHTML = st.servicios.map(s => `
    <button class="opcion" data-id="${s.id}">
      <span><strong>${esc(s.nombre)}</strong><span class="sub">${s.minutos} min</span></span>
      <span class="precio">${s.precio > 0 ? fmtPrecio(s.precio) : ''}</span>
    </button>`).join('');
  $('#servicios').onclick = e => {
    const b = e.target.closest('.opcion'); if (!b) return;
    st.servicio = st.servicios.find(s => s.id === b.dataset.id);
    st.hora = null;
    $('#servicio-elegido').textContent = `${st.servicio.nombre} · ${st.servicio.minutos} min`;
    if (!st.profesional) st.profesional = st.profesionales[0];
    pintarProfesionales();
    pintarDias();
    irA(2);
  };
}

// ---------- paso 2 ----------
function pintarProfesionales() {
  $('#bloque-profesional').classList.toggle('oculto', st.profesionales.length < 2);
  $('#profesionales').innerHTML = st.profesionales.map(p =>
    `<button class="chip" data-id="${p.id}" aria-pressed="${p.id === st.profesional.id}">${esc(p.nombre)}</button>`).join('');
  $('#profesionales').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    st.profesional = st.profesionales.find(p => p.id === b.dataset.id);
    st.hora = null;
    pintarProfesionales();
    pintarDias();
  };
}

function pintarDias() {
  const trabaja = st.diasPorProf[st.profesional.id];
  const hoy = hoyCO();
  const dias = Array.from({ length: DIAS_A_MOSTRAR }, (_, i) => sumarDias(hoy, i));
  if (!st.fecha || !trabaja.has(diaSemana(st.fecha)) || !dias.includes(st.fecha))
    st.fecha = dias.find(d => trabaja.has(diaSemana(d)));

  $('#dias').innerHTML = dias.map(d => {
    const libre = trabaja.has(diaSemana(d));
    const etiqueta = d === hoy ? 'hoy' : DIAS_CORTOS[diaSemana(d)];
    return `<button class="dia" data-f="${d}" ${libre ? '' : 'disabled'} aria-pressed="${d === st.fecha}"
              aria-label="${fmtFechaLarga(d)}"><small>${etiqueta}</small><b>${+d.slice(8)}</b></button>`;
  }).join('');
  $('#dias').onclick = e => {
    const b = e.target.closest('.dia'); if (!b || b.disabled) return;
    st.fecha = b.dataset.f;
    st.hora = null;
    pintarDias();
  };
  $('#dias [aria-pressed="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  cargarHoras();
}

let pedido = 0;
async function cargarHoras() {
  const wrap = $('#horas-wrap');
  wrap.innerHTML = '<div class="cargando"></div>';
  const mio = ++pedido;   // si el usuario toca otro día rápido, ignorar respuestas viejas
  const { data, error } = await sb.rpc('horas_libres', {
    p_profesional: st.profesional.id, p_fecha: st.fecha, p_servicio: st.servicio.id,
  });
  if (mio !== pedido) return;
  if (error) { wrap.innerHTML = `<div class="vacio">${esc(mensajeError(error))}</div>`; return; }

  const titulo = `<p class="franja-titulo" style="text-transform:none;letter-spacing:0;font-size:.95rem;color:var(--tinta);font-weight:600">${fmtFechaLarga(st.fecha)}</p>`;
  if (!data.length) {
    wrap.innerHTML = titulo + '<div class="vacio">No quedan horas libres este día.<br>Prueba con otro día.</div>';
    return;
  }
  const grupos = [['Mañana', h => h < '12:00'], ['Tarde', h => h >= '12:00' && h < '18:00'], ['Noche', h => h >= '18:00']];
  wrap.innerHTML = titulo + grupos.map(([nombre, f]) => {
    const hs = data.filter(x => f(x.hora_local));
    if (!hs.length) return '';
    return `<p class="franja-titulo">${nombre}</p><div class="horas">` +
      hs.map(x => `<button class="hora" data-i="${x.inicio}" data-f="${x.fin}" data-h="${x.hora_local}">${fmtHoraCorta(x.hora_local)}</button>`).join('') +
      '</div>';
  }).join('');
  wrap.onclick = e => {
    const b = e.target.closest('.hora'); if (!b) return;
    st.hora = { inicio: b.dataset.i, fin: b.dataset.f, local: b.dataset.h };
    pintarResumen();
    irA(3);
    setTimeout(() => $('#nombre').focus({ preventScroll: true }), 300);
  };
}

// ---------- paso 3 ----------
function pintarResumen() {
  const filas = [
    ['Servicio', st.servicio.nombre],
    ['Con', st.profesional.nombre],
    ['Día', fmtFechaLarga(st.fecha)],
    ['Hora', fmtHoraCorta(st.hora.local)],
    ['Duración', `${st.servicio.minutos} min`],
  ];
  if (st.servicio.precio > 0) filas.push(['Precio', fmtPrecio(st.servicio.precio)]);
  $('#resumen').innerHTML = filas.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
}

// recordar datos del cliente en este celular
const guardado = JSON.parse(localStorage.getItem('agendaya_cliente') || '{}');
$('#nombre').value = guardado.nombre || '';
$('#celular').value = guardado.celular || '';

$('#form-datos').addEventListener('submit', async e => {
  e.preventDefault();
  const nombre = $('#nombre').value.trim();
  const celular = $('#celular').value.trim();
  const digitos = celular.replace(/\D/g, '').replace(/^57(?=3\d{9}$)/, '');
  if (nombre.length < 2) { toast('Escribe tu nombre.', 'error'); $('#nombre').focus(); return; }
  if (!/^3\d{9}$/.test(digitos)) { toast('El celular debe tener 10 dígitos y empezar por 3.', 'error'); $('#celular').focus(); return; }

  const btn = $('#btn-confirmar');
  btn.disabled = true; btn.textContent = 'Reservando…';
  const { data, error } = await sb.rpc('reservar_cita', {
    p_profesional: st.profesional.id, p_servicio: st.servicio.id, p_inicio: st.hora.inicio,
    p_nombre: nombre, p_celular: digitos,
  });
  btn.disabled = false; btn.textContent = 'Reservar cita';

  if (error) {
    toast(mensajeError(error), 'error');
    if (error.message.includes('HORA_NO_DISPONIBLE')) { st.hora = null; irA(2); cargarHoras(); }
    return;
  }
  localStorage.setItem('agendaya_cliente', JSON.stringify({ nombre, celular: digitos }));
  const cita = data[0];
  const url = new URL('cancelar.html', location.href);
  url.search = new URLSearchParams({ c: cita.codigo_cancelar });
  $('#enlace-cancelar').value = url.href;
  $('#exito-texto').innerHTML =
    `${esc(st.servicio.nombre)} con <b>${esc(st.profesional.nombre)}</b><br>` +
    `${fmtFechaLarga(st.fecha)} a las <b>${fmtHoraCorta(st.hora.local)}</b>`;
  irA(4);
});

$('#btn-copiar').addEventListener('click', async () => {
  const v = $('#enlace-cancelar').value;
  try { await navigator.clipboard.writeText(v); toast('Enlace copiado'); }
  catch { $('#enlace-cancelar').select(); toast('Mantén presionado para copiar'); }
});
$('#btn-otra').addEventListener('click', () => { st.servicio = st.hora = null; irA(1); });

iniciar().catch(e => falla(mensajeError(e)));
