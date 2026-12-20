'use strict';

/* ==========================================================================
   CONFIGURACIÓN Y CATÁLOGO COMPARTIDOS (cargados desde /config.js)
   ========================================================================== */
const APP_CONFIG = window.DW_CONFIG;
const SERVICES = window.DW_SERVICES;

/* ==========================================================================
   ESTADO GLOBAL DE LA APLICACIÓN
   ========================================================================== */
const state = {
  currentStep: 1,
  activeCategory: 'todos',
  activeCatalogCategory: 'todos',
  selectedService: null,
  selectedDate: null,      // 'YYYY-MM-DD'
  selectedTimeMin: null,   // minutos desde 00:00 (ej. 540 = 9:00 AM)
  calendarYear: 0,
  calendarMonth: 0,        // 0-11
  step3EnteredAt: 0,
  lastSubmitAt: 0,
  bookingStartedTracked: false,
  confirmedBooking: null,
  deferredPrompt: null,
  lastFocusedElement: null
};

/* ==========================================================================
   UTILIDADES DE FECHA/HORA (ZONA HORARIA REPÚBLICA DOMINICANA)
   ========================================================================== */
function getDominicanNow() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_CONFIG.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);

  const map = {};
  parts.forEach((p) => { map[p.type] = p.value; });
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  const minute = Number(map.minute);

  return {
    year,
    month,       // 1-12
    day,
    dateStr: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    minutesOfDay: hour * 60 + minute
  };
}

function parseDateStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function toDateStr(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isSundayDate(dateStr) {
  return parseDateStr(dateStr).getDay() === 0;
}

function formatLongSpanishDate(dateStr) {
  const d = parseDateStr(dateStr);
  return new Intl.DateTimeFormat('es-DO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(d);
}

function formatDuration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h (${minutes} min)` : `${h} h ${m} min (${minutes} min)`;
}

function formatTime12h(minutesOfDay) {
  const h24 = Math.floor(minutesOfDay / 60);
  const m = minutesOfDay % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function formatTime24h(minutesOfDay) {
  const h24 = Math.floor(minutesOfDay / 60);
  const m = minutesOfDay % 60;
  return `${String(h24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function generateBookingCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `DY-${suffix}`;
}

/* ==========================================================================
   ANALÍTICA (GA4 & PLAUSIBLE)
   ========================================================================== */
const Analytics = {
  init() {
    const { ga4MeasurementId, plausibleDomain } = APP_CONFIG.analytics;

    if (ga4MeasurementId && !window.gtag) {
      window.dataLayer = window.dataLayer || [];
      window.gtag = function gtag() { window.dataLayer.push(arguments); };
      window.gtag('js', new Date());
      window.gtag('config', ga4MeasurementId, { anonymize_ip: true });

      const s = document.createElement('script');
      s.async = true;
      s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4MeasurementId)}`;
      document.head.appendChild(s);
    }

    if (plausibleDomain && !window.plausible) {
      window.plausible = window.plausible || function () {
        (window.plausible.q = window.plausible.q || []).push(arguments);
      };
      const s = document.createElement('script');
      s.defer = true;
      s.dataset.domain = plausibleDomain;
      s.src = 'https://plausible.io/js/script.js';
      document.head.appendChild(s);
    }
  },

  track(eventName, params = {}) {
    try {
      if (typeof window.gtag === 'function') {
        window.gtag('event', eventName, params);
      }
      if (typeof window.plausible === 'function') {
        window.plausible(eventName, { props: params });
      }
    } catch (_) {
      // No interrumpir el flujo si un bloqueador impide analítica
    }
  }
};

/* ==========================================================================
   ALMACENAMIENTO Y SINCRONIZACIÓN DE CITAS (LOCAL / SUPABASE / GOOGLE SHEETS)
   ========================================================================== */
const LOCAL_STORAGE_KEY = 'dw_bookings_v1';

const BookingStorage = {
  readLocalAll() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  },

  saveLocalBooking(booking) {
    try {
      const list = this.readLocalAll();
      list.push(booking);
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(list));
    } catch (_) {}
  },

  async getBookingsForDate(dateStr) {
    const localItems = this.readLocalAll().filter(
      (b) => b.date === dateStr && b.status !== 'cancelled'
    );

    const { provider, supabaseUrl, supabaseAnonKey, supabaseTable, sheetsWebAppUrl } = APP_CONFIG.backend;

    if (!navigator.onLine) {
      return { bookings: localItems, source: 'offline-cache' };
    }

    // Proveedor: Supabase REST API
    if (provider === 'supabase' && supabaseUrl && supabaseAnonKey) {
      try {
        const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${encodeURIComponent(supabaseTable)}?appointment_date=eq.${encodeURIComponent(dateStr)}&status=neq.cancelled&select=start_minutes,duration_minutes`;
        const res = await fetch(endpoint, {
          headers: {
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${supabaseAnonKey}`
          }
        });
        if (!res.ok) throw new Error(`Supabase HTTP ${res.status}`);
        const rows = await res.json();
        const remote = rows.map((r) => ({
          date: dateStr,
          startMin: Number(r.start_minutes),
          duration: Number(r.duration_minutes)
        }));
        return { bookings: remote, source: 'supabase' };
      } catch (err) {
        console.warn('[D` Yanil] Fallback local al consultar Supabase:', err);
        return { bookings: localItems, source: 'local-fallback' };
      }
    }

    // Proveedor: Google Sheets / Calendar Apps Script
    if (provider === 'sheets' && sheetsWebAppUrl) {
      try {
        const url = `${sheetsWebAppUrl}?date=${encodeURIComponent(dateStr)}`;
        const res = await fetch(url, { method: 'GET' });
        if (!res.ok) throw new Error(`Sheets HTTP ${res.status}`);
        const data = await res.json();
        const remote = (data.bookings || []).map((r) => ({
          date: dateStr,
          startMin: Number(r.startMin),
          duration: Number(r.duration)
        }));
        return { bookings: remote, source: 'sheets' };
      } catch (err) {
        console.warn('[D` Yanil] Fallback local al consultar Google Sheets:', err);
        return { bookings: localItems, source: 'local-fallback' };
      }
    }

    return { bookings: localItems, source: 'local' };
  },

  async createBooking(booking) {
    const { provider, supabaseUrl, supabaseAnonKey, supabaseTable, sheetsWebAppUrl } = APP_CONFIG.backend;

    // 1. Verificar nuevamente disponibilidad antes de guardar (evita doble reserva)
    const { bookings } = await this.getBookingsForDate(booking.date);
    if (hasOverlap(booking.startMin, booking.duration, bookings)) {
      const conflictError = new Error('SLOT_TAKEN');
      conflictError.code = 'SLOT_TAKEN';
      throw conflictError;
    }

    // 2. Guardar en backend remoto si está configurado y online
    let syncedRemote = false;

    if (navigator.onLine && provider === 'supabase' && supabaseUrl && supabaseAnonKey) {
      const endpoint = `${supabaseUrl.replace(/\/$/, '')}/rest/v1/${encodeURIComponent(supabaseTable)}`;
      const payload = {
        booking_code: booking.code,
        service_id: booking.serviceId,
        service_name: booking.serviceName,
        duration_minutes: booking.duration,
        appointment_date: booking.date,
        start_minutes: booking.startMin,
        time_label: booking.timeLabel,
        client_name: booking.name,
        client_phone: booking.phone,
        client_email: booking.email,
        notes: booking.notes || null,
        requires_deposit: booking.requiresDeposit,
        is_sunday_special: booking.isSunday,
        status: 'confirmed'
      };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${supabaseAnonKey}`,
          Prefer: 'return=minimal'
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        if (res.status === 409) {
          const conflictError = new Error('SLOT_TAKEN');
          conflictError.code = 'SLOT_TAKEN';
          throw conflictError;
        }
        throw new Error(`No se pudo registrar en Supabase (${res.status})`);
      }
      syncedRemote = true;
    } else if (navigator.onLine && provider === 'sheets' && sheetsWebAppUrl) {
      const res = await fetch(sheetsWebAppUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(booking)
      });
      if (!res.ok) throw new Error(`No se pudo registrar en Google Sheets (${res.status})`);
      const json = await res.json().catch(() => ({ ok: false, error: 'INVALID_RESPONSE' }));
      if (json.code === 'SLOT_TAKEN' || json.error === 'SLOT_TAKEN') {
        const conflictError = new Error('SLOT_TAKEN');
        conflictError.code = 'SLOT_TAKEN';
        throw conflictError;
      }
      if (json.ok === false) {
        throw new Error(json.error || 'No se pudo registrar la cita en Google Sheets.');
      }
      syncedRemote = true;
    }

    // 3. Guardar siempre copia local para bloquear el horario al instante en este dispositivo
    this.saveLocalBooking(booking);

    return { syncedRemote, provider };
  }
};

function hasOverlap(startMin, duration, existingBookings) {
  const endMin = startMin + duration;
  return existingBookings.some((b) => {
    const bStart = Number(b.startMin);
    const bEnd = bStart + Number(b.duration);
    return startMin < bEnd && endMin > bStart;
  });
}

/* ==========================================================================
   REFERENCIAS DOM
   ========================================================================== */
const dom = {
  offlineBanner: document.getElementById('offline-banner'),
  updateBanner: document.getElementById('update-banner'),
  btnReloadSw: document.getElementById('btn-reload-sw'),
  btnThemeToggle: document.getElementById('btn-theme-toggle'),
  iconMoon: document.getElementById('icon-moon'),
  iconSun: document.getElementById('icon-sun'),
  btnInstallHeader: document.getElementById('btn-install-header'),
  installBanner: document.getElementById('install-banner'),
  installBannerDesc: document.getElementById('install-banner-desc'),
  btnInstallBanner: document.getElementById('btn-install-banner'),
  btnDismissInstall: document.getElementById('btn-dismiss-install'),

  srAnnouncer: document.getElementById('sr-announcer'),
  servicesGrid: document.getElementById('services-grid'),
  depositAlertStep1: document.getElementById('deposit-alert-step1'),
  depositDurationText: document.getElementById('deposit-duration-text'),
  btnStep1Next: document.getElementById('btn-step1-next'),

  summaryServiceName: document.getElementById('summary-service-name'),
  summaryServiceDuration: document.getElementById('summary-service-duration'),
  btnPrevMonth: document.getElementById('btn-prev-month'),
  btnNextMonth: document.getElementById('btn-next-month'),
  calendarMonthLabel: document.getElementById('calendar-month-label'),
  calendarDays: document.getElementById('calendar-days'),
  slotsDateLabel: document.getElementById('slots-date-label'),
  slotsStatusBadge: document.getElementById('slots-status-badge'),
  sundayNotice: document.getElementById('sunday-notice'),
  btnSundayWa: document.getElementById('btn-sunday-wa'),
  slotsLoading: document.getElementById('slots-loading'),
  slotsGrid: document.getElementById('slots-grid'),
  slotsEmpty: document.getElementById('slots-empty'),
  btnStep2Next: document.getElementById('btn-step2-next'),

  summaryStep3Main: document.getElementById('summary-step3-main'),
  summaryStep3Sub: document.getElementById('summary-step3-sub'),
  depositAlertStep3: document.getElementById('deposit-alert-step3'),
  bookingForm: document.getElementById('booking-form'),
  inputWebsite: document.getElementById('client-website'),
  inputName: document.getElementById('client-name'),
  inputPhone: document.getElementById('client-phone'),
  inputEmail: document.getElementById('client-email'),
  inputNotes: document.getElementById('client-notes'),
  inputPrivacy: document.getElementById('client-privacy'),
  errorName: document.getElementById('error-name'),
  errorPhone: document.getElementById('error-phone'),
  errorEmail: document.getElementById('error-email'),
  errorPrivacy: document.getElementById('error-privacy'),
  formGlobalError: document.getElementById('form-global-error'),
  btnSubmitBooking: document.getElementById('btn-submit-booking'),
  submitSpinner: document.getElementById('submit-spinner'),

  confirmationMessage: document.getElementById('confirmation-message'),
  confCode: document.getElementById('conf-code'),
  confService: document.getElementById('conf-service'),
  confDuration: document.getElementById('conf-duration'),
  confDate: document.getElementById('conf-date'),
  confTime: document.getElementById('conf-time'),
  confClient: document.getElementById('conf-client'),
  confDepositRow: document.getElementById('conf-deposit-row'),
  confSundayRow: document.getElementById('conf-sunday-row'),
  confSyncNote: document.getElementById('conf-sync-note'),
  btnWhatsappConfirm: document.getElementById('btn-whatsapp-confirm'),
  btnDownloadIcs: document.getElementById('btn-download-ics'),
  btnNewBooking: document.getElementById('btn-new-booking'),

  footerWhatsappLink: document.getElementById('footer-whatsapp-link'),
  btnOpenPrivacy: document.getElementById('btn-open-privacy'),
  btnOpenPrivacyInline: document.getElementById('btn-open-privacy-inline'),
  btnOpenIosGuide: document.getElementById('btn-open-ios-guide'),
  currentYear: document.getElementById('current-year'),

  catalogGrid: document.getElementById('catalog-grid'),
  asideService: document.getElementById('aside-service'),
  asideDuration: document.getElementById('aside-duration'),
  asideDate: document.getElementById('aside-date'),
  asideTime: document.getElementById('aside-time'),
  asideDepositRow: document.getElementById('aside-deposit-row'),
  btnMobileMenu: document.getElementById('btn-mobile-menu'),
  iconMenuOpen: document.getElementById('icon-menu-open'),
  iconMenuClose: document.getElementById('icon-menu-close'),
  mobileDrawer: document.getElementById('mobile-drawer'),
  mobileStickyCta: document.getElementById('mobile-sticky-cta'),
  lightboxImage: document.getElementById('lightbox-image'),
  lightboxCaption: document.getElementById('lightbox-caption'),

  confChangeLink: document.getElementById('conf-change-link'),
  btnCopyChangeLink: document.getElementById('btn-copy-change-link'),
  btnOpenChangeFromConf: document.getElementById('btn-open-change-from-conf'),
  changeBookingForm: document.getElementById('change-booking-form'),
  changeFoundSummary: document.getElementById('change-found-summary'),
  changeFoundMain: document.getElementById('change-found-main'),
  changeFoundSub: document.getElementById('change-found-sub'),
  change12hWarning: document.getElementById('change-12h-warning'),
  change12hWarningText: document.getElementById('change-12h-warning-text'),
  changeCode: document.getElementById('change-code'),
  changeClient: document.getElementById('change-client'),
  changeDatetimeFields: document.getElementById('change-datetime-fields'),
  changeNewDate: document.getElementById('change-new-date'),
  changeNewTime: document.getElementById('change-new-time'),
  changeSundayNote: document.getElementById('change-sunday-note'),
  changeServiceField: document.getElementById('change-service-field'),
  changeNewService: document.getElementById('change-new-service'),
  changeNotes: document.getElementById('change-notes'),
  changeFormError: document.getElementById('change-form-error')
};

/* ==========================================================================
   ANUNCIOS ACCESIBLES (SCREEN READER)
   ========================================================================== */
function announce(message) {
  if (!dom.srAnnouncer) return;
  dom.srAnnouncer.textContent = '';
  requestAnimationFrame(() => {
    dom.srAnnouncer.textContent = message;
  });
}

/* ==========================================================================
   TEMA CLARO / OSCURO
   ========================================================================== */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const isDark = theme === 'dark';
  dom.btnThemeToggle.setAttribute('aria-pressed', String(isDark));
  dom.iconMoon.hidden = isDark;
  dom.iconSun.hidden = !isDark;

  try {
    localStorage.setItem('dy_theme', theme);
  } catch (_) {}
}

function initTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(current);
  dom.btnThemeToggle.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    announce(`Tema cambiado a modo ${next === 'dark' ? 'oscuro' : 'claro'}.`);
  });
}

/* ==========================================================================
   NAVEGACIÓN DE PASOS (1 -> 2 -> 3 -> 4)
   ========================================================================== */
function goToStep(stepNumber) {
  state.currentStep = stepNumber;

  document.querySelectorAll('.step-panel').forEach((panel) => {
    const isTarget = Number(panel.dataset.step) === stepNumber;
    panel.hidden = !isTarget;
    panel.classList.toggle('is-visible', isTarget);
  });

  document.querySelectorAll('[data-step-indicator]').forEach((item) => {
    const n = Number(item.dataset.stepIndicator);
    item.classList.toggle('is-active', n === stepNumber);
    item.classList.toggle('is-done', n < stepNumber);
    if (n === stepNumber) {
      item.setAttribute('aria-current', 'step');
    } else {
      item.removeAttribute('aria-current');
    }
  });

  if (stepNumber === 2) {
    renderStep2Summary();
    renderCalendar();
    updateLiveSummary();
    loadSlotsForSelectedDate();
  } else if (stepNumber === 3) {
    state.step3EnteredAt = Date.now();
    renderStep3Summary();
    updateLiveSummary();
  }

  const bookingSection = document.getElementById('reservar');
  if (bookingSection) {
    bookingSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  announce(`Paso ${stepNumber} de 4.`);
}

/* ==========================================================================
   PASO 1: SERVICIOS Y FILTROS
   ========================================================================== */
function renderServices() {
  const list = state.activeCategory === 'todos'
    ? SERVICES
    : SERVICES.filter((s) => s.category === state.activeCategory);

  dom.servicesGrid.innerHTML = '';

  list.forEach((service) => {
    const requiresDeposit = service.duration > APP_CONFIG.depositThresholdMinutes;
    const isSelected = state.selectedService && state.selectedService.id === service.id;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `service-card${isSelected ? ' is-selected' : ''}`;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(Boolean(isSelected)));
    btn.dataset.serviceId = service.id;

    btn.innerHTML = `
      <span class="service-card__top">
        <span class="service-card__name">${escapeHtml(service.name)}</span>
        <span class="service-card__check" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </span>
      </span>
      <span class="service-card__meta">
        <span class="badge-duration">
          <svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
          ${formatDuration(service.duration)}
        </span>
        ${requiresDeposit ? '<span class="badge-deposit">Depósito 30%</span>' : ''}
      </span>
    `;

    btn.addEventListener('click', () => selectService(service));
    dom.servicesGrid.appendChild(btn);
  });
}

function selectService(service) {
  state.selectedService = service;
  state.selectedTimeMin = null;
  dom.btnStep2Next.disabled = true;

  if (!state.bookingStartedTracked) {
    state.bookingStartedTracked = true;
    Analytics.track('reserva_iniciada', {
      servicio: service.name,
      duracion_min: service.duration
    });
  }

  const requiresDeposit = service.duration > APP_CONFIG.depositThresholdMinutes;
  dom.depositAlertStep1.hidden = !requiresDeposit;
  if (requiresDeposit) {
    dom.depositDurationText.textContent = formatDuration(service.duration);
  }

  dom.btnStep1Next.disabled = false;
  renderServices();
  updateLiveSummary();
  announce(`Servicio seleccionado: ${service.name}, duración ${service.duration} minutos.${requiresDeposit ? ' Requiere depósito del 30 por ciento.' : ''}`);
}

function updateLiveSummary() {
  if (!dom.asideService) return;
  if (state.selectedService) {
    dom.asideService.textContent = state.selectedService.name;
    dom.asideDuration.textContent = formatDuration(state.selectedService.duration);
    dom.asideDepositRow.hidden = !(state.selectedService.duration > APP_CONFIG.depositThresholdMinutes);
  } else {
    dom.asideService.textContent = 'Por seleccionar';
    dom.asideDuration.textContent = '—';
    dom.asideDepositRow.hidden = true;
  }

  dom.asideDate.textContent = state.selectedDate && state.currentStep >= 2
    ? formatLongSpanishDate(state.selectedDate)
    : 'Por seleccionar';
  dom.asideTime.textContent = state.selectedTimeMin !== null
    ? formatTime12h(state.selectedTimeMin)
    : 'Por seleccionar';
}

/* ==========================================================================
   CARTA VISUAL DE SERVICIOS (SECCIÓN EDITORIAL #servicios)
   ========================================================================== */
function renderCatalog() {
  if (!dom.catalogGrid) return;
  const list = state.activeCatalogCategory === 'todos'
    ? SERVICES
    : SERVICES.filter((s) => s.category === state.activeCatalogCategory);

  dom.catalogGrid.innerHTML = '';

  list.forEach((service) => {
    const requiresDeposit = service.duration > APP_CONFIG.depositThresholdMinutes;
    const card = document.createElement('article');
    card.className = 'catalog-card';
    card.innerHTML = `
      <div class="catalog-card__media">
        <img src="${service.image}" alt="${escapeHtml(service.name)} en D\` Yanil Nails" width="880" height="660" loading="lazy">
        ${requiresDeposit ? '<span class="catalog-card__deposit-tag">Depósito 30%</span>' : ''}
      </div>
      <div class="catalog-card__body">
        <span class="catalog-card__cat">${escapeHtml(service.categoryLabel)}</span>
        <h3 class="catalog-card__title">${escapeHtml(service.name)}</h3>
        <p class="catalog-card__desc">${escapeHtml(service.description)}</p>
        <div class="catalog-card__footer">
          <span class="catalog-card__duration">
            <svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>
            ${formatDuration(service.duration)}
          </span>
          <button type="button" class="btn-reserve-card" data-book-service="${service.id}">
            Reservar este servicio
            <svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>
          </button>
        </div>
      </div>
    `;

    const bookBtn = card.querySelector('[data-book-service]');
    bookBtn.addEventListener('click', () => {
      selectService(service);
      goToStep(2);
    });

    dom.catalogGrid.appendChild(card);
  });
}

function initCatalogTabs() {
  document.querySelectorAll('[data-catalog-category]').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.activeCatalogCategory = tab.dataset.catalogCategory;
      document.querySelectorAll('[data-catalog-category]').forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      renderCatalog();
    });
  });
}

function initCategoryFilters() {
  document.querySelectorAll('[data-category]').forEach((pill) => {
    pill.addEventListener('click', () => {
      state.activeCategory = pill.dataset.category;
      document.querySelectorAll('[data-category]').forEach((p) => {
        const active = p === pill;
        p.classList.toggle('is-active', active);
        p.setAttribute('aria-selected', String(active));
      });
      renderServices();
    });
  });
}

/* ==========================================================================
   PASO 2: CALENDARIO Y HORARIOS DISPONIBLES
   ========================================================================== */
function renderStep2Summary() {
  if (!state.selectedService) return;
  dom.summaryServiceName.textContent = state.selectedService.name;
  dom.summaryServiceDuration.textContent = formatDuration(state.selectedService.duration);
}

function initCalendarState() {
  const nowDO = getDominicanNow();
  const isTodaySunday = isSundayDate(nowDO.dateStr);
  const closeMin = (isTodaySunday ? APP_CONFIG.sundayCloseHour : APP_CONFIG.closeHour) * 60;
  const minServiceDur = 30;
  const minAllowedToday = nowDO.minutesOfDay + 30;

  // Si hoy ya pasó el último bloque posible de atención, iniciar en mañana automáticamente
  if (minAllowedToday + minServiceDur > closeMin) {
    const tomorrow = parseDateStr(nowDO.dateStr);
    tomorrow.setDate(tomorrow.getDate() + 1);
    state.calendarYear = tomorrow.getFullYear();
    state.calendarMonth = tomorrow.getMonth();
    state.selectedDate = toDateStr(state.calendarYear, state.calendarMonth, tomorrow.getDate());
    return;
  }

  state.calendarYear = nowDO.year;
  state.calendarMonth = nowDO.month - 1;
  state.selectedDate = nowDO.dateStr;
}

function renderCalendar() {
  const nowDO = getDominicanNow();
  const minDate = parseDateStr(nowDO.dateStr);
  const maxDate = new Date(minDate.getTime());
  maxDate.setDate(maxDate.getDate() + APP_CONFIG.bookingHorizonDays);

  const monthDate = new Date(state.calendarYear, state.calendarMonth, 1);
  dom.calendarMonthLabel.textContent = new Intl.DateTimeFormat('es-DO', {
    month: 'long',
    year: 'numeric'
  }).format(monthDate);

  // Deshabilitar mes anterior si estamos en el mes actual
  const isCurrentMonth =
    state.calendarYear === nowDO.year && state.calendarMonth === nowDO.month - 1;
  dom.btnPrevMonth.disabled = isCurrentMonth;

  const isMaxMonth =
    state.calendarYear > maxDate.getFullYear() ||
    (state.calendarYear === maxDate.getFullYear() && state.calendarMonth >= maxDate.getMonth());
  dom.btnNextMonth.disabled = isMaxMonth;

  const firstWeekday = monthDate.getDay(); // 0=Dom .. 6=Sáb
  const daysInMonth = new Date(state.calendarYear, state.calendarMonth + 1, 0).getDate();

  dom.calendarDays.innerHTML = '';

  for (let i = 0; i < firstWeekday; i++) {
    const empty = document.createElement('span');
    empty.className = 'cal-empty';
    empty.setAttribute('aria-hidden', 'true');
    dom.calendarDays.appendChild(empty);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = toDateStr(state.calendarYear, state.calendarMonth, day);
    const cellDate = parseDateStr(dateStr);
    const isPast = cellDate < minDate;
    const isTooFar = cellDate > maxDate;
    const isSun = cellDate.getDay() === 0;
    const isToday = dateStr === nowDO.dateStr;
    const isSelected = dateStr === state.selectedDate;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-day';
    if (isToday) btn.classList.add('is-today');
    if (isSun) btn.classList.add('is-sunday');
    if (isSelected) btn.classList.add('is-selected');

    btn.textContent = String(day);
    btn.disabled = isPast || isTooFar;
    btn.setAttribute(
      'aria-label',
      `${formatLongSpanishDate(dateStr)}${isSun ? ', domingo citas especiales bajo reserva' : ''}`
    );
    btn.setAttribute('aria-pressed', String(isSelected));

    btn.addEventListener('click', () => {
      state.selectedDate = dateStr;
      state.selectedTimeMin = null;
      dom.btnStep2Next.disabled = true;
      renderCalendar();
      updateLiveSummary();
      loadSlotsForSelectedDate();
    });

    dom.calendarDays.appendChild(btn);
  }
}

async function loadSlotsForSelectedDate() {
  if (!state.selectedDate || !state.selectedService) return;

  const isSun = isSundayDate(state.selectedDate);
  const readableDate = formatLongSpanishDate(state.selectedDate);
  dom.slotsDateLabel.textContent = readableDate;
  dom.sundayNotice.hidden = !isSun;

  if (isSun) {
    const msg = `Hola ${APP_CONFIG.salonName}, quisiera consultar disponibilidad para una cita especial de domingo (${readableDate}) para el servicio: ${state.selectedService.name}.`;
    dom.btnSundayWa.href = buildWhatsAppUrl(msg);
  }

  dom.slotsLoading.hidden = false;
  dom.slotsGrid.innerHTML = '';
  dom.slotsEmpty.hidden = true;
  dom.slotsStatusBadge.textContent = '';

  const { bookings } = await BookingStorage.getBookingsForDate(state.selectedDate);

  dom.slotsLoading.hidden = true;

  const duration = state.selectedService.duration;
  const openMin = (isSun ? APP_CONFIG.sundayOpenHour : APP_CONFIG.openHour) * 60;
  const closeMin = (isSun ? APP_CONFIG.sundayCloseHour : APP_CONFIG.closeHour) * 60;
  const nowDO = getDominicanNow();
  const isToday = state.selectedDate === nowDO.dateStr;
  const minAllowedToday = nowDO.minutesOfDay + 30; // margen mínimo 30 min

  const availableSlots = [];
  for (let start = openMin; start + duration <= closeMin; start += APP_CONFIG.slotIntervalMinutes) {
    if (isToday && start < minAllowedToday) continue;
    // Ocultar horarios ya reservados o que se solapen con otra cita
    if (hasOverlap(start, duration, bookings)) continue;
    availableSlots.push(start);
  }

  if (availableSlots.length === 0) {
    dom.slotsEmpty.hidden = false;
    dom.slotsStatusBadge.textContent = 'Sin cupos';
    return;
  }

  dom.slotsStatusBadge.textContent = `${availableSlots.length} disponible${availableSlots.length === 1 ? '' : 's'}`;

  availableSlots.forEach((slotMin) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `slot-btn${state.selectedTimeMin === slotMin ? ' is-selected' : ''}`;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(state.selectedTimeMin === slotMin));
    btn.textContent = formatTime12h(slotMin);

    btn.addEventListener('click', () => {
      state.selectedTimeMin = slotMin;
      dom.btnStep2Next.disabled = false;
      dom.slotsGrid.querySelectorAll('.slot-btn').forEach((b) => {
        const sel = b === btn;
        b.classList.toggle('is-selected', sel);
        b.setAttribute('aria-checked', String(sel));
      });
      updateLiveSummary();
      announce(`Hora seleccionada: ${formatTime12h(slotMin)}.`);
    });

    dom.slotsGrid.appendChild(btn);
  });
}

/* ==========================================================================
   PASO 3: VALIDACIÓN DE FORMULARIO Y ANTI-SPAM
   ========================================================================== */
function renderStep3Summary() {
  if (!state.selectedService || !state.selectedDate || state.selectedTimeMin === null) return;
  const isSun = isSundayDate(state.selectedDate);
  dom.summaryStep3Main.textContent = `${state.selectedService.name} (${formatDuration(state.selectedService.duration)})`;
  dom.summaryStep3Sub.textContent = `${formatLongSpanishDate(state.selectedDate)} • ${formatTime12h(state.selectedTimeMin)}${isSun ? ' (Cita especial de domingo)' : ''}`;

  const requiresDeposit = state.selectedService.duration > APP_CONFIG.depositThresholdMinutes;
  dom.depositAlertStep3.hidden = !requiresDeposit;
}

function normalizeDominicanPhone(raw) {
  const digits = raw.replace(/\D/g, '');
  let local10 = digits;
  if (digits.length === 11 && digits.startsWith('1')) {
    local10 = digits.slice(1);
  }
  const validPrefix = /^(809|829|849)\d{7}$/.test(local10);
  if (!validPrefix) return null;
  return `(${local10.slice(0, 3)}) ${local10.slice(3, 6)}-${local10.slice(6)}`;
}

function setFieldError(inputEl, errorEl, message) {
  errorEl.textContent = message;
  inputEl.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function validateForm() {
  let valid = true;
  dom.formGlobalError.hidden = true;
  dom.formGlobalError.textContent = '';

  // 1. Nombre
  const nameVal = dom.inputName.value.trim();
  const nameRegex = /^[A-Za-zÁÉÍÓÚáéíóúÑñÜü' -]{2,80}$/;
  if (nameVal.length < 2) {
    setFieldError(dom.inputName, dom.errorName, 'Ingresa tu nombre completo (mínimo 2 caracteres).');
    valid = false;
  } else if (!nameRegex.test(nameVal)) {
    setFieldError(dom.inputName, dom.errorName, 'El nombre contiene caracteres no válidos.');
    valid = false;
  } else {
    setFieldError(dom.inputName, dom.errorName, '');
  }

  // 2. Teléfono dominicano
  const normalizedPhone = normalizeDominicanPhone(dom.inputPhone.value.trim());
  if (!normalizedPhone) {
    setFieldError(
      dom.inputPhone,
      dom.errorPhone,
      'Ingresa un teléfono válido de República Dominicana (809, 829 u 849 + 7 dígitos).'
    );
    valid = false;
  } else {
    setFieldError(dom.inputPhone, dom.errorPhone, '');
  }

  // 3. Correo electrónico
  const emailVal = dom.inputEmail.value.trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!emailRegex.test(emailVal)) {
    setFieldError(dom.inputEmail, dom.errorEmail, 'Ingresa un correo electrónico válido.');
    valid = false;
  } else {
    setFieldError(dom.inputEmail, dom.errorEmail, '');
  }

  // 4. Privacidad
  if (!dom.inputPrivacy.checked) {
    dom.errorPrivacy.textContent = 'Debes aceptar la política de privacidad para continuar.';
    dom.inputPrivacy.setAttribute('aria-invalid', 'true');
    valid = false;
  } else {
    dom.errorPrivacy.textContent = '';
    dom.inputPrivacy.setAttribute('aria-invalid', 'false');
  }

  return { valid, normalizedPhone };
}

async function handleBookingSubmit(event) {
  event.preventDefault();

  // Protección anti-spam 1: Honeypot
  if (dom.inputWebsite.value.trim() !== '') {
    dom.formGlobalError.textContent = 'No pudimos procesar la solicitud. Intenta nuevamente.';
    dom.formGlobalError.hidden = false;
    return;
  }

  // Protección anti-spam 2: Tiempo mínimo humano y cooldown
  const now = Date.now();
  if (now - state.step3EnteredAt < 2000) {
    dom.formGlobalError.textContent = 'Por favor revisa tus datos antes de confirmar la cita.';
    dom.formGlobalError.hidden = false;
    return;
  }
  if (now - state.lastSubmitAt < 8000) {
    dom.formGlobalError.textContent = 'Espera unos segundos antes de enviar otra solicitud.';
    dom.formGlobalError.hidden = false;
    return;
  }

  const { valid, normalizedPhone } = validateForm();
  if (!valid) {
    const firstInvalid = dom.bookingForm.querySelector('[aria-invalid="true"]');
    if (firstInvalid) firstInvalid.focus();
    return;
  }

  dom.inputPhone.value = normalizedPhone;
  setSubmitLoading(true);

  const isSun = isSundayDate(state.selectedDate);
  const requiresDeposit = state.selectedService.duration > APP_CONFIG.depositThresholdMinutes;
  const booking = {
    code: generateBookingCode(),
    serviceId: state.selectedService.id,
    serviceName: state.selectedService.name,
    duration: state.selectedService.duration,
    date: state.selectedDate,
    startMin: state.selectedTimeMin,
    timeLabel: formatTime12h(state.selectedTimeMin),
    name: dom.inputName.value.trim(),
    phone: normalizedPhone,
    email: dom.inputEmail.value.trim().toLowerCase(),
    notes: dom.inputNotes.value.trim(),
    requiresDeposit,
    isSunday: isSun,
    status: 'confirmed',
    createdAt: new Date().toISOString()
  };

  try {
    const result = await BookingStorage.createBooking(booking);
    state.lastSubmitAt = Date.now();
    state.confirmedBooking = booking;

    Analytics.track('reserva_confirmada', {
      servicio: booking.serviceName,
      duracion_min: booking.duration,
      fecha: booking.date,
      requiere_deposito: booking.requiresDeposit,
      cita_domingo: booking.isSunday
    });

    renderConfirmation(booking, result);
    goToStep(4);
  } catch (err) {
    if (err && err.code === 'SLOT_TAKEN') {
      dom.formGlobalError.textContent =
        'Ese horario acaba de ser reservado por otra clienta. Por favor regresa al paso anterior y elige otra hora.';
    } else {
      dom.formGlobalError.textContent =
        'Ocurrió un problema al guardar tu cita. Verifica tu conexión o intenta de nuevo.';
    }
    dom.formGlobalError.hidden = false;
  } finally {
    setSubmitLoading(false);
  }
}

function setSubmitLoading(isLoading) {
  dom.btnSubmitBooking.disabled = isLoading;
  dom.submitSpinner.hidden = !isLoading;
}

/* ==========================================================================
   PASO 4: CONFIRMACIÓN, WHATSAPP Y CALENDARIO (.ICS)
   ========================================================================== */
function buildWhatsAppUrl(text) {
  return `https://wa.me/${APP_CONFIG.whatsappNumber}?text=${encodeURIComponent(text)}`;
}

function buildBookingChangeUrl(code) {
  const base = window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : APP_CONFIG.siteUrl;
  return `${base}/?cita=${encodeURIComponent(code)}`;
}

function renderConfirmation(booking, syncResult) {
  const readableDate = formatLongSpanishDate(booking.date);
  const changeUrl = buildBookingChangeUrl(booking.code);

  // Mensaje exacto solicitado
  dom.confirmationMessage.textContent =
    `Hola, ${booking.name}. Tu cita en D\` Yanil Nails ha sido confirmada para el día ${readableDate} a las ${booking.timeLabel}. Si necesitas realizar algún cambio, contáctanos con anticipación. ¡Te esperamos!`;

  dom.confCode.textContent = booking.code;
  dom.confService.textContent = booking.serviceName;
  dom.confDuration.textContent = formatDuration(booking.duration);
  dom.confDate.textContent = readableDate;
  dom.confTime.textContent = booking.timeLabel;
  dom.confClient.textContent = `${booking.name} • ${booking.phone}`;
  dom.confDepositRow.hidden = !booking.requiresDeposit;
  dom.confSundayRow.hidden = !booking.isSunday;
  if (dom.confChangeLink) {
    dom.confChangeLink.textContent = changeUrl;
  }

  if (syncResult.syncedRemote) {
    dom.confSyncNote.textContent = 'Horario bloqueado en la agenda online del salón.';
  } else if (!navigator.onLine) {
    dom.confSyncNote.textContent = 'Guardado en tu dispositivo. Envía el resumen por WhatsApp en cuanto tengas señal.';
  } else {
    dom.confSyncNote.textContent = 'Horario reservado. Envía el resumen por WhatsApp para finalizar tu atención.';
  }

  const lines = [
    `¡Hola ${APP_CONFIG.salonName}! Acabo de agendar mi cita:`,
    '',
    `• Código: ${booking.code}`,
    `• Servicio: ${booking.serviceName} (${formatDuration(booking.duration)})`,
    `• Fecha: ${readableDate}`,
    `• Hora: ${booking.timeLabel}`,
    `• Nombre: ${booking.name}`,
    `• Teléfono: ${booking.phone}`,
    `• Correo: ${booking.email}`
  ];
  if (booking.notes) lines.push(`• Notas: ${booking.notes}`);
  if (booking.requiresDeposit) lines.push('• Aviso: Entiendo que este servicio requiere depósito del 30%.');
  if (booking.isSunday) lines.push('• Solicitud especial de domingo (sujeta a confirmación).');
  lines.push(`• Enlace para cambios (12h antes): ${changeUrl}`);
  lines.push('', '¡Gracias! Quedo atenta a la confirmación.');

  dom.btnWhatsappConfirm.href = buildWhatsAppUrl(lines.join('\n'));
}

function downloadBookingIcs() {
  const b = state.confirmedBooking;
  if (!b) return;

  const startDatePart = b.date.replace(/-/g, '');
  const startTimePart = formatTime24h(b.startMin).replace(':', '') + '00';
  const endTimePart = formatTime24h(b.startMin + b.duration).replace(':', '') + '00';
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const changeUrl = buildBookingChangeUrl(b.code);

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//D Yanil Nails//PWA Reservas//ES',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${b.code}@${APP_CONFIG.siteHost}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;TZID=America/Santo_Domingo:${startDatePart}T${startTimePart}`,
    `DTEND;TZID=America/Santo_Domingo:${startDatePart}T${endTimePart}`,
    `SUMMARY:Cita en D\` Yanil Nails - ${b.serviceName}`,
    `DESCRIPTION:Código: ${b.code}\\nServicio: ${b.serviceName} (${b.duration} min)\\nTolerancia: 15 min. Cancelaciones o cambios con 12h de anticipación.\\nSolicitar cambio: ${changeUrl}\\nWhatsApp: ${APP_CONFIG.whatsappInternational}`,
    `URL:${changeUrl}`,
    'LOCATION:D` Yanil Nails, Santo Domingo, República Dominicana',
    'BEGIN:VALARM',
    'TRIGGER:-PT24H',
    'ACTION:DISPLAY',
    'DESCRIPTION:Recordatorio: Mañana tienes tu cita en D` Yanil Nails',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `cita-dyanil-${b.code}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function resetBookingFlow() {
  state.selectedService = null;
  state.selectedTimeMin = null;
  state.confirmedBooking = null;
  state.bookingStartedTracked = false;
  dom.bookingForm.reset();
  dom.depositAlertStep1.hidden = true;
  dom.btnStep1Next.disabled = true;
  dom.btnStep2Next.disabled = true;
  dom.formGlobalError.hidden = true;
  setFieldError(dom.inputName, dom.errorName, '');
  setFieldError(dom.inputPhone, dom.errorPhone, '');
  setFieldError(dom.inputEmail, dom.errorEmail, '');
  dom.errorPrivacy.textContent = '';
  initCalendarState();
  renderServices();
  updateLiveSummary();
  goToStep(1);
}

/* ==========================================================================
   MODALES ACCESIBLES (PRIVACIDAD E INSTRUCCIONES iOS)
   ========================================================================== */
function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  state.lastFocusedElement = document.activeElement;
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  const focusTarget = modal.querySelector('button, [href], input, [tabindex]:not([tabindex="-1"])');
  if (focusTarget) focusTarget.focus();
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.hidden = true;
  document.body.style.overflow = '';
  if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === 'function') {
    state.lastFocusedElement.focus();
  }
}

function initModals() {
  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => closeModal(el.dataset.closeModal));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.modal:not([hidden])').forEach((m) => closeModal(m.id));
  });

  dom.btnOpenPrivacy.addEventListener('click', () => openModal('modal-privacy'));
  dom.btnOpenPrivacyInline.addEventListener('click', () => openModal('modal-privacy'));
}

/* ==========================================================================
   PWA: INSTALACIÓN (beforeinstallprompt + iOS) Y SERVICE WORKER
   ========================================================================== */
function isIosSafari() {
  const ua = window.navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  return isIOS && !isStandalone;
}

function isStandaloneMode() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isInAppBrowser() {
  const ua = window.navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|WhatsApp|Line\/|MicroMessenger|TikTok|Snapchat|; wv\)/i.test(ua);
}

function initPwaInstall() {
  if (isStandaloneMode()) {
    dom.btnInstallHeader.hidden = true;
    dom.installBanner.hidden = true;
    return;
  }

  const dismissed = sessionStorage.getItem('dy_install_dismissed') === '1';
  const inAppWarning = document.getElementById('install-inapp-warning');
  if (inAppWarning) {
    inAppWarning.hidden = !isInAppBrowser();
  }

  // Mostrar siempre el acceso "App" en el header cuando aún no está instalada
  dom.btnInstallHeader.hidden = false;

  const activateNativePrompt = (promptEvent) => {
    state.deferredPrompt = promptEvent;
    window.__dyDeferredPrompt = null;
    dom.btnInstallHeader.hidden = false;
    dom.btnInstallBanner.textContent = 'Instalar';
    dom.installBannerDesc.textContent = 'Accede a tu reserva en un toque desde tu pantalla de inicio.';
    if (!dismissed) {
      dom.installBanner.hidden = false;
    }
  };

  // Si beforeinstallprompt ya se disparó antes de DOMContentLoaded, recuperarlo de inmediato
  if (window.__dyDeferredPrompt) {
    activateNativePrompt(window.__dyDeferredPrompt);
  }

  // Android / Chrome / Edge (si se dispara después)
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    activateNativePrompt(e);
  });

  // iOS Safari (no soporta beforeinstallprompt)
  if (isIosSafari()) {
    dom.installBannerDesc.textContent = 'En iPhone: toca Compartir y selecciona "Añadir a pantalla de inicio".';
    dom.btnInstallBanner.textContent = 'Ver pasos';
    if (!dismissed) {
      dom.installBanner.hidden = false;
    }
  }

  const triggerInstall = async () => {
    const promptToUse = state.deferredPrompt || window.__dyDeferredPrompt;
    if (promptToUse) {
      try {
        promptToUse.prompt();
        const { outcome } = await promptToUse.userChoice;
        state.deferredPrompt = null;
        window.__dyDeferredPrompt = null;
        if (outcome === 'accepted') {
          dom.installBanner.hidden = true;
          dom.btnInstallHeader.hidden = true;
        }
      } catch (_) {
        openModal('modal-ios');
      }
    } else {
      openModal('modal-ios');
    }
  };

  dom.btnInstallHeader.addEventListener('click', triggerInstall);
  dom.btnInstallBanner.addEventListener('click', triggerInstall);
  dom.btnOpenIosGuide.addEventListener('click', triggerInstall);
  dom.btnDismissInstall.addEventListener('click', () => {
    dom.installBanner.hidden = true;
    sessionStorage.setItem('dy_install_dismissed', '1');
  });

  window.addEventListener('appinstalled', () => {
    dom.installBanner.hidden = true;
    dom.btnInstallHeader.hidden = true;
    state.deferredPrompt = null;
    window.__dyDeferredPrompt = null;
    Analytics.track('pwa_instalada');
  });
}

function initServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  const registerSw = async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });

      const showUpdate = (worker) => {
        dom.updateBanner.hidden = false;
        dom.btnReloadSw.onclick = () => {
          worker.postMessage({ type: 'SKIP_WAITING' });
        };
      };

      if (reg.waiting) {
        showUpdate(reg.waiting);
      }

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdate(newWorker);
          }
        });
      });

      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });
    } catch (err) {
      console.warn('[D` Yanil] Error registrando Service Worker:', err);
    }
  };

  if (document.readyState === 'complete') {
    registerSw();
  } else {
    window.addEventListener('load', registerSw, { once: true });
  }
}

function initConnectivityListeners() {
  const updateOnlineStatus = () => {
    dom.offlineBanner.hidden = navigator.onLine;
  };
  window.addEventListener('online', () => {
    updateOnlineStatus();
    if (state.currentStep === 2) loadSlotsForSelectedDate();
  });
  window.addEventListener('offline', updateOnlineStatus);
  updateOnlineStatus();
}

/* ==========================================================================
   UTILIDAD DE ESCAPE HTML
   ========================================================================== */
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ==========================================================================
   INICIALIZACIÓN PRINCIPAL
   ========================================================================== */
function initEvents() {
  dom.btnStep1Next.addEventListener('click', () => {
    if (state.selectedService) goToStep(2);
  });

  dom.btnStep2Next.addEventListener('click', () => {
    if (state.selectedDate && state.selectedTimeMin !== null) goToStep(3);
  });

  document.querySelectorAll('[data-goto-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      goToStep(Number(btn.dataset.gotoStep));
    });
  });

  dom.btnPrevMonth.addEventListener('click', () => {
    state.calendarMonth -= 1;
    if (state.calendarMonth < 0) {
      state.calendarMonth = 11;
      state.calendarYear -= 1;
    }
    renderCalendar();
  });

  dom.btnNextMonth.addEventListener('click', () => {
    state.calendarMonth += 1;
    if (state.calendarMonth > 11) {
      state.calendarMonth = 0;
      state.calendarYear += 1;
    }
    renderCalendar();
  });

  // Auto-formateo suave del teléfono RD al salir del campo
  dom.inputPhone.addEventListener('blur', () => {
    const formatted = normalizeDominicanPhone(dom.inputPhone.value.trim());
    if (formatted) {
      dom.inputPhone.value = formatted;
      setFieldError(dom.inputPhone, dom.errorPhone, '');
    }
  });

  dom.bookingForm.addEventListener('submit', handleBookingSubmit);
  dom.btnDownloadIcs.addEventListener('click', downloadBookingIcs);
  dom.btnNewBooking.addEventListener('click', resetBookingFlow);

  // Eventos de analítica para clics en WhatsApp
  const trackWhatsAppClick = (origen) => {
    Analytics.track('clic_whatsapp', {
      origen,
      servicio: state.confirmedBooking ? state.confirmedBooking.serviceName : (state.selectedService ? state.selectedService.name : 'consulta_general')
    });
  };
  dom.btnWhatsappConfirm.addEventListener('click', () => trackWhatsAppClick('confirmacion_cita'));
  dom.btnSundayWa.addEventListener('click', () => trackWhatsAppClick('consulta_domingo'));
  dom.footerWhatsappLink.addEventListener('click', () => trackWhatsAppClick('pie_de_pagina'));

  // Sincronización entre pestañas si se usa almacenamiento local
  window.addEventListener('storage', (e) => {
    if (e.key === LOCAL_STORAGE_KEY && state.currentStep === 2) {
      loadSlotsForSelectedDate();
    }
  });
}

