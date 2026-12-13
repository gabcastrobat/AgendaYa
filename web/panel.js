import {
  sb, $, esc, toast, mensajeError, hoyCO, sumarDias, diaSemana, fmtFechaLarga, fmtHora, fmtHoraCorta,
  fmtPrecio, hhmmCO, instanteCO, rangoDiaCO, DIAS, DIAS_CORTOS,
} from './comun.js';

const st = {
  user: null, negocio: null, profesionales: [], servicios: [], horarios: [],
  fecha: hoyCO(), filtro: 'todos', citas: [], tab: 'agenda',
};

const vistas = ['cargando', 'vista-login', 'vista-crear', 'vista-app'];
const mostrar = id => vistas.forEach(v => $('#' + v).classList.toggle('oculto', v !== id));

// =================== sesión ===================
async function iniciar() {
  const { data: { session } } = await sb.auth.getSession();
  await alCambiarSesion(session);
  sb.auth.onAuthStateChange((evento, s) => {
    if (evento === 'SIGNED_IN' || evento === 'SIGNED_OUT') setTimeout(() => alCambiarSesion(s), 0);
  });
}

async function alCambiarSesion(session) {
  if (!session) { st.user = st.negocio = null; mostrar('vista-login'); return; }
  if (st.user?.id === session.user.id && st.negocio) return;
  st.user = session.user;
  mostrar('cargando');
  const { data, error } = await sb.from('agenda_negocio').select('*').eq('owner_id', st.user.id).limit(1).maybeSingle();
  if (error) { toast(mensajeError(error), 'error'); mostrar('vista-login'); return; }
  if (!data) { mostrar('vista-crear'); return; }
  st.negocio = data;
  await abrirApp();
}

$('#form-login').addEventListener('submit', async e => {
  e.preventDefault();
  const { error } = await sb.auth.signInWithPassword({ email: $('#email').value.trim(), password: $('#clave').value });
  if (error) toast(error.message === 'Invalid login credentials' ? 'Correo o contraseña incorrectos.' : mensajeError(error), 'error');
});
$('#btn-registro').addEventListener('click', async () => {
  const email = $('#email').value.trim(), password = $('#clave').value;
  if (!email || password.length < 6) { toast('Escribe correo y una contraseña de al menos 6 caracteres.', 'error'); return; }
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) { toast(mensajeError(error), 'error'); return; }
  if (!data.session) toast('Te enviamos un correo para confirmar la cuenta. Ábrelo y luego entra aquí.');
});
document.querySelectorAll('[data-salir]').forEach(b => b.addEventListener('click', () => sb.auth.signOut()));

// =================== crear negocio ===================
const aSlug = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
let slugTocado = false;
$('#neg-nombre').addEventListener('input', e => { if (!slugTocado) { $('#neg-slug').value = aSlug(e.target.value); prevSlug(); } });
$('#neg-slug').addEventListener('input', e => { slugTocado = true; e.target.value = aSlug(e.target.value); prevSlug(); });
const urlPublica = slug => { const u = new URL('reservar.html', location.href); u.search = new URLSearchParams({ n: slug }); return u.href; };
const prevSlug = () => ($('#neg-slug-prev').textContent = urlPublica($('#neg-slug').value || 'tu-negocio'));
prevSlug();

$('#form-negocio').addEventListener('submit', async e => {
  e.preventDefault();
  const { data, error } = await sb.from('agenda_negocio')
    .insert({ nombre: $('#neg-nombre').value.trim(), slug: $('#neg-slug').value, owner_id: st.user.id })
    .select().single();
  if (error) { toast(error.code === '23505' ? 'Ese enlace ya está en uso, prueba otro.' : mensajeError(error), 'error'); return; }
  st.negocio = data;
  st.tab = 'config';
  await abrirApp();
  toast('¡Listo! Ahora agrega servicios, profesionales y horario.');
});

// =================== app ===================
async function abrirApp() {
  $('#titulo-negocio').textContent = st.negocio.nombre;
  $('#enlace-publico').value = urlPublica(st.negocio.slug);
  await cargarCatalogo();
  mostrar('vista-app');
  cambiarTab(st.tab);
}

