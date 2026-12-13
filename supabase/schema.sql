-- =====================================================================
-- AgendaYa · esquema completo para Supabase
-- Pégalo entero en: Supabase → SQL Editor → New query → Run.
-- Se puede volver a correr: borra y recrea las funciones y políticas.
--
-- Regla de oro de las horas:
--   * En la base TODO es timestamptz (se guarda en UTC).
--   * Los horarios de trabajo (hora_inicio, hora_fin) son hora local de Colombia.
--   * La conversión se hace siempre con la zona 'America/Bogota' (UTC-5, sin horario de verano).
-- =====================================================================

create extension if not exists btree_gist;   -- permite mezclar "=" (uuid) y "&&" (rangos) en un índice GiST

-- ---------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------
create table if not exists agenda_negocio (
  id        uuid primary key default gen_random_uuid(),
  nombre    text not null check (length(trim(nombre)) > 0),
  slug      text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  owner_id  uuid not null default auth.uid() references auth.users(id) on delete cascade
);

create table if not exists agenda_profesional (
  id          uuid primary key default gen_random_uuid(),
  negocio_id  uuid not null references agenda_negocio(id) on delete cascade,
  nombre      text not null check (length(trim(nombre)) > 0),
  activo      boolean not null default true
);

create table if not exists agenda_servicio (
  id          uuid primary key default gen_random_uuid(),
  negocio_id  uuid not null references agenda_negocio(id) on delete cascade,
  nombre      text not null check (length(trim(nombre)) > 0),
  minutos     int  not null check (minutos between 5 and 480),
  precio      numeric(12,0) not null default 0 check (precio >= 0),   -- pesos colombianos, sin decimales
  activo      boolean not null default true
);

-- dia_semana: 0 = domingo, 1 = lunes … 6 = sábado (igual que extract(dow) en Postgres y Date.getDay() en JS).
-- Se pueden poner varias filas el mismo día para turnos partidos (ej. 8-12 y 14-19).
create table if not exists agenda_horario (
  id              uuid primary key default gen_random_uuid(),
  profesional_id  uuid not null references agenda_profesional(id) on delete cascade,
  dia_semana      smallint not null check (dia_semana between 0 and 6),
  hora_inicio     time not null,
  hora_fin        time not null,
  check (hora_fin > hora_inicio),
  -- tampoco se permiten dos franjas del mismo profesional que se crucen el mismo día
  exclude using gist (
    profesional_id with =,
    dia_semana with =,
    tsrange('2000-01-01'::date + hora_inicio, '2000-01-01'::date + hora_fin) with &&
  )
);

-- estado:
--   reservada  → el cliente reservó
--   atendida   → el negocio la marcó como atendida
--   no_vino    → el cliente no llegó
--   cancelada  → la canceló el cliente o el negocio (libera la hora)
--   bloqueo    → hora bloqueada por el negocio (almuerzo, diligencia…). No tiene cliente ni servicio.
create table if not exists agenda_cita (
  id               uuid primary key default gen_random_uuid(),
  profesional_id   uuid not null references agenda_profesional(id) on delete cascade,
  servicio_id      uuid references agenda_servicio(id) on delete set null,
  cliente_nombre   text,
  celular          text,
  inicio           timestamptz not null,
  fin              timestamptz not null,
  estado           text not null default 'reservada'
                   check (estado in ('reservada','atendida','no_vino','cancelada','bloqueo')),
  codigo_cancelar  text not null unique default replace(gen_random_uuid()::text, '-', ''),
  creada_en        timestamptz not null default now(),
  check (fin > inicio),
  check (estado = 'bloqueo' or (cliente_nombre is not null and celular is not null)),

  -- *** La pieza clave: la base de datos misma impide dos citas que se crucen
  -- para el mismo profesional. Si dos personas tocan "Reservar" al mismo tiempo,
  -- una entra y la otra recibe el error 23P01 (exclusion_violation).
  -- '[)' = incluye el inicio y excluye el fin, así 10:00-10:30 y 10:30-11:00 NO chocan.
  -- Las canceladas no cuentan, para que la hora quede libre otra vez.
  constraint cita_sin_cruces exclude using gist (
    profesional_id with =,
    tstzrange(inicio, fin, '[)') with &&
  ) where (estado <> 'cancelada')
);

create index if not exists agenda_cita_prof_inicio on agenda_cita (profesional_id, inicio);
create index if not exists agenda_profesional_negocio on agenda_profesional (negocio_id);
create index if not exists agenda_servicio_negocio on agenda_servicio (negocio_id);
create index if not exists agenda_horario_prof on agenda_horario (profesional_id, dia_semana);

