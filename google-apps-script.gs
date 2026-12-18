/**
 * Google Apps Script — Backend gratuito con Google Sheets + Google Calendar
 * para D` Yanil Nails (compatible con index.html y admin.html).
 *
 * Cómo configurar de forma segura:
 * 1. Crea una hoja de cálculo en Google Sheets llamada "Citas D Yanil Nails".
 * 2. Abre Extensiones > Apps Script y pega este archivo.
 * 3. Configura tu clave privada de administradora en:
 *    Configuración del proyecto > Propiedades del script > Añadir propiedad:
 *    - Propiedad: ADMIN_PIN
 *    - Valor: una clave fuerte (ej. 8+ caracteres alfanuméricos)
 *    (Opcionalmente puedes cambiar ADMIN_PIN_FALLBACK abajo si no usas Propiedades del script,
 *     pero NUNCA dejes el valor por defecto en producción).
 * 4. Haz clic en Implementar > Administrar implementaciones > Editar (o Nueva implementación):
 *    - Tipo: Aplicación web
 *    - Ejecutar como: Yo
 *    - Quién tiene acceso: Cualquier persona
 * 5. Copia la URL resultante (/exec) y pégala en sheetsWebAppUrl en config.js,
 *    con provider: 'sheets'.
 */

const SHEET_NAME = 'Citas';
const CALENDAR_ID = 'primary'; // O el ID de un calendario específico de Google Calendar
const TIMEZONE = 'America/Santo_Domingo'; // UTC-04:00 (sin horario de verano)
const RD_UTC_OFFSET = '-04:00';
const ADMIN_PIN_FALLBACK = 'CAMBIAR_PIN_SEGURO'; // Preferir ScriptProperties -> ADMIN_PIN

const MAX_AUTH_ATTEMPTS = 5;
const AUTH_LOCKOUT_SECONDS = 600; // 10 minutos
const ALLOWED_STATUSES = { confirmed: true, completed: true, cancelled: true };

function getConfiguredAdminPin() {
  try {
    const propPin = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN');
    if (propPin && String(propPin).trim() !== '') {
      return String(propPin).trim();
    }
  } catch (_) {}
  return String(ADMIN_PIN_FALLBACK || '').trim();
}

function timingSafeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  let diff = sa.length ^ sb.length;
  const maxLen = Math.max(sa.length, sb.length);
  for (let i = 0; i < maxLen; i++) {
    const ca = i < sa.length ? sa.charCodeAt(i) : 0;
    const cb = i < sb.length ? sb.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0 && sa.length > 0;
}

function verifyAdminPinWithRateLimit(providedPin) {
  const cache = CacheService.getScriptCache();
  const attemptsKey = 'admin_auth_failed_attempts';
  const failedCount = Number(cache.get(attemptsKey) || '0');

  if (failedCount >= MAX_AUTH_ATTEMPTS) {
    return { ok: false, error: 'TOO_MANY_ATTEMPTS' };
  }

  const expectedPin = getConfiguredAdminPin();
  if (!expectedPin || expectedPin === 'CAMBIAR_PIN_SEGURO') {
    return { ok: false, error: 'ADMIN_PIN_NOT_CONFIGURED' };
  }

  if (!timingSafeEqual(providedPin, expectedPin)) {
    cache.put(attemptsKey, String(failedCount + 1), AUTH_LOCKOUT_SECONDS);
    return { ok: false, error: 'UNAUTHORIZED' };
  }

  cache.remove(attemptsKey);
  return { ok: true };
}

/**
 * Protege contra Formula Injection en Google Sheets (=, +, -, @, tab, CR).
 */
function sanitizeSheetText(value, maxLen) {
  let str = String(value == null ? '' : value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (maxLen && str.length > maxLen) {
    str = str.slice(0, maxLen);
  }
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  return str;
}

function stripFormulaPrefix(value) {
  const str = String(value == null ? '' : value);
  return str.startsWith("'") ? str.slice(1) : str;
}

function isValidDateStr(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || ''));
}

