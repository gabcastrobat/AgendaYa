# AgendaYa: reservas de citas sin cruces

El cliente abre un enlace, elige servicio, profesional, día y hora libre, y reserva. El negocio ve la agenda del día en el celular, marca "atendido" o "no vino" y bloquea horas. **Nadie puede reservar dos veces la misma hora**: lo impide la propia base de datos.

```
agendaya/
├── supabase/
│   ├── schema.sql        ← todo el backend: tablas, restricción anti-cruces, funciones, seguridad
│   └── test/             ← 29 pruebas del SQL (corren en tu PC, sin tocar Supabase)
└── web/                  ← la app (HTML + JS, sin build). Esta carpeta es la que se despliega
    ├── config.js         ← aquí van la URL y la clave pública de tu proyecto
    ├── reservar.html     ← página pública: servicio → día y hora → datos y confirmar
    ├── cancelar.html     ← enlace de cancelación que recibe el cliente
    ├── panel.html        ← panel del negocio (agenda del día + configuración)
    └── index.html        ← portada simple con botón al panel
```

## Puesta en marcha (unos 15 minutos)

### 1. Base de datos
1. Abre tu **segundo proyecto** de Supabase (el de las apps 4 y 5).
2. Ve a **SQL Editor → New query**, pega todo `supabase/schema.sql` y dale **Run**.
   Se puede volver a correr sin problema si cambias algo.

### 2. Inicio de sesión del negocio
En **Authentication → Sign In / Providers → Email**:
- Para probar rápido, apaga **Confirm email**: así la cuenta queda lista al crearla.
- Si lo dejas prendido, pon tu URL desplegada en **Authentication → URL Configuration → Site URL**. Si no lo haces, el correo de confirmación apunta a `localhost`.

### 3. Conectar la web
En `web/config.js` pega la **Project URL** y la clave **publishable** (o `anon`). Las encuentras en el botón **Connect** o en **Project Settings → API Keys**.
Nunca pongas la clave `secret` / `service_role`: esta clave queda visible en el navegador.

### 4. Probar en tu computador
```powershell
cd agendaya\web
python -m http.server 5500
```
Abre `http://localhost:5500/panel.html`, crea tu cuenta y tu negocio. Luego agrega servicios, profesionales y horario en **Configurar**. Copia el enlace público y ábrelo en el celular.
(Hace falta un servidor: si abres los `.html` con doble clic no funcionan, porque usan módulos de JavaScript.)

### 5. Desplegar
La carpeta `web/` es un sitio estático. Puedes subirla a cualquiera de estos:
- **Netlify:** arrastra la carpeta `web` a https://app.netlify.com/drop
- **Vercel / Cloudflare Pages / GitHub Pages:** usa `web` como carpeta raíz, sin comando de build.

Después pon esa URL como Site URL en Supabase (paso 2).

## Cómo funciona lo difícil

### Doble reserva imposible
```sql
constraint cita_sin_cruces exclude using gist (
  profesional_id with =,
  tstzrange(inicio, fin, '[)') with &&
) where (estado <> 'cancelada')
```
"No puede haber dos filas con el mismo profesional cuyos rangos de tiempo se crucen". `btree_gist` permite mezclar el `=` del uuid con el `&&` (se cruzan) del rango. `'[)'` hace que 10:00–10:30 y 10:30–11:00 **no** choquen. Las canceladas no cuentan, así la hora se libera.
Si dos personas tocan "Reservar" en el mismo milisegundo, Postgres deja entrar a una y a la otra le da el error `23P01`. La función `reservar_cita` lo convierte en "Esa hora se acaba de ocupar".

Los **bloqueos** del negocio son citas con `estado = 'bloqueo'`, así que la misma restricción los protege: no se puede reservar encima de un almuerzo, ni bloquear encima de una cita.

### Horas libres y zona horaria
- `inicio` y `fin` son `timestamptz` y Postgres los guarda en UTC.
- El horario de trabajo (`hora_inicio`, `hora_fin`) está en **hora de Colombia**, que es lo que escribe el dueño.
- `horas_libres` convierte "lunes 08:00 en Colombia" a un instante UTC con `(fecha + hora) at time zone 'America/Bogota'` y genera candidatos cada 15 min donde cabe el servicio completo. Quita los que se cruzan con citas o bloqueos y los que ya pasaron (con 30 min de margen).
- La web muestra todo con `timeZone: 'America/Bogota'`, así que un cliente con el celular en otra zona ve la hora correcta.

Parámetros opcionales: `horas_libres(prof, fecha, servicio, p_paso => 15, p_anticipacion => 30)`.

### Seguridad (RLS)
| Quién | Puede |
|---|---|
| Cualquiera (sin sesión) | leer negocio, servicios, profesionales y horarios; llamar `horas_libres`, `reservar_cita`, `ver_cita`, `cancelar_cita` |
| Cualquiera | **no** puede leer la tabla de citas, porque tiene nombres y celulares |
| Dueño con sesión | todo sobre **su** negocio, y nada sobre negocios ajenos |

`reservar_cita` vuelve a validar en el servidor que la hora esté dentro del horario y libre. Así nadie puede saltarse la página y meter una cita a las 3 a. m. El celular se valida como móvil colombiano: 10 dígitos que empiezan por 3, y acepta `+57`.

## Pruebas del SQL
Corren en tu PC con PGlite (Postgres compilado a WebAssembly). No tocan tu proyecto:
```powershell
cd agendaya\supabase\test
npm install
npm test
```
Revisan cruces, bordes (11:45 no cabe si cierras a las 12:00), la conversión 08:00 Colombia → 13:00 UTC, cancelar y volver a liberar, bloqueos, celular inválido y los permisos de anónimo, dueño y otro usuario.

## Antes de dársela a la barbería
- [ ] Crea el negocio con los servicios y precios reales, y el horario de cada barbero (con la hora de almuerzo como dos franjas).
- [ ] Haz 3 reservas de prueba desde otro celular, cancela una con el enlace y confirma que la hora vuelve a aparecer.
- [ ] Intenta reservar la misma hora en dos celulares a la vez: solo una debe entrar.
- [ ] Pregúntales cada semana: ¿qué falló? ¿qué hicieron por fuera de la app?

## Mejora para después: recordatorio el día antes
Una Edge Function programada con `pg_cron` que cada mañana busque las citas `reservada` de mañana y mande un WhatsApp (por ejemplo con la API de WhatsApp Cloud) o un correo. Con el modelo actual ya tienes todo lo necesario: `celular`, `inicio` y `codigo_cancelar` para incluir el enlace de cancelación en el mensaje.
