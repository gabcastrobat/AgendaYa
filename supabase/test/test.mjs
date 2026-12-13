import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import fs from 'node:fs';

const db = new PGlite({ extensions: { btree_gist } });
const q = (s, p) => db.query(s, p).then(r => r.rows);
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FAIL ') + msg); if (!cond) fails++; };
const expectErr = async (fn, re, msg) => {
  try { await fn(); ok(false, msg + ' (no error)'); }
  catch (e) { ok(re.test(e.message), msg + ' -> ' + e.message); }
};

// --- emulación mínima de Supabase ---
await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon; create role authenticated;
  grant usage on schema public, auth to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`);
await db.exec(fs.readFileSync(process.argv[2], 'utf8'));
await db.exec(fs.readFileSync(process.argv[2], 'utf8'));   // se puede correr dos veces
ok(true, 'schema.sql corre (y re-corre) sin errores');

const owner = '11111111-1111-1111-1111-111111111111';
await q(`insert into auth.users values ($1)`, [owner]);
const [neg] = await q(`insert into agenda_negocio (nombre, slug, owner_id) values ('Barbería Don Pepe','don-pepe',$1) returning id`, [owner]);
const [pro] = await q(`insert into agenda_profesional (negocio_id, nombre) values ($1,'Carlos') returning id`, [neg.id]);
const [srv] = await q(`insert into agenda_servicio (negocio_id, nombre, minutos, precio) values ($1,'Corte',30,25000) returning id`, [neg.id]);
// lunes 08-12 y 14-18
await q(`insert into agenda_horario (profesional_id, dia_semana, hora_inicio, hora_fin) values ($1,1,'08:00','12:00'),($1,1,'14:00','18:00')`, [pro.id]);
await expectErr(() => q(`insert into agenda_horario (profesional_id, dia_semana, hora_inicio, hora_fin) values ($1,1,'11:00','13:00')`, [pro.id]), /exclusion|conflict/i, 'franjas de horario cruzadas se rechazan');

// próximo lunes futuro
const [{ d }] = await q(`select (current_date + ((8 - extract(dow from current_date)::int) % 7 + 7))::text as d`);
const libres = () => q(`select inicio, hora_local from horas_libres($1,$2,$3)`, [pro.id, d, srv.id]);
let h = await libres();
ok(h.length === 30, `30 horas libres el lunes ${d} (hay ${h.length})`);
ok(h[0].hora_local === '08:00' && h.at(-1).hora_local === '17:30', `primera 08:00 y última 17:30 (${h[0].hora_local}, ${h.at(-1).hora_local})`);
ok(new Date(h[0].inicio).toISOString().slice(11, 16) === '13:00', `08:00 Colombia se guarda como 13:00 UTC (${new Date(h[0].inicio).toISOString()})`);
const [{ n: domingo }] = await q(`select count(*)::int n from horas_libres($1,($2::date - 1),$3)`, [pro.id, d, srv.id]);
ok(domingo === 0, 'domingo sin horario → 0 horas');

const at = hhmm => `${d} ${hhmm}:00-05`;
const reservar = (hhmm, cel = '3001234567') => q(`select * from reservar_cita($1,$2,$3,'Ana',$4)`, [pro.id, srv.id, at(hhmm), cel]);

const [r1] = await reservar('08:00');
ok(r1.codigo_cancelar?.length === 32, 'reserva 08:00 devuelve código de cancelación');
await expectErr(() => reservar('08:15'), /HORA_NO_DISPONIBLE/, 'reserva 08:15 (se cruza con 08:00-08:30) se rechaza');
await expectErr(() => reservar('08:00'), /HORA_NO_DISPONIBLE/, 'doble reserva 08:00 se rechaza');
const [r2] = await reservar('08:30', '+57 310 555 1234');
ok(!!r2, 'reserva 08:30 pegada a la anterior funciona y acepta +57');
await expectErr(() => reservar('11:45'), /HORA_NO_DISPONIBLE/, '11:45 no cabe (corte 30 min y cierra 12:00)');
await expectErr(() => reservar('12:30'), /HORA_NO_DISPONIBLE/, '12:30 fuera de horario se rechaza');
await expectErr(() => reservar('09:00', '12345'), /CELULAR_INVALIDO/, 'celular inválido se rechaza');

// la restricción por sí sola (como si dos inserts pasaran la validación a la vez)
await expectErr(() => q(`insert into agenda_cita (profesional_id, servicio_id, cliente_nombre, celular, inicio, fin) values ($1,$2,'X','3000000000',$3,$4)`,
  [pro.id, srv.id, at('08:10'), at('08:40')]), /cita_sin_cruces/, 'EXCLUDE bloquea inserción directa que se cruza');

h = await libres();
ok(!h.some(x => ['08:00', '08:15', '08:30', '08:45', '07:45'].includes(x.hora_local)) && h.some(x => x.hora_local === '09:00'),
  'horas_libres ya no ofrece 08:00-08:45 y sí 09:00');

// cancelar
const [v] = await q(`select * from ver_cita($1)`, [r1.codigo_cancelar]);
ok(v.negocio === 'Barbería Don Pepe' && v.servicio === 'Corte', 'ver_cita muestra el detalle');
const [{ cancelar_cita: c1 }] = await q(`select cancelar_cita($1)`, [r1.codigo_cancelar]);
const [{ cancelar_cita: c2 }] = await q(`select cancelar_cita($1)`, [r1.codigo_cancelar]);
ok(c1 === true && c2 === false, 'cancelar funciona una sola vez');
h = await libres();
ok(h.some(x => x.hora_local === '08:00'), '08:00 vuelve a estar libre tras cancelar');

// bloqueo
await q(`insert into agenda_cita (profesional_id, inicio, fin, estado) values ($1,$2,$3,'bloqueo')`, [pro.id, at('14:00'), at('15:00')]);
h = await libres();
ok(!h.some(x => ['14:00', '14:15', '14:30'].includes(x.hora_local)) && h.some(x => x.hora_local === '15:00'), 'bloqueo 14-15 quita esas horas');
await expectErr(() => reservar('14:30'), /HORA_NO_DISPONIBLE/, 'no se puede reservar dentro de un bloqueo');

// RLS
await db.exec(`set role anon; select set_config('request.jwt.claim.sub','',false);`);
const citasAnon = await q(`select * from agenda_cita`);
ok(citasAnon.length === 0, 'anónimo NO ve citas (nombres/celulares)');
const srvAnon = await q(`select * from agenda_servicio`);
ok(srvAnon.length === 1, 'anónimo sí ve servicios');
const hAnon = await q(`select * from horas_libres($1,$2,$3)`, [pro.id, d, srv.id]);
ok(hAnon.length > 0, 'anónimo puede llamar horas_libres');
const [rAnon] = await q(`select * from reservar_cita($1,$2,$3,'Luis','3157778899')`, [pro.id, srv.id, at('10:00')]);
ok(!!rAnon, 'anónimo puede reservar vía función');
await expectErr(() => q(`insert into agenda_cita (profesional_id, cliente_nombre, celular, inicio, fin) values ($1,'X','3000000000',$2,$3)`, [pro.id, at('16:00'), at('16:30')]),
  /row-level security|permission/i, 'anónimo NO puede insertar citas directo');

await db.exec(`reset role; set role authenticated; select set_config('request.jwt.claim.sub','${owner}',false);`);
const citasOwner = await q(`select * from agenda_cita`);
ok(citasOwner.length === 4, `dueño ve sus citas (${citasOwner.length})`);
const upd = await db.query(`update agenda_cita set estado='atendida' where codigo_cancelar=$1`, [r2.codigo_cancelar]);
ok(upd.affectedRows === 1, 'dueño marca atendida');
await db.exec(`select set_config('request.jwt.claim.sub','22222222-2222-2222-2222-222222222222',false);`);
ok((await q(`select * from agenda_cita`)).length === 0, 'otro usuario no ve citas ajenas');
await expectErr(() => q(`insert into agenda_servicio (negocio_id, nombre, minutos) values ($1,'Hack',30)`, [neg.id]), /row-level security/i, 'otro usuario no puede crear servicios en negocio ajeno');

console.log(fails ? `\n${fails} FALLAS` : '\nTodo OK');
process.exit(fails ? 1 : 0);