function buildDominicanDate(dateStr, minutesOfDay) {
  const hh = String(Math.floor(minutesOfDay / 60)).padStart(2, '0');
  const mm = String(minutesOfDay % 60).padStart(2, '0');
  return new Date(`${dateStr}T${hh}:${mm}:00${RD_UTC_OFFSET}`);
}

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow([
      'Código', 'Fecha', 'InicioMin', 'DuraciónMin', 'Hora',
      'Servicio', 'Cliente', 'Teléfono', 'Correo', 'Notas',
      'Depósito30%', 'DomingoEspecial', 'Estado', 'CreadoEn', 'DepósitoPagado', 'EventoCalendarId'
    ]);
  }
  return sheet;
}

function formatCellDate(value) {
  return value instanceof Date
    ? Utilities.formatDate(value, TIMEZONE, 'yyyy-MM-dd')
    : stripFormulaPrefix(value);
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function hasOverlapInRows(rows, dateStr, reqStart, reqDuration, ignoreRowIndex) {
  const reqEnd = reqStart + reqDuration;
  for (let i = 1; i < rows.length; i++) {
    if (i === ignoreRowIndex) continue;
    const r = rows[i];
    const rowDate = formatCellDate(r[1]);
    const status = String(r[12] || 'confirmed');
    if (rowDate === dateStr && status !== 'cancelled') {
      const bStart = Number(r[2]);
      const bEnd = bStart + Number(r[3]);
      if (reqStart < bEnd && reqEnd > bStart) {
        return true;
      }
    }
  }
  return false;
}

function createCalendarEventForBooking(booking) {
  try {
    const cal = CalendarApp.getCalendarById(CALENDAR_ID);
    if (!cal) return '';
    const startDate = buildDominicanDate(booking.date, booking.startMin);
    const endDate = new Date(startDate.getTime() + booking.duration * 60000);
    const ev = cal.createEvent(
      `${booking.serviceName} — ${booking.name}`,
      startDate,
      endDate,
      {
        description:
          `Código: ${booking.code}\nClienta: ${booking.name}\nTeléfono: ${booking.phone}\nCorreo: ${booking.email || 'No indicado'}\n` +
          `Depósito 30%: ${booking.requiresDeposit ? 'Sí' : 'No'}\nNotas: ${booking.notes || 'Ninguna'}`
      }
    );
    ev.addPopupReminder(1440); // 24 horas antes
    ev.addPopupReminder(60);   // 1 hora antes
    return ev.getId();
  } catch (_) {
    return '';
  }
}

function deleteCalendarEventById(eventId) {
  if (!eventId) return;
  try {
    const cal = CalendarApp.getCalendarById(CALENDAR_ID);
    const ev = cal && cal.getEventById(String(eventId));
    if (ev) ev.deleteEvent();
  } catch (_) {}
}

/**
 * GET público: únicamente devuelve horarios ocupados para una fecha (sin PII ni acciones admin).
 */
function doGet(e) {
  const params = (e && e.parameter) || {};
  const dateParam = String(params.date || '');
  if (!isValidDateStr(dateParam)) {
    return jsonOut({ ok: true, bookings: [] });
  }

  const sheet = getOrCreateSheet();
  const rows = sheet.getDataRange().getValues();
  const bookings = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rowDate = formatCellDate(r[1]);
    const status = String(r[12] || 'confirmed');
    if (rowDate === dateParam && status !== 'cancelled') {
      bookings.push({
        startMin: Number(r[2]),
        duration: Number(r[3])
      });
    }
  }
  return jsonOut({ ok: true, bookings });
}

