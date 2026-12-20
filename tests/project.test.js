'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const readProjectFile = (relPath) => fs.readFileSync(path.join(ROOT, relPath), 'utf8');

function loadAppContext() {
  const noop = () => {};
  const fakeEl = () => ({
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {},
    classList: { add: noop, remove: noop, toggle: noop },
    setAttribute: noop,
    removeAttribute: noop,
    addEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: noop,
    focus: noop,
    reset: noop
  });

  const ctx = vm.createContext({
    console,
    Date,
    Intl,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    JSON,
    URLSearchParams,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
    navigator: { onLine: true, userAgent: 'node-test', platform: 'Win32', maxTouchPoints: 0 },
    location: { origin: 'https://dyanil-nails.vercel.app', search: '' },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    matchMedia: () => ({ matches: false }),
    document: {
      documentElement: { getAttribute: () => 'dark', setAttribute: noop },
      body: { style: {}, appendChild: noop },
      head: { appendChild: noop },
      getElementById: () => fakeEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => fakeEl(),
      addEventListener: noop
    },
    addEventListener: noop
  });
  ctx.window = ctx;

  vm.runInContext(readProjectFile('config.js'), ctx, { filename: 'config.js' });
  vm.runInContext(readProjectFile('app.js'), ctx, { filename: 'app.js' });
  return ctx;
}

function loadAppsScriptHarness(configuredPin = 'ClaveFuerte#2026', extraProps = {}) {
  const rows = [[
    'Código', 'Fecha', 'InicioMin', 'DuraciónMin', 'Hora',
    'Servicio', 'Cliente', 'Teléfono', 'Correo', 'Notas',
    'Depósito30%', 'DomingoEspecial', 'Estado', 'CreadoEn', 'DepósitoPagado', 'EventoCalendarId'
  ]];
  const calendarEvents = new Map();
  let nextEventId = 1;
  const cacheStore = {};
  const sentEmails = [];
  const fetchedUrls = [];

  const sheetMock = {
    getDataRange: () => ({ getValues: () => rows.map((r) => [...r]) }),
    appendRow: (row) => rows.push([...row]),
    getRange: (rowNum, colNum) => ({
      setValue: (val) => {
        rows[rowNum - 1][colNum - 1] = val;
      }
    })
  };

  const calMock = {
    createEvent: (title, startDate, endDate, opts) => {
      const id = `ev_${nextEventId++}`;
      const evObj = {
        id,
        title,
        startDate,
        endDate,
        opts,
        reminders: [],
        addPopupReminder: (m) => evObj.reminders.push(m),
        getId: () => id,
        deleteEvent: () => { calendarEvents.delete(id); }
      };
      calendarEvents.set(id, evObj);
      return evObj;
    },
    getEventById: (id) => calendarEvents.get(id) || null
  };

  const ctx = vm.createContext({
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => {
          if (k === 'ADMIN_PIN') return configuredPin;
          return Object.prototype.hasOwnProperty.call(extraProps, k) ? extraProps[k] : null;
        }
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => cacheStore[k] || null,
        put: (k, v) => { cacheStore[k] = v; },
        remove: (k) => { delete cacheStore[k]; }
      })
    },
    LockService: {
      getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: () => sheetMock,
        insertSheet: () => sheetMock
      })
    },
    CalendarApp: {
      getCalendarById: () => calMock
    },
    MailApp: {
      sendEmail: (to, subject, body, opts) => {
        sentEmails.push({ to, subject, body, opts });
      }
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        fetchedUrls.push({ url, opts });
        return { getResponseCode: () => 200 };
      }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt) => ({
        _text: txt,
        setMimeType() { return this; },
        getContent() { return this._text; }
      })
    },
    Utilities: {
      formatDate: (d) => d.toISOString().slice(0, 10)
    }
  });

  vm.runInContext(readProjectFile('google-apps-script.gs'), ctx, { filename: 'google-apps-script.gs' });

  const parseOut = (out) => JSON.parse(out.getContent());
  return { ctx, rows, calendarEvents, cacheStore, sentEmails, fetchedUrls, parseOut };
}

test('config.js expone dominio, WhatsApp y catálogo de 14 servicios válidos', () => {
  const ctx = loadAppContext();
  assert.equal(ctx.DW_CONFIG.salonName, 'D` Yanil Nails');
  assert.equal(ctx.DW_CONFIG.siteUrl, 'https://dyanil-nails.vercel.app');
  assert.equal(ctx.DW_CONFIG.siteHost, 'dyanil-nails.vercel.app');
  assert.equal(ctx.DW_CONFIG.whatsappNumber, '18296195823');
  assert.equal(ctx.DW_CONFIG.whatsappDisplay, '(829) 619-5823');
  assert.equal(ctx.DW_SERVICES.length, 14);

  const ids = new Set();
  for (const s of ctx.DW_SERVICES) {
    assert.ok(s.id && s.name && s.duration > 0);
    assert.ok(!ids.has(s.id), `Servicio duplicado: ${s.id}`);
    ids.add(s.id);
    assert.ok(fs.existsSync(path.join(ROOT, s.image.slice(1))), `Imagen faltante: ${s.image}`);
  }
});

