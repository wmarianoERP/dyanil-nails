'use strict';

/* ==========================================================================
   CONFIGURACIÓN CENTRALIZADA — D` Yanil Nails (config.js)
   Fuente única de verdad compartida entre index.html (app.js) y admin.html (admin.js).
   Edita aquí el dominio, WhatsApp, backend, analítica o el catálogo de servicios.
   ========================================================================== */
(function (global) {
  const DW_CONFIG = {
    salonName: 'D` Yanil Nails',
    siteUrl: 'https://dyanil-nails.vercel.app',
    siteHost: 'dyanil-nails.vercel.app',
    whatsappNumber: '18296195823',
    whatsappDisplay: '(829) 619-5823',
    whatsappInternational: '+1 829-619-5823',
    timezone: 'America/Santo_Domingo',

    // Horario regular: Lunes a sábado, 9:00 AM a 7:00 PM
    openHour: 9,
    closeHour: 19,
    // Horario tentativo para solicitudes especiales de domingo
    sundayOpenHour: 10,
    sundayCloseHour: 16,
    slotIntervalMinutes: 30,
    bookingHorizonDays: 60,
    depositThresholdMinutes: 60, // > 60 min requiere depósito del 30%
    defaultLocalPin: '2026',     // Solo usado si provider === 'local'

    // Backend de citas para evitar horarios ocupados:
    // 'local'    -> Funciona de inmediato en el navegador (ideal para pruebas)
    // 'supabase' -> Conecta con Supabase REST API (ver supabase-schema.sql)
    // 'sheets'   -> Conecta con Google Sheets + Calendar (ver google-apps-script.gs)
    backend: {
      provider: 'sheets',
      supabaseUrl: '',       // Ej: 'https://tuproyecto.supabase.co'
      supabaseAnonKey: '',   // Tu clave pública anon de Supabase
      supabaseTable: 'appointments',
      sheetsWebAppUrl: 'https://script.google.com/macros/s/AKfycbwWVKHtCgmT5OH1mpDo5I2ayuOaZt9blxWed2_jB-MmM7VuoR4Tv9RgL2NPNzUz4Z5Iug/exec'
    },

    // Analítica (completar para activar en producción)
    analytics: {
      ga4MeasurementId: '',  // Ej: 'G-XXXXXXXXXX'
      plausibleDomain: ''    // Ej: 'dyanil-nails.vercel.app'
    }
  };

  /* ==========================================================================
     CATÁLOGO OFICIAL DE SERVICIOS (14 servicios y duraciones en minutos)
     ========================================================================== */
  const DW_SERVICES = [
    {
      id: 'acrilicas-completas',
      name: 'Uñas acrílicas completas',
      duration: 150,
      category: 'acrilicas',
      categoryLabel: 'Uñas acrílicas y gel',
      description: 'Extensión y esculpido acrílico a medida con forma definida y sellado de alta duración.',
      image: '/images/svc-acrilicas.jpg'
    },
    {
      id: 'retoque-acrilico',
      name: 'Retoque acrílico',
      duration: 90,
      category: 'acrilicas',
      categoryLabel: 'Uñas acrílicas y gel',
      description: 'Mantenimiento de crecimiento, nivelación de estructura y renovación del acabado.',
      image: '/images/gallery-linen-hands.jpg'
    },
    {
      id: 'unas-gel',
      name: 'Uñas en gel',
      duration: 90,
      category: 'acrilicas',
      categoryLabel: 'Uñas acrílicas y gel',
      description: 'Construcción ligera con brillo vítreo y apariencia natural para tus manos.',
      image: '/images/hero-editorial.jpg'
    },
    {
      id: 'polygel',
      name: 'Polygel',
      duration: 120,
      category: 'acrilicas',
      categoryLabel: 'Uñas acrílicas y gel',
      description: 'Técnica híbrida resistente y liviana que combina flexibilidad con acabado impecable.',
      image: '/images/svc-acrilicas.jpg'
    },
    {
      id: 'manicure-clasico',
      name: 'Manicure clásico',
      duration: 45,
      category: 'manicure',
      categoryLabel: 'Manicure y pedicure',
      description: 'Limpieza cuidadosa de cutícula, limado armónico, hidratación y esmaltado tradicional.',
      image: '/images/svc-manicure.jpg'
    },
    {
      id: 'manicure-spa',
      name: 'Manicure spa',
      duration: 60,
      category: 'manicure',
      categoryLabel: 'Manicure y pedicure',
      description: 'Manicure completo con exfoliación delicada, mascarilla nutritiva y masaje relajante.',
      image: '/images/svc-manicure.jpg'
    },
    {
      id: 'pedicure-clasico',
      name: 'Pedicure clásico',
      duration: 60,
      category: 'manicure',
      categoryLabel: 'Manicure y pedicure',
      description: 'Cuidado estético de pies, corte técnico, limpieza de cutícula e hidratación profunda.',
      image: '/images/svc-pedicure.jpg'
    },
    {
      id: 'pedicure-spa',
      name: 'Pedicure spa',
      duration: 75,
      category: 'manicure',
      categoryLabel: 'Manicure y pedicure',
      description: 'Ritual renovador de bienestar con exfoliación botánica, hidratación intensiva y descanso.',
      image: '/images/gallery-spa-ritual.jpg'
    },
    {
      id: 'decoracion-nail-art',
      name: 'Decoración nail art',
      duration: 45,
      category: 'arte',
      categoryLabel: 'Nail Art y diseños especiales',
      description: 'Trazos delicados a mano alzada, francesa moderna y acentos artísticos a tu gusto.',
      image: '/images/svc-nailart.jpg'
    },
    {
      id: 'diseno-personalizado',
      name: 'Diseño personalizado',
      duration: 60,
      category: 'arte',
      categoryLabel: 'Nail Art y diseños especiales',
      description: 'Propuesta creativa creada especialmente según tu referencia, ocasión y paleta de color.',
      image: '/images/svc-nailart.jpg'
    },
    {
      id: 'piedras-cristales',
      name: 'Piedras y cristales',
      duration: 30,
      category: 'arte',
      categoryLabel: 'Nail Art y diseños especiales',
      description: 'Aplicación precisa de cristales y acentos luminosos con fijación segura y elegante.',
      image: '/images/hero-editorial.jpg'
    },
    {
      id: 'reparacion-unas',
      name: 'Reparación de uñas',
      duration: 30,
      category: 'tratamientos',
      categoryLabel: 'Tratamientos y adicionales',
      description: 'Reconstrucción puntual de uñas quebradas o desprendidas devolviendo uniformidad.',
      image: '/images/svc-tratamientos.jpg'
    },
    {
      id: 'retiro-acrilico',
      name: 'Retiro de acrílico',
      duration: 45,
      category: 'tratamientos',
      categoryLabel: 'Tratamientos y adicionales',
      description: 'Remoción segura y respetuosa del producto para proteger la salud de tu uña natural.',
      image: '/images/svc-tratamientos.jpg'
    },
    {
      id: 'esmaltado-semipermanente',
      name: 'Esmaltado semipermanente',
      duration: 45,
      category: 'manicure',
      categoryLabel: 'Manicure y pedicure',
      description: 'Color de larga duración y brillo uniforme curado en lámpara sobre tu uña natural.',
      image: '/images/svc-nailart.jpg'
    }
  ];

  global.DW_CONFIG = DW_CONFIG;
  global.DW_SERVICES = DW_SERVICES;
})(window);