function handleAdminList(rows, data) {
  const auth = verifyAdminPinWithRateLimit(data.pin);
  if (!auth.ok) {
    return jsonOut({ ok: false, error: auth.error });
  }

  const monthFilter = String(data.month || ''); // 'YYYY-MM' (opcional)
  const items = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const dateStr = formatCellDate(r[1]);
    if (monthFilter && !dateStr.startsWith(monthFilter)) continue;
    items.push({
      code: stripFormulaPrefix(r[0]),
      date: dateStr,
      startMin: Number(r[2] || 0),
      duration: Number(r[3] || 0),
      timeLabel: stripFormulaPrefix(r[4]),
      serviceName: stripFormulaPrefix(r[5]),
      name: stripFormulaPrefix(r[6]),
      phone: stripFormulaPrefix(r[7]),
      email: stripFormulaPrefix(r[8]),
      notes: stripFormulaPrefix(r[9]),
      requiresDeposit: String(r[10]) === 'Sí' || r[10] === true,
      isSunday: String(r[11]) === 'Sí' || r[11] === true,
      status: String(r[12] || 'confirmed'),
      createdAt: String(r[13] || ''),
      depositPaid: String(r[14]) === 'Sí' || r[14] === true
    });
  }
  return jsonOut({ ok: true, bookings: items });
}

function handleAdminUpdate(sheet, rows, data) {
  const auth = verifyAdminPinWithRateLimit(data.pin);
  if (!auth.ok) {
    return jsonOut({ ok: false, error: auth.error });
  }

  const targetCode = String(data.code || '').trim();
  if (!targetCode) {
    return jsonOut({ ok: false, error: 'INVALID_CODE' });
  }

  for (let i = 1; i < rows.length; i++) {
    if (stripFormulaPrefix(rows[i][0]) === targetCode) {
      const currentStatus = String(rows[i][12] || 'confirmed');
      const nextStatus = data.status ? String(data.status) : null;

      if (nextStatus && !ALLOWED_STATUSES[nextStatus]) {
        return jsonOut({ ok: false, error: 'INVALID_STATUS' });
      }

      // Al reactivar una cita cancelada, verificar solapamiento antes de confirmar
      if (nextStatus === 'confirmed' && currentStatus === 'cancelled') {
        const rowDate = formatCellDate(rows[i][1]);
        const rowStart = Number(rows[i][2]);
        const rowDuration = Number(rows[i][3]);
        if (hasOverlapInRows(rows, rowDate, rowStart, rowDuration, i)) {
          return jsonOut({ ok: false, code: 'SLOT_TAKEN', error: 'SLOT_TAKEN' });
        }
      }

      if (nextStatus) {
        sheet.getRange(i + 1, 13).setValue(nextStatus);
        if (nextStatus === 'cancelled' && rows[i][15]) {
          deleteCalendarEventById(rows[i][15]);
          sheet.getRange(i + 1, 16).setValue('');
        } else if (nextStatus === 'confirmed' && currentStatus === 'cancelled' && !rows[i][15]) {
          const newEventId = createCalendarEventForBooking({
            code: stripFormulaPrefix(rows[i][0]),
            date: formatCellDate(rows[i][1]),
            startMin: Number(rows[i][2]),
            duration: Number(rows[i][3]),
            serviceName: stripFormulaPrefix(rows[i][5]),
            name: stripFormulaPrefix(rows[i][6]),
            phone: stripFormulaPrefix(rows[i][7]),
            email: stripFormulaPrefix(rows[i][8]),
            notes: stripFormulaPrefix(rows[i][9]),
            requiresDeposit: String(rows[i][10]) === 'Sí' || rows[i][10] === true
          });
          if (newEventId) {
            sheet.getRange(i + 1, 16).setValue(newEventId);
          }
        }
      }

      if (typeof data.depositPaid === 'boolean') {
        sheet.getRange(i + 1, 15).setValue(data.depositPaid ? 'Sí' : 'No');
      }
      return jsonOut({ ok: true });
    }
  }
  return jsonOut({ ok: false, error: 'NOT_FOUND' });
}