test('app.js: detección de solapamientos (hasOverlap)', () => {
  const ctx = loadAppContext();
  const existing = [{ startMin: 600, duration: 90 }]; // 10:00 - 11:30

  assert.equal(ctx.hasOverlap(600, 60, existing), true, 'Mismo inicio debe solapar');
  assert.equal(ctx.hasOverlap(570, 60, existing), true, '9:30-10:30 solapa con 10:00');
  assert.equal(ctx.hasOverlap(660, 45, existing), true, '11:00-11:45 solapa con 11:30');
  assert.equal(ctx.hasOverlap(540, 60, existing), false, '9:00-10:00 contiguo antes NO solapa');
  assert.equal(ctx.hasOverlap(690, 60, existing), false, '11:30-12:30 contiguo después NO solapa');
});

test('app.js: validación y formato de teléfonos de República Dominicana', () => {
  const ctx = loadAppContext();
  assert.equal(ctx.normalizeDominicanPhone('8095551234'), '(809) 555-1234');
  assert.equal(ctx.normalizeDominicanPhone('1-829-555-9876'), '(829) 555-9876');
  assert.equal(ctx.normalizeDominicanPhone('(829) 619-5823'), '(829) 619-5823');
  assert.equal(ctx.normalizeDominicanPhone('800-555-1234'), null, 'Prefijo 800 inválido');
  assert.equal(ctx.normalizeDominicanPhone('809-555-123'), null, 'Falta un dígito');
  assert.equal(ctx.normalizeDominicanPhone(''), null);
});

test('app.js: utilidades de formato, escape HTML y enlaces', () => {
  const ctx = loadAppContext();
  assert.equal(ctx.formatDuration(45), '45 min');
  assert.equal(ctx.formatDuration(60), '1 h (60 min)');
  assert.equal(ctx.formatDuration(150), '2 h 30 min (150 min)');
  assert.equal(ctx.formatTime12h(540), '9:00 AM');
  assert.equal(ctx.formatTime12h(720), '12:00 PM');
  assert.equal(ctx.formatTime12h(1140), '7:00 PM');
  assert.equal(ctx.escapeHtml('<script>"\'&'), '&lt;script&gt;&quot;&#39;&amp;');
  assert.equal(ctx.isSundayDate('2026-12-20'), true);
  assert.equal(ctx.isSundayDate('2026-12-21'), false);
  assert.ok(ctx.buildWhatsAppUrl('Hola').startsWith('https://wa.me/18296195823?text='));
  assert.equal(ctx.buildBookingChangeUrl('DY-4K9P'), 'https://dyanil-nails.vercel.app/?cita=DY-4K9P');
});

