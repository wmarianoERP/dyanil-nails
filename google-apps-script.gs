/**
 * Google Apps Script — Backend gratuito con Google Sheets + Google Calendar + Correo + WhatsApp
 * para D` Yanil Nails (compatible con index.html y admin.html).
 *
 * NOTA: Puedes desplegar este script desde TU PROPIA cuenta de Gmail (no necesitas
 * la contraseña de yanilreyes342@gmail.com). Los correos se enviarán automáticamente
 * hacia yanilreyes342@gmail.com y a la clienta.
 *
 * Cómo configurar de forma segura:
 * 1. Crea una hoja de cálculo en Google Sheets llamada "Citas D Yanil Nails".
 * 2. Abre Extensiones > Apps Script y pega este archivo.
 * 3. En Configuración del proyecto > Propiedades del script, añade:
 *    - ADMIN_PIN (obligatorio): clave fuerte para entrar a /admin.html (ej. 6 a 8+ caracteres).
 *    - CALLMEBOT_APIKEY (opcional): API key de CallMeBot activada desde WhatsApp (829) 619-5823
 *      para recibir avisos automáticos por WhatsApp con cada cita agendada.
 * 4. Haz clic en Implementar > Nueva implementación (o Administrar implementaciones > Editar > Nueva versión):
 *    - Tipo: Aplicación web
 *    - Ejecutar como: Yo
 *    - Quién tiene acceso: Cualquier persona
 * 5. Acepta los permisos de Google Sheets, Google Calendar, correo (MailApp) y solicitudes externas (UrlFetchApp).
 * 6. Copia la URL resultante (/exec) y pégala en sheetsWebAppUrl en config.js,
 *    con provider: 'sheets'.
 */

const SALON_NAME = 'D` Yanil Nails';
const SALON_EMAIL = 'yanilreyes342@gmail.com';
const SALON_WHATSAPP_DISPLAY = '(829) 619-5823';
const SALON_WHATSAPP_NUMBER = '18296195823';
const SITE_URL = 'https://dyanil-nails.vercel.app';

const SHEET_NAME = 'Citas';
const CALENDAR_ID = 'primary'; // Calendario principal de yanilreyes342@gmail.com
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