async function cargarCatalogo() {
  const [p, s] = await Promise.all([
    sb.from('agenda_profesional').select('*').eq('negocio_id', st.negocio.id).order('nombre'),
    sb.from('agenda_servicio').select('*').eq('negocio_id', st.negocio.id).order('nombre'),
  ]);
  if (p.error || s.error) { toast(mensajeError(p.error || s.error), 'error'); return; }
  st.profesionales = p.data;
  st.servicios = s.data;
  const ids = st.profesionales.map(x => x.id);
  if (ids.length) {
    const h = await sb.from('agenda_horario').select('*').in('profesional_id', ids).order('dia_semana').order('hora_inicio');
    if (h.error) { toast(mensajeError(h.error), 'error'); return; }
    st.horarios = h.data;
  } else st.horarios = [];
}

document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => cambiarTab(b.dataset.tab)));
function cambiarTab(tab) {
  st.tab = tab;
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
  $('#tab-agenda').classList.toggle('oculto', tab !== 'agenda');
  $('#tab-config').classList.toggle('oculto', tab !== 'config');
  if (tab === 'agenda') cargarAgenda(); else pintarConfig();
}

// =================== agenda del día ===================
$('#dia-prev').onclick = () => { st.fecha = sumarDias(st.fecha, -1); cargarAgenda(); };
$('#dia-next').onclick = () => { st.fecha = sumarDias(st.fecha, 1); cargarAgenda(); };
$('#dia-hoy').onclick = () => { st.fecha = hoyCO(); cargarAgenda(); };

async function cargarAgenda(silencioso = false) {
  const titulo = st.fecha === hoyCO() ? `Hoy, ${fmtFechaLarga(st.fecha).toLowerCase()}` : fmtFechaLarga(st.fecha);
  $('#dia-titulo').textContent = titulo;
  pintarFiltro();
  const ids = st.profesionales.map(p => p.id);
  if (!ids.length) {
    $('#agenda').innerHTML = '<div class="vacio">Aún no tienes profesionales.<br>Ve a <b>Configurar</b> para empezar.</div>';
    $('#resumen-dia').innerHTML = '';
    return;
  }
  if (!silencioso) $('#agenda').innerHTML = '<div class="cargando"></div>';
  const [desde, hasta] = rangoDiaCO(st.fecha);
  const { data, error } = await sb.from('agenda_cita')
    .select('*, servicio:agenda_servicio(nombre, precio)')
    .in('profesional_id', ids).gte('inicio', desde).lt('inicio', hasta).order('inicio');
  if (error) { $('#agenda').innerHTML = `<div class="vacio">${esc(mensajeError(error))}</div>`; return; }
  st.citas = data;
  pintarAgenda();
}

function pintarFiltro() {
  const el = $('#filtro-prof');
  if (st.profesionales.length < 2) { el.innerHTML = ''; st.filtro = 'todos'; return; }
  el.innerHTML = [{ id: 'todos', nombre: 'Todos' }, ...st.profesionales.filter(p => p.activo)].map(p =>
    `<button class="chip" data-id="${p.id}" aria-pressed="${st.filtro === p.id}">${esc(p.nombre)}</button>`).join('');
  el.onclick = e => { const b = e.target.closest('.chip'); if (!b) return; st.filtro = b.dataset.id; pintarFiltro(); pintarAgenda(); };
}

const ETIQUETA = { reservada: 'Reservada', atendida: 'Atendida', no_vino: 'No vino', bloqueo: 'Bloqueado' };