/* ==========================================================================
   NAVEGACIÓN MÓVIL, LIGHTBOX DE GALERÍA, SCROLL REVEAL Y BARRA MÓVIL
   ========================================================================== */
function initMobileMenu() {
  if (!dom.btnMobileMenu || !dom.mobileDrawer) return;

  const setOpen = (open) => {
    dom.mobileDrawer.hidden = !open;
    dom.btnMobileMenu.setAttribute('aria-expanded', String(open));
    dom.btnMobileMenu.setAttribute('aria-label', open ? 'Cerrar menú de navegación' : 'Abrir menú de navegación');
    if (dom.iconMenuOpen) dom.iconMenuOpen.hidden = open;
    if (dom.iconMenuClose) dom.iconMenuClose.hidden = !open;
  };

  dom.btnMobileMenu.addEventListener('click', () => {
    setOpen(dom.mobileDrawer.hidden);
  });

  dom.mobileDrawer.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !dom.mobileDrawer.hidden) setOpen(false);
  });
}

function initGalleryLightbox() {
  if (!dom.lightboxImage || !dom.lightboxCaption) return;
  document.querySelectorAll('[data-lightbox-src]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      dom.lightboxImage.src = trigger.dataset.lightboxSrc;
      dom.lightboxImage.alt = trigger.dataset.lightboxCaption || 'Trabajo de D` Yanil Nails';
      dom.lightboxCaption.textContent = trigger.dataset.lightboxCaption || '';
      openModal('modal-lightbox');
    });
  });
}

