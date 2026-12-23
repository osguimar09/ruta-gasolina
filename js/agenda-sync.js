/**
 * Cliente bajo demanda para sincronizar RutaGasolina con Agenda Óscar.
 *
 * Nunca hace llamadas automáticas al abrir la app; solo se comunica con
 * Agenda Óscar (Cloud Run) cuando el usuario pulsa "Sincronizar con Agenda Óscar"
 * y guarda los 42 días (incluyendo casa: Borbotó / Moncada) en localStorage.
 */

export const AGENDA_BASE_URL = 'https://agenda-oscar-892046706215.europe-southwest1.run.app';
export const AGENDA_CONNECT_URL = `${AGENDA_BASE_URL}/gasolina`;
const REFUEL_TASK_KEY = 'repostar-peugeot-308';

async function fetchAgendaJson(path, token, options = {}, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${AGENDA_BASE_URL}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error('Token de Agenda Óscar no válido o sin permisos de escritura. Reconecta desde /gasolina.');
    }
    if (!res.ok) {
      throw new Error(`Agenda Óscar respondió HTTP ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Agenda Óscar tardó demasiado en responder. Inténtalo de nuevo en unos segundos.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Descarga los próximos 42 días planificados de Agenda Óscar y devuelve un mapa
 * indexado por fecha ISO { "YYYY-MM-DD": { casa, trabaja, teletrabajo, festivo_nombre, erte } }.
 *
 * @param {string} token
 * @param {string} fromIso
 * @param {number} [days]
 */
export async function fetchAgendaWorkdays(token, fromIso, days = 42) {
  const q = new URLSearchParams({ desde: fromIso, dias: String(days) });
  const data = await fetchAgendaJson(`/api/v1/dias?${q.toString()}`, token, {
    method: 'GET',
  });

  const map = {};
  for (const d of data.dias || []) {
    map[d.fecha] = {
      casa: d.casa || '',
      trabaja: Boolean(d.trabaja),
      teletrabajo: Boolean(d.teletrabajo),
      festivo_nombre: d.festivo_nombre || '',
      erte: Boolean(d.erte),
      empresa: d.empresa || '',
    };
  }
  return {
    daysMap: map,
    syncedAt: new Date().toISOString(),
    count: Object.keys(map).length,
  };
}

/**
 * Crea o actualiza (sin duplicar) el recordatorio de repostaje en Agenda Óscar
 * (clase "coche", a las 16:45 al salir de Ford Almussafes, sincronizado con Google Calendar).
 *
 * @param {string} token
 * @param {Object} tankState
 * @param {string} carName
 */
export async function upsertRefuelTaskInAgenda(token, tankState, carName = 'Peugeot 308') {
  const skippedText =
    tankState.skippedWeekdays && tankState.skippedWeekdays.length > 0
      ? ` Saltando: ${tankState.skippedWeekdays.map((s) => `${s.iso} (${s.reason})`).join(', ')}.`
      : '';
  const homeText = tankState.currentHome ? ` en ${tankState.currentHome}` : '';

  const body = {
    titulo: `Coche: Repostar ${carName}`,
    fecha: tankState.nextRefuelIso,
    hora: '16:45',
    dur: 15,
    clase: 'coche',
    hecho: false,
    nota: `Estimación automática RutaGasolina (~${tankState.litersPerWorkday
      .toFixed(2)
      .replace('.', ',')} L/día laboral${homeText}, margen ~15% antes de reserva).${skippedText} Abrir optimizador: https://osguimar09.github.io/ruta-gasolina/`,
  };

  return await fetchAgendaJson(`/api/v1/tareas/${REFUEL_TASK_KEY}`, token, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}