function pintarAgenda() {
  const visibles = st.filtro === 'todos' ? st.profesionales.map(p => p.id) : [st.filtro];
  const dow = diaSemana(st.fecha);
  const franjas = st.horarios.filter(h => h.dia_semana === dow && visibles.includes(h.profesional_id));
  const citas = st.citas.filter(c => visibles.includes(c.profesional_id) && c.estado !== 'cancelada');
  const canceladas = st.citas.filter(c => visibles.includes(c.profesional_id) && c.estado === 'cancelada').length;

  // resumen del día
  const clientes = citas.filter(c => c.estado !== 'bloqueo');
  const atendidas = clientes.filter(c => c.estado === 'atendida');
  const plata = atendidas.reduce((s, c) => s + Number(c.servicio?.precio || 0), 0);
  $('#resumen-dia').innerHTML = [
    `<span><b>${clientes.length}</b> citas</span>`,
    `<span><b>${atendidas.length}</b> atendidas</span>`,
    `<span><b>${clientes.filter(c => c.estado === 'no_vino').length}</b> no vinieron</span>`,
    canceladas ? `<span><b>${canceladas}</b> canceladas</span>` : '',
    plata ? `<span><b>${fmtPrecio(plata)}</b> atendido</span>` : '',
  ].join('');

  // rango de horas que se dibuja: del horario más temprano al más tarde (y cualquier cita por fuera)
  const horasDe = t => +t.slice(0, 2);
  let ini = Math.min(...franjas.map(f => horasDe(f.hora_inicio)), ...citas.map(c => +hhmmCO(c.inicio).slice(0, 2)));
  let fin = Math.max(...franjas.map(f => Math.ceil(horasDe(f.hora_fin) + (+f.hora_fin.slice(3, 5) > 0))),
                     ...citas.map(c => +hhmmCO(c.inicio).slice(0, 2) + 1));
  if (!isFinite(ini)) {
    $('#agenda').innerHTML = '<div class="vacio">Nadie trabaja este día.<br>Cambia el horario en <b>Configurar</b>.</div>';
    return;
  }
  const trabaja = h => franjas.some(f => horasDe(f.hora_inicio) <= h && h < Math.ceil(horasDe(f.hora_fin) + (+f.hora_fin.slice(3, 5) > 0)));
  const nombreProf = id => st.profesionales.find(p => p.id === id)?.nombre ?? '';
  const varios = visibles.length > 1;

  let html = '';
  for (let h = ini; h < fin; h++) {
    const deEstaHora = citas.filter(c => +hhmmCO(c.inicio).slice(0, 2) === h);
    const etiqueta = fmtHoraCorta(`${String(h).padStart(2, '0')}:00`).replace(':00', '');
    html += `<div class="bloque-hora ${trabaja(h) ? '' : 'fuera'}"><time>${etiqueta}</time><div class="citas-hora">`;
    if (!deEstaHora.length) html += `<span class="libre">${trabaja(h) ? 'Libre' : '—'}</span>`;
    for (const c of deEstaHora) html += tarjetaCita(c, varios ? nombreProf(c.profesional_id) : '');
    html += '</div></div>';
  }
  $('#agenda').innerHTML = html;
}

function tarjetaCita(c, prof) {
  const rango = `${fmtHora(c.inicio)} – ${fmtHora(c.fin)}`;
  if (c.estado === 'bloqueo') {
    return `<div class="cita bloqueo">
      <div class="cita-top"><strong>${esc(c.cliente_nombre || 'Bloqueado')}</strong><span class="estado bloqueo">Bloqueado</span></div>
      <div class="meta"><span>${rango}</span>${prof ? `<span>${esc(prof)}</span>` : ''}</div>
      <div class="acciones"><button class="boton chico suave" data-accion="quitar" data-id="${c.id}">Quitar bloqueo</button></div>
    </div>`;
  }
  const wa = `https://wa.me/57${c.celular}`;
  const acciones = c.estado === 'reservada'
    ? `<button class="boton chico" data-accion="atendida" data-id="${c.id}">✓ Atendido</button>
       <button class="boton chico peligro" data-accion="no_vino" data-id="${c.id}">No vino</button>
       <button class="boton chico suave" data-accion="cancelada" data-id="${c.id}">Cancelar</button>`
    : `<button class="boton chico suave" data-accion="reservada" data-id="${c.id}">Deshacer</button>`;
  return `<div class="cita ${c.estado}">
    <div class="cita-top"><strong>${esc(c.cliente_nombre)}</strong><span class="estado ${c.estado}">${ETIQUETA[c.estado]}</span></div>
    <div class="meta"><span>${rango}</span><span>${esc(c.servicio?.nombre ?? 'Servicio borrado')}</span>${prof ? `<span>${esc(prof)}</span>` : ''}</div>
    <div class="meta"><a href="tel:${esc(c.celular)}">${esc(c.celular)}</a><a href="${wa}" target="_blank" rel="noopener">WhatsApp</a></div>
    <div class="acciones">${acciones}</div>
  </div>`;
}

$('#agenda').addEventListener('click', async e => {
  const b = e.target.closest('[data-accion]'); if (!b) return;
  const { accion, id } = b.dataset;
  if (accion === 'cancelada' && !confirm('¿Cancelar esta cita? La hora queda libre.')) return;
  b.disabled = true;
  const q = accion === 'quitar'
    ? sb.from('agenda_cita').delete().eq('id', id)
    : sb.from('agenda_cita').update({ estado: accion }).eq('id', id);
  const { error } = await q;
  if (error) { toast(mensajeError(error), 'error'); b.disabled = false; return; }
  await cargarAgenda(true);
});

