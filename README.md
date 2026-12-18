# D` Yanil Nails — PWA de Reservas y Panel de Agenda

Aplicación Web Progresiva (PWA) estática lista para producción para **D` Yanil Nails** (estudio de uñas acrílicas, gel, polygel, nail art, manicure profesional, pedicure spa, cursos y talleres en Santo Domingo, República Dominicana).

Construida en **HTML, CSS y JavaScript vanilla** (sin frameworks pesados), con estética de lujo negro y amarillo dorado (`#0A0A0A`, `#F4C430` y `#FFFFFF`) acorde al logo oficial, modo oscuro/claro, flujo de reservas en 4 pasos con confirmación por WhatsApp (`(829) 619-5823`), bloqueo real de horarios ocupados, gestión de cambios (`?cita=CODIGO`), panel administrativo de agenda, SEO local y soporte offline.

---

## 1. Estructura del proyecto

```text
/
├── index.html               # Página principal, flujo de reservas, SEO, Schema.org y modales
├── styles.css               # Diseño negro y amarillo dorado, modo oscuro/claro y WCAG AA
├── config.js                # Configuración centralizada y catálogo de 14 servicios (compartido)
├── app.js                   # Lógica de reservas, calendario RD, validaciones, sync backend y PWA
├── admin.html               # Panel privado de agenda (control diario, mensual, alertas y export CSV)
├── admin.js                 # Lógica del panel de agenda (Local / Google Sheets / Supabase)
├── manifest.webmanifest     # Metadatos PWA instalable (Android, escritorio e iOS)
├── sw.js                    # Service Worker v3.0.0 (precache, cache-first estáticos, network-first HTML)
├── offline.html             # Página amigable sin conexión con botón directo a WhatsApp
├── robots.txt               # Reglas de rastreo para buscadores
├── sitemap.xml              # Mapa del sitio para SEO local
├── netlify.toml             # Configuración de producción, caché y CSP para Netlify
├── vercel.json              # Configuración de producción, caché y CSP para Vercel
├── supabase-schema.sql      # Script SQL listo para bloquear horarios ocupados y RLS en Supabase
├── google-apps-script.gs    # Backend gratuito con Google Sheets + Google Calendar
├── tests/project.test.js    # Pruebas automatizadas con Node nativo (node --test)
├── README.md                # Esta guía
├── images/                  # Fotografías editoriales del estudio y servicios
└── icons/
    ├── icon-192.png         # Ícono PWA 192x192
    ├── icon-512.png         # Ícono PWA 512x512
    ├── icon-maskable-512.png# Ícono adaptativo (maskable) 512x512
    ├── apple-touch-icon.png # Ícono iOS 180x180
    ├── favicon-32.png       # Favicon PNG 32x32
    ├── icon.svg             # Ícono vectorial SVG
    └── og-image.jpg         # Imagen social 1200x630 (WhatsApp, Facebook, X/Twitter)
```

---

## 2. Configuración centralizada (`config.js`)

Toda la configuración compartida entre `index.html` y `admin.html` vive en **`config.js`**:
- **Dominio de producción:** `https://dyanilnails.netlify.app`
- **WhatsApp oficial:** `(829) 619-5823` (`18296195823`)
- **Catálogo de servicios (`DW_SERVICES`):** 14 servicios con duración exacta (30 a 150 min).
- **Backend (`DW_CONFIG.backend`):** actualmente configurado con `provider: 'sheets'`.
- **Analítica (`DW_CONFIG.analytics`):** listo para GA4 y/o Plausible.

### A. Cambiar a un dominio propio en el futuro
Si más adelante compras un dominio propio (ej. `https://dyanilnails.com`), actualiza `https://dyanilnails.netlify.app` en:
1. `config.js` (`siteUrl` y `siteHost`).
2. `index.html` (`canonical`, `og:url`, `og:image`, `twitter:image` y el bloque `application/ld+json`).
3. `robots.txt` (`Sitemap:`).
4. `sitemap.xml` (`<loc>`).