-- ---------------------------------------------------------------------
-- Ayudante de permisos: ¿el usuario conectado es dueño de este negocio?
-- security definer para que las políticas no se llamen en bucle entre tablas.
-- ---------------------------------------------------------------------
create or replace function agenda_es_dueno(p_negocio uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from agenda_negocio where id = p_negocio and owner_id = auth.uid());
$$;

create or replace function agenda_es_dueno_prof(p_profesional uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from agenda_profesional p
    join agenda_negocio n on n.id = p.negocio_id
    where p.id = p_profesional and n.owner_id = auth.uid()
  );
$$;

-- ---------------------------------------------------------------------
-- horas_libres(profesional, fecha, servicio)
-- Devuelve los espacios donde cabe el servicio completo ese día.
--   fecha     = día en hora de Colombia
--   p_paso    = cada cuántos minutos se ofrece una hora (15 → 9:00, 9:15, 9:30…)
-- Solo devuelve horas futuras (con p_anticipacion minutos de margen).
-- ---------------------------------------------------------------------
drop function if exists horas_libres(uuid, date, uuid, int, int);
create or replace function horas_libres(
  p_profesional    uuid,
  p_fecha          date,
  p_servicio       uuid,
  p_paso           int default 15,
  p_anticipacion   int default 30
)
returns table (inicio timestamptz, fin timestamptz, hora_local text)
language sql stable security definer set search_path = public
as $$
  with srv as (
    -- el servicio tiene que ser del mismo negocio que el profesional
    select make_interval(mins => s.minutos) as dur
    from agenda_servicio s
    join agenda_profesional p on p.negocio_id = s.negocio_id
    where s.id = p_servicio and p.id = p_profesional and s.activo and p.activo
  ),
  franjas as (
    -- convierte "lunes 08:00-12:00 en Colombia" a instantes UTC reales de esa fecha
    select ((p_fecha + h.hora_inicio) at time zone 'America/Bogota') as desde,
           ((p_fecha + h.hora_fin)    at time zone 'America/Bogota') as hasta
    from agenda_horario h
    where h.profesional_id = p_profesional
      and h.dia_semana = extract(dow from p_fecha)
  ),
  candidatos as (
    select g as inicio, g + srv.dur as fin
    from franjas, srv,
         generate_series(franjas.desde, franjas.hasta - srv.dur, make_interval(mins => p_paso)) g
  )
  select c.inicio, c.fin,
         to_char(c.inicio at time zone 'America/Bogota', 'HH24:MI') as hora_local
  from candidatos c
  where c.inicio >= now() + make_interval(mins => p_anticipacion)
    and not exists (
      select 1 from agenda_cita a
      where a.profesional_id = p_profesional
        and a.estado <> 'cancelada'
        and tstzrange(a.inicio, a.fin, '[)') && tstzrange(c.inicio, c.fin, '[)')
    )
  order by c.inicio;
$$;

-- ---------------------------------------------------------------------
-- reservar_cita: la única forma en que un cliente anónimo crea una cita.
-- Revisa que la hora esté dentro del horario y libre; si dos llegan a la vez,
-- la restricción cita_sin_cruces deja pasar solo a una.
-- Devuelve el código para cancelar.
-- ---------------------------------------------------------------------
create or replace function reservar_cita(
  p_profesional  uuid,
  p_servicio     uuid,
  p_inicio       timestamptz,
  p_nombre       text,
  p_celular      text
)
returns table (cita_id uuid, codigo_cancelar text, inicio timestamptz, fin timestamptz)
language plpgsql volatile security definer set search_path = public
as $$
#variable_conflict use_column
declare
  v_cel  text := regexp_replace(coalesce(p_celular, ''), '\D', '', 'g');
  v_fin   timestamptz;
  v_fecha date := (p_inicio at time zone 'America/Bogota')::date;
  v_id    uuid;
  v_cod   text;
begin
  if length(trim(coalesce(p_nombre, ''))) < 2 then
    raise exception 'NOMBRE_INVALIDO' using errcode = 'P0001';
  end if;
  if length(v_cel) = 12 and left(v_cel, 2) = '57' then
    v_cel := substr(v_cel, 3);              -- acepta +57 300 123 4567
  end if;
  if v_cel !~ '^3\d{9}$' then
    raise exception 'CELULAR_INVALIDO' using errcode = 'P0001';
  end if;

  select h.fin into v_fin
  from horas_libres(p_profesional, v_fecha, p_servicio) h
  where h.inicio = p_inicio;

  if v_fin is null then
    raise exception 'HORA_NO_DISPONIBLE' using errcode = 'P0001';
  end if;

  begin
    insert into agenda_cita (profesional_id, servicio_id, cliente_nombre, celular, inicio, fin)
    values (p_profesional, p_servicio, trim(p_nombre), v_cel, p_inicio, v_fin)
    returning id, agenda_cita.codigo_cancelar into v_id, v_cod;
  exception when exclusion_violation then
    -- alguien reservó esa hora en el mismo instante
    raise exception 'HORA_NO_DISPONIBLE' using errcode = 'P0001';
  end;

  return query select v_id, v_cod, p_inicio, v_fin;
