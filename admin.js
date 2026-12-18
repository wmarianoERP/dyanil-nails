'use strict';

/* ==========================================================================
   PANEL DE AGENDA — D` Yanil Nails (admin.js)
   Sincronizado con el mismo almacenamiento que index.html / app.js (config.js):
   - 'local'    : Lee y actualiza localStorage (dw_bookings_v1)
   - 'sheets'   : Lee y actualiza Google Sheets + Calendar (google-apps-script.gs)
   - 'supabase' : Autentica vía Supabase Auth y gestiona public.appointments
   ========================================================================== */

const ADMIN_CONFIG = window.DW_CONFIG;
const SERVICES = window.DW_SERVICES;

const LOCAL_BOOKINGS_KEY = 'dw_bookings_v1';
const LOCAL_PIN_KEY = 'dw_admin_pin_v1';
const SESSION_AUTH_KEY = 'dw_admin_session_v1';

const state = {
  authenticated: false,
  sessionPin: '',
  supabaseAccessToken: '',
  viewYear: 0,
  viewMonth: 0,           // 0-11
  selectedDate: '',       // 'YYYY-MM-DD'
  activeView: 'day',      // 'day' | 'month'
  statusFilter: 'all',
  searchQuery: '',
  monthBookings: [],
  upcomingBookings: [],
  alertTimer: null
};

/* ==========================================================================
   UTILIDADES DE FECHA Y FORMATO
   ========================================================================== */
function getDominicanToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ADMIN_CONFIG.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = {};
  parts.forEach((p) => { map[p.type] = p.value; });
  return {
    year: Number(map.year),
    month: Number(map.month), // 1-12
    day: Number(map.day),
    dateStr: `${map.year}-${map.month}-${map.day}`
  };
}