// refresca solo cada minuto y al volver a la app
setInterval(() => { if (st.negocio && st.tab === 'agenda' && !document.hidden) cargarAgenda(true); }, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.negocio && st.tab === 'agenda') cargarAgenda(true); });

// =================== bloquear horas ===================
$('#btn-bloquear').addEventListener('click', () => {
  const activos = st.profesionales.filter(p => p.activo);
  if (!activos.length) { toast('Primero agrega un profesional.', 'error'); return; }
  $('#bl-prof').innerHTML = activos.map(p => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('');
  if (st.filtro !== 'todos') $('#bl-prof').value = st.filtro;
  $('#bl-fecha').value = st.fecha;
  $('#bl-ini').value = '12:00'; $('#bl-fin').value = '13:00'; $('#bl-motivo').value = '';
  $('#dlg-bloquear').showModal();
});
$('#form-bloquear').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;           // "Cerrar"
  e.preventDefault();
  const f = $('#bl-fecha').value, a = $('#bl-ini').value, b = $('#bl-fin').value;
  if (b <= a) { toast('"Hasta" debe ser después de "Desde".', 'error'); return; }
  const { error } = await sb.from('agenda_cita').insert({
    profesional_id: $('#bl-prof').value, estado: 'bloqueo',
    cliente_nombre: $('#bl-motivo').value.trim() || null,
    inicio: instanteCO(f, a), fin: instanteCO(f, b),
  });
  if (error) { toast(error.code === '23P01' ? 'Ya hay una cita en ese rango. Muévela o cancélala primero.' : mensajeError(error), 'error'); return; }
  $('#dlg-bloquear').close();
  toast('Horas bloqueadas');
  st.fecha = f;
  cargarAgenda();
});

// =================== configuración ===================
function pintarConfig() {
  // servicios
  $('#lista-servicios').innerHTML = st.servicios.length ? st.servicios.map(s => `
    <div class="item ${s.activo ? '' : 'inactivo'}">
      <div class="datos"><strong>${esc(s.nombre)}</strong><span class="sub">${s.minutos} min · ${fmtPrecio(s.precio)}</span></div>
      <div class="acciones" style="display:flex;gap:6px">
        <button class="boton chico suave" data-t="servicio" data-op="activo" data-id="${s.id}">${s.activo ? 'Ocultar' : 'Mostrar'}</button>
        <button class="boton chico peligro" data-t="servicio" data-op="borrar" data-id="${s.id}" aria-label="Borrar ${esc(s.nombre)}">✕</button>
      </div>
    </div>`).join('') : '<p class="sub">Agrega tu primer servicio, por ejemplo "Corte · 30 min".</p>';

  // profesionales
  $('#lista-profesionales').innerHTML = st.profesionales.length ? st.profesionales.map(p => `
    <div class="item ${p.activo ? '' : 'inactivo'}">
      <div class="datos"><strong>${esc(p.nombre)}</strong>
        <span class="sub">${resumenHorario(p.id) || 'Sin horario'}</span></div>
      <div class="acciones" style="display:flex;gap:6px">
        <button class="boton chico suave" data-t="profesional" data-op="activo" data-id="${p.id}">${p.activo ? 'Pausar' : 'Activar'}</button>
        <button class="boton chico peligro" data-t="profesional" data-op="borrar" data-id="${p.id}" aria-label="Borrar ${esc(p.nombre)}">✕</button>
      </div>
    </div>`).join('') : '<p class="sub">Agrega a quien atiende (puedes ser tú).</p>';

  // horario
  const sel = $('#hor-prof');
  const prev = sel.value;
  sel.innerHTML = st.profesionales.map(p => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('');
  if (st.profesionales.some(p => p.id === prev)) sel.value = prev;
  $('#form-horario').classList.toggle('oculto', !st.profesionales.length);
  pintarHorario();
}

function resumenHorario(profId) {
  const dias = [...new Set(st.horarios.filter(h => h.profesional_id === profId).map(h => h.dia_semana))];
  return dias.map(d => DIAS_CORTOS[d]).join(', ');
}

const diasElegidos = new Set([1, 2, 3, 4, 5, 6]);
function pintarHorario() {
  const prof = $('#hor-prof').value;
  const filas = st.horarios.filter(h => h.profesional_id === prof);
  $('#lista-horario').innerHTML = !prof ? '<p class="sub">Primero agrega un profesional.</p>' :
    filas.length ? [1, 2, 3, 4, 5, 6, 0].map(d => {
      const del = filas.filter(h => h.dia_semana === d);
      if (!del.length) return '';
      return `<div class="item"><div class="datos"><strong>${DIAS[d]}</strong></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">${del.map(h =>
          `<button class="chip" data-t="horario" data-op="borrar" data-id="${h.id}" title="Quitar">
            ${fmtHoraCorta(h.hora_inicio.slice(0, 5))} – ${fmtHoraCorta(h.hora_fin.slice(0, 5))} ✕</button>`).join('')}</div></div>`;
    }).join('') : '<p class="sub">Sin horario: nadie podrá reservar con esta persona.</p>';

  $('#hor-dias').innerHTML = [1, 2, 3, 4, 5, 6, 0].map(d =>
    `<button type="button" class="chip" data-d="${d}" aria-pressed="${diasElegidos.has(d)}">${DIAS_CORTOS[d]}</button>`).join('');
}
$('#hor-prof').addEventListener('change', pintarHorario);
$('#hor-dias').addEventListener('click', e => {
  const b = e.target.closest('[data-d]'); if (!b) return;
  const d = +b.dataset.d;
  diasElegidos.has(d) ? diasElegidos.delete(d) : diasElegidos.add(d);
  b.setAttribute('aria-pressed', diasElegidos.has(d));
});

$('#form-horario').addEventListener('submit', async e => {
  e.preventDefault();
  const a = $('#hor-ini').value, b = $('#hor-fin').value;
  if (!diasElegidos.size) { toast('Elige al menos un día.', 'error'); return; }
  if (b <= a) { toast('"Hasta" debe ser después de "Desde".', 'error'); return; }
  const filas = [...diasElegidos].map(d => ({ profesional_id: $('#hor-prof').value, dia_semana: d, hora_inicio: a, hora_fin: b }));
  const { error } = await sb.from('agenda_horario').insert(filas);
  if (error) { toast(error.code === '23P01' ? 'Esa franja se cruza con otra que ya existe ese día.' : mensajeError(error), 'error'); return; }
  await recargarConfig('Horario guardado');
});

$('#form-servicio').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const { error } = await sb.from('agenda_servicio').insert({
    negocio_id: st.negocio.id, nombre: f.get('nombre').trim(), minutos: +f.get('minutos'), precio: +f.get('precio') || 0,
  });
  if (error) { toast(mensajeError(error), 'error'); return; }
  e.target.reset();
  await recargarConfig('Servicio agregado');
});