function initScrollReveal() {
  const els = document.querySelectorAll('.reveal');
  if (!els.length) return;

  if (!('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    els.forEach((el) => el.classList.add('is-revealed'));
    return;
  }

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-revealed');
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: '0px 0px -30px 0px' }
  );

  els.forEach((el) => io.observe(el));
}

function initStickyMobileBar() {
  if (!dom.mobileStickyCta || !('IntersectionObserver' in window)) return;
  const bookingSection = document.getElementById('reservar');
  const footerSection = document.getElementById('contacto');
  const visibleTargets = new Set();

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          visibleTargets.add(entry.target.id);
        } else {
          visibleTargets.delete(entry.target.id);
        }
      });
      dom.mobileStickyCta.classList.toggle('is-hidden', visibleTargets.size > 0);
    },
    { threshold: 0.08 }
  );

  if (bookingSection) io.observe(bookingSection);
  if (footerSection) io.observe(footerSection);
}

/* ==========================================================================
   GESTIÓN DE CAMBIO / CANCELACIÓN DE CITA (?cita=CODIGO -> WHATSAPP)
   ========================================================================== */
function getHoursUntilBooking(booking) {
  if (!booking || !booking.date || booking.startMin == null) return null;
  const nowDO = getDominicanNow();
  const [ny, nm, nd] = [nowDO.year, nowDO.month, nowDO.day];
  const nowUtcEquiv = Date.UTC(ny, nm - 1, nd, Math.floor(nowDO.minutesOfDay / 60), nowDO.minutesOfDay % 60);

  const [by, bm, bd] = booking.date.split('-').map(Number);
  const bookingUtcEquiv = Date.UTC(by, bm - 1, bd, Math.floor(booking.startMin / 60), booking.startMin % 60);
  return (bookingUtcEquiv - nowUtcEquiv) / (1000 * 60 * 60);
}