function toDateStr(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function toMonthKey(year, monthIndex) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

function parseDateStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function formatLongDate(dateStr) {
  return new Intl.DateTimeFormat('es-DO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(parseDateStr(dateStr));
}

function formatShortDate(dateStr) {
  return new Intl.DateTimeFormat('es-DO', {
    weekday: 'short',
    day: '2-digit',
    month: 'short'
  }).format(parseDateStr(dateStr));
}

function formatTime12h(minutesOfDay) {
  const h24 = Math.floor(minutesOfDay / 60);
  const m = minutesOfDay % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function formatDuration(min) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizePhoneForWa(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return `1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return digits;
  return digits;
}

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return `DY-${out}`;
}

function statusLabel(status) {
  if (status === 'completed') return 'Completada';
  if (status === 'cancelled') return 'Cancelada';
  return 'Confirmada';
}

/* ==========================================================================
   CAPA DE DATOS ADMIN (LOCAL / GOOGLE SHEETS / SUPABASE)
   ========================================================================== */
const AdminStorage = {
  readLocalAll() {
    try {
      const raw = localStorage.getItem(LOCAL_BOOKINGS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  },

  writeLocalAll(list) {
    localStorage.setItem(LOCAL_BOOKINGS_KEY, JSON.stringify(list));
  },

  async authenticate(pinOrPassword, email) {
    const { provider, supabaseUrl, supabaseAnonKey, sheetsWebAppUrl } = ADMIN_CONFIG.backend;

    if (provider === 'supabase' && supabaseUrl && supabaseAnonKey) {
      const res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey
        },
        body: JSON.stringify({ email: email.trim(), password: pinOrPassword })
      });
      if (!res.ok) throw new Error('Correo o contraseña incorrectos en Supabase.');
      const data = await res.json();
      state.supabaseAccessToken = data.access_token;
      return true;
    }

    if (provider === 'sheets' && sheetsWebAppUrl) {
      const monthKey = toMonthKey(state.viewYear, state.viewMonth);
      const res = await fetch(sheetsWebAppUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'admin_list',
          month: monthKey,
          pin: pinOrPassword
        })
      });
      if (!res.ok) throw new Error('No se pudo conectar con Google Sheets.');
      const data = await res.json();
      if (!data.ok) {
        if (data.error === 'TOO_MANY_ATTEMPTS') {
          throw new Error('Demasiados intentos fallidos. Espera 10 minutos antes de volver a intentar.');
        }
        if (data.error === 'ADMIN_PIN_NOT_CONFIGURED') {
          throw new Error('Configura la propiedad ADMIN_PIN en Google Apps Script antes de iniciar sesión.');
        }
        if (data.error === 'UNAUTHORIZED') {
          throw new Error('Clave o PIN incorrecto. Verifica ADMIN_PIN en Google Apps Script.');
        }
        throw new Error(data.error || 'No se pudo autenticar con Google Sheets.');
      }
      state.sessionPin = pinOrPassword;
      return true;
    }

    // Modo local
    const storedPin = localStorage.getItem(LOCAL_PIN_KEY) || ADMIN_CONFIG.defaultLocalPin;
    if (pinOrPassword !== storedPin) {
      throw new Error('PIN incorrecto.');
    }
    state.sessionPin = pinOrPassword;
    return true;
  },

  async fetchMonthBookings(year, monthIndex) {
    const monthKey = toMonthKey(year, monthIndex);
    const { provider, supabaseUrl, supabaseAnonKey, supabaseTable, sheetsWebAppUrl } = ADMIN_CONFIG.backend;

    if (provider === 'supabase' && supabaseUrl && supabaseAnonKey && state.supabaseAccessToken) {
      const startDate = `${monthKey}-01`;
      const lastDay = new Date(year, monthIndex + 1, 0).getDate();
      const endDate = `${monthKey}-${String(lastDay).padStart(2, '0')}`;
      const endpoint =
        `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${encodeURIComponent(supabaseTable)}` +
        `?appointment_date=gte.${startDate}&appointment_date=lte.${endDate}&order=appointment_date.asc,start_minutes.asc`;
      const res = await fetch(endpoint, {
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${state.supabaseAccessToken}`
        }
      });
      if (!res.ok) throw new Error(`Error Supabase (${res.status})`);
      const rows = await res.json();
      return rows.map((r) => ({
        code: r.booking_code,
        serviceId: r.service_id,
        serviceName: r.service_name,
        duration: Number(r.duration_minutes),
        date: r.appointment_date,
        startMin: Number(r.start_minutes),
        timeLabel: r.time_label,
        name: r.client_name,
        phone: r.client_phone,
        email: r.client_email || '',
        notes: r.notes || '',
        requiresDeposit: Boolean(r.requires_deposit),
        depositPaid: Boolean(r.deposit_paid),
        isSunday: Boolean(r.is_sunday_special),
        status: r.status || 'confirmed',
        createdAt: r.created_at || ''
      }));
    }

    if (provider === 'sheets' && sheetsWebAppUrl) {
      const res = await fetch(sheetsWebAppUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'admin_list',
          month: monthKey,
          pin: state.sessionPin
        })
      });
      if (!res.ok) throw new Error(`Error Google Sheets (${res.status})`);
      const data = await res.json();
      if (!data.ok) {
        const err = new Error(data.error === 'UNAUTHORIZED' ? 'Sesión no autorizada. Vuelve a iniciar sesión.' : (data.error || 'Error leyendo citas'));
        err.code = data.error;
        throw err;
      }
      return (data.bookings || []).sort((a, b) =>
        a.date === b.date ? a.startMin - b.startMin : a.date.localeCompare(b.date)
      );
    }

    // Modo local
    return this.readLocalAll()
      .filter((b) => String(b.date || '').startsWith(monthKey))
      .sort((a, b) => (a.date === b.date ? a.startMin - b.startMin : a.date.localeCompare(b.date)));
  },

  async updateBooking(code, changes) {
    const { provider, supabaseUrl, supabaseAnonKey, supabaseTable, sheetsWebAppUrl } = ADMIN_CONFIG.backend;

    if (provider === 'supabase' && supabaseUrl && supabaseAnonKey && state.supabaseAccessToken) {
      const body = {};
      if (changes.status) body.status = changes.status;
      if (typeof changes.depositPaid === 'boolean') body.deposit_paid = changes.depositPaid;
      const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${encodeURIComponent(supabaseTable)}?booking_code=eq.${encodeURIComponent(code)}`;
      const res = await fetch(endpoint, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${state.supabaseAccessToken}`
        },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error('No se pudo actualizar en Supabase.');
      return;
    }

    if (provider === 'sheets' && sheetsWebAppUrl) {
      const res = await fetch(sheetsWebAppUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'admin_update',
          pin: state.sessionPin,
          code,
          status: changes.status,
          depositPaid: changes.depositPaid
        })
      });
      if (!res.ok) throw new Error(`Error de red al actualizar (${res.status}).`);
      const data = await res.json();
      if (!data.ok) {
        if (data.code === 'SLOT_TAKEN' || data.error === 'SLOT_TAKEN') {
          throw new Error('No se puede reactivar: ese horario ya fue reservado por otra clienta.');
        }
        if (data.error === 'UNAUTHORIZED') {
          throw new Error('Sesión vencida o PIN inválido. Vuelve a iniciar sesión.');
        }
        throw new Error('No se pudo actualizar en Google Sheets.');
      }
      return;
    }

    // Modo local
    const all = this.readLocalAll();
    const idx = all.findIndex((b) => b.code === code);
    if (idx !== -1) {
      all[idx] = { ...all[idx], ...changes };
      this.writeLocalAll(all);
    }
  },

  async createManualBooking(booking) {
    const { provider, supabaseUrl, supabaseAnonKey, supabaseTable, sheetsWebAppUrl } = ADMIN_CONFIG.backend;

    // Verificar solapamiento en el mismo día (en modo remoto, solo si coincide con el mes cargado; el servidor siempre valida con bloqueo atómico)
    const bookingMonth = String(booking.date || '').slice(0, 7);
    const currentViewMonth = toMonthKey(state.viewYear, state.viewMonth);
    const pool = provider === 'local'
      ? this.readLocalAll()
      : (bookingMonth === currentViewMonth ? state.monthBookings : []);
    const sameDayActive = pool.filter(
      (b) => b.date === booking.date && b.status !== 'cancelled'
    );
    const endMin = booking.startMin + booking.duration;
    const overlap = sameDayActive.some((b) => {
      const bEnd = b.startMin + b.duration;
      return booking.startMin < bEnd && endMin > b.startMin;
    });
    if (overlap) {
      throw new Error('Ese horario se solapa con otra cita confirmada en el mismo día.');
    }

    if (provider === 'supabase' && supabaseUrl && supabaseAnonKey && state.supabaseAccessToken) {
      const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${encodeURIComponent(supabaseTable)}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${state.supabaseAccessToken}`
        },
        body: JSON.stringify({
          booking_code: booking.code,
          service_id: booking.serviceId,
          service_name: booking.serviceName,
          duration_minutes: booking.duration,
          appointment_date: booking.date,
          start_minutes: booking.startMin,
          time_label: booking.timeLabel,
          client_name: booking.name,
          client_phone: booking.phone,
          client_email: booking.email || `manual@${ADMIN_CONFIG.siteHost}`,
          notes: booking.notes || null,
          requires_deposit: booking.requiresDeposit,
          deposit_paid: Boolean(booking.depositPaid),
          is_sunday_special: booking.isSunday,
          status: 'confirmed'
        })
      });
      if (!res.ok) throw new Error('No se pudo guardar en Supabase (posible horario ocupado).');
      return;
    }

    if (provider === 'sheets' && sheetsWebAppUrl) {
      const res = await fetch(sheetsWebAppUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'admin_create',
          pin: state.sessionPin,
          ...booking
        })
      });
      if (!res.ok) throw new Error(`Error de red al guardar en Google Sheets (${res.status}).`);
      const data = await res.json();
      if (!data.ok) {
        if (data.code === 'SLOT_TAKEN' || data.error === 'SLOT_TAKEN') {
          throw new Error('Ese horario ya está ocupado.');
        }
        if (data.error === 'UNAUTHORIZED') {
          throw new Error('Sesión no autorizada. Vuelve a iniciar sesión.');
        }
        throw new Error('Error guardando en Google Sheets.');
      }
      return;
    }

    // Modo local
    const all = this.readLocalAll();
    all.push(booking);
    this.writeLocalAll(all);
  }
};

/* ==========================================================================
   REFERENCIAS DOM
   ========================================================================== */
const dom = {
  btnThemeToggle: document.getElementById('btn-theme-toggle'),
  iconMoon: document.getElementById('icon-moon'),
  iconSun: document.getElementById('icon-sun'),
  btnLogout: document.getElementById('btn-admin-logout'),

  authSection: document.getElementById('admin-auth'),
  authSubtitle: document.getElementById('auth-subtitle'),
  authForm: document.getElementById('auth-form'),
  authEmailGroup: document.getElementById('auth-email-group'),
  authEmail: document.getElementById('auth-email'),
  authPinLabel: document.getElementById('auth-pin-label'),
  authPin: document.getElementById('auth-pin'),
  authError: document.getElementById('auth-error'),
  authHint: document.getElementById('auth-hint'),

  dashboard: document.getElementById('admin-dashboard'),
  sourceBannerText: document.getElementById('source-banner-text'),
  loadError: document.getElementById('admin-load-error'),
  monthSummaryText: document.getElementById('admin-month-summary-text'),

  kpiToday: document.getElementById('kpi-today'),
  kpiMonth: document.getElementById('kpi-month'),
  kpiCompleted: document.getElementById('kpi-completed'),
  kpiDeposits: document.getElementById('kpi-deposits'),

  btnAddManual: document.getElementById('btn-add-manual'),
  btnEmptyAdd: document.getElementById('btn-empty-add'),
  btnRefresh: document.getElementById('btn-refresh-data'),
  btnExportCsv: document.getElementById('btn-export-csv'),
  btnChangePin: document.getElementById('btn-change-pin'),

  btnPrevMonth: document.getElementById('btn-admin-prev-month'),
  btnNextMonth: document.getElementById('btn-admin-next-month'),
  btnGotoToday: document.getElementById('btn-goto-today'),
  monthTitle: document.getElementById('admin-month-title'),

  viewDay: document.getElementById('view-day'),
  viewMonth: document.getElementById('view-month'),
  calendarGrid: document.getElementById('admin-calendar-grid'),
  dayTitle: document.getElementById('admin-day-title'),
  dayCount: document.getElementById('admin-day-count'),
  dayLoading: document.getElementById('admin-day-loading'),
  dayList: document.getElementById('admin-day-list'),
  dayEmpty: document.getElementById('admin-day-empty'),

  searchInput: document.getElementById('admin-search'),
  monthList: document.getElementById('admin-month-list'),
  monthEmpty: document.getElementById('admin-month-empty'),

  manualForm: document.getElementById('manual-booking-form'),
  manualService: document.getElementById('manual-service'),
  manualDate: document.getElementById('manual-date'),
  manualTime: document.getElementById('manual-time'),
  manualName: document.getElementById('manual-name'),
  manualPhone: document.getElementById('manual-phone'),
  manualEmail: document.getElementById('manual-email'),
  manualNotes: document.getElementById('manual-notes'),
  manualDepositPaid: document.getElementById('manual-deposit-paid'),
  manualError: document.getElementById('manual-error'),
  btnSaveManual: document.getElementById('btn-save-manual'),

  pinForm: document.getElementById('pin-form'),
  newPinInput: document.getElementById('new-pin-input'),
  pinError: document.getElementById('pin-error'),

  adminNotifWrap: document.getElementById('admin-notif-wrap'),
  btnNotifications: document.getElementById('btn-admin-notifications'),
  notifBadge: document.getElementById('admin-notif-badge'),
  notifDropdown: document.getElementById('dropdown-admin-alerts'),
  btnCloseAdminAlerts: document.getElementById('btn-close-admin-alerts'),
  alertsList: document.getElementById('admin-alerts-list'),
  alertsEmpty: document.getElementById('admin-alerts-empty'),
  browserNotifStatus: document.getElementById('admin-browser-notif-status'),
  btnEnableBrowserNotif: document.getElementById('btn-admin-enable-browser-notif')
};

/* ==========================================================================
   TEMA CLARO / OSCURO
   ========================================================================== */
function initTheme() {
  const apply = (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    const isDark = theme === 'dark';
    dom.btnThemeToggle.setAttribute('aria-pressed', String(isDark));
    dom.iconMoon.hidden = isDark;
    dom.iconSun.hidden = !isDark;
    try { localStorage.setItem('dy_theme', theme); } catch (_) {}
  };
  apply(document.documentElement.getAttribute('data-theme') || 'dark');
  dom.btnThemeToggle.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    apply(next);
  });
}

/* ==========================================================================
   AUTENTICACIÓN
   ========================================================================== */
function setupAuthUi() {
  const { provider } = ADMIN_CONFIG.backend;
  if (provider === 'supabase') {
    dom.authEmailGroup.hidden = false;
    dom.authPinLabel.textContent = 'Contraseña';
    dom.authPin.setAttribute('inputmode', 'text');
    dom.authPin.placeholder = 'Tu contraseña';
    dom.authSubtitle.textContent = 'Inicia sesión con tu cuenta de administradora de Supabase.';
    dom.authHint.hidden = true;
    dom.btnChangePin.hidden = true;
  } else if (provider === 'sheets') {
    dom.authPinLabel.textContent = 'Clave / PIN de acceso';
    dom.authPin.setAttribute('inputmode', 'text');
    dom.authPin.placeholder = 'Tu clave de acceso';
    dom.authHint.textContent = 'Usa el ADMIN_PIN configurado en las Propiedades del script de Google Apps Script.';
    dom.authHint.hidden = false;
    dom.btnChangePin.hidden = true;
  } else {
    dom.authPin.setAttribute('inputmode', 'numeric');
    dom.authHint.innerHTML = 'PIN inicial local por defecto: <strong>2026</strong> (cámbialo al entrar).';
    dom.authHint.hidden = false;
  }
}

async function enterDashboard() {
  state.authenticated = true;
  dom.authSection.hidden = true;
  dom.dashboard.hidden = false;
  dom.btnLogout.hidden = false;
  if (dom.adminNotifWrap) dom.adminNotifWrap.hidden = false;
  updateSourceBanner();
  updateAdminBrowserNotifUi();
  await loadMonthData();
  startAdminAlertWatcher();
}

function logoutDashboard() {
  state.authenticated = false;
  state.sessionPin = '';
  state.supabaseAccessToken = '';
  state.monthBookings = [];
  state.upcomingBookings = [];
  if (state.alertTimer) {
    clearInterval(state.alertTimer);
    state.alertTimer = null;
  }
  setAdminNotifDropdown(false);
  sessionStorage.removeItem(SESSION_AUTH_KEY);
  dom.dashboard.hidden = true;
  dom.btnLogout.hidden = true;
  if (dom.adminNotifWrap) dom.adminNotifWrap.hidden = true;
  if (dom.loadError) dom.loadError.hidden = true;
  dom.authSection.hidden = false;
  dom.authForm.reset();
  dom.authError.hidden = true;
  dom.authPin.focus();
}

function updateSourceBanner() {
  const { provider } = ADMIN_CONFIG.backend;
  if (provider === 'sheets') {
    dom.sourceBannerText.innerHTML =
      '<strong>Conectado a Google Sheets + Calendar:</strong> Estás viendo las citas sincronizadas en tiempo real desde todos los dispositivos.';
  } else if (provider === 'supabase') {
    dom.sourceBannerText.innerHTML =
      '<strong>Conectado a Supabase:</strong> Estás viendo la base de datos central en tiempo real.';
  } else {
    dom.sourceBannerText.innerHTML =
      '<strong>Modo Local activo:</strong> Muestra las citas guardadas en este navegador/dispositivo. Para ver citas de todas las clientas desde cualquier celular, conecta <strong>Google Sheets</strong> o <strong>Supabase</strong> en <code>config.js</code>.';
  }
}

/* ==========================================================================
   CARGA Y RENDERIZADO DE AGENDA (MES Y DÍA)
   ========================================================================== */
async function refreshUpcomingAlertsData() {
  const today = getDominicanToday();
  const currentYear = today.year;
  const currentMonthIdx = today.month - 1;
  const daysInCurrentMonth = new Date(currentYear, currentMonthIdx + 1, 0).getDate();
  const isLastDayOfMonth = today.day === daysInCurrentMonth;

  try {
    const viewingCurrentMonth = state.viewYear === currentYear && state.viewMonth === currentMonthIdx;
    const baseList = viewingCurrentMonth
      ? state.monthBookings
      : await AdminStorage.fetchMonthBookings(currentYear, currentMonthIdx);

    if (isLastDayOfMonth) {
      const nextMonthIdx = (currentMonthIdx + 1) % 12;
      const nextYear = nextMonthIdx === 0 ? currentYear + 1 : currentYear;
      const viewingNextMonth = state.viewYear === nextYear && state.viewMonth === nextMonthIdx;
      const nextList = viewingNextMonth
        ? state.monthBookings
        : await AdminStorage.fetchMonthBookings(nextYear, nextMonthIdx);
      state.upcomingBookings = [...baseList, ...nextList];
    } else {
      state.upcomingBookings = baseList;
    }
  } catch (err) {
    console.warn('[Admin] No se pudieron actualizar las alertas próximas:', err);
  }
}

async function loadMonthData() {
  dom.dayLoading.hidden = false;
  if (dom.loadError) {
    dom.loadError.hidden = true;
    dom.loadError.textContent = '';
  }

  let loadedOk = false;
  try {
    state.monthBookings = await AdminStorage.fetchMonthBookings(state.viewYear, state.viewMonth);
    loadedOk = true;
  } catch (err) {
    console.warn('[Admin] Error cargando citas:', err);
    if (err && err.code === 'UNAUTHORIZED') {
      logoutDashboard();
      dom.authError.textContent = err.message || 'Sesión expirada. Vuelve a iniciar sesión.';
      dom.authError.hidden = false;
      return;
    }
    state.monthBookings = [];
    if (dom.loadError) {
      dom.loadError.textContent = `No se pudieron cargar las citas (${err && err.message ? err.message : 'error de conexión'}). Pulsa "Actualizar" para reintentar.`;
      dom.loadError.hidden = false;
    }
  } finally {
    dom.dayLoading.hidden = true;
  }

  if (loadedOk) {
    await refreshUpcomingAlertsData();
  }

  renderKpis();
  renderMonthCalendar();
  renderSelectedDay();
  renderMonthList();
  renderAdminUpcomingAlerts();
}

function renderKpis() {
  const todayStr = getDominicanToday().dateStr;
  const activeMonth = state.monthBookings.filter((b) => b.status !== 'cancelled');
  const todayActive = activeMonth.filter((b) => b.date === todayStr);
  const completedMonth = state.monthBookings.filter((b) => b.status === 'completed');
  const pendingDeposits = activeMonth.filter((b) => b.requiresDeposit && !b.depositPaid && b.status === 'confirmed');

  dom.kpiToday.textContent = String(todayActive.length);
  dom.kpiMonth.textContent = String(activeMonth.length);
  dom.kpiCompleted.textContent = String(completedMonth.length);
  dom.kpiDeposits.textContent = String(pendingDeposits.length);

  const monthLabel = new Intl.DateTimeFormat('es-DO', { month: 'long', year: 'numeric' }).format(
    new Date(state.viewYear, state.viewMonth, 1)
  );
  dom.monthTitle.textContent = monthLabel;
  dom.monthSummaryText.textContent = `Viendo ${monthLabel} • ${activeMonth.length} cita${activeMonth.length === 1 ? '' : 's'} activa${activeMonth.length === 1 ? '' : 's'}`;
}

function renderMonthCalendar() {
  const todayStr = getDominicanToday().dateStr;
  const firstDay = new Date(state.viewYear, state.viewMonth, 1);
  const firstWeekday = firstDay.getDay();
  const daysInMonth = new Date(state.viewYear, state.viewMonth + 1, 0).getDate();

  // Contar citas activas por fecha
  const countByDate = {};
  state.monthBookings.forEach((b) => {
    if (b.status === 'cancelled') return;
    countByDate[b.date] = (countByDate[b.date] || 0) + 1;
  });

  dom.calendarGrid.innerHTML = '';

  for (let i = 0; i < firstWeekday; i++) {
    const empty = document.createElement('span');
    empty.className = 'cal-empty';
    empty.setAttribute('aria-hidden', 'true');
    dom.calendarGrid.appendChild(empty);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = toDateStr(state.viewYear, state.viewMonth, day);
    const count = countByDate[dateStr] || 0;
    const isSun = parseDateStr(dateStr).getDay() === 0;
    const isToday = dateStr === todayStr;
    const isSelected = dateStr === state.selectedDate;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-day admin-cal-day';
    if (isToday) btn.classList.add('is-today');
    if (isSun) btn.classList.add('is-sunday');
    if (count > 0) btn.classList.add('has-bookings');
    if (isSelected) btn.classList.add('is-selected');

    btn.setAttribute('aria-label', `${formatLongDate(dateStr)}, ${count} citas`);
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.innerHTML = `
      <span class="admin-cal-day__num">${day}</span>
      ${count > 0 ? `<span class="admin-cal-day__badge">${count}</span>` : ''}
    `;

    btn.addEventListener('click', () => {
      state.selectedDate = dateStr;
      renderMonthCalendar();
      renderSelectedDay();
    });

    dom.calendarGrid.appendChild(btn);
  }
}

function renderSelectedDay() {
  dom.dayTitle.textContent = formatLongDate(state.selectedDate);
  const items = state.monthBookings
    .filter((b) => b.date === state.selectedDate)
    .sort((a, b) => a.startMin - b.startMin);

  const activeCount = items.filter((b) => b.status !== 'cancelled').length;
  dom.dayCount.textContent = `${activeCount} activa${activeCount === 1 ? '' : 's'}`;

  dom.dayList.innerHTML = '';
  dom.dayEmpty.hidden = items.length > 0;

  items.forEach((b) => {
    dom.dayList.appendChild(createAppointmentCard(b, false));
  });
}

function renderMonthList() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.monthBookings.filter((b) => {
    if (state.statusFilter !== 'all' && b.status !== state.statusFilter) return false;
    if (!q) return true;
    const hay = `${b.name} ${b.phone} ${b.serviceName} ${b.code} ${b.email || ''}`.toLowerCase();
    return hay.includes(q);
  });

  dom.monthList.innerHTML = '';
  dom.monthEmpty.hidden = filtered.length > 0;

  filtered.forEach((b) => {
    dom.monthList.appendChild(createAppointmentCard(b, true));
  });
}

function createAppointmentCard(b, showDate) {
  const card = document.createElement('article');
  card.className = `appt-card appt-card--${b.status || 'confirmed'}`;

  const timeRange = `${formatTime12h(b.startMin)} – ${formatTime12h(b.startMin + b.duration)}`;
  const waPhone = normalizePhoneForWa(b.phone);
  const reminderMsg =
    `Hola ${b.name}, te recordamos tu cita en ${ADMIN_CONFIG.salonName} para el día ${formatLongDate(b.date)} a las ${formatTime12h(b.startMin)} (${b.serviceName}).` +
    (b.requiresDeposit && !b.depositPaid ? ' Recuerda confirmar tu depósito del 30% para garantizar tu horario.' : '') +
    ' Recuerda nuestra tolerancia de 15 minutos. ¡Te esperamos!';
  const waUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(reminderMsg)}`;

  card.innerHTML = `
    <div class="appt-card__header">
      <div class="appt-card__time-wrap">
        ${showDate ? `<span class="appt-date-pill">${escapeHtml(formatShortDate(b.date))}</span>` : ''}
        <strong class="appt-time">${escapeHtml(timeRange)}</strong>
        <span class="muted-text small-text">(${formatDuration(b.duration)})</span>
      </div>
      <span class="status-pill status-pill--${escapeHtml(b.status || 'confirmed')}">${statusLabel(b.status)}</span>
    </div>

    <div class="appt-card__body">
      <div class="appt-service">${escapeHtml(b.serviceName)}</div>
      <div class="appt-client">
        <strong>${escapeHtml(b.name)}</strong> • ${escapeHtml(b.phone)}
        ${b.code ? ` • <span class="muted-text">${escapeHtml(b.code)}</span>` : ''}
      </div>
      ${b.notes ? `<p class="appt-notes">Nota: ${escapeHtml(b.notes)}</p>` : ''}
      <div class="appt-badges">
        ${b.requiresDeposit ? `<span class="badge-deposit">${b.depositPaid ? '✓ Depósito 30% recibido' : 'Pendiente depósito 30%'}</span>` : ''}
        ${b.isSunday ? '<span class="summary-badge">Domingo especial</span>' : ''}
      </div>
    </div>

    <div class="appt-card__actions">
      ${waPhone ? `<a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-whatsapp btn-sm">Recordatorio WhatsApp</a>` : ''}
      ${b.requiresDeposit && b.status !== 'cancelled' ? `<button type="button" class="btn btn-soft btn-sm" data-action="toggle-deposit">${b.depositPaid ? 'Quitar depósito' : 'Marcar depósito'}</button>` : ''}
      ${b.status === 'confirmed' ? '<button type="button" class="btn btn-secondary btn-sm" data-action="complete">Completar</button>' : ''}
      ${b.status !== 'cancelled' ? '<button type="button" class="btn btn-secondary btn-sm btn-danger-outline" data-action="cancel">Cancelar</button>' : '<button type="button" class="btn btn-soft btn-sm" data-action="restore">Reactivar</button>'}
    </div>
  `;

  card.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      btn.disabled = true;
      try {
        if (action === 'complete') {
          await AdminStorage.updateBooking(b.code, { status: 'completed' });
        } else if (action === 'cancel') {
          if (!window.confirm(`¿Cancelar la cita de ${b.name} (${b.timeLabel})? El horario volverá a quedar disponible.`)) {
            btn.disabled = false;
            return;
          }
          await AdminStorage.updateBooking(b.code, { status: 'cancelled' });
        } else if (action === 'restore') {
          await AdminStorage.updateBooking(b.code, { status: 'confirmed' });
        } else if (action === 'toggle-deposit') {
          await AdminStorage.updateBooking(b.code, { depositPaid: !b.depositPaid });
        }
        await loadMonthData();
      } catch (err) {
        window.alert(err.message || 'No se pudo actualizar la cita.');
        btn.disabled = false;
      }
    });
  });

  return card;
}

/* ==========================================================================
   EXPORTAR MES A EXCEL / CSV (UTF-8 CON BOM)
   ========================================================================== */
function exportMonthCsv() {
  if (state.monthBookings.length === 0) {
    window.alert('No hay citas en este mes para exportar.');
    return;
  }

  const headers = [
    'Código', 'Fecha', 'Hora', 'Servicio', 'Duración (min)',
    'Clienta', 'Teléfono', 'Correo', 'Depósito 30%', 'Depósito Recibido',
    'Domingo Especial', 'Estado', 'Notas'
  ];

  const csvCell = (val) => {
    let s = String(val == null ? '' : val);
    if (/^[=+\-@\t\r]/.test(s)) {
      s = "'" + s;
    }
    return `"${s.replace(/"/g, '""')}"`;
  };

  const rows = state.monthBookings.map((b) => [
    b.code,
    b.date,
    b.timeLabel || formatTime12h(b.startMin),
    b.serviceName,
    b.duration,
    b.name,
    b.phone,
    b.email || '',
    b.requiresDeposit ? 'Sí' : 'No',
    b.depositPaid ? 'Sí' : 'No',
    b.isSunday ? 'Sí' : 'No',
    statusLabel(b.status),
    b.notes || ''
  ].map(csvCell).join(','));

  const bom = '\uFEFF';
  const content = bom + [headers.map(csvCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `agenda-dyanil-${toMonthKey(state.viewYear, state.viewMonth)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ==========================================================================
   MODAL CITA MANUAL Y MODALES GENERALES
   ========================================================================== */
function updateManualTimeOptions() {
  const service = SERVICES.find((s) => s.id === dom.manualService.value) || SERVICES[0];
  const duration = service ? service.duration : 30;
  const openMin = ADMIN_CONFIG.openHour * 60;
  const closeMin = ADMIN_CONFIG.closeHour * 60;
  const prevValue = dom.manualTime.value;

  const timeOptions = [];
  for (let m = openMin; m + duration <= closeMin; m += ADMIN_CONFIG.slotIntervalMinutes) {
    timeOptions.push(`<option value="${m}">${formatTime12h(m)} – ${formatTime12h(m + duration)}</option>`);
  }
  dom.manualTime.innerHTML = timeOptions.join('');

  if (prevValue && dom.manualTime.querySelector(`option[value="${prevValue}"]`)) {
    dom.manualTime.value = prevValue;
  }
}

function populateManualFormOptions() {
  dom.manualService.innerHTML = SERVICES.map(
    (s) => `<option value="${s.id}">${escapeHtml(s.name)} (${s.duration} min)</option>`
  ).join('');

  updateManualTimeOptions();
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = true;
  document.body.style.overflow = '';
}

function openNewManualModal() {
  dom.manualForm.reset();
  dom.manualError.hidden = true;
  dom.manualDate.value = state.selectedDate || getDominicanToday().dateStr;
  updateManualTimeOptions();
  openModal('modal-new-booking');
}

async function handleManualBookingSubmit(e) {
  e.preventDefault();
  dom.manualError.hidden = true;

  const service = SERVICES.find((s) => s.id === dom.manualService.value);
  const dateStr = dom.manualDate.value;
  const startMin = Number(dom.manualTime.value);
  const name = dom.manualName.value.trim();
  const phone = dom.manualPhone.value.trim();

  if (!service || !dateStr || !name || !phone) {
    dom.manualError.textContent = 'Completa servicio, fecha, nombre y teléfono.';
    dom.manualError.hidden = false;
    return;
  }

  if (startMin + service.duration > ADMIN_CONFIG.closeHour * 60) {
    dom.manualError.textContent = 'La duración del servicio excede la hora de cierre (7:00 PM). Elige una hora más temprana.';
    dom.manualError.hidden = false;
    return;
  }

  const booking = {
    code: generateCode(),
    serviceId: service.id,
    serviceName: service.name,
    duration: service.duration,
    date: dateStr,
    startMin,
    timeLabel: formatTime12h(startMin),
    name,
    phone,
    email: dom.manualEmail.value.trim().toLowerCase(),
    notes: dom.manualNotes.value.trim(),
    requiresDeposit: service.duration > ADMIN_CONFIG.depositThresholdMinutes,
    depositPaid: dom.manualDepositPaid.checked,
    isSunday: parseDateStr(dateStr).getDay() === 0,
    status: 'confirmed',
    createdAt: new Date().toISOString()
  };

  if (dom.btnSaveManual) dom.btnSaveManual.disabled = true;
  try {
    await AdminStorage.createManualBooking(booking);
    // Mover calendario al mes/día recién agendado si era otro
    const [y, m] = dateStr.split('-').map(Number);
    state.viewYear = y;
    state.viewMonth = m - 1;
    state.selectedDate = dateStr;
    closeModal('modal-new-booking');
    await loadMonthData();
  } catch (err) {
    dom.manualError.textContent = err.message || 'No se pudo guardar la cita.';
    dom.manualError.hidden = false;
  } finally {
    if (dom.btnSaveManual) dom.btnSaveManual.disabled = false;
  }
}

/* ==========================================================================
   INICIALIZACIÓN DE EVENTOS
   ========================================================================== */
function initEvents() {
  dom.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    dom.authError.hidden = true;
    try {
      await AdminStorage.authenticate(dom.authPin.value.trim(), dom.authEmail.value.trim());
      if (ADMIN_CONFIG.backend.provider === 'local') {
        sessionStorage.setItem(SESSION_AUTH_KEY, '1');
      }
      await enterDashboard();
    } catch (err) {
      dom.authError.textContent = err.message || 'Acceso denegado.';
      dom.authError.hidden = false;
      dom.authPin.select();
    }
  });

  dom.btnLogout.addEventListener('click', logoutDashboard);

  // Cambio de pestaña (Día vs Lista del Mes)
  document.querySelectorAll('[data-admin-view]').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.activeView = tab.dataset.adminView;
      document.querySelectorAll('[data-admin-view]').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      dom.viewDay.hidden = state.activeView !== 'day';
      dom.viewMonth.hidden = state.activeView !== 'month';
    });
  });

  // Navegación de mes
  dom.btnPrevMonth.addEventListener('click', () => {
    state.viewMonth -= 1;
    if (state.viewMonth < 0) {
      state.viewMonth = 11;
      state.viewYear -= 1;
    }
    state.selectedDate = toDateStr(state.viewYear, state.viewMonth, 1);
    loadMonthData();
  });

  dom.btnNextMonth.addEventListener('click', () => {
    state.viewMonth += 1;
    if (state.viewMonth > 11) {
      state.viewMonth = 0;
      state.viewYear += 1;
    }
    state.selectedDate = toDateStr(state.viewYear, state.viewMonth, 1);
    loadMonthData();
  });

  dom.btnGotoToday.addEventListener('click', () => {
    const today = getDominicanToday();
    state.viewYear = today.year;
    state.viewMonth = today.month - 1;
    state.selectedDate = today.dateStr;
    loadMonthData();
  });

  // Filtros lista del mes
  dom.searchInput.addEventListener('input', () => {
    state.searchQuery = dom.searchInput.value;
    renderMonthList();
  });

  document.querySelectorAll('[data-status-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.statusFilter = btn.dataset.statusFilter;
      document.querySelectorAll('[data-status-filter]').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      renderMonthList();
    });
  });

  // Acciones barra superior
  dom.btnAddManual.addEventListener('click', openNewManualModal);
  dom.btnEmptyAdd.addEventListener('click', openNewManualModal);
  dom.btnRefresh.addEventListener('click', loadMonthData);
  dom.btnExportCsv.addEventListener('click', exportMonthCsv);
  dom.btnChangePin.addEventListener('click', () => {
    dom.pinForm.reset();
    dom.pinError.hidden = true;
    openModal('modal-pin');
  });

  dom.manualService.addEventListener('change', updateManualTimeOptions);
  dom.manualForm.addEventListener('submit', handleManualBookingSubmit);

  dom.pinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = dom.newPinInput.value.trim();
    if (!/^\d{4,8}$/.test(val)) {
      dom.pinError.textContent = 'El PIN debe tener entre 4 y 8 dígitos numéricos.';
      dom.pinError.hidden = false;
      return;
    }
    localStorage.setItem(LOCAL_PIN_KEY, val);
    state.sessionPin = val;
    closeModal('modal-pin');
    window.alert('PIN actualizado correctamente.');
  });

  // Desplegable de notificaciones
  if (dom.btnNotifications && dom.notifDropdown) {
    dom.btnNotifications.addEventListener('click', (e) => {
      e.stopPropagation();
      setAdminNotifDropdown(dom.notifDropdown.hidden);
    });
  }
  if (dom.btnCloseAdminAlerts) {
    dom.btnCloseAdminAlerts.addEventListener('click', () => setAdminNotifDropdown(false));
  }
  document.addEventListener('click', (e) => {
    if (dom.notifDropdown && !dom.notifDropdown.hidden && dom.adminNotifWrap && !dom.adminNotifWrap.contains(e.target)) {
      setAdminNotifDropdown(false);
    }
  });
  if (dom.btnEnableBrowserNotif) {
    dom.btnEnableBrowserNotif.addEventListener('click', requestAdminBrowserNotifications);
  }

  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => closeModal(el.dataset.closeModal));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (dom.notifDropdown && !dom.notifDropdown.hidden) {
      setAdminNotifDropdown(false);
      dom.btnNotifications.focus();
    }
    document.querySelectorAll('.modal:not([hidden])').forEach((m) => closeModal(m.id));
  });

  // Actualización en vivo si se agenda algo desde index.html en otra pestaña
  window.addEventListener('storage', (e) => {
    if (e.key === LOCAL_BOOKINGS_KEY && state.authenticated) {
      loadMonthData();
    }
  });
}

/* ==========================================================================
   ALERTAS DE CITAS PRÓXIMAS A CUMPLIR SU TIEMPO (ADMIN)
   ========================================================================== */
function getDominicanNowDetailed() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ADMIN_CONFIG.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date());
  const map = {};
  parts.forEach((p) => { map[p.type] = p.value; });
  const h = Number(map.hour) === 24 ? 0 : Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    minutesOfDay: h * 60 + Number(map.minute)
  };
}

function getMinutesUntilAppointment(booking) {
  const now = getDominicanNowDetailed();
  const nowMs = Date.UTC(now.year, now.month - 1, now.day, Math.floor(now.minutesOfDay / 60), now.minutesOfDay % 60);
  const [by, bm, bd] = String(booking.date || '').split('-').map(Number);
  if (!by || !bm || !bd) return null;
  const targetMs = Date.UTC(by, bm - 1, bd, Math.floor(booking.startMin / 60), booking.startMin % 60);
  return Math.round((targetMs - nowMs) / 60000);
}

function formatCountdownSpanish(mins) {
  if (mins <= 0) return 'En curso ahora';
  if (mins < 60) return `En ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `En ${h} h` : `En ${h} h ${m} min`;
}

function getUpcomingAdminAlerts() {
  const source = state.upcomingBookings.length > 0 ? state.upcomingBookings : state.monthBookings;
  return source
    .filter((b) => b.status === 'confirmed')
    .map((b) => ({ booking: b, minsLeft: getMinutesUntilAppointment(b) }))
    .filter((item) => item.minsLeft !== null && item.minsLeft >= -item.booking.duration && item.minsLeft <= 1440)
    .sort((a, b) => a.minsLeft - b.minsLeft);
}

function renderAdminUpcomingAlerts() {
  if (!dom.alertsList || !dom.notifBadge) return;
  const alerts = getUpcomingAdminAlerts();
  const urgentCount = alerts.filter((a) => a.minsLeft <= 120).length;

  dom.notifBadge.textContent = String(alerts.length);
  dom.notifBadge.hidden = alerts.length === 0;
  dom.btnNotifications.classList.toggle('has-urgent', urgentCount > 0);
  dom.btnNotifications.setAttribute(
    'aria-label',
    alerts.length > 0 ? `Tienes ${alerts.length} alertas de citas próximas` : 'Sin alertas de citas próximas'
  );

  dom.alertsList.innerHTML = '';
  dom.alertsEmpty.hidden = alerts.length > 0;

  alerts.forEach(({ booking: b, minsLeft }) => {
    const isUrgent = minsLeft <= 120;
    const isInProgress = minsLeft <= 0;
    const waPhone = normalizePhoneForWa(b.phone);
    const reminderMsg =
      `Hola ${b.name}, te recordamos tu cita en ${ADMIN_CONFIG.salonName} para el día ${formatLongDate(b.date)} a las ${formatTime12h(b.startMin)} (${b.serviceName}).` +
      (b.requiresDeposit && !b.depositPaid ? ' Recuerda confirmar tu depósito del 30%.' : '') +
      ' Recuerda nuestra tolerancia de 15 minutos. ¡Te esperamos!';
    const waUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(reminderMsg)}`;

    const card = document.createElement('article');
    card.className = `notif-item${isUrgent ? ' notif-item--urgent' : ''}`;
    card.innerHTML = `
      <div class="notif-item__top">
        <span class="notif-tag ${isUrgent ? 'notif-tag--urgent' : ''}">
          ${isInProgress ? 'En curso ahora' : (isUrgent ? 'Próxima a iniciar' : 'Próximas 24 horas')}
        </span>
        <strong class="notif-countdown">${formatCountdownSpanish(minsLeft)}</strong>
      </div>
      <div class="notif-item__title">${escapeHtml(b.serviceName)} — ${escapeHtml(b.name)}</div>
      <div class="notif-item__meta">
        ${escapeHtml(formatShortDate(b.date))} · ${formatTime12h(b.startMin)} (${formatDuration(b.duration)}) · ${escapeHtml(b.phone)}
        ${b.requiresDeposit && !b.depositPaid ? ' · <strong>Depósito 30% pendiente</strong>' : ''}
      </div>
      <div class="notif-item__actions">
        ${waPhone ? `<a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-whatsapp btn-sm">Enviar recordatorio WhatsApp</a>` : ''}
        <button type="button" class="btn btn-outline btn-sm" data-jump-date="${escapeHtml(b.date)}">Ver en agenda</button>
      </div>
    `;

    const jumpBtn = card.querySelector('[data-jump-date]');
    if (jumpBtn) {
      jumpBtn.addEventListener('click', () => {
        const [jy, jm] = String(b.date || '').split('-').map(Number);
        const needsMonthSwitch = jy && jm && (state.viewYear !== jy || state.viewMonth !== jm - 1);
        state.selectedDate = b.date;
        setAdminNotifDropdown(false);
        if (needsMonthSwitch) {
          state.viewYear = jy;
          state.viewMonth = jm - 1;
          loadMonthData();
        } else {
          renderMonthCalendar();
          renderSelectedDay();
        }
      });
    }

    dom.alertsList.appendChild(card);

    // Disparar notificación nativa del navegador si falta <= 60 min y tiene permiso
    if (minsLeft > 0 && minsLeft <= 60) {
      maybeFireBrowserNotification(
        `admin_${b.code}`,
        `Cita en ${minsLeft} min — ${b.name}`,
        `${b.serviceName} a las ${formatTime12h(b.startMin)} (${b.phone})`
      );
    }
  });
}

function updateAdminBrowserNotifUi() {
  if (!dom.browserNotifStatus || !dom.btnEnableBrowserNotif) return;
  if (!('Notification' in window)) {
    dom.browserNotifStatus.textContent = 'Tu navegador no soporta alertas del sistema; las alertas seguirán visibles aquí en la campana.';
    dom.btnEnableBrowserNotif.hidden = true;
    return;
  }
  if (Notification.permission === 'granted') {
    dom.browserNotifStatus.textContent = 'Avisos del navegador activos: recibirás alerta 60 minutos antes de cada cita mientras el panel esté abierto.';
    dom.btnEnableBrowserNotif.textContent = 'Avisos activos';
    dom.btnEnableBrowserNotif.disabled = true;
  } else if (Notification.permission === 'denied') {
    dom.browserNotifStatus.textContent = 'Los avisos del navegador están bloqueados en la configuración de tu dispositivo.';
    dom.btnEnableBrowserNotif.hidden = true;
  } else {
    dom.browserNotifStatus.textContent = 'Activa avisos del navegador para recibir una alerta automática 60 min antes de cada cita.';
    dom.btnEnableBrowserNotif.textContent = 'Activar avisos';
    dom.btnEnableBrowserNotif.disabled = false;
    dom.btnEnableBrowserNotif.hidden = false;
  }
}

async function requestAdminBrowserNotifications() {
  if (!('Notification' in window)) return;
  try {
    const result = await Notification.requestPermission();
    updateAdminBrowserNotifUi();
    if (result === 'granted') {
      new Notification('Alertas activadas — D` Yanil Nails', {
        body: 'Te avisaremos automáticamente cuando una cita esté próxima a iniciar.',
        icon: '/icons/icon-192.png'
      });
    }
  } catch (_) {}
}

function maybeFireBrowserNotification(key, title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const firedKey = `dw_notif_fired_${key}`;
  if (sessionStorage.getItem(firedKey) === '1') return;
  try {
    new Notification(title, { body, icon: '/icons/icon-192.png' });
    sessionStorage.setItem(firedKey, '1');
  } catch (_) {}
}

function setAdminNotifDropdown(open) {
  if (!dom.notifDropdown || !dom.btnNotifications) return;
  dom.notifDropdown.hidden = !open;
  dom.btnNotifications.setAttribute('aria-expanded', String(open));
  if (open) renderAdminUpcomingAlerts();
}

function startAdminAlertWatcher() {
  if (state.alertTimer) clearInterval(state.alertTimer);
  state.alertTimer = setInterval(() => {
    if (state.authenticated) renderAdminUpcomingAlerts();
  }, 60000);
}

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  setupAuthUi();
  populateManualFormOptions();

  const today = getDominicanToday();
  state.viewYear = today.year;
  state.viewMonth = today.month - 1;
  state.selectedDate = today.dateStr;

  initEvents();

  if (ADMIN_CONFIG.backend.provider === 'local' && sessionStorage.getItem(SESSION_AUTH_KEY) === '1') {
    enterDashboard();
  }
});