$('#form-profesional').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  const { data, error } = await sb.from('agenda_profesional').insert({ negocio_id: st.negocio.id, nombre: f.get('nombre').trim() }).select().single();
  if (error) { toast(mensajeError(error), 'error'); return; }
  e.target.reset();
  await recargarConfig('Profesional agregado. Ahora ponle horario.');
  $('#hor-prof').value = data.id; pintarHorario();
});

$('#tab-config').addEventListener('click', async e => {
  const b = e.target.closest('[data-op]'); if (!b) return;
  const { t, op, id } = b.dataset;
  const tabla = 'agenda_' + t;
  let q;
  if (op === 'activo') {
    const fila = (t === 'servicio' ? st.servicios : st.profesionales).find(x => x.id === id);
    q = sb.from(tabla).update({ activo: !fila.activo }).eq('id', id);
  } else {
    const aviso = {
      servicio: '¿Borrar este servicio? Las citas pasadas lo mostrarán como "Servicio borrado". Si solo quieres que no aparezca, usa Ocultar.',
      profesional: '¿Borrar este profesional? Se borran también TODAS sus citas y su horario. Si solo sale de vacaciones, usa Pausar.',
      horario: null,
    }[t];
    if (aviso && !confirm(aviso)) return;
    q = sb.from(tabla).delete().eq('id', id);
  }
  b.disabled = true;
  const { error } = await q;
  if (error) { toast(mensajeError(error), 'error'); b.disabled = false; return; }
  await recargarConfig();
});

async function recargarConfig(msg) {
  await cargarCatalogo();
  pintarConfig();
  if (msg) toast(msg);
}

$('#btn-copiar-publico').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#enlace-publico').value); toast('Enlace copiado'); }
  catch { $('#enlace-publico').select(); }
});

iniciar().catch(e => { toast(mensajeError(e), 'error'); mostrar('vista-login'); });