function escapeHtmlEmail(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmailAddress(value) {
  const email = String(value || '').trim();
  return email.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function sendBookingEmails(booking) {
  if (typeof MailApp === 'undefined' || !MailApp || typeof MailApp.sendEmail !== 'function') {
    return;
  }

  const clientEmail = String(booking.email || '').trim();
  const hasValidClientEmail = isValidEmailAddress(clientEmail);
  const changeUrl = `${SITE_URL}/?cita=${encodeURIComponent(booking.code)}`;
  const waSalonUrl = `https://wa.me/${SALON_WHATSAPP_NUMBER}`;
  const depositLabel = booking.requiresDeposit ? 'Sí (30% por duración > 1 hora)' : 'No requerido';
  const sundayLabel = booking.isSunday ? 'Sí (cita especial de domingo)' : 'No';

  // 1. Correo de aviso interno al salón (yanilreyes342@gmail.com)
  if (isValidEmailAddress(SALON_EMAIL)) {
    try {
      const ownerSubject = `Nueva cita agendada: ${booking.serviceName} — ${booking.date} ${booking.timeLabel} (${booking.code})`;
      const ownerText = [
        `Nueva cita registrada en ${SALON_NAME}`,
        '',
        `Código: ${booking.code}`,
        `Servicio: ${booking.serviceName} (${booking.duration} min)`,
        `Fecha: ${booking.date}`,
        `Hora: ${booking.timeLabel}`,
        `Clienta: ${booking.name}`,
        `Teléfono: ${booking.phone}`,
        `Correo: ${clientEmail || 'No indicado'}`,
        `Depósito 30%: ${depositLabel}`,
        `Domingo especial: ${sundayLabel}`,
        `Notas: ${booking.notes || 'Ninguna'}`,
        '',
        `Panel de agenda: ${SITE_URL}/admin.html`
      ].join('\n');

      const ownerHtml =
        `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;background:#0A0A0A;color:#FAFAFA;border:1px solid #F4C430;padding:24px;">` +
        `<p style="margin:0 0 6px;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#F4C430;">Nueva cita agendada</p>` +
        `<h2 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:400;color:#FFFFFF;">${escapeHtmlEmail(SALON_NAME)}</h2>` +
        `<table style="width:100%;border-collapse:collapse;font-size:14px;color:#FAFAFA;">` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Código</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;font-weight:700;color:#F4C430;">${escapeHtmlEmail(booking.code)}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Servicio</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;font-weight:600;">${escapeHtmlEmail(booking.serviceName)} (${booking.duration} min)</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Fecha y hora</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;font-weight:600;">${escapeHtmlEmail(booking.date)} · ${escapeHtmlEmail(booking.timeLabel)}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Clienta</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;">${escapeHtmlEmail(booking.name)}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Teléfono</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;">${escapeHtmlEmail(booking.phone)}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Correo</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;">${escapeHtmlEmail(clientEmail || 'No indicado')}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Depósito 30%</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;">${escapeHtmlEmail(depositLabel)}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Notas</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;">${escapeHtmlEmail(booking.notes || 'Ninguna')}</td></tr>` +
        `</table>` +
        `<p style="margin:20px 0 0;text-align:center;"><a href="${SITE_URL}/admin.html" style="display:inline-block;background:#F4C430;color:#0A0A0A;text-decoration:none;font-weight:700;padding:11px 22px;font-size:13px;letter-spacing:1px;text-transform:uppercase;">Abrir panel de agenda</a></p>` +
        `</div>`;

      const ownerOpts = {
        name: SALON_NAME,
        htmlBody: ownerHtml
      };
      if (hasValidClientEmail) {
        ownerOpts.replyTo = clientEmail;
      }
      MailApp.sendEmail(SALON_EMAIL, ownerSubject, ownerText, ownerOpts);
    } catch (_) {}
  }

  // 2. Correo de confirmación para la clienta (si indicó correo válido)
  if (hasValidClientEmail && clientEmail.toLowerCase() !== SALON_EMAIL.toLowerCase()) {
    try {
      const clientSubject = `Confirmación de cita en ${SALON_NAME} (${booking.code})`;
      const clientText = [
        `Hola, ${booking.name}.`,
        `Tu cita en ${SALON_NAME} ha sido confirmada.`,
        '',
        `Código: ${booking.code}`,
        `Servicio: ${booking.serviceName} (${booking.duration} min)`,
        `Fecha: ${booking.date}`,
        `Hora: ${booking.timeLabel}`,
        booking.requiresDeposit ? 'Nota: Este servicio requiere depósito del 30% (duración mayor a 1 hora).' : '',
        booking.isSunday ? 'Nota: Los domingos son citas especiales bajo reserva sujetas a confirmación por WhatsApp.' : '',
        '',
        `Modificar o cancelar (mínimo 12 horas antes): ${changeUrl}`,
        `WhatsApp del estudio: ${SALON_WHATSAPP_DISPLAY} (${waSalonUrl})`,
        '',
        '¡Te esperamos!'
      ].filter(Boolean).join('\n');

      const clientHtml =
        `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;background:#0A0A0A;color:#FAFAFA;border:1px solid #F4C430;padding:24px;">` +
        `<p style="margin:0 0 6px;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#F4C430;">Reserva confirmada</p>` +
        `<h2 style="margin:0 0 12px;font-family:Georgia,serif;font-weight:400;color:#FFFFFF;">${escapeHtmlEmail(SALON_NAME)}</h2>` +
        `<p style="margin:0 0 18px;color:#C2BDB0;font-size:14px;">Hola, <strong style="color:#FFFFFF;">${escapeHtmlEmail(booking.name)}</strong>. Tu espacio ha quedado reservado con los siguientes detalles:</p>` +
        `<table style="width:100%;border-collapse:collapse;font-size:14px;color:#FAFAFA;">` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Código</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;font-weight:700;color:#F4C430;">${escapeHtmlEmail(booking.code)}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Servicio</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;font-weight:600;">${escapeHtmlEmail(booking.serviceName)} (${booking.duration} min)</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Fecha</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;font-weight:600;">${escapeHtmlEmail(booking.date)}</td></tr>` +
        `<tr><td style="padding:8px 0;border-bottom:1px solid #2A2518;color:#C2BDB0;">Hora</td><td style="padding:8px 0;border-bottom:1px solid #2A2518;text-align:right;font-weight:600;">${escapeHtmlEmail(booking.timeLabel)}</td></tr>` +
        `</table>` +
        (booking.requiresDeposit
          ? `<p style="margin:14px 0 0;padding:10px 12px;background:#241D0B;border:1px solid #8A6914;color:#FDE59B;font-size:13px;"><strong>Depósito del 30%:</strong> Este servicio supera 1 hora de duración y requiere depósito del 30% para garantizar tu horario.</p>`
          : '') +
        `<p style="margin:16px 0 0;font-size:13px;color:#C2BDB0;">Tolerancia de 15 minutos · Cancelaciones o cambios con al menos 12 horas de anticipación.</p>` +
        `<p style="margin:20px 0 0;text-align:center;">` +
        `<a href="${waSalonUrl}" style="display:inline-block;background:#F4C430;color:#0A0A0A;text-decoration:none;font-weight:700;padding:11px 20px;font-size:13px;letter-spacing:1px;text-transform:uppercase;margin:4px;">WhatsApp ${escapeHtmlEmail(SALON_WHATSAPP_DISPLAY)}</a> ` +
        `<a href="${changeUrl}" style="display:inline-block;border:1px solid #F4C430;color:#F4C430;text-decoration:none;font-weight:600;padding:10px 18px;font-size:13px;margin:4px;">Modificar o cancelar cita</a>` +
        `</p>` +
        `</div>`;

      MailApp.sendEmail(clientEmail, clientSubject, clientText, {
        name: SALON_NAME,
        replyTo: SALON_EMAIL,
        htmlBody: clientHtml
      });
    } catch (_) {}
  }
}

/**
 * Envío opcional de alerta automática por WhatsApp al número del salón mediante CallMeBot.
 * Se activa automáticamente al configurar la propiedad del script CALLMEBOT_APIKEY
 * (obtenida enviando "I allow callmebot to send me messages" al +34 644 71 98 38 desde el 829-619-5823).
 */
function sendOwnerWhatsAppCallMeBot(booking) {
  if (typeof UrlFetchApp === 'undefined' || !UrlFetchApp || typeof UrlFetchApp.fetch !== 'function') {
    return;
  }
  try {
    const props = PropertiesService.getScriptProperties();
    const apiKey = String(props.getProperty('CALLMEBOT_APIKEY') || '').trim();
    if (!apiKey) return;

    const phone = String(props.getProperty('CALLMEBOT_PHONE') || SALON_WHATSAPP_NUMBER).replace(/\D/g, '');
    if (!phone) return;

    const lines = [
      `*Nueva cita en ${SALON_NAME}*`,
      `Código: ${booking.code}`,
      `Servicio: ${booking.serviceName} (${booking.duration} min)`,
      `Fecha: ${booking.date}`,
      `Hora: ${booking.timeLabel}`,
      `Clienta: ${booking.name}`,
      `Tel: ${booking.phone}`,
      booking.email ? `Correo: ${booking.email}` : '',
      booking.requiresDeposit ? 'Depósito 30%: Sí' : '',
      booking.isSunday ? 'Modalidad: Cita especial de domingo' : '',
      booking.notes ? `Notas: ${booking.notes}` : '',
      `Panel: ${SITE_URL}/admin.html`
    ].filter(Boolean);

    const endpoint =
      `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}` +
      `&text=${encodeURIComponent(lines.join('\n'))}` +
      `&apikey=${encodeURIComponent(apiKey)}`;

    UrlFetchApp.fetch(endpoint, { method: 'get', muteHttpExceptions: true });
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

  const cleanBooking = {
    code: stripFormulaPrefix(code),
    date: dateStr,
    startMin: reqStart,
    duration: reqDuration,
    timeLabel: stripFormulaPrefix(timeLabel),
    serviceName: stripFormulaPrefix(serviceName),
    name: stripFormulaPrefix(name),
    phone: stripFormulaPrefix(phone),
    email: stripFormulaPrefix(email),
    notes: stripFormulaPrefix(notes),
    requiresDeposit,
    isSunday
  };

  const calendarEventId = createCalendarEventForBooking(cleanBooking);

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

  sendBookingEmails(cleanBooking);
  sendOwnerWhatsAppCallMeBot(cleanBooking);

  return jsonOut({ ok: true, code: cleanBooking.code });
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