test('google-apps-script.gs: reserva pública endurecida, zona horaria RD y protección PII', () => {
  const { ctx, rows, calendarEvents, sentEmails, fetchedUrls, parseOut } = loadAppsScriptHarness(
    'ClaveFuerte#2026',
    { CALLMEBOT_APIKEY: '123456' }
  );

  // Intento de reserva pública manipulando status y depositPaid + formula injection en nombre
  const createRes = parseOut(ctx.doPost({
    postData: {
      contents: JSON.stringify({
        code: 'DW-A1B2',
        date: '2026-12-21',
        startMin: 600,
        duration: 90,
        timeLabel: '10:00 AM',
        serviceName: 'Uñas en gel',
        name: '=HYPERLINK("http://evil")',
        phone: '(809) 555-1234',
        email: 'ana@correo.com',
        notes: '+1+1',
        status: 'completed',
        depositPaid: true
      })
    }
  }));

  assert.equal(createRes.ok, true);
  assert.equal(rows.length, 2);
  assert.equal(rows[1][6], '\'=HYPERLINK("http://evil")', 'Formula injection neutralizada en nombre');
  assert.equal(rows[1][9], "'+1+1", 'Formula injection neutralizada en notas');
  assert.equal(rows[1][10], 'Sí', 'Duración 90 min requiere depósito');
  assert.equal(rows[1][12], 'confirmed', 'Status forzado a confirmed en reserva pública');
  assert.equal(rows[1][14], 'No', 'depositPaid forzado a No en reserva pública');

  // Verificar hora en Google Calendar (10:00 AM RD = 14:00 UTC)
  const ev = calendarEvents.get(rows[1][15]);
  assert.ok(ev, 'Evento de Calendar creado');
  assert.equal(ev.startDate.toISOString(), '2026-12-21T14:00:00.000Z');
  assert.equal(ev.endDate.toISOString(), '2026-12-21T15:30:00.000Z');

  // Verificar envío de correos al salón (yanilreyes342@gmail.com) y a la clienta
  assert.equal(sentEmails.length, 2, 'Debe enviar aviso al salón y confirmación a la clienta');
  assert.equal(sentEmails[0].to, 'yanilreyes342@gmail.com');
  assert.equal(sentEmails[0].opts.replyTo, 'ana@correo.com');
  assert.equal(sentEmails[1].to, 'ana@correo.com');
  assert.equal(sentEmails[1].opts.replyTo, 'yanilreyes342@gmail.com');
  assert.ok(sentEmails[1].opts.htmlBody.includes('(829) 619-5823'));
  assert.ok(sentEmails[1].opts.htmlBody.includes('https://dyanil-nails.vercel.app/?cita=DW-A1B2'));

  // Verificar envío automático de WhatsApp vía CallMeBot cuando CALLMEBOT_APIKEY está configurado
  assert.equal(fetchedUrls.length, 1, 'Debe disparar alerta CallMeBot al WhatsApp del salón');
  assert.ok(fetchedUrls[0].url.includes('api.callmebot.com/whatsapp.php?phone=18296195823'));
  assert.ok(fetchedUrls[0].url.includes('apikey=123456'));

  // doGet público no debe exponer PII
  const slotsRes = parseOut(ctx.doGet({ parameter: { date: '2026-12-21' } }));
  assert.equal(slotsRes.ok, true);
  assert.deepEqual(slotsRes.bookings, [{ startMin: 600, duration: 90 }]);

  // Solapamiento rechazado
  const overlapRes = parseOut(ctx.doPost({
    postData: {
      contents: JSON.stringify({
        code: 'DW-C3D4',
        date: '2026-12-21',
        startMin: 660,
        duration: 60,
        timeLabel: '11:00 AM',
        serviceName: 'Manicure spa',
        name: 'Laura',
        phone: '(829) 555-0000'
      })
    }
  }));
  assert.equal(overlapRes.ok, false);
  assert.equal(overlapRes.code, 'SLOT_TAKEN');

  // Fuera de horario rechazado
  const lateRes = parseOut(ctx.doPost({
    postData: {
      contents: JSON.stringify({
        code: 'DW-LATE',
        date: '2026-12-21',
        startMin: 1080,
        duration: 120,
        timeLabel: '6:00 PM',
        serviceName: 'Polygel',
        name: 'Laura',
        phone: '(829) 555-0000'
      })
    }
  }));
  assert.equal(lateRes.ok, false);
  assert.equal(lateRes.error, 'OUT_OF_BUSINESS_HOURS');
});