### B. Backend de bloqueo de horarios ocupados

#### Opción activa: Google Sheets + Google Calendar (`provider: 'sheets'`)
1. Abre tu hoja de cálculo en Google Sheets y ve a **Extensiones > Apps Script**.
2. Pega el contenido actualizado de `google-apps-script.gs`.
3. Configura tu clave privada de administradora (no hardcodeada en el código):
   - Ve a **Configuración del proyecto > Propiedades del script > Añadir propiedad del script**.
   - **Propiedad:** `ADMIN_PIN`
   - **Valor:** una clave fuerte (recomendado 8+ caracteres).
   - El script valida la clave vía `POST` (nunca en la URL) y bloquea 10 minutos tras 5 intentos fallidos.
4. Ve a **Implementar > Administrar implementaciones > Editar > Nueva versión > Implementar** (o **Nueva implementación > Aplicación web**: *Ejecutar como Yo*, *Quién tiene acceso: Cualquier persona*).
5. Verifica que la URL `/exec` esté en `DW_CONFIG.backend.sheetsWebAppUrl` dentro de `config.js`.

#### Opción alternativa: Supabase (`provider: 'supabase'`)
1. Crea un proyecto gratuito en [supabase.com](https://supabase.com).
2. En **SQL Editor**, ejecuta `supabase-schema.sql`:
   - Crea `public.appointments`, el trigger anti-solapamiento y políticas RLS que protegen los datos personales (PII), fuerzan `deposit_paid = false` en reservas públicas y restringen el acceso admin a usuarios con `app_metadata.role = 'admin'`.
3. En **Authentication > Providers > Email**, deshabilita registros públicos (**Enable Sign Ups = OFF**) y crea manualmente tu usuario administradora con `app_metadata: { "role": "admin" }`.
4. Copia tu **Project URL** y **anon public key** en `DW_CONFIG.backend` dentro de `config.js` y cambia `provider: 'supabase'`.

### C. Activar Analítica (Google Analytics 4 o Plausible)
En `config.js`, completa uno o ambos campos en `DW_CONFIG.analytics`:
```js
analytics: {
  ga4MeasurementId: 'G-XXXXXXXXXX',       // Tu ID de medición de GA4
  plausibleDomain: 'dyanilnails.netlify.app' // O tu dominio en Plausible
}
```
Eventos configurados automáticamente:
- `reserva_iniciada`: al seleccionar un servicio en el paso 1.
- `reserva_confirmada`: al confirmar la cita (incluye servicio, duración, fecha, depósito y domingo).
- `solicitud_cambio_cita`: al solicitar reprogramación, cambio de servicio o cancelación.
- `clic_whatsapp`: al tocar cualquier botón de WhatsApp.
- `pwa_instalada`: cuando una clienta instala la app.

---

## 3. Despliegue gratis con HTTPS

### Opción A: Netlify (incluye `netlify.toml` listo)
1. En [app.netlify.com](https://app.netlify.com), conecta tu repositorio de GitHub (o arrastra la carpeta en **Deploy manually**).
2. Deja **Build command** vacío y **Publish directory:** `.`.
3. Netlify aplicará automáticamente `netlify.toml`, incluyendo:
   - `Content-Security-Policy`, `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
   - `Cache-Control: no-cache, no-store, must-revalidate` para `/sw.js`.
   - `Content-Type: application/manifest+json` para `/manifest.webmanifest`.
   - `no-store` y `X-Robots-Tag: noindex, nofollow` para `/admin.html` y `/admin.js`.

### Opción B: Vercel (incluye `vercel.json` listo)
1. Importa tu repositorio en [vercel.com](https://vercel.com) o ejecuta `npx vercel --prod`.
2. Selecciona **Framework Preset: Other** y **Output Directory:** `.`.

> **Nota de actualización de caché:** Cuando actualices `styles.css`, `config.js`, `app.js` o `sw.js`, incrementa `CACHE_VERSION` en `sw.js` (por ejemplo de `v3.0.0` a `v3.0.1`). Las usuarias verán el aviso *"Hay una nueva versión disponible"* con el botón **Actualizar ahora**, sin recargarles la página a mitad de una reserva.

---

## 4. Verificación local y Lighthouse

### Pruebas automatizadas (sin dependencias)
Con Node.js 18+ puedes validar la lógica de reservas, la seguridad de Google Apps Script y la integridad de todos los archivos antes de desplegar:
```powershell
node --test
```

### Prueba local
Los Service Workers requieren `localhost` o `HTTPS`:
```powershell
npx serve . -l 3000
```
Abre `http://localhost:3000` (pública) y `http://localhost:3000/admin.html` (panel privado).

### Verificación en Chrome DevTools (`F12`)
1. **Application > Manifest:** Verifica `D` Yanil Nails`, `theme_color: #0A0A0A`, `background_color: #0A0A0A`, `display: standalone` y los 3 íconos sin advertencias.
2. **Application > Service Workers:** Confirma que `sw.js` esté activo, prueba el modo **Offline** y navega a `/ruta-inexistente` para validar `offline.html`.
3. **Application > Cache Storage:** Verifica `dyanil-static-v3.0.0` (con `index.html`, `styles.css`, `config.js`, `app.js`, `offline.html`, `manifest.webmanifest`, íconos, `logo.jpg` y `hero-editorial.jpg`).
4. **Lighthouse (Mobile en Incógnito):** Audita **Performance**, **Accessibility**, **Best Practices** y **SEO** buscando superar **90/100**.

---

## 5. Lista de pruebas (QA Checklist)

### Instalación PWA y Offline
- [ ] **Android (Chrome):** Botón **App** / banner de instalación funcional; abre en modo `standalone` con el logo oficial **D` Yanil Nails** negro y amarillo dorado.
- [ ] **iPhone / iPad (Safari):** Aviso e instrucciones de instalación visibles; `apple-touch-icon.png` nítido.
- [ ] **Actualización SW:** Al subir `CACHE_VERSION`, aparece la barra superior con **Actualizar ahora** (sin recargar automáticamente en medio de una reserva).
- [ ] **Modo Offline:** Aviso de sin conexión activo y `offline.html` muestra el botón directo a WhatsApp (`wa.me/18296195823`).

### Flujo de reserva (`index.html`)
- [ ] **Paso 1:** Los 14 servicios muestran duraciones exactas (30 a 150 min) y filtros por categoría.
- [ ] **Depósito 30%:** Aviso visible en Paso 1, Paso 3 y Paso 4 para servicios > 60 min (*Uñas acrílicas completas*, *Retoque acrílico*, *Uñas en gel*, *Polygel* y *Pedicure spa*).
- [ ] **Paso 2:** Bloquea fechas pasadas, horarios fuera de 9:00 AM – 7:00 PM (Lun–Sáb) y horarios ocupados; domingos muestran aviso especial + enlace a WhatsApp.
- [ ] **Paso 3:** Valida teléfono RD (`809`/`829`/`849`), correo, privacidad y campo honeypot (`#client-website`).
- [ ] **Paso 4:** Confirmación por WhatsApp (`https://wa.me/18296195823`), descarga `.ics` (recordatorio 24 h) y enlace personal `?cita=CODIGO`.

### Panel de agenda (`admin.html`)
- [ ] Acceso autenticado por `POST` con `ADMIN_PIN` (sin exponer clave en URL).
- [ ] Muestra alerta de error visible si falla la conexión con el backend.
- [ ] Alertas de citas próximas (24 h y urgentes <2 h) funcionando incluso al cambiar de mes o en fin de mes.
- [ ] Cita manual filtra horas según duración del servicio y valida solapamientos; reactivar citas canceladas bloquea solapamientos y recrea el evento en Google Calendar.
- [ ] Exportación CSV protegida contra Formula Injection y compatible con Excel (UTF-8 con BOM).