function validateAndCreateBooking(sheet, rows, data, isAdminAction) {
  const dateStr = String(data.date || '').trim();
  const reqStart = Number(data.startMin);
  const reqDuration = Number(data.duration);
  const name = sanitizeSheetText(data.name, 80);
  const phone = sanitizeSheetText(data.phone, 30);
  const email = sanitizeSheetText(data.email || '', 120);
  const serviceName = sanitizeSheetText(data.serviceName, 80);
  const code = sanitizeSheetText(data.code, 20);
  const timeLabel = sanitizeSheetText(data.timeLabel, 20);
  const notes = sanitizeSheetText(data.notes || '', 300);

  if (!isValidDateStr(dateStr) || !code || !serviceName || !name || !phone) {
    return jsonOut({ ok: false, error: 'INVALID_DATA' });
  }
  if (!Number.isInteger(reqStart) || reqStart < 480 || reqStart > 1200) {
    return jsonOut({ ok: false, error: 'INVALID_TIME' });
  }
  if (!Number.isInteger(reqDuration) || reqDuration <= 0 || reqDuration > 360) {
    return jsonOut({ ok: false, error: 'INVALID_DURATION' });
  }
  if (!isAdminAction && (reqStart < 540 || reqStart + reqDuration > 1140)) {
    return jsonOut({ ok: false, error: 'OUT_OF_BUSINESS_HOURS' });
  }

  if (hasOverlapInRows(rows, dateStr, reqStart, reqDuration, -1)) {
    return jsonOut({ ok: false, code: 'SLOT_TAKEN', error: 'SLOT_TAKEN' });
  }

  const requiresDeposit = reqDuration > 60;
  // En creación pública nunca confiar en status ni depositPaid enviados por el cliente
  const status = 'confirmed';
  const depositPaid = isAdminAction ? Boolean(data.depositPaid) : false;
  const isSunday = buildDominicanDate(dateStr, 720).getUTCDay() === 0;

  const calendarEventId = createCalendarEventForBooking({
    code: stripFormulaPrefix(code),
    date: dateStr,
    startMin: reqStart,
    duration: reqDuration,
    serviceName: stripFormulaPrefix(serviceName),
    name: stripFormulaPrefix(name),
    phone: stripFormulaPrefix(phone),
    email: stripFormulaPrefix(email),
    notes: stripFormulaPrefix(notes),
    requiresDeposit
  });

  sheet.appendRow([
    code,
    dateStr,
    reqStart,
    reqDuration,
    timeLabel,
    serviceName,
    name,
    phone,
    email,
    notes,
    requiresDeposit ? 'Sí' : 'No',
    isSunday ? 'Sí' : 'No',
    status,
    new Date().toISOString(),
    depositPaid ? 'Sí' : 'No',
    calendarEventId
  ]);

  return jsonOut({ ok: true, code: stripFormulaPrefix(code) });
}

function doPost(e) {
  let data;
  try {
    data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (_) {
    return jsonOut({ ok: false, error: 'INVALID_JSON' });
  }

  // Lectura admin no necesita bloquear escritura larga, pero validamos PIN por POST (nunca en URL)
  if (data.action === 'admin_list') {
    const sheet = getOrCreateSheet();
    const rows = sheet.getDataRange().getValues();
    return handleAdminList(rows, data);
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getOrCreateSheet();
    const rows = sheet.getDataRange().getValues();

    if (data.action === 'admin_update') {
      return handleAdminUpdate(sheet, rows, data);
    }

    if (data.action === 'admin_create') {
      const auth = verifyAdminPinWithRateLimit(data.pin);
      if (!auth.ok) {
        return jsonOut({ ok: false, error: auth.error });
      }
      return validateAndCreateBooking(sheet, rows, data, true);
    }

    return validateAndCreateBooking(sheet, rows, data, false);
  } finally {
    lock.releaseLock();
  }
}