test('google-apps-script.gs: admin POST, rate-limit y reactivación con control de solapamiento', () => {
  const { ctx, rows, calendarEvents, parseOut } = loadAppsScriptHarness('Secret#99');

  // Crear cita 1 (10:00 - 11:30)
  parseOut(ctx.doPost({
    postData: {
      contents: JSON.stringify({
        code: 'DW-1001',
        date: '2026-12-22',
        startMin: 600,
        duration: 90,
        timeLabel: '10:00 AM',
        serviceName: 'Retoque acrílico',
        name: 'Sofía',
        phone: '(809) 555-1111'
      })
    }
  }));
  const firstEventId = rows[1][15];
  assert.ok(calendarEvents.has(firstEventId));

  // Admin lista por POST
  const listRes = parseOut(ctx.doPost({
    postData: { contents: JSON.stringify({ action: 'admin_list', month: '2026-12', pin: 'Secret#99' }) }
  }));
  assert.equal(listRes.ok, true);
  assert.equal(listRes.bookings.length, 1);
  assert.equal(listRes.bookings[0].code, 'DW-1001');

  // Admin cancela cita 1 -> borra evento de Calendar
  const cancelRes = parseOut(ctx.doPost({
    postData: { contents: JSON.stringify({ action: 'admin_update', pin: 'Secret#99', code: 'DW-1001', status: 'cancelled' }) }
  }));
  assert.equal(cancelRes.ok, true);
  assert.equal(calendarEvents.has(firstEventId), false);

  // Otra clienta toma el mismo horario (10:30 - 11:30)
  const book2 = parseOut(ctx.doPost({
    postData: {
      contents: JSON.stringify({
        code: 'DW-1002',
        date: '2026-12-22',
        startMin: 630,
        duration: 60,
        timeLabel: '10:30 AM',
        serviceName: 'Manicure spa',
        name: 'Elena',
        phone: '(849) 555-2222'
      })
    }
  }));
  assert.equal(book2.ok, true);

  // Intentar reactivar DW-1001 debe fallar con SLOT_TAKEN
  const restoreFail = parseOut(ctx.doPost({
    postData: { contents: JSON.stringify({ action: 'admin_update', pin: 'Secret#99', code: 'DW-1001', status: 'confirmed' }) }
  }));
  assert.equal(restoreFail.ok, false);
  assert.equal(restoreFail.code, 'SLOT_TAKEN');

  // Cancelar DW-1002 y ahora reactivar DW-1001 -> debe recrear evento en Calendar
  parseOut(ctx.doPost({
    postData: { contents: JSON.stringify({ action: 'admin_update', pin: 'Secret#99', code: 'DW-1002', status: 'cancelled' }) }
  }));
  const restoreOk = parseOut(ctx.doPost({
    postData: { contents: JSON.stringify({ action: 'admin_update', pin: 'Secret#99', code: 'DW-1001', status: 'confirmed' }) }
  }));
  assert.equal(restoreOk.ok, true);
  assert.ok(rows[1][15] && calendarEvents.has(rows[1][15]), 'Evento recreado en Calendar al reactivar');

  // 5 intentos fallidos disparan bloqueo
  for (let i = 0; i < 5; i++) {
    const r = parseOut(ctx.doPost({
      postData: { contents: JSON.stringify({ action: 'admin_list', pin: 'incorrecto' }) }
    }));
    assert.equal(r.error, 'UNAUTHORIZED');
  }
  const locked = parseOut(ctx.doPost({
    postData: { contents: JSON.stringify({ action: 'admin_list', pin: 'Secret#99' }) }
  }));
  assert.equal(locked.error, 'TOO_MANY_ATTEMPTS');
});

test('Integridad del proyecto: HTML/DOM, assets, SW, JSON y cero residuos', () => {
  // JSON válidos
  JSON.parse(readProjectFile('manifest.webmanifest'));
  JSON.parse(readProjectFile('vercel.json'));

  // Sintaxis válida de todos los JS
  for (const f of ['config.js', 'app.js', 'admin.js', 'sw.js', 'google-apps-script.gs']) {
    new vm.Script(readProjectFile(f), { filename: f });
  }

  // Coincidencia de IDs DOM
  for (const [htmlFile, jsFile] of [['index.html', 'app.js'], ['admin.html', 'admin.js']]) {
    const html = readProjectFile(htmlFile);
    const js = readProjectFile(jsFile);
    const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));
    const jsIds = [...js.matchAll(/getElementById\(["']([^"']+)["']\)/g)].map((m) => m[1]);
    const missing = jsIds.filter((id) => !htmlIds.has(id));
    assert.deepEqual(missing, [], `IDs faltantes en ${htmlFile}`);
  }

  // Precache SW existe en disco y no hace skipWaiting automático en install
  const swTxt = readProjectFile('sw.js');
  const precacheMatch = swTxt.match(/PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\]/);
  assert.ok(precacheMatch, 'PRECACHE_ASSETS definido en sw.js');
  const assets = [...precacheMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const asset of assets) {
    if (asset === '/') continue;
    assert.ok(fs.existsSync(path.join(ROOT, asset.slice(1))), `Asset faltante en SW: ${asset}`);
  }
  const installBlock = swTxt.match(/addEventListener\('install'[\s\S]*?\}\);/);
  assert.ok(installBlock && !installBlock[0].includes('skipWaiting'), 'SW no debe llamar skipWaiting en install');

  // Cero residuos de la marca anterior, dominio antiguo o teléfono anterior
  const files = [
    'index.html', 'admin.html', 'offline.html', 'config.js', 'app.js', 'admin.js',
    'sw.js', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml',
    'netlify.toml', 'vercel.json', 'README.md', 'google-apps-script.gs', 'supabase-schema.sql',
    'styles.css', 'icons/icon.svg'
  ];
  for (const f of files) {
    const txt = readProjectFile(f);
    assert.equal(/wesmerlyn/i.test(txt), false, `Residuo wesmerlyn en ${f}`);
    assert.equal(/502[- ]?9986|8495029986/.test(txt), false, `Residuo teléfono anterior en ${f}`);
    assert.equal(/594[- ]?7066/.test(txt), false, `Residuo 594-7066 en ${f}`);
  }
});