function findLocalBookingByCode(code) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return null;
  return BookingStorage.readLocalAll().find(
    (b) => String(b.code || '').toUpperCase() === clean
  ) || null;
}

function populateChangeModalOptions() {
  if (!dom.changeNewTime || !dom.changeNewService) return;

  const times = [];
  for (let m = APP_CONFIG.openHour * 60; m < APP_CONFIG.closeHour * 60; m += APP_CONFIG.slotIntervalMinutes) {
    times.push(`<option value="${formatTime12h(m)}">${formatTime12h(m)}</option>`);
  }
  dom.changeNewTime.innerHTML = times.join('');

  dom.changeNewService.innerHTML = SERVICES.map(
    (s) => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${formatDuration(s.duration)})</option>`
  ).join('');
}

function updateChangeLookup(codeValue) {
  const found = findLocalBookingByCode(codeValue);
  dom.change12hWarning.hidden = true;
  dom.changeFoundSummary.hidden = true;

  if (!found) return null;

  dom.changeFoundSummary.hidden = false;
  dom.changeFoundMain.textContent = `${found.serviceName} (${formatDuration(found.duration)})`;
  dom.changeFoundSub.textContent = `${formatLongSpanishDate(found.date)} · ${found.timeLabel} · ${found.name}`;

  if (dom.changeClient && !dom.changeClient.value.trim()) {
    dom.changeClient.value = found.name;
  }

  const hoursLeft = getHoursUntilBooking(found);
  if (hoursLeft !== null && hoursLeft < 12) {
    dom.change12hWarning.hidden = false;
    dom.change12hWarningText.innerHTML = hoursLeft <= 0
      ? '<strong>Cita vencida o en curso:</strong> Escríbenos por WhatsApp para coordinar una nueva disponibilidad.'
      : `<strong>Aviso de plazo menor a 12 horas:</strong> Faltan aproximadamente ${Math.max(1, Math.floor(hoursLeft))} h para tu cita. El cambio o cancelación queda sujeto a disponibilidad y política de depósito del estudio.`;
  }
  return found;
}

function openChangeBookingModal(prefillCode) {
  if (!dom.changeBookingForm) return;
  dom.changeBookingForm.reset();
  dom.changeFormError.hidden = true;
  dom.changeSundayNote.hidden = true;

  const todayDO = getDominicanNow().dateStr;
  dom.changeNewDate.min = todayDO;
  dom.changeNewDate.value = todayDO;

  const code = String(prefillCode || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (code) {
    dom.changeCode.value = code;
    updateChangeLookup(code);
  } else {
    dom.changeFoundSummary.hidden = true;
    dom.change12hWarning.hidden = true;
  }

  toggleChangeTypeFields();
  openModal('modal-change-booking');
}

function toggleChangeTypeFields() {
  const selected = dom.changeBookingForm.querySelector('input[name="changeType"]:checked');
  const type = selected ? selected.value : 'reprogramar';
  dom.changeDatetimeFields.hidden = type !== 'reprogramar';
  dom.changeServiceField.hidden = type !== 'servicio';
  if (type !== 'reprogramar') {
    dom.changeSundayNote.hidden = true;
  } else if (dom.changeNewDate.value) {
    dom.changeSundayNote.hidden = !isSundayDate(dom.changeNewDate.value);
  }
}

function initBookingChangeModal() {
  if (!dom.changeBookingForm) return;
  populateChangeModalOptions();

  if (dom.btnCopyChangeLink && dom.confChangeLink) {
    dom.btnCopyChangeLink.addEventListener('click', async () => {
      const url = dom.confChangeLink.textContent.trim();
      if (!url || url === '—') return;
      try {
        await navigator.clipboard.writeText(url);
        dom.btnCopyChangeLink.textContent = 'Enlace copiado';
        setTimeout(() => { dom.btnCopyChangeLink.textContent = 'Copiar enlace'; }, 2200);
      } catch (_) {
        window.prompt('Copia tu enlace de cambio de cita:', url);
      }
    });
  }

  if (dom.btnOpenChangeFromConf) {
    dom.btnOpenChangeFromConf.addEventListener('click', () => {
      const code = state.confirmedBooking ? state.confirmedBooking.code : '';
      openChangeBookingModal(code);
    });
  }

  dom.changeCode.addEventListener('input', () => {
    updateChangeLookup(dom.changeCode.value);
  });

  dom.changeBookingForm.querySelectorAll('input[name="changeType"]').forEach((radio) => {
    radio.addEventListener('change', toggleChangeTypeFields);
  });

  dom.changeNewDate.addEventListener('change', () => {
    if (dom.changeNewDate.value) {
      dom.changeSundayNote.hidden = !isSundayDate(dom.changeNewDate.value);
    }
  });

  dom.changeBookingForm.addEventListener('submit', (e) => {
    e.preventDefault();
    dom.changeFormError.hidden = true;

    const code = dom.changeCode.value.trim().toUpperCase();
    const client = dom.changeClient.value.trim();
    const typeEl = dom.changeBookingForm.querySelector('input[name="changeType"]:checked');
    const type = typeEl ? typeEl.value : 'reprogramar';
    const notes = dom.changeNotes.value.trim();

    if (code.length < 3) {
      dom.changeFormError.textContent = 'Ingresa tu código de reserva (ej. DY-4K9P).';
      dom.changeFormError.hidden = false;
      dom.changeCode.focus();
      return;
    }
    if (client.length < 2) {
      dom.changeFormError.textContent = 'Ingresa tu nombre o teléfono para identificar tu cita.';
      dom.changeFormError.hidden = false;
      dom.changeClient.focus();
      return;
    }

    const found = findLocalBookingByCode(code);
    const hoursLeft = found ? getHoursUntilBooking(found) : null;

    const lines = [
      `Hola ${APP_CONFIG.salonName}, solicito gestionar un cambio en mi cita:`,
      '',
      `• Código de reserva: ${code}`,
      `• Clienta: ${client}`
    ];

    if (found) {
      lines.push(`• Cita actual: ${found.serviceName} — ${formatLongSpanishDate(found.date)} a las ${found.timeLabel}`);
    }

    if (type === 'reprogramar') {
      const newDate = dom.changeNewDate.value;
      const newTime = dom.changeNewTime.value;
      const todayDO = getDominicanNow().dateStr;
      if (!newDate) {
        dom.changeFormError.textContent = 'Selecciona la nueva fecha deseada.';
        dom.changeFormError.hidden = false;
        dom.changeNewDate.focus();
        return;
      }
      if (newDate < todayDO) {
        dom.changeFormError.textContent = 'La nueva fecha no puede ser anterior al día de hoy.';
        dom.changeFormError.hidden = false;
        dom.changeNewDate.focus();
        return;
      }
      lines.push('• Tipo de solicitud: Reprogramar fecha / hora');
      lines.push(`• Nueva fecha propuesta: ${formatLongSpanishDate(newDate)}${isSundayDate(newDate) ? ' (Domingo — cita especial)' : ''}`);
      lines.push(`• Horario preferido: ${newTime}`);
    } else if (type === 'servicio') {
      lines.push('• Tipo de solicitud: Cambiar servicio');
      lines.push(`• Nuevo servicio solicitado: ${dom.changeNewService.value}`);
    } else {
      lines.push('• Tipo de solicitud: Cancelar cita');
    }

    if (hoursLeft !== null && hoursLeft < 12) {
      lines.push('• Nota de política: Solicitud realizada con menos de 12 horas de anticipación (sujeta a confirmación del estudio).');
    } else {
      lines.push('• Política: Entiendo la política de cambios con 12 horas de anticipación.');
    }

    if (notes) lines.push(`• Comentario: ${notes}`);
    lines.push('', 'Quedo atenta a su confirmación. ¡Gracias!');

    Analytics.track('solicitud_cambio_cita', { tipo: type, codigo: code });
    Analytics.track('clic_whatsapp', { origen: 'cambio_cita', tipo: type });

    window.open(buildWhatsAppUrl(lines.join('\n')), '_blank', 'noopener,noreferrer');
    closeModal('modal-change-booking');
  });

  // Detectar parámetro URL ?cita=CODIGO al abrir desde calendario o WhatsApp
  try {
    const params = new URLSearchParams(window.location.search);
    const citaParam = params.get('cita') || params.get('cambiar');
    if (citaParam) {
      openChangeBookingModal(citaParam);
    }
  } catch (_) {}
}

document.addEventListener('DOMContentLoaded', () => {
  if (dom.currentYear) {
    dom.currentYear.textContent = String(new Date().getFullYear());
  }
  Analytics.init();
  initTheme();
  initCalendarState();
  initCatalogTabs();
  renderCatalog();
  initCategoryFilters();
  renderServices();
  updateLiveSummary();
  initEvents();
  initModals();
  initMobileMenu();
  initGalleryLightbox();
  initBookingChangeModal();
  initScrollReveal();
  initStickyMobileBar();
  initConnectivityListeners();
  initPwaInstall();
  initServiceWorker();
});