end;
$$;

-- ---------------------------------------------------------------------
-- Enlace de cancelación: ver y cancelar con el código (sin iniciar sesión).
-- ---------------------------------------------------------------------
create or replace function ver_cita(p_codigo text)
returns table (negocio text, slug text, profesional text, servicio text,
               inicio timestamptz, fin timestamptz, estado text, cliente_nombre text)
language sql stable security definer set search_path = public
as $$
  select n.nombre, n.slug, p.nombre, s.nombre, c.inicio, c.fin, c.estado, c.cliente_nombre
  from agenda_cita c
  join agenda_profesional p on p.id = c.profesional_id
  join agenda_negocio n on n.id = p.negocio_id
  left join agenda_servicio s on s.id = c.servicio_id
  where c.codigo_cancelar = p_codigo and c.estado <> 'bloqueo';
$$;

create or replace function cancelar_cita(p_codigo text)
returns boolean
language plpgsql volatile security definer set search_path = public
as $$
begin
  update agenda_cita
     set estado = 'cancelada'
   where codigo_cancelar = p_codigo
     and estado = 'reservada'
     and inicio > now();
  return found;
end;
$$;

-- ---------------------------------------------------------------------
-- Seguridad (RLS)
--   * Público (anon): puede leer negocio, profesionales, servicios y horarios.
--     NO puede leer citas (tienen nombres y celulares): usa las funciones de arriba.
--   * Dueño (authenticated): todo sobre su propio negocio.
-- ---------------------------------------------------------------------
alter table agenda_negocio     enable row level security;
alter table agenda_profesional enable row level security;
alter table agenda_servicio    enable row level security;
alter table agenda_horario     enable row level security;
alter table agenda_cita        enable row level security;

drop policy if exists negocio_publico on agenda_negocio;
drop policy if exists negocio_dueno   on agenda_negocio;
create policy negocio_publico on agenda_negocio for select using (true);
create policy negocio_dueno   on agenda_negocio for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists profesional_publico on agenda_profesional;
drop policy if exists profesional_dueno   on agenda_profesional;
create policy profesional_publico on agenda_profesional for select using (true);
create policy profesional_dueno   on agenda_profesional for all to authenticated
  using (agenda_es_dueno(negocio_id)) with check (agenda_es_dueno(negocio_id));

drop policy if exists servicio_publico on agenda_servicio;
drop policy if exists servicio_dueno   on agenda_servicio;
create policy servicio_publico on agenda_servicio for select using (true);
create policy servicio_dueno   on agenda_servicio for all to authenticated
  using (agenda_es_dueno(negocio_id)) with check (agenda_es_dueno(negocio_id));

drop policy if exists horario_publico on agenda_horario;
drop policy if exists horario_dueno   on agenda_horario;
create policy horario_publico on agenda_horario for select using (true);
create policy horario_dueno   on agenda_horario for all to authenticated
  using (agenda_es_dueno_prof(profesional_id)) with check (agenda_es_dueno_prof(profesional_id));

drop policy if exists cita_dueno on agenda_cita;
create policy cita_dueno on agenda_cita for all to authenticated
  using (agenda_es_dueno_prof(profesional_id)) with check (agenda_es_dueno_prof(profesional_id));

-- Las funciones públicas sí se pueden llamar sin sesión; las de permisos no hace falta exponerlas.
revoke execute on function agenda_es_dueno(uuid)      from public, anon;
revoke execute on function agenda_es_dueno_prof(uuid) from public, anon;
grant  execute on function agenda_es_dueno(uuid)      to authenticated;
grant  execute on function agenda_es_dueno_prof(uuid) to authenticated;
grant  execute on function horas_libres(uuid, date, uuid, int, int)               to anon, authenticated;
grant  execute on function reservar_cita(uuid, uuid, timestamptz, text, text)     to anon, authenticated;
grant  execute on function ver_cita(text)                                         to anon, authenticated;
grant  execute on function cancelar_cita(text)                                    to anon, authenticated;
