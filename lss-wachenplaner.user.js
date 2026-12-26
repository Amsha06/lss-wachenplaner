// ==UserScript==
// @name         LSS Wachenplaner
// @namespace    lss-wachenplaner
// @version      0.71.3
// @description  Soll/Ist-Planung pro Wache: Ausbaustufe, Erweiterungen, Fahrzeuge, Fahrzeug-Ausstattung, Notizen und To-dos. Mit Gesamtübersicht und Vorlagen.
// @license      Eigene Lizenz, siehe LICENSE.md
// @match        https://www.leitstellenspiel.de/
// @match        https://www.leitstellenspiel.de/buildings/*
// @match        https://www.leitstellenspiel.de/vehicles/*
// @match        https://www.leitstellenspiel.de/missions/*
// @match        https://www.leitstellenspiel.de/verband/mitglieder/*
// @match        https://www.leitstellenspiel.de/messages/*
// @match        https://www.leitstellenspiel.de/schoolings
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      api.github.com
// @connect      gist.githubusercontent.com
// @updateURL    https://raw.githubusercontent.com/Amsha06/lss-wachenplaner/main/lss-wachenplaner.user.js
// @downloadURL  https://raw.githubusercontent.com/Amsha06/lss-wachenplaner/main/lss-wachenplaner.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // Wachenseite (nicht /edit, /vehicles/new usw.) oder Hauptseite mit der Karte
    const match = location.pathname.match(/^\/buildings\/(\d+)\/?$/);
    const IS_MAIN = location.pathname === '/';
    // Fahrzeug bearbeiten / umrüsten: nur vorausfüllen, wenn der Planer den Link geöffnet hat (#lwp)
    const vehMatch = location.pathname.match(/^\/vehicles\/(\d+)\/(edit|refit)\/?$/);
    // #lwp = Werte aus dem Wachen-Plan, #lwp-refit=water:4500,pump:4000 = Werte aus dem Reiter „Umrüsten“
    const REFIT_HASH = vehMatch ? location.hash.match(/^#lwp-refit=([a-z]+:\d+(?:,[a-z]+:\d+)*)$/) : null;
    const IS_VEHICLE_FORM = !!vehMatch && (location.hash === '#lwp' || !!REFIT_HASH);
    // Personalzuweisung eines Fahrzeugs: passende Leute markieren, Zuweisen per Klick des Spielers
    const assignMatch = location.pathname.match(/^\/vehicles\/(\d+)\/zuweisung\/?$/);
    // Fahrzeug kaufen: vom Planer geöffnet (#lwp-buy=Typ[,Typ…]&n=Anzahl) → passendes Fahrzeug zeigen und markieren
    const buyMatch = location.pathname.match(/^\/buildings\/(\d+)\/vehicles\/new\/?$/);
    const BUY_HASH = buyMatch ? location.hash.match(/^#lwp-buy=([\d,]+)(?:&n=(\d+))?/) : null;
    // Ausbauen (/buildings/{id}/expand#lwp-level=Zielstufe) → Block der Zielstufe zeigen und markieren
    const expandMatch = location.pathname.match(/^\/buildings\/(\d+)\/expand\/?$/);
    const LEVEL_HASH = expandMatch ? location.hash.match(/^#lwp-level=(\d+)/) : null;
    // Einsatzfenster: AAO-Vorschlag anzeigen (v0.25, nur Hinweis)
    const missionMatch = location.pathname.match(/^\/missions\/(\d+)\/?$/);
    // Sprechwunsch-Kette: Fahrzeugseite und Seite nach der Zielwahl (fehlte bis v0.49.3 → Kette lief nie, im Spiel gefunden 23.12.2026)
    const IS_SW_PAGE = /^\/vehicles\/\d+(\/(patient|gefangener)\/\d+)?\/?$/.test(location.pathname);
    const IS_ALLIANCE_MEMBERS = /^\/verband\/mitglieder(\/\d+)?\/?$/.test(location.pathname);
    // Falls das Spiel nach dem Alarmieren auf /missions/<id>/alarm stehen bleibt: dort läuft nur die Ausbreitungs-Kette
    const missionAlarmMatch = location.pathname.match(/^\/missions\/(\d+)\/alarm\/?$/);
    const IS_MESSAGE = /^\/messages\/[^/]+\/?$/.test(location.pathname); // Nachricht schreiben/lesen: 📝 Textvorlagen
    const IS_COURSES = /^\/schoolings\/?$/.test(location.pathname); // Liste der Verbandslehrgänge
    if (!IS_COURSES && !missionAlarmMatch && !IS_MESSAGE && !match && !IS_MAIN && !IS_VEHICLE_FORM && !assignMatch && !buyMatch && !LEVEL_HASH && !missionMatch && !IS_SW_PAGE && !IS_ALLIANCE_MEMBERS) return;
    const BUILDING_ID = match ? match[1] : null;

    // Link zur Kaufseite, der den gewünschten Fahrzeugtyp mitgibt (erster Typ = Vorschlag, weitere = Alternativen)
    function buyHref(buildingId, typeIds, n = 1) {
        const ids = [...new Set(typeIds.filter((t) => t !== undefined && t !== null).map(String))];
        const base = `/buildings/${buildingId}/vehicles/new`;
        return ids.length ? `${base}#lwp-buy=${ids.join(',')}${n > 1 ? `&n=${n}` : ''}` : base;
    }

    const STORE_KEY = 'lwp_data';
    const CATALOG_KEY = 'lwp_catalog'; // aus dem Spiel aufgefrischte Katalogwerte

    // ---------------------------------------------------------------
    // Hilfsfunktionen
    // ---------------------------------------------------------------
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
    // HTML-Text aus dem Spiel → reiner Text (Tags weg, &quot; &uuml; &#39; … aufgelöst). &amp; zuletzt, sonst wird doppelt aufgelöst.
    const HTML_ENT = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
        ndash: '–', mdash: '—', bdquo: '„', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', hellip: '…' };
    const htmlText = (s) => String(s ?? '').replace(/<[^>]*>/g, ' ')
        .replace(/&#(x[0-9a-f]+|\d+);/gi, (m, n) => { const c = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; })
        .replace(/&([a-z]+);/gi, (m, n) => HTML_ENT[n] ?? m).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

    // Einheitliche Statussymbole – Farbe nie allein (Rot-Grün-Schwäche): immer Symbol + Randfarbe
    // ---------------------------------------------------------------
    // Echte Höchstbesatzung aus dem Spiel (im Spiel geprüft, v0.23.3): Die Zuweisungsseite zeigt
    // „Max. Personenzahl: N“. Der LSSM-Katalog ist dort teils veraltet (GTLF 10000 W / GW-Waldbrand:
    // Katalog 3, Spiel 9), und max_personnel_override über dem Typ-Maximum deckelt das Spiel
    // (GW-A mit Einstellung 9 → Spiel 3). Gemerkt je Fahrzeug (mit seiner Einstellung) und je Typ.
    // ---------------------------------------------------------------
    const CREWMAX_KEY = 'lwp_crewmax';
    const CREWMAX_FRESH = 7 * 864e5;
    let CREWMAX = null;
    // Werte, die eine Rechnung je Fahrzeug braucht, nur einmal je Durchgang aus dem Speicher lesen (v0.64.0). Tampermonkey
    // kopiert bei jedem Lesen den ganzen Wert – bei 2.000 Fahrzeugen kostete das im Spiel fast die ganze Rechenzeit.
    // Nur für durchgehende Rechnungen ohne await; danach (auch bei Fehlern) wird wieder frisch gelesen.
    let gmHold = null;
    function gmHeld(key, def) {
        if (!gmHold) return GM_getValue(key, def);
        if (!(key in gmHold)) gmHold[key] = GM_getValue(key, def);
        return gmHold[key];
    }
    function withHold(fn) {
        if (gmHold) return fn();
        gmHold = {};
        try { return fn(); } finally { gmHold = null; }
    }
    const crewMaxStore = () => CREWMAX || (CREWMAX = Object.assign({ types: {}, veh: {} }, GM_getValue(CREWMAX_KEY, {}) || {}));
    const ovOf = (v) => (v.max_personnel_override === null || v.max_personnel_override === undefined || v.max_personnel_override === '' ? null : Number(v.max_personnel_override));
    function rememberCrewMax(vehicle, max) {
        const st = crewMaxStore();
        const ov = ovOf(vehicle);
        st.veh[vehicle.id] = { max, ov };
        // Typ-Maximum nur, wenn die Seite nicht durch eine kleinere Einstellung gedeckelt ist
        if (ov === null || max < ov) st.types[vehicle.vehicle_type] = { max, ts: Date.now() };
        GM_setValue(CREWMAX_KEY, st);
    }
    const parseCrewMax = (text) => { const m = String(text).match(/Max\.?\s*Personenzahl:?\s*(\d+)/); return m ? Number(m[1]) : null; };
    async function fetchCrewMax(vehicle) {
        const res = await fetch(`/vehicles/${vehicle.id}/zuweisung`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const max = parseCrewMax((await res.text()).replace(/<[^>]+>/g, ' '));
        if (max === null) { diag('Zuweisungsseite: „Max. Personenzahl“ nicht gefunden – Besatzungsgröße aus dem Katalog.'); return null; }
        rememberCrewMax(vehicle, max);
        return max;
    }
    // Je Fahrzeugtyp mit Pflichtausbildung einmal pro Woche ein Fahrzeug ansehen (nur GET, mit Pause)
    async function ensureCrewMax(vehicles, catalog, onStep) {
        const st = crewMaxStore();
        const byType = new Map();
        for (const v of vehicles) {
            const cat = catalog.vehicles[v.vehicle_type];
            if (!(cat && cat.staff && cat.staff.training) || cat.isTrailer) continue;
            const t = st.types[v.vehicle_type];
            if (t && Date.now() - t.ts < CREWMAX_FRESH) continue;
            const prev = byType.get(v.vehicle_type);
            if (!prev || (ovOf(prev) !== null && ovOf(v) === null)) byType.set(v.vehicle_type, v); // ohne Einstellung bevorzugt
        }
        let i = 0;
        for (const v of byType.values()) {
            if (onStep) onStep(++i, byType.size);
            try { await fetchCrewMax(v); } catch (e) { console.warn('[Wachenplaner] Besatzungsgröße nicht lesbar', v.id, e); }
            await new Promise((r) => setTimeout(r, 250));
        }
    }

    const pl = (n, one, many) => `${n} ${Number(n) === 1 ? one : many}`;
    const SYM = { ok: '✅', bad: '🛑', warn: '⚠️', unk: '❔', wip: '⏳', off: '⏸️' };
    // Eine Statuszeile: Symbol, Text (HTML, schon escaped), optional Knopf rechts
    const statusLine = (level, html, action = '') => `<div class="lwp-line is-${level}"><span class="lwp-sym" aria-hidden="true">${SYM[level]}</span><span class="lwp-line-text">${html}</span>${action ? `<span class="lwp-line-act">${action}</span>` : ''}</div>`;

    async function gameJson(url) {
        // no-store: Das Spiel erlaubt dem Browser 60 s Zwischenspeichern (Cache-Control max-age=60, geprüft 19.12.2026) –
        // sonst zeigte z. B. „Dienst & Ausbau“ nach einem Klick den alten Stand. Eigener Zwischenspeicher: gameList.
        const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
        if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
        return r.json();
    }

    // Zwischenspeicher für die großen Listen /api/buildings und /api/vehicles (v0.24): Startmeldung,
    // Übersicht und Schule laden sie sonst kurz hintereinander mehrfach – bei vielen Wachen spürbar.
    // Nur im Arbeitsspeicher dieser Seite (nichts in Tampermonkey), höchstens 60 s alt. Gleichzeitige
    // Anfragen teilen sich eine. Jeder Aufrufer bekommt eine eigene Kopie (Änderungen bleiben lokal).
    // fresh = true (z. B. „Neu laden“) fragt immer das Spiel. Fehler werden nicht gemerkt.
    const LIST_MAX_AGE = 60 * 1000;
    const listCache = {};
    // v0.35.1: LSSM hält /api/buildings und /api/vehicles ohnehin laufend im Arbeitsspeicher der Spielseite
    // (im Spiel geprüft: 117 Gebäude, 1924 Fahrzeuge, gleiche Felder). LSSM lädt sie beim Seitenaufbau und hält danach nur
    // die Status live (Zeitstempel bleibt stehen) → bis 5 Min. alt übernehmen. Nach einer Zuweisung oder „Neu laden“ fragt
    // der Planer ohnehin selbst (fresh). Nur lesen. Keine offizielle Schnittstelle: passt etwas nicht, lädt der Planer selbst.
    const LSSM_MAX_AGE = 5 * 60 * 1000;
    const LSSM_KEYS = { '/api/buildings': 'buildings', '/api/vehicles': 'vehicles' };
    const listSource = {}; // url → 'lssm' | 'spiel' (für den Selbsttest/Diagnose)
    function lssmList(url, now = Date.now(), win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : null) {
        try {
            const key = LSSM_KEYS[url];
            const api = key && win && win.lssmv4 && win.lssmv4.$pinia && win.lssmv4.$pinia.state.value.api;
            const list = api && api[key];
            const ts = api && api.lastUpdates && Number(api.lastUpdates[key]);
            if (!Array.isArray(list) || !list.length || !ts || now - ts > LSSM_MAX_AGE) return null;
            const ok = (x) => x && Number(x.id) > 0 && (key === 'buildings' ? 'building_type' in x : 'building_id' in x && 'vehicle_type' in x);
            if (!ok(list[0]) || !ok(list[list.length - 1])) return null;
            return JSON.parse(JSON.stringify(list)); // eigene Kopie (LSSM-Daten sind reaktiv, nie verändern)
        } catch (e) { return null; }
    }
    // LSSM ist da, hat diese Liste aber noch nie geladen (Seitenaufbau läuft)
    function lssmLoading(url, win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : null) {
        try {
            const key = LSSM_KEYS[url];
            const api = key && win && win.lssmv4 && win.lssmv4.$pinia && win.lssmv4.$pinia.state.value.api;
            return !!api && !(api.lastUpdates && api.lastUpdates[key]);
        } catch (e) { return false; }
    }
    async function gameList(url, { fresh = false, share = false } = {}) {
        const hit = listCache[url];
        if (fresh || !hit || Date.now() - hit.ts > LIST_MAX_AGE) {
            // LSSM lädt beim Seitenaufbau gerade selbst? Kurz warten (max. 10 s) statt dieselbe Liste doppelt zu holen
            let fromLssm = fresh ? null : lssmList(url);
            if (!fresh && !fromLssm && lssmLoading(url)) {
                for (let i = 0; i < 20 && !fromLssm && lssmLoading(url); i++) {
                    await new Promise((r) => setTimeout(r, 500));
                    fromLssm = lssmList(url);
                }
                if (listCache[url] && listCache[url] !== hit) return gameList(url); // inzwischen von anderem Aufruf geholt
            }
            listSource[url] = fromLssm ? 'lssm' : 'spiel';
            const entry = { ts: Date.now(), p: fromLssm ? Promise.resolve(fromLssm) : gameJson(url) };
            listCache[url] = entry;
            entry.p.catch(() => { if (listCache[url] === entry) delete listCache[url]; });
        }
        const data = await listCache[url].p;
        if (share) return data; // nur für Leser, die nichts verändern: spart die Kopie (1,5 MB Fahrzeuge)
        return typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data));
    }

    // ---------------------------------------------------------------
    // Speicher (Tampermonkey) – Pläne und Vorlagen
    //
    // Wachenplan:  { templateId, level, extensions, vehicles, vehicleSpecs, notes, todos }
    //   Ohne Vorlage sind level/extensions/vehicles/vehicleSpecs der Plan selbst.
    //   Mit Vorlage sind es Abweichungen: extensions {id: true|false},
    //   vehicles {id: anzahl} (0 = entfernt), level null = wie Vorlage,
    //   vehicleSpecs {typ: {feld: wert}} (null = wie Vorlage).
    //   trainings {schlüssel: anzahl Personen} (0 = entfernt) wie vehicles.
    // Vorlage:     { id, name, buildingType, level, extensions, vehicles, vehicleSpecs, trainings }
    // vehicleSpecs: Soll-Ausstattung pro Fahrzeugtyp, Felder siehe SPEC_FIELDS
    // ---------------------------------------------------------------
    function emptyPlan() {
        return { templateId: null, level: null, extensions: {}, vehicles: {}, vehicleSpecs: {}, trainings: {}, notes: '', todos: [] };
    }

    // Soll-Ausstattung eines Fahrzeugs. api = Feld in /api/vehicles, def = Standardwert aus dem Katalog,
    // refit = verstecktes Feld im Umrüsten-Formular, edit = Feld im Bearbeiten-Formular.
    const SPEC_FIELDS = [
        { key: 'name', label: 'Name-Schema', text: true, edit: 'vehicle[caption]' },
        { key: 'crew', label: 'Besatzung', api: 'max_personnel_override', def: (c) => c.maxPersonnel, edit: 'vehicle[personal_max]' },
        { key: 'cabin', label: 'Max. Personen', api: 'custom_personal_max', def: (c) => c.maxPersonnel, refit: 'cabin_size_new_value', needsRefit: true },
        { key: 'water', label: 'Wasser (l)', api: 'custom_water_amount', def: (c) => c.waterTank, refit: 'water_tank_capacity_new_value', needsRefit: true },
        { key: 'pump', label: 'Pumpe (l/min)', api: 'custom_pump_amount', def: (c) => c.pumpCapacity, refit: 'pump_capacity_new_value', needsRefit: true },
        { key: 'foam', label: 'Sonderlöschmittel', api: 'custom_foam_amount', def: (c) => c.foamTank, refit: 'foam_capacity_new_value', needsRefit: true },
    ];

    // ---------------------------------------------------------------
    // Grenzen der Umrüstung pro Fahrzeugtyp. Stehen nicht im Katalog, daher einmal von der
    // Umrüsten-Seite eines eigenen Fahrzeugs gelesen (nur GET) und 7 Tage gemerkt.
    // Format: { [typId]: { ts, fields: { cabin: {min,max}, water: {...}, ... } } }
    // Fehlt ein Feld in fields, kann dieser Typ es nicht umrüsten (z. B. SLF: keine Pumpe).
    // ---------------------------------------------------------------
    const LIMITS_KEY = 'lwp_limits';
    const REFITTING_KEY = 'lwp_refitting'; // { fahrzeugId: Zeitpunkt des Abschickens }
    const LIMITS_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
    let LIMITS = GM_getValue(LIMITS_KEY, {}) || {};

    async function fetchRefitLimits(vehicleId) {
        const res = await fetch(`/vehicles/${vehicleId}/refit`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`Umrüsten ${vehicleId}: HTTP ${res.status}`);
        const html = await res.text();
        const d = new DOMParser().parseFromString(html, 'text/html');
        const fields = {};
        for (const f of SPEC_FIELDS) {
            if (!f.refit) continue;
            const hidden = d.querySelector(`[name="${f.refit}"]`);
            const num = hidden && hidden.parentElement.querySelector('input[type="number"]');
            if (num && num.max !== '') fields[f.key] = { min: Number(num.min || 0), max: Number(num.max) };
        }
        return { ts: Date.now(), fields };
    }

    // sampleByType: { typId: eineFahrzeugId } – nur umrüstbare Typen ohne frische Grenzen werden geladen
    async function ensureLimits(sampleByType, catalog) {
        let changed = false;
        const missing = [];
        let found = 0;
        for (const [typeId, vehicleId] of Object.entries(sampleByType)) {
            const cat = catalog.vehicles[typeId];
            if (!cat || !cat.canBeRefit) continue;
            const cached = LIMITS[typeId];
            if (cached && Date.now() - cached.ts < LIMITS_MAX_AGE) continue;
            try {
                const lim = await fetchRefitLimits(vehicleId);
                // Umrüstbarer Typ ohne lesbare Felder: einzelne Typen (z. B. Anhänger) können das, nicht cachen
                if (!Object.keys(lim.fields).length) {
                    diag(`Umrüsten-Seite (${cat.caption}): Felder nicht gefunden – Grenzen unbekannt.`);
                    missing.push(cat.caption);
                    continue;
                }
                found++;
                LIMITS[typeId] = lim;
                changed = true;
            } catch (e) {
                console.warn('[Wachenplaner] Grenzen nicht lesbar für Typ', typeId, e);
            }
        }
        if (changed) GM_setValue(LIMITS_KEY, LIMITS);
        // Selbsttest nur „kaputt“, wenn bei KEINEM Typ Felder lesbar waren (dann hat sich die Seite geändert)
        if (found) selfCheck('umruesten', true);
        else if (missing.length > 1) selfCheck('umruesten', false, `bei keinem Typ Felder gefunden (${missing.slice(0, 3).join(', ')})`);
    }

    function sampleVehiclesByType(vehicles) {
        const out = {};
        for (const v of vehicles) if (!(v.vehicle_type in out)) out[v.vehicle_type] = v.id;
        return out;
    }

    // Zulässiger Bereich eines Felds: {min, max, known}. known=false → Grenze nicht bekannt.
    function fieldRange(f, typeId, catVehicle) {
        const lim = LIMITS[typeId] && LIMITS[typeId].fields;
        if (f.key === 'crew') {
            const max = (lim && lim.cabin && lim.cabin.max) || catVehicle.maxPersonnel || null;
            return { min: catVehicle.minPersonnel || 1, max, known: !!max };
        }
        if (f.refit) {
            if (lim && lim[f.key]) return { ...lim[f.key], known: true };
            return { min: 0, max: null, known: false };
        }
        return { min: null, max: null, known: true };
    }

    // Welche Felder für einen Fahrzeugtyp sinnvoll sind
    function specFieldsFor(catVehicle, typeId) {
        const lim = typeId !== undefined && LIMITS[typeId] && LIMITS[typeId].fields;
        return SPEC_FIELDS.filter((f) => {
            if (!f.needsRefit) return true;
            if (!catVehicle.canBeRefit) return false;
            // Grenzen bekannt → genau die Felder, die das Spiel beim Umrüsten anbietet
            if (lim) return !!lim[f.key];
            return f.def(catVehicle) != null;
        });
    }

    // Prüft geplante Ausstattung gegen die Grenzen. Liefert Fehlermeldungen (leer = ok).
    function validateSpecs(catalog, vehicleSpecs) {
        const errors = [];
        for (const [typeId, spec] of Object.entries(vehicleSpecs || {})) {
            const cat = catalog.vehicles[typeId];
            if (!cat) continue;
            for (const f of specFieldsFor(cat, typeId)) {
                if (f.text || !isSet(spec[f.key])) continue;
                const val = Number(spec[f.key]);
                const r = fieldRange(f, typeId, cat);
                if (r.min !== null && val < r.min) errors.push(`${cat.caption}: ${f.label} mindestens ${r.min} (eingetragen ${val})`);
                if (r.max !== null && val > r.max) errors.push(`${cat.caption}: ${f.label} höchstens ${r.max} (eingetragen ${val})`);
            }
            // Besatzung darf nicht größer sein als die geplante Kabine
            if (isSet(spec.crew) && isSet(spec.cabin) && Number(spec.crew) > Number(spec.cabin)) {
                errors.push(`${cat.caption}: Besatzung ${spec.crew} größer als Max. Personen ${spec.cabin}`);
            }
        }
        return errors;
    }

    const isSet = (v) => v !== null && v !== undefined && v !== '';

    // Vorlage + Abweichungen der Ausstattung zusammenführen (feldweise)
    function mergeSpecs(base, over) {
        const out = {};
        for (const t of new Set([...Object.keys(base || {}), ...Object.keys(over || {})])) {
            const merged = { ...(base || {})[t] };
            for (const [k, v] of Object.entries((over || {})[t] || {})) if (isSet(v)) merged[k] = v;
            const clean = Object.fromEntries(Object.entries(merged).filter(([, v]) => isSet(v)));
            if (Object.keys(clean).length) out[t] = clean;
        }
        return out;
    }

    // Inhalts-Teile einer Vorlage/eines Plans. Wer Vorlagen baut oder kopiert, nimmt ALLE Teile aus dieser Liste –
    // sonst geht still etwas verloren (v0.43.4: Ausbildungen fehlten bei „Als Vorlage anlegen“).
    const TPL_PARTS = ['extensions', 'vehicles', 'vehicleSpecs', 'trainings'];

    function loadStore() {
        const s = GM_getValue(STORE_KEY, null);
        if (s && s.version === 1 && s.buildings) {
            s.templates = s.templates || {};
            // Ältere oder importierte Vorlagen: fehlende Teile ergänzen, sonst stürzen Editor und Abgleich ab
            for (const t of Object.values(s.templates)) {
                if (!t || typeof t !== 'object') continue;
                for (const k of TPL_PARTS) {
                    if (!t[k] || typeof t[k] !== 'object') t[k] = {};
                }
            }
            return s;
        }
        return { version: 1, buildings: {}, templates: {} };
    }

    function saveStore(store) {
        const before = GM_getValue(STORE_KEY, null);
        autoSnapshot();
        GM_setValue(STORE_KEY, store);
        markStoreChanges(before, store); // Abgleich: geänderte Wachen/Vorlagen stempeln
    }

    // ---------------------------------------------------------------
    // Sicherung. Schnappschüsse liegen ebenfalls im Tampermonkey-Speicher (schützt vor
    // versehentlichen Änderungen); nur ein Datei-Export schützt vor Neuinstallation.
    // lwp_backups: [{ ts, reason, data }] – neueste zuerst, höchstens BACKUP_MAX.
    // ---------------------------------------------------------------
    const BACKUP_KEY = 'lwp_backups';
    const BACKUP_MAX = 10;
    const BACKUP_EVERY = 12 * 60 * 60 * 1000;   // automatischer Schnappschuss höchstens alle 12 Std.
    const EXPORT_KEY = 'lwp_last_export';
    const EXPORT_REMIND = 7 * 24 * 60 * 60 * 1000; // Erinnerung, wenn Datei-Export älter als 7 Tage

    const loadBackups = () => GM_getValue(BACKUP_KEY, []) || [];
    const hasData = (s) => !!s && (Object.keys(s.buildings || {}).length + Object.keys(s.templates || {}).length) > 0;

    // Sichert den aktuell gespeicherten Stand (nicht den gleich zu speichernden)
    function snapshot(reason) {
        const current = GM_getValue(STORE_KEY, null);
        if (!hasData(current)) return;
        const list = loadBackups();
        if (list[0] && JSON.stringify(list[0].data) === JSON.stringify(current)) return; // nichts geändert
        list.unshift({ ts: Date.now(), reason, data: current });
        GM_setValue(BACKUP_KEY, list.slice(0, BACKUP_MAX));
    }

    function autoSnapshot() {
        const last = loadBackups()[0];
        if (!last || Date.now() - last.ts > BACKUP_EVERY) snapshot('automatisch');
    }

    function restoreBackup(index) {
        const b = loadBackups()[index];
        if (!b) return false;
        snapshot('vor Wiederherstellen'); // der jetzige Stand bleibt so auch erhalten
        const before = GM_getValue(STORE_KEY, null);
        GM_setValue(STORE_KEY, b.data);
        markStoreChanges(before, b.data);
        return true;
    }

    function downloadJson(data, name) {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    // Einmal angelegt: toLocaleString baut den Formatierer jedes Mal neu (viele Zeilen → spürbar)
    const DATE_FMT = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const fmtDate = (ts) => { const d = new Date(ts); return Number.isNaN(d.getTime()) ? 'Invalid Date' : DATE_FMT.format(d); };

    function getPlan(store, buildingId = BUILDING_ID) {
        return Object.assign(emptyPlan(), store.buildings[buildingId] || {});
    }

    const onlyTrue = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v === true));
    const onlyPositive = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]));

    // Vorlage + Abweichungen → tatsächlicher Soll-Zustand der Wache
    function effectivePlan(plan, store) {
        const tpl = plan.templateId ? store.templates[plan.templateId] : null;
        if (!tpl) {
            return {
                ...plan,
                template: null,
                extensions: onlyTrue(plan.extensions),
                vehicles: onlyPositive(plan.vehicles),
                vehicleSpecs: mergeSpecs({}, plan.vehicleSpecs),
                trainings: onlyPositive(plan.trainings),
            };
        }
        return {
            ...plan,
            template: tpl,
            level: plan.level ?? tpl.level ?? null,
            extensions: onlyTrue({ ...tpl.extensions, ...plan.extensions }),
            vehicles: onlyPositive({ ...tpl.vehicles, ...plan.vehicles }),
            vehicleSpecs: mergeSpecs(tpl.vehicleSpecs, plan.vehicleSpecs),
            trainings: onlyPositive({ ...tpl.trainings, ...plan.trainings }),
        };
    }

    // Formularwerte → Abweichungen gegenüber der Vorlage
    function toOverrides(fields, tpl) {
        const o = { level: null, extensions: {}, vehicles: {}, vehicleSpecs: {}, trainings: {} };
        for (const k of new Set([...Object.keys(fields.trainings || {}), ...Object.keys(tpl.trainings || {})])) {
            const want = Number((fields.trainings || {})[k]) || 0;
            if (want !== (Number((tpl.trainings || {})[k]) || 0)) o.trainings[k] = want;
        }
        const tplSpecs = tpl.vehicleSpecs || {};
        const tplExt = tpl.extensions || {};
        const tplVeh = tpl.vehicles || {};
        for (const t of new Set([...Object.keys(fields.vehicleSpecs || {}), ...Object.keys(tplSpecs)])) {
            const f = (fields.vehicleSpecs || {})[t] || {};
            const b = tplSpecs[t] || {};
            for (const k of new Set([...Object.keys(f), ...Object.keys(b)])) {
                // Leeres Feld = wie Vorlage; nur echte Abweichungen speichern
                if (isSet(f[k]) && String(f[k]) !== String(b[k] ?? '')) {
                    (o.vehicleSpecs[t] = o.vehicleSpecs[t] || {})[k] = f[k];
                }
            }
        }
        if (fields.level !== (tpl.level ?? null)) o.level = fields.level;
        const extKeys = new Set([...Object.keys(fields.extensions), ...Object.keys(onlyTrue(tplExt))]);
        for (const k of extKeys) {
            const want = !!fields.extensions[k];
            if (want !== !!tplExt[k]) o.extensions[k] = want;
        }
        const vehKeys = new Set([...Object.keys(fields.vehicles), ...Object.keys(tplVeh)]);
        for (const k of vehKeys) {
            const want = Number(fields.vehicles[k]) || 0;
            if (want !== (Number(tplVeh[k]) || 0)) o.vehicles[k] = want;
        }
        return o;
    }

    // Wache von der Vorlage lösen: der aktuelle Soll-Zustand wird zum eigenen Plan
    function detachFromTemplate(plan, store) {
        const eff = effectivePlan(plan, store);
        return { ...plan, templateId: null, level: eff.level, extensions: eff.extensions, vehicles: eff.vehicles, vehicleSpecs: eff.vehicleSpecs, trainings: eff.trainings };
    }

    // Vorlage zuweisen: bisherige Abweichungen weg, To-dos und Notizen bleiben
    function assignTemplate(store, buildingId, templateId) {
        const plan = getPlan(store, buildingId);
        store.buildings[buildingId] = { ...plan, templateId, level: null, extensions: {}, vehicles: {}, vehicleSpecs: {}, trainings: {} };
    }

    // ---------------------------------------------------------------
    // Passende Vorlage für eine Wache: alle Erweiterungen der Vorlage sind an der Wache vorhanden,
    // davon die genaueste (meiste Erweiterungen). Gleichstand mehrerer Varianten → Kombination anbieten.
    // Passt keine vollständig (Wache im Aufbau): die mit den wenigsten fehlenden Erweiterungen.
    // Ergebnis: { options: [{ kind:'tpl', tpl } | { kind:'combo', tpls, name }], exact, missing }
    // ---------------------------------------------------------------
    function templateCandidates(building, templates, catalog) {
        const have = new Set((building.extensions || []).map((e) => String(e.type_id)));
        const list = Object.values(templates).filter((t) => String(t.buildingType) === String(building.building_type));
        if (!list.length) return { options: [], exact: false, missing: [] };
        const scored = list.map((t) => {
            const ext = Object.keys(onlyTrue(t.extensions));
            return { t, size: ext.length, missing: ext.filter((id) => !have.has(id)) };
        });
        const full = scored.filter((s) => !s.missing.length).sort((a, b) => b.size - a.size);
        if (full.length) {
            const top = full.filter((s) => s.size === full[0].size).map((s) => s.t);
            const options = [];
            if (top.length > 1) options.push({ kind: 'combo', tpls: top, name: comboName(top, catalog) });
            top.forEach((t) => options.push({ kind: 'tpl', tpl: t }));
            // weniger genaue, aber passende Vorlagen (z. B. Basis) als weitere Auswahl
            full.filter((s) => s.size < full[0].size).forEach((s) => options.push({ kind: 'tpl', tpl: s.t }));
            return { options, exact: true, missing: [] };
        }
        const partial = scored.sort((a, b) => a.missing.length - b.missing.length || a.size - b.size);
        const catB = catalog.buildings[building.building_type] || {};
        return {
            options: partial.map((s) => ({ kind: 'tpl', tpl: s.t })),
            exact: false,
            missing: partial[0].missing.map((id) => extensionCaption(catB, id)),
        };
    }

    // Name einer Kombination: Wachentyp + alle Erweiterungen, die nicht in jeder Vorlage stecken
    function comboName(tpls, catalog) {
        const t = tpls[0].buildingType;
        const catB = catalog.buildings[t] || {};
        const sets = tpls.map((x) => new Set(Object.keys(onlyTrue(x.extensions))));
        const all = [...new Set(sets.flatMap((s) => [...s]))];
        const extra = all.filter((id) => !sets.every((s) => s.has(id)));
        return `${typeCaption(catalog, t)} + ${extra.map((id) => extensionCaption(catB, id)).join(' + ')}`;
    }

    // Kombinierte Vorlage: Erweiterungen vereint, Fahrzeuge je Typ die höhere Anzahl, höchste Stufe
    function mergeTemplates(tpls, name) {
        const out = { name, buildingType: tpls[0].buildingType, level: null, extensions: {}, vehicles: {}, vehicleSpecs: {}, trainings: {} };
        for (const t of tpls) {
            if (isSet(t.level)) out.level = Math.max(Number(out.level) || 0, Number(t.level));
            Object.assign(out.extensions, onlyTrue(t.extensions));
            for (const [k, n] of Object.entries(onlyPositive(t.vehicles))) out.vehicles[k] = Math.max(out.vehicles[k] || 0, n);
            for (const [k, s] of Object.entries(t.vehicleSpecs || {})) out.vehicleSpecs[k] = { ...(out.vehicleSpecs[k] || {}), ...s };
            for (const [k, n] of Object.entries(onlyPositive(t.trainings))) out.trainings[k] = Math.max(out.trainings[k] || 0, n);
        }
        return out;
    }

    // Kombination anlegen oder eine schon vorhandene mit gleichem Namen wiederverwenden
    function ensureCombo(store, option) {
        const existing = Object.values(store.templates).find((t) => t.name === option.name && String(t.buildingType) === String(option.tpls[0].buildingType));
        if (existing) return existing.id;
        const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        store.templates[id] = { id, ...mergeTemplates(option.tpls, option.name) };
        return id;
    }

    const optionValue = (o) => (o.kind === 'combo' ? `combo:${o.tpls.map((t) => t.id).join('+')}` : `tpl:${o.tpl.id}`);
    const optionLabel = (o) => (o.kind === 'combo' ? `${o.name} (neu, Kombination)` : o.tpl.name);

    // Auswahl (value aus optionValue) → Vorlagen-ID; legt Kombinationen bei Bedarf an
    function resolveOption(store, options, value) {
        const o = options.find((x) => optionValue(x) === value);
        if (!o) return null;
        return o.kind === 'combo' ? ensureCombo(store, o) : o.tpl.id;
    }

    // ---------------------------------------------------------------
    // Katalog (Wachen, Fahrzeuge, Ausbildungen) – eigener Stand, ohne fremde Server (seit v0.65.0)
    // Eingebaut: 41-katalog-eingebaut.js. Darüber liegt, was „Katalog auffrischen“ (57-…) aus dem Spiel gelesen hat.
    // ---------------------------------------------------------------
    // Wunsch „ganzes Fahrzeug nur mit Ausbildung“: applyCrewWishes steht in 32-zuweisung.js
    async function loadCatalog() {
        return applyCrewWishes(gameCatalog());
    }
    // Immer eine eigene Kopie: applyCrewWishes ändert sie. Wirft nie – ist das Gelesene unbrauchbar, gilt der eingebaute Stand.
    let catalogSource = null; // für die Anzeige im Reiter Sicherung: spiel | builtin
    function gameCatalog() {
        const c = pickCatalog(GM_getValue(CATALOG_KEY, null), CATALOG_BUILTIN);
        catalogSource = c.source;
        return c;
    }

    // Sieht ein Katalogteil aus wie erwartet? (Objekt/Liste mit genug Einträgen, Fahrzeuge mit Besatzung)
    function catalogPartOk(kind, part) {
        if (!part || typeof part !== 'object') return false;
        const vals = Object.values(part);
        if (kind === 'buildings') return vals.length >= 20 && vals.every((b) => b && typeof b.caption === 'string');
        if (kind === 'vehicles') return vals.length >= 150 && vals.every((v) => v && typeof v.caption === 'string' && v.staff && typeof v.staff === 'object');
        if (kind === 'schoolings') return vals.length >= 3 && vals.every((g) => Array.isArray(g));
        return false;
    }
    const catalogUsable = (c) => !!c && ['buildings', 'vehicles', 'schoolings'].every((k) => catalogPartOk(k, c[k]));

    // Gelesenes über den eingebauten Stand legen (rein, testbar). Bekannte Typen: nur Werte, die das Spiel nennt –
    // Ausbildung und eigene Regeln bleiben. Neue Typen kommen ganz dazu. Nichts wird entfernt.
    function pickCatalog(read, builtin) {
        const copy = () => JSON.parse(JSON.stringify(builtin));
        const c = copy();
        if (!read || read.source !== 'spiel' || !read.vehicles || !read.extensions) return { ts: 0, source: 'builtin', ...c };
        try {
            for (const [id, v] of Object.entries(read.vehicles)) {
                const old = c.vehicles[id];
                if (!old) { c.vehicles[id] = JSON.parse(JSON.stringify(v)); continue; }
                const { staff, possibleBuildings, ...rest } = v;
                Object.assign(old, rest);
                old.staff = { ...old.staff, min: staff.min, max: staff.max };
                old.possibleBuildings = [...new Set([...(old.possibleBuildings || []), ...possibleBuildings])];
            }
            for (const [t, list] of Object.entries(read.extensions)) {
                if (!c.buildings[t]) continue;
                for (const [i, e] of Object.entries(list)) c.buildings[t].extensions[i] = { ...(c.buildings[t].extensions[i] || {}), ...e };
            }
            if (catalogUsable(c)) return { ts: read.ts, source: 'spiel', ...c };
        } catch (e) { /* unbrauchbar → eingebaut */ }
        return { ts: 0, source: 'builtin', ...copy() };
    }

    const typeCaption = (catalog, t) => (catalog.buildings[t] || {}).caption || `Typ ${t}`;

    // Ausbildungen, die zu einem Wachentyp passen: [{key, caption, staffList}]
    function trainingsForType(catalog, buildingType) {
        const groups = (catalog.buildings[buildingType] || {}).schoolingTypes || [];
        return groups.flatMap((g) => (catalog.schoolings || {})[g] || []);
    }

    // ctx: Fahrzeug- oder Gebäude-Katalogeintrag (Wache/Schule), für den die Ausbildung gilt. Gehört er zu genau
    // einer Schulart, deren Lehrgang anders heißt (THW: „Fachgruppe Wassergefahren“ statt „GW-Wasserrettung“), diesen Namen nehmen.
    function trainingCaption(catalog, key, ctx = null) {
        const offers = (g) => ((catalog.schoolings || {})[g] || []).some((x) => x.key === key);
        const groups = !ctx ? []
            : ctx.staff && ctx.staff.training ? Object.entries(ctx.staff.training).filter(([, g]) => g && key in g).map(([g]) => g)
                : ctx.school ? [ctx.school]
                    : (ctx.schoolingTypes || []).filter(offers);
        if (groups.length === 1) {
            const s = ((catalog.schoolings || {})[groups[0]] || []).find((x) => x.key === key);
            if (s && s.staffList && !String(s.caption).includes(s.staffList)) return s.caption;
        }
        for (const list of Object.values(catalog.schoolings || {})) {
            const s = list.find((x) => x.key === key);
            if (s) return s.staffList || s.caption;
        }
        return key;
    }

    // ---------------------------------------------------------------
    // Ausbildungsstand einer Wache aus /buildings/{id}/personals (nur GET).
    // Jede Personalzeile trägt ihre Ausbildungen in data-filterable-by, z. B. ["notarzt"].
    // Ergebnis wird pro Wache gemerkt: { [wachenId]: { ts, counts: {schlüssel: anzahl}, total } }
    // ---------------------------------------------------------------
    const TRAIN_KEY = 'lwp_train';

    // Wachen, an denen seit dem letzten Lesen zugewiesen wurde (Zuweisungsseite trägt ein, Übersicht liest dann neu)
    const CREWDIRTY_KEY = 'lwp_crewdirty';
    // Rundgang über alle Wachen (von der Übersicht geschrieben): { ts, list: [{ id, b, bc, c, nr, why }] }
    const TOUR_KEY = 'lwp_crewtour';
    // Nächster Halt nach dem Fahrzeug curId (der Reihe nach, am Ende wieder von vorn); null wenn keiner übrig
    function tourNext(tour, curId) {
        const list = (tour && tour.list) || [];
        if (!list.length || Date.now() - (tour.ts || 0) > 864e5) return null;
        const i = list.findIndex((t) => String(t.id) === String(curId));
        const order = i < 0 ? list : [...list.slice(i + 1), ...list.slice(0, i)];
        const next = order.find((t) => String(t.id) !== String(curId));
        return next ? { ...next, left: list.filter((t) => String(t.id) !== String(curId)).length } : null;
    }
    // Eintrag je Wache: { ts, veh: [Fahrzeug-IDs, deren Zuweisungsseite offen war] } (alt: nur Zeitstempel)
    const dirtyTs = (x) => (typeof x === 'number' ? x : (x && x.ts) || 0);
    const markCrewDirty = (bid, vid = null) => {
        const d = GM_getValue(CREWDIRTY_KEY, {}) || {};
        const veh = [...new Set([...((d[bid] && d[bid].veh) || []), ...(vid ? [String(vid)] : [])])].slice(-20);
        d[bid] = { ts: Date.now(), veh };
        GM_setValue(CREWDIRTY_KEY, d);
    };
    // Einträge älter als 1 Tag verfallen (z. B. Wache inzwischen abgerissen) – sonst würde ewig neu gelesen
    const crewDirtyIds = () => Object.entries(GM_getValue(CREWDIRTY_KEY, {}) || {}).filter(([, x]) => Date.now() - dirtyTs(x) < 864e5).map(([bid]) => bid);
    // Personalliste der Wache neu lesen und dazu die Besatzung jedes Fahrzeugs, dessen Zuweisungsseite offen war:
    // so kennt der Planer bei gleichnamigen Fahrzeugen (4× Bt-Kombi) genau, welches passt (nur GET).
    async function refreshCrewDirty(ids) {
        for (const [i, bid] of ids.entries()) {
            if (i) await new Promise((r) => setTimeout(r, 300));
            const entry = (GM_getValue(CREWDIRTY_KEY, {}) || {})[bid] || {};
            const vehs = entry.veh || [];
            const startTs = dirtyTs(entry);
            try { await fetchTrainingCounts(bid); } catch (e) { console.warn('[Wachenplaner] Personalliste', bid, e); continue; }
            for (const vid of vehs) {
                await new Promise((r) => setTimeout(r, 300));
                try { await fetchVehicleCrew(bid, vid); } catch (e) { console.warn('[Wachenplaner] Besatzung', vid, e); }
            }
            const d = GM_getValue(CREWDIRTY_KEY, {}) || {};
            // Während des Lesens erneut zugewiesen (anderer Tab)? Dann stehen lassen → nächste Runde liest nochmal
            if (dirtyTs(d[bid]) <= startTs) delete d[bid];
            GM_setValue(CREWDIRTY_KEY, d);
        }
    }

    function loadTrainCache() {
        return GM_getValue(TRAIN_KEY, {}) || {};
    }

    async function fetchTrainingCounts(buildingId) {
        const res = await fetch(`/buildings/${buildingId}/personals`, { credentials: 'same-origin' });
        // Fehlerseite (Überlastung, Wartung, abgemeldet) nicht als „0 ausgebildet“ speichern – alten Stand behalten
        if (!res.ok) throw new Error(`Personalliste ${buildingId}: HTTP ${res.status}`);
        const html = await res.text();
        const d = new DOMParser().parseFromString(html, 'text/html');
        if (!d.querySelector('table thead th')) throw new Error(`Personalliste ${buildingId}: keine Tabelle (Fehlerseite?)`);
        const counts = {};
        let total = 0;
        const trs = d.querySelectorAll('table tbody tr');
        if (trs.length && ![...trs].some((tr) => tr.hasAttribute('data-filterable-by'))) {
            diag('Personalliste: Die Ausbildungs-Markierung fehlt – der Ausbildungsstand ist evtl. falsch.');
        }
        // Wer gerade im Lehrgang ist, hat den Schlüssel noch nicht, aber im Status steht
        // <span data-education-key="care_service">Im Unterricht: …</span> (im Spiel geprüft)
        const inTraining = {};
        // „Gebunden an“ = Fahrzeugname als Text (im Spiel geprüft, keine ID) → je Name: Personen + ihre Ausbildungen
        const heads = [...d.querySelectorAll('table thead th')].map((th) => th.textContent.trim());
        const bindCol = heads.findIndex((h) => /gebunden/i.test(h));
        const bound = {};
        // Nicht gebundene Personen mit mehreren Ausbildungen: Paare „a|b“ (alphabetisch) → für Doppelausbildungs-Empfehlungen
        const freePairs = {};
        for (const tr of trs) {
            total++;
            let keys = [];
            try { keys = JSON.parse(tr.getAttribute('data-filterable-by') || '[]'); } catch (e) { /* leer lassen */ }
            for (const k of keys) counts[k] = (counts[k] || 0) + 1;
            const veh = bindCol >= 0 && tr.cells[bindCol] ? tr.cells[bindCol].textContent.trim() : '';
            const edu = tr.querySelector('[data-education-key]');
            if (veh) {
                const e = bound[veh] = bound[veh] || { n: 0, keys: {}, kurs: {} };
                e.n++;
                for (const k of keys) e.keys[k] = (e.keys[k] || 0) + 1;
                // Schon zugewiesen, aber noch im Lehrgang → nach Abschluss passend
                if (edu) { const k = edu.getAttribute('data-education-key'); e.kurs[k] = (e.kurs[k] || 0) + 1; }
            } else {
                const ks = [...new Set(keys)].sort();
                for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) freePairs[`${ks[i]}|${ks[j]}`] = (freePairs[`${ks[i]}|${ks[j]}`] || 0) + 1;
            }
            if (edu) {
                const k = edu.getAttribute('data-education-key');
                inTraining[k] = (inTraining[k] || 0) + 1;
            }
        }
        selfCheck('personalliste', bindCol >= 0 && (!trs.length || [...trs].some((tr) => tr.hasAttribute('data-filterable-by'))),
            bindCol < 0 ? 'Spalte „Gebunden an“ fehlt' : 'Ausbildungs-Markierung fehlt');
        const entry = { ts: Date.now(), counts, inTraining, total, bound: bindCol >= 0 ? bound : null, freePairs };
        const cache = loadTrainCache();
        if (cache[buildingId] && cache[buildingId].veh) entry.veh = cache[buildingId].veh; // Einzelfahrzeug-Stand behalten
        cache[buildingId] = entry;
        GM_setValue(TRAIN_KEY, cache);
        return entry;
    }

    // Gleichnamige Fahrzeuge: Die Personalliste nennt nur den Namen. Die Zuweisungsseite eines Fahrzeugs
    // (nur GET, im Spiel geprüft) markiert dessen Besatzung mit .btn-assigned und trägt deren Ausbildungen
    // in data-filterable-by → genauer Stand je Fahrzeug, gemerkt unter train[wache].veh[fahrzeugId].
    async function fetchVehicleCrew(buildingId, vehicleId) {
        const res = await fetch(`/vehicles/${vehicleId}/zuweisung`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`Zuweisung ${vehicleId}: HTTP ${res.status}`);
        const d = new DOMParser().parseFromString(await res.text(), 'text/html');
        const rows = [...d.querySelectorAll('tr[id^="personal_"]')];
        selfCheck('zuweisung', rows.length > 0, 'keine Personalzeilen gefunden');
        if (!rows.length) throw new Error(`Zuweisung ${vehicleId}: keine Personalzeilen (Fehlerseite?)`);
        const e = { v: 2, ts: Date.now(), n: 0, keys: {}, kurs: {} };
        for (const tr of rows.filter((r) => r.querySelector('.btn-assigned'))) {
            e.n++;
            const edu = tr.querySelector('[data-education-key]'); // „Im Unterricht: …“ (im Spiel geprüft)
            if (edu) { const k = edu.getAttribute('data-education-key'); e.kurs[k] = (e.kurs[k] || 0) + 1; }
            let keys = [];
            try { keys = JSON.parse(tr.getAttribute('data-filterable-by') || '[]'); } catch (err) { /* leer */ }
            for (const k of keys) e.keys[k] = (e.keys[k] || 0) + 1;
        }
        const cache = loadTrainCache();
        if (!cache[buildingId]) return e;
        (cache[buildingId].veh = cache[buildingId].veh || {})[vehicleId] = e;
        GM_setValue(TRAIN_KEY, cache);
        return e;
    }

    // Einzelstand gilt, solange die Besatzungszahl passt (sonst wurde seitdem zugewiesen) bzw. bei unbekannter Zahl 1 Std.
    function vehCrewOf(train, v) {
        const e = train && train.veh && train.veh[v.id];
        // Stände vor v0.34.17 (v fehlt) können veraltet sein: Wer von diesem Fahrzeug weg-zugewiesen wurde, löschte den
        // Stand damals nicht (Wache 17: GW-Verpflegung, Zahl gleich, Leute andere) → nicht mehr verwenden, neu lesen
        if (!e || e.v !== 2) return null;
        const c = v.assigned_personnel_count;
        if (c === null || c === undefined) return Date.now() - e.ts < 36e5 ? e : null;
        return Number(c) === e.n ? e : null;
    }

    // ---------------------------------------------------------------
    // Ist-Zustand (Spiel-API)
    // ---------------------------------------------------------------
    async function loadBuilding() {
        try {
            return await gameJson(`/api/buildings/${BUILDING_ID}`);
        } catch (e) {
            const all = await gameJson('/api/buildings');
            const b = all.find((x) => String(x.id) === BUILDING_ID);
            if (!b) throw new Error('Wache nicht in /api/buildings gefunden');
            return b;
        }
    }

    async function loadVehicles() {
        try {
            return await gameJson(`/api/buildings/${BUILDING_ID}/vehicles`);
        } catch (e) {
            const all = await gameJson('/api/vehicles');
            return all.filter((v) => String(v.building_id) === BUILDING_ID);
        }
    }

    // ---------------------------------------------------------------
    // Soll/Ist-Abgleich (erwartet den effektiven Plan)
    // ---------------------------------------------------------------
    function extensionCaption(catBuilding, typeId) {
        const ext = (catBuilding.extensions || [])[typeId];
        if (!ext) return `Erweiterung #${typeId}`;
        // Gleichnamige Erweiterungen (z. B. mehrere AB-Stellplätze) durchnummerieren
        const same = catBuilding.extensions
            .map((e, i) => (e && e.caption === ext.caption ? i : -1))
            .filter((i) => i >= 0);
        return same.length > 1 ? `${ext.caption} ${same.indexOf(Number(typeId)) + 1}` : ext.caption;
    }

    // train: Eintrag aus dem Ausbildungs-Cache oder null (= noch nicht geladen)
    // opts.derived: Personal-/Ausbildungsbedarf aus den Fahrzeugen einbeziehen (Standard: ja)
    function compare(plan, building, vehicles, catalog, train = null, opts = {}) {
        const catBuilding = catalog.buildings[building.building_type] || { extensions: [] };
        const rows = [];

        if (plan.level !== null && plan.level !== '') {
            const ist = Number(building.level) || 0;
            const soll = Number(plan.level);
            rows.push({
                group: 'Ausbaustufe',
                label: `Stufe ${soll}`,
                done: ist >= soll,
                status: `${ist}/${soll}`,
            });
        }

        for (const typeId of Object.keys(plan.extensions)) {
            const ext = (building.extensions || []).find((e) => String(e.type_id) === typeId);
            let status = 'fehlt';
            let done = false;
            if (ext && ext.available) {
                done = true;
                status = ext.enabled === false ? 'fertig (deaktiviert)' : 'fertig';
            } else if (ext) {
                status = 'im Bau';
            }
            rows.push({ group: 'Erweiterungen', label: extensionCaption(catBuilding, typeId), done, status });
        }

        const countByType = {};
        for (const v of vehicles) countByType[v.vehicle_type] = (countByType[v.vehicle_type] || 0) + 1;
        for (const [typeId, sollRaw] of Object.entries(plan.vehicles)) {
            const soll = Number(sollRaw) || 0;
            if (soll <= 0) continue;
            const ist = countByType[typeId] || 0;
            const cat = catalog.vehicles[typeId];
            rows.push({
                group: 'Fahrzeuge',
                label: cat ? cat.caption : `Fahrzeugtyp #${typeId}`,
                done: ist >= soll,
                // Mehr als geplant ist kein Fehler, aber sichtbar machen
                status: ist > soll ? `${ist}/${soll} (+${ist - soll} über Plan)` : `${ist}/${soll}`,
                links: ist < soll ? [{ href: buyHref(building.id, [typeId], soll - ist), text: 'Fahrzeug kaufen' }] : [],
            });
        }

        rows.push(...compareSpecs(plan, building, vehicles, catalog));
        // Bedarf aus Fahrzeugen (Personal, Ausbildungen) nur, wenn gewünscht (Übersicht: nur geplante Wachen)
        const demand = opts.derived === false
            ? { trainings: {}, count: 0 }
            : crewDemand(plan, vehicles, catalog);
        rows.push(...comparePersonnel(demand, building));
        rows.push(...compareParking(plan, building, catalog));

        // Ausbildungen: geplante Anzahl oder – falls höher – was die Fahrzeuge für volle Besetzung brauchen.
        // Ohne geladenen Ausbildungsstand: nur selbst geplante Ausbildungen zeigen (als „?“), keinen Fahrzeugbedarf.
        const keys = new Set([...Object.keys(plan.trainings || {}), ...Object.keys(demand.trainings)]);
        for (const key of keys) {
            const planned = Number((plan.trainings || {})[key]) || 0;
            const fromVehicles = train ? (demand.trainings[key] || 0) : 0;
            const soll = Math.max(planned, fromVehicles);
            if (soll <= 0) continue;
            const label = trainingCaption(catalog, key) + (fromVehicles > planned ? ' (für die Fahrzeuge)' : '');
            if (!train) {
                rows.push({ group: 'Ausbildungen', label, done: false, unknown: true, status: `?/${soll}` });
                continue;
            }
            const ist = train.counts[key] || 0;
            const inKurs = (train.inTraining || {})[key] || 0;
            rows.push({
                group: 'Ausbildungen',
                label,
                done: ist >= soll,
                // Reicht es mit den Leuten im Lehrgang, ist der Punkt „im Lehrgang“ statt „offen“
                wip: ist < soll && ist + inKurs >= soll,
                status: inKurs ? `${ist}/${soll} (+${inKurs} im Lehrgang)` : `${ist}/${soll}`,
            });
        }

        (plan.todos || []).forEach((t, i) => rows.push({ group: 'To-dos', label: t.text, done: !!t.done, todoIndex: i }));
        return rows;
    }

    // Name aus Schema: {wache} = Wachenname, {typ} = Fahrzeugtyp, {nr} = laufende Nummer des Typs in der Wache
    function expectedName(pattern, building, catVehicle, nr) {
        return String(pattern)
            .replace(/\{wache\}/gi, building.caption || '')
            .replace(/\{typ\}/gi, catVehicle ? catVehicle.caption : '')
            .replace(/\{nr\}/gi, String(nr))
            .trim();
    }

    // Ist-Wert eines Ausstattungsfelds; ohne Umrüstung gilt der Standard aus dem Katalog
    function actualSpec(field, vehicle, catVehicle) {
        const v = vehicle[field.api];
        if (isSet(v)) return Number(v);
        return catVehicle && field.def ? field.def(catVehicle) : null;
    }

    // Soll-Werte für ein bestimmtes Fahrzeug (inkl. ausgerechnetem Namen)
    function targetForVehicle(spec, vehicle, building, sameType, catVehicle) {
        const nr = sameType.findIndex((x) => x.id === vehicle.id) + 1;
        const out = {};
        for (const f of specFieldsFor(catVehicle || {}, vehicle.vehicle_type)) {
            if (!isSet(spec[f.key])) continue;
            out[f.key] = f.text ? expectedName(spec[f.key], building, catVehicle, nr) : Number(spec[f.key]);
        }
        return out;
    }

    // Abweichende Fahrzeuge eines Typs mit gleichen Abweichungen werden zu einer Zeile
    // zusammengefasst („6× HLF 20“). Die Fahrzeuge sind nach ID nummeriert (= {nr} im Name-Schema),
    // jede Nummer ist ein eigener Umrüsten-/Bearbeiten-Link. count = Anzahl Fahrzeuge (zählt als offene Punkte).
    function compareSpecs(plan, building, vehicles, catalog) {
        const rows = [];
        for (const [typeId, spec] of Object.entries(plan.vehicleSpecs || {})) {
            const catVehicle = catalog.vehicles[typeId];
            const typeName = catVehicle ? catVehicle.caption : `Fahrzeugtyp #${typeId}`;
            const sameType = vehicles
                .filter((v) => String(v.vehicle_type) === typeId)
                .sort((a, b) => a.id - b.id);
            const groups = new Map(); // Abweichungs-Signatur → Gruppe
            sameType.forEach((v, idx) => {
                const target = targetForVehicle(spec, v, building, sameType, catVehicle);
                const diffs = [];
                let needRefit = false;
                let needEdit = false;
                let nameWrong = false;
                for (const f of SPEC_FIELDS) {
                    if (!(f.key in target)) continue;
                    if (f.text) {
                        if (String(v.caption || '').trim() !== target[f.key]) { nameWrong = true; needEdit = true; }
                        continue;
                    }
                    const ist = actualSpec(f, v, catVehicle);
                    if (ist !== target[f.key]) {
                        diffs.push(`${f.label} ${ist ?? '–'}→${target[f.key]}`);
                        if (f.refit) needRefit = true; else needEdit = true;
                    }
                }
                if (!diffs.length && !nameWrong) return; // Nur abweichende Fahrzeuge zeigen
                // Der Soll-Name ist pro Fahrzeug anders – für die Gruppierung nur „Name falsch“ merken
                const sig = (nameWrong ? 'Name|' : '') + diffs.join('|');
                if (!groups.has(sig)) groups.set(sig, { diffs, nameWrong, items: [] });
                groups.get(sig).items.push({ v, nr: idx + 1, needRefit, needEdit, name: target.name });
            });

            for (const g of groups.values()) {
                const one = g.items.length === 1 ? g.items[0] : null;
                const parts = [...(g.nameWrong ? [one ? `Name → ${one.name}` : 'Name nach Schema'] : []), ...g.diffs];
                const nrLink = (it, kind) => ({ href: `/vehicles/${it.v.id}/${kind}#lwp`, text: one ? '' : String(it.nr), title: it.v.caption });
                const refit = g.items.filter((it) => it.needRefit).map((it) => nrLink(it, 'refit'));
                const edit = g.items.filter((it) => it.needEdit).map((it) => nrLink(it, 'edit'));
                rows.push({
                    group: 'Ausstattung',
                    typeId,
                    refitCount: refit.length,
                    label: one ? `${one.v.caption} (Nr. ${one.nr})` : `${g.items.length}× ${typeName} (Nr. ${g.items.map((it) => it.nr).join(', ')})`,
                    done: false,
                    count: g.items.length,
                    status: parts.join(', '),
                    linkGroups: [
                        ...(refit.length ? [{ label: 'Umrüsten', items: refit }] : []),
                        ...(edit.length ? [{ label: 'Bearbeiten', items: edit }] : []),
                    ],
                });
            }
        }
        return rows;
    }

    // Offene Punkte zählen; zusammengefasste Fahrzeugzeilen zählen pro Fahrzeug
    // Unbekannte Punkte (Ausbildungsstand nicht geladen) zählen nicht als offen
    const openCount = (rows) => rows.filter((r) => !r.done && !r.unknown).reduce((s, r) => s + (r.count || 1), 0);

    // ---------------------------------------------------------------
    // Personal- und Ausbildungsbedarf aus den Fahrzeugen der Wache.
    // Flotte = vorhandene Fahrzeuge + noch fehlende geplante (pro Typ max(Ist, Soll)).
    // Mindestbesatzung = Σ staff.min, voll besetzt = Σ eingestellte Besatzung
    // (max_personnel_override, sonst Umrüstung, sonst Katalog). Stimmt mit der LSSM-Anzeige
    // „Benötigtes Personal min/max“ überein (im Spiel geprüft: Wache 25 20/122, Wache 3 20/143).
    // Ausbildung je Fahrzeug: {all:true} → ganze Besatzung, {min:n} → n Leute.
    // ---------------------------------------------------------------
    function fleetOf(plan, vehicles) {
        const fleet = vehicles.map((v) => ({ v, type: String(v.vehicle_type), planned: false }));
        const countByType = {};
        for (const v of vehicles) countByType[v.vehicle_type] = (countByType[v.vehicle_type] || 0) + 1;
        for (const [t, n] of Object.entries(plan.vehicles || {})) {
            for (let i = countByType[t] || 0; i < Number(n); i++) fleet.push({ v: null, type: String(t), planned: true });
        }
        return fleet;
    }

    // Volle Besetzung = voll umgerüstet (Wunsch des Spielers): Ausbauziel statt heutigem Stand.
    // 1. geplante Besatzung/Max. Personen aus dem Plan, 2. Maximum der Umrüstung (gelesene Grenzen),
    // 3. größter bekannter Wert am Fahrzeug, 4. Katalog. Weicht bewusst von LSSMs „max“ ab.
    function fullCrew(item, plan, catalog) {
        const cat = catalog.vehicles[item.type] || {};
        const spec = (plan.vehicleSpecs || {})[item.type] || {};
        if (isSet(spec.crew)) return Number(spec.crew);
        if (isSet(spec.cabin)) return Number(spec.cabin);
        const lim = LIMITS[item.type] && LIMITS[item.type].fields && LIMITS[item.type].fields.cabin;
        if (cat.canBeRefit && lim && lim.max) return Number(lim.max);
        const learned = crewMaxStore().types[item.type];
        const katalog = Math.max(Number((cat.staff && cat.staff.max) ?? cat.maxPersonnel) || 0, learned ? learned.max : 0);
        if (!item.v) return katalog;
        // Eingestellte Besatzung (max_personnel_override) zählt höchstens bis zum echten Maximum: Das Spiel deckelt sie
        // (im Spiel geprüft: GW-A/GW-Messtechnik/GW-Gefahrgut mit Einstellung 9 → Bearbeiten-Formular erlaubt nur 1–3)
        const cap = Math.max(katalog, Number(item.v.custom_personal_max) || 0);
        return Math.max(cap, Math.min(Number(item.v.max_personnel_override) || 0, cap));
    }

    // { minCrew, fullCrew, planned, trainings: {schlüssel: Personen für volle Besatzung} }
    function crewDemand(plan, vehicles, catalog) {
        const fleet = fleetOf(plan, vehicles);
        const out = { minCrew: 0, fullCrew: 0, count: fleet.length, planned: fleet.filter((f) => f.planned).length, trainings: {} };
        for (const item of fleet) {
            const cat = catalog.vehicles[item.type];
            if (!cat) continue;
            const crew = fullCrew(item, plan, catalog);
            out.minCrew += Number((cat.staff && cat.staff.min) ?? cat.minPersonnel) || 0;
            out.fullCrew += crew;
            const t = cat.staff && cat.staff.training;
            if (!t) continue;
            const own = {}; // gleicher Lehrgang in mehreren Schularten = Alternative → je Fahrzeug nur einmal
            for (const group of Object.values(t)) {
                for (const [key, r] of Object.entries(group)) {
                    const n = r.all ? crew : (Number(r.min) || 0);
                    if (n > 0) own[key] = Math.max(own[key] || 0, n);
                }
            }
            for (const [key, n] of Object.entries(own)) out.trainings[key] = (out.trainings[key] || 0) + n;
        }
        // „Am Einsatz“-Bedarf (Pferde, Dekon-P, Boote): gleiche Rechnung wie für vorhandene Fahrzeuge
        const asVeh = fleet.map((f) => ({ vehicle_type: f.type }));
        for (const [key, st] of Object.entries(stationAtScene(asVeh, catalog))) out.trainings[key] = Math.max(out.trainings[key] || 0, st.n);
        return out;
    }

    function comparePersonnel(demand, building) {
        if (!demand.count || building.personal_count === undefined) return [];
        const ist = Number(building.personal_count) || 0;
        const label = `Für ${demand.count} Fahrzeuge${demand.planned ? ` (davon ${demand.planned} geplant)` : ''}`;
        return [{
            group: 'Personal',
            label,
            done: ist >= demand.fullCrew,
            // Reicht für die Mindestbesatzung, aber nicht für volle Besetzung
            wip: ist < demand.fullCrew && ist >= demand.minCrew,
            wipText: 'nur Mindestbesatzung',
            status: `${ist} da, mind. ${demand.minCrew}, voll umgerüstet ${demand.fullCrew}`,
        }];
    }

    // ---------------------------------------------------------------
    // Kosten bis zum Soll-Zustand (Credits, Richtwert).
    // Stufen/Erweiterungen/Fahrzeuge aus dem Katalog; Umrüsten kostet im Spiel den Kaufpreis
    // des Fahrzeugs (im Spiel geprüft) – auch für noch zu kaufende Fahrzeuge mit Ausstattungsplan.
    // ---------------------------------------------------------------
    // Einzelne Schritte bis zum Soll, je mit Kosten. kind: level | ext | veh | refit.
    // Grundlage für die Kostenrechnung und die Liste „Nächste Schritte“.
    function planSteps(plan, building, vehicles, catalog, rows) {
        const catB = catalog.buildings[building.building_type] || {};
        const steps = [];

        const istLevel = Number(building.level) || 0;
        const prices = (catB.levelPrices && catB.levelPrices.credits) || [];
        if (isSet(plan.level) && Number(plan.level) > istLevel) {
            let c = 0;
            for (let i = istLevel; i < Number(plan.level); i++) c += Number(prices[i]) || 0;
            steps.push({ kind: 'level', label: `Ausbau auf Stufe ${plan.level}`, cost: c, toLevel: Number(plan.level), href: `/buildings/${building.id}/expand#lwp-level=${Number(plan.level)}` });
        }

        for (const id of Object.keys(plan.extensions || {})) {
            const exists = (building.extensions || []).some((e) => String(e.type_id) === id);
            const ext = (catB.extensions || [])[id];
            if (!exists && ext) steps.push({ kind: 'ext', label: `${extensionCaption(catB, id)} bauen`, cost: Number(ext.credits) || 0, href: `/buildings/${building.id}#lwp-ext=${id}`, extId: Number(id) });
        }

        const countByType = {};
        for (const v of vehicles) countByType[v.vehicle_type] = (countByType[v.vehicle_type] || 0) + 1;
        for (const [t, n] of Object.entries(plan.vehicles || {})) {
            const cat = catalog.vehicles[t];
            const missing = Math.max(0, Number(n) - (countByType[t] || 0));
            if (!cat || !missing) continue;
            const price = Number(cat.credits) || 0;
            steps.push({ kind: 'veh', typeId: String(t), label: `${missing}× ${cat.caption} kaufen`, cost: missing * price, href: buyHref(building.id, [t], missing) });
            // Neue Fahrzeuge kommen mit Standardwerten – weicht der Plan ab, müssen sie danach umgerüstet werden
            const spec = (plan.vehicleSpecs || {})[t] || {};
            const needsRefit = SPEC_FIELDS.some((f) => f.refit && isSet(spec[f.key]) && f.def && Number(spec[f.key]) !== f.def(cat));
            if (needsRefit && cat.canBeRefit) steps.push({ kind: 'refit', afterBuy: String(t), label: `${missing}× ${cat.caption} nach dem Kauf umrüsten`, cost: missing * price, href: null });
        }

        for (const r of rows) {
            if (r.group !== 'Ausstattung' || !r.refitCount) continue;
            const cat = catalog.vehicles[r.typeId];
            if (!cat) continue;
            const first = (r.linkGroups || []).find((g) => g.label === 'Umrüsten');
            steps.push({ kind: 'refit', label: `${r.refitCount}× ${cat.caption} umrüsten`, cost: r.refitCount * (Number(cat.credits) || 0), href: first ? first.items[0].href : null });
        }
        return steps;
    }

    function planCost(plan, building, vehicles, catalog, rows) {
        const parts = { level: 0, ext: 0, veh: 0, refit: 0 };
        for (const s of planSteps(plan, building, vehicles, catalog, rows)) parts[s.kind] += s.cost;
        return { ...parts, total: parts.level + parts.ext + parts.veh + parts.refit };
    }

    const fmtCredits = (n) => Number(n || 0).toLocaleString('de-DE');

    function costLine(cost) {
        if (!cost || !cost.total) return '';
        const parts = [['Stufen', cost.level], ['Erweiterungen', cost.ext], ['Fahrzeuge', cost.veh], ['Umrüsten', cost.refit]]
            .filter(([, v]) => v > 0)
            .map(([k, v]) => `<span>${k} <b>${fmtCredits(v)}</b></span>`).join('');
        return `<div class="lwp-cost"><div class="lwp-cost-total">ca. <b>${fmtCredits(cost.total)}</b> Credits bis zum Soll</div><div class="lwp-cost-parts">${parts}</div></div>`;
    }

    // ---------------------------------------------------------------
    // Stellplätze (im Spiel geprüft): Fahrzeuge max = Start-Stellplätze + Stufe + Stellplätze der
    // Erweiterungen; Abrollbehälter-Stellplätze zählt das Spiel getrennt. Feinere Reservierungen
    // (z. B. THW-Fachgruppen) werden nicht nachgebildet → Richtwert.
    // ---------------------------------------------------------------
    const isAbExt = (ext) => !!ext && /Abrollbehälter/i.test(ext.caption || '');
    // Eigene Platzart, die mit der Stufe wächst (Polizeihubschrauberstation: Außenlastbehälter, 1 + 1 je Stufe)
    const isPerLevelExt = (ext) => !!ext && Number(ext.givesParkingLotsPerLevel) > 0;

    function parkingCapacity(plan, building, catalog) {
        const catB = catalog.buildings[building.building_type];
        if (!catB || catB.startParkingLots === undefined) return null;
        const istLevel = Number(building.level) || 0;
        const level = isSet(plan.level) ? Math.max(Number(plan.level), istLevel) : istLevel;
        const extIds = new Set([...(building.extensions || []).map((e) => String(e.type_id)), ...Object.keys(plan.extensions || {})]);
        // Welche Fahrzeugtypen auf Abrollbehälter-Stellplätze gehören (aus allen AB-Erweiterungen des Typs)
        const abTypes = new Set();
        for (const ext of catB.extensions || []) {
            if (isAbExt(ext) || isPerLevelExt(ext)) (ext.parkingLotReservations || []).flat().forEach((t) => abTypes.add(String(t)));
        }
        const perLevel = (catB.extensions || []).find(isPerLevelExt);
        const abLabel = (catB.extensions || []).some(isAbExt) || !perLevel ? 'Abrollbehälter' : perLevel.caption;
        let general = (Number(catB.startParkingLots) || 0) + level;
        let ab = 0;
        for (const id of extIds) {
            const ext = (catB.extensions || [])[id];
            if (!ext) continue;
            const lots = Number(ext.givesParkingLots) || 0;
            if (isAbExt(ext)) { ab += lots; continue; }
            if (isPerLevelExt(ext)) { ab += lots + level * Number(ext.givesParkingLotsPerLevel); continue; }
            // Platz nur für Abrollbehälter (z. B. NEA 200: 1× NEA200 + 1× AB-NEA200) zählt das Spiel als AB-Platz
            const res = ext.parkingLotReservations || [];
            const abOnly = res.length === lots ? res.filter((r) => r.length && r.every((t) => abTypes.has(String(t)))).length : 0;
            ab += abOnly;
            general += lots - abOnly;
        }
        return { general, ab, abTypes, abLabel };
    }

    // Freie Stellplätze JETZT (Ist-Stufe, gebaute Erweiterungen, vorhandene Fahrzeuge) – v0.43
    // → { free, total, abFree, abTotal } oder null, wenn der Gebäudetyp keine Stellplätze kennt
    function freeParking(building, vehicles, catalog) {
        const built = { ...building, extensions: (building.extensions || []).filter((e) => e.enabled !== false && e.available !== false) };
        const cap = parkingCapacity({}, built, catalog);
        if (!cap) return null;
        let gen = 0;
        let ab = 0;
        for (const v of vehicles || []) { if (cap.abTypes.has(String(v.vehicle_type))) ab++; else gen++; }
        return { free: cap.general - gen, total: cap.general, abFree: cap.ab - ab, abTotal: cap.ab, abLabel: cap.abLabel };
    }

    function compareParking(plan, building, catalog) {
        const planned = Object.values(plan.vehicles || {}).reduce((s, n) => s + Number(n), 0);
        if (!planned) return [];
        const cap = parkingCapacity(plan, building, catalog);
        if (!cap) return [];
        let gen = 0;
        let ab = 0;
        for (const [t, n] of Object.entries(plan.vehicles || {})) {
            if (cap.abTypes.has(t)) ab += Number(n); else gen += Number(n);
        }
        const rows = [{ group: 'Stellplätze', label: 'Fahrzeuge', done: gen <= cap.general, status: `${gen} geplant / ${cap.general} Plätze`, parking: true }];
        if (ab || cap.ab) rows.push({ group: 'Stellplätze', label: cap.abLabel, done: ab <= cap.ab, status: `${ab} geplant / ${cap.ab} Plätze`, parking: true });
        return rows;
    }

    // ---------------------------------------------------------------
    // Hinweise ohne Plan: Dinge, die bei jeder Wache auffallen sollten
    // ---------------------------------------------------------------
    // Wie viele ausgebildete Leute ein Fahrzeug braucht (Katalog staff.training):
    // {all:true} → die ganze Mindestbesatzung, {min:n} → mindestens n. Liefert [{key, n}].
    // Ausbildungsbedarf eines noch zu kaufenden Fahrzeugs bei voller (umgerüsteter) Besatzung: {schlüssel: n}
    function vehicleTrainingFull(typeId, catalog) {
        const cat = catalog.vehicles[typeId];
        const t = cat && cat.staff && cat.staff.training;
        if (!t) return {};
        const crew = fullCrew({ v: null, type: String(typeId), planned: true }, {}, catalog);
        const out = {};
        for (const group of Object.values(t)) {
            for (const [key, r] of Object.entries(group)) {
                const atScene = Number(cat.staff.trainingAtScene) || 0; // Ausgebildete am Einsatz (Pferde, Dekon-P, Boote)
                const n = Math.max(r.all ? crew : (Number(r.min) || 0), atScene);
                if (n > 0) out[key] = Math.max(out[key] || 0, n); // gleicher Lehrgang in mehreren Schularten = Alternative
            }
        }
        return out;
    }

    // Fahrzeuge, die für nicht einsatzbereite Erweiterungen noch fehlen, mit ihrem Ausbildungsbedarf.
    // [{ ext: Name, typeId, trainings: {schlüssel: n} }] – Grundlage für die Schule.
    function extensionVehicleNeeds(building, vehicles, catalog) {
        const catB = catalog.buildings[building.building_type] || {};
        const out = [];
        for (const e of building.extensions || []) {
            if (!(e.available && e.enabled === false)) continue;
            const ext = (catB.extensions || [])[e.type_id] || {};
            const types = (ext.unlocksVehicleTypes || []).map(String).filter((t) => catalog.vehicles[t]);
            if (!types.length || vehicles.some((v) => types.includes(String(v.vehicle_type)))) continue;
            const cheapest = types.slice().sort((a, b) => (catalog.vehicles[a].credits || 0) - (catalog.vehicles[b].credits || 0))[0];
            const trainings = vehicleTrainingFull(cheapest, catalog);
            if (Object.keys(trainings).length) out.push({ ext: extensionCaption(catB, e.type_id), typeId: cheapest, trainings });
        }
        return out;
    }

    function trainingNeeds(catVehicle) {
        const t = catVehicle && catVehicle.staff && catVehicle.staff.training;
        if (!t) return [];
        const byKey = {}; // gleicher Lehrgang in mehreren Schularten = Alternative, nur einmal zählen
        for (const group of Object.values(t)) {
            for (const [key, r] of Object.entries(group)) {
                const atScene = Number(catVehicle.staff.trainingAtScene) || 0; // Ausgebildete am Einsatz (Pferde, Dekon-P, Boote)
                const n = Math.max(r.all ? (Number(catVehicle.staff.min) || 0) : (Number(r.min) || 0), atScene);
                if (n > 0) byKey[key] = Math.max(byKey[key] || 0, n);
            }
        }
        return Object.entries(byKey).map(([key, n]) => ({ key, n }));
    }

    // Vermutliche Gründe, warum etwas nicht einsatzbereit ist. Das Spiel zeigt selbst keinen Grund
    // (im Spiel geprüft) – „nicht einsatzbereit“ ist ein Schalter. Sind alle Voraussetzungen erfüllt,
    // sagen wir das ausdrücklich: dann kann vermutlich eingeschaltet werden.
    // vehicles/train dürfen fehlen (null) → Gründe, die sie brauchen, werden dann als „unbekannt“ markiert.
    function readinessReasons(vehiclesHere, train, catalog, typeIds, lotsNeeded) {
        const reasons = [];
        let fix = null; // günstigster Kauf, der den Grund behebt (für „Nächste Schritte“)
        const here = vehiclesHere.filter((v) => !typeIds || typeIds.includes(String(v.vehicle_type)));

        if (typeIds && typeIds.length && !here.length) {
            const options = typeIds.filter((t) => catalog.vehicles[t]);
            const cheapestId = options.slice().sort((a, b) => (catalog.vehicles[a].credits || 0) - (catalog.vehicles[b].credits || 0))[0];
            reasons.push(`kein Fahrzeug dafür (${options.map((t) => catalog.vehicles[t].caption).join(', ')})`);
            if (cheapestId) {
                const cheapest = catalog.vehicles[cheapestId];
                fix = { label: `${cheapest.caption} kaufen`, cost: Number(cheapest.credits) || 0, typeId: cheapestId, typeIds: options.map(String), trainFirst: false };
                // Braucht das Fahrzeug eine Ausbildung, die an der Wache fehlt? Dann erst ausbilden, dann kaufen.
                for (const [key, n] of Object.entries(vehicleTrainingFull(cheapestId, catalog))) {
                    const cap = trainingCaption(catalog, key);
                    if (!train) { reasons.push(`braucht Ausbildung ${cap} (${n} Personen), Stand nicht geladen`); continue; }
                    const has = train.counts[key] || 0;
                    const inKurs = (train.inTraining || {})[key] || 0;
                    if (has < n) {
                        reasons.push(`Ausbildung ${cap}: ${has} von ${n}${inKurs ? ` (+${inKurs} im Lehrgang)` : ''} – erst ausbilden, dann kaufen`);
                        fix.trainFirst = true;
                    }
                }
            }
            return { reasons, fix };
        }
        if (lotsNeeded > 1 && here.length < lotsNeeded) {
            reasons.push(`erst ${here.length} von ${lotsNeeded} Fahrzeugen vorhanden`);
        }

        const missing = [];
        let trainingUnknown = false;
        for (const v of here) {
            for (const need of trainingNeeds(catalog.vehicles[v.vehicle_type])) {
                if (!train) { trainingUnknown = true; continue; }
                const has = train.counts[need.key] || 0;
                if (has < need.n && !missing.some((m) => m.key === need.key)) {
                    missing.push({ ...need, has, inKurs: (train.inTraining || {})[need.key] || 0 });
                }
            }
        }
        for (const m of missing) {
            reasons.push(`Ausbildung ${trainingCaption(catalog, m.key)}: ${m.has} von ${m.n}${m.inKurs ? ` (+${m.inKurs} im Lehrgang)` : ''}`);
        }
        if (trainingUnknown && !missing.length) reasons.push('Ausbildungsstand nicht geladen');
        return { reasons, fix };
    }

    // Hinweise: [{ text, reasons: [..], ready: bool, fix }]
    function buildingWarnings(building, catalog, vehicles = null, train = null) {
        const warns = [];
        const catB = catalog.buildings[building.building_type] || {};
        const vs = vehicles || [];
        const known = vehicles !== null;

        if (building.enabled === false) {
            const reasons = [];
            if (known && !vs.length) reasons.push('keine Fahrzeuge an der Wache');
            const minCrew = vs.reduce((s, v) => s + (Number((catalog.vehicles[v.vehicle_type] || {}).staff?.min) || 0), 0);
            if (known && minCrew > (Number(building.personal_count) || 0)) reasons.push(`Personal ${building.personal_count} reicht nicht für die Mindestbesatzung (${minCrew})`);
            if (known) reasons.push(...readinessReasons(vs, train, catalog, null, 0).reasons);
            warns.push({ text: 'Wache ist auf „nicht einsatzbereit“ geschaltet', reasons, ready: known && !reasons.length });
        }
        for (const e of building.extensions || []) {
            if (!(e.available && e.enabled === false)) continue;
            const ext = (catB.extensions || [])[e.type_id] || {};
            const typeIds = (ext.unlocksVehicleTypes || (ext.parkingLotReservations || []).flat()).map(String);
            // Erweiterungen mit einem festen Stellplatz pro Fahrzeug (z. B. SEG Sanitätsdienst 2× KTW-B, RTW, GW-San)
            const res = ext.parkingLotReservations || [];
            const lotsNeeded = res.length > 1 && res.length === Number(ext.givesParkingLots) ? res.length : 0;
            const r = known ? readinessReasons(vs, train, catalog, typeIds.length ? typeIds : null, lotsNeeded) : { reasons: [], fix: null };
            warns.push({ text: `${extensionCaption(catB, e.type_id)} ist nicht einsatzbereit`, reasons: r.reasons, fix: r.fix, ready: known && !r.reasons.length });
        }
        const ist = Number(building.personal_count) || 0;
        const ziel = Number(building.personal_count_target) || 0;
        if (ziel && ist < ziel && building.hiring_automatic === false && !(Number(building.hiring_phase) > 0)) {
            warns.push({ text: `Personal ${ist} von Ziel ${ziel}, aber keine Werbung aktiv`, reasons: [], ready: false });
        }
        return warns;
    }

    // Ein Hinweis als Text: „X ist nicht einsatzbereit: Grund; Grund“ bzw. „… vermutlich einschaltbar“
    function warnText(w) {
        if (w.ready) return `${w.text}: Voraussetzungen scheinen erfüllt, vermutlich kannst du sie einschalten`;
        return w.reasons.length ? `${w.text}: ${w.reasons.join('; ')}` : w.text;
    }

    // ---------------------------------------------------------------
    // Selbsttest: Das Script liest Spielseiten aus. Ändert das Spiel dort etwas, sammeln wir hier
    // Hinweise, statt still falsche Zahlen zu zeigen. Angezeigt im Wachenplan und in der Übersicht.
    // ---------------------------------------------------------------
    const DIAG = new Set();
    const diag = (msg) => { DIAG.add(msg); console.warn('[Wachenplaner Selbsttest]', msg); };

    // S1: Jede Stelle im Spiel, die der Planer ausliest, meldet bei Benutzung „passt“ oder „passt nicht mehr“.
    // Dauerhaft gemerkt → der Reiter „Sicherung“ zeigt, was zuletzt funktioniert hat und was seit wann nicht mehr.
    const SELFTEST_KEY = 'lwp_selftest';
    const SELFTEST_POINTS = {
        'api-gebaeude': 'Gebäudedaten (Stufe, Erweiterungen)',
        'api-fahrzeuge': 'Fahrzeugdaten (Typ)',
        'api-credits': 'Kontostand',
        'personalliste': 'Personalliste einer Wache (Ausbildungen, „Gebunden an“)',
        'zuweisung': 'Personalzuweisung (Zeilen, Zuweisen-Knöpfe)',
        'umruesten': 'Umrüsten-Seite (Werte-Felder)',
        'einsatzfenster': 'Einsatzfenster (Hilfe-Link, AAO-Knöpfe)',
        'einsatzliste': 'Einsatzliste (Anforderungen)',
        'lehrgaenge': 'Laufende Lehrgänge',
    };
    const loadSelftest = () => GM_getValue(SELFTEST_KEY, {}) || {};
    let selftestCache = null;
    function selfCheck(id, ok, detail = '') {
        const all = selftestCache || (selftestCache = loadSelftest());
        const prev = all[id];
        // Unverändert gutes Ergebnis nur einmal pro Stunde speichern (spart Schreiben bei jedem Einsatzfenster)
        if (ok && prev && prev.ok && Date.now() - prev.ts < 36e5) return;
        // Derselbe Fehler noch einmal (Einsatzfenster prüfen öfter): merken reicht einmal, sonst würde ständig gespeichert
        if (!ok && prev && !prev.ok && prev.detail === detail && Date.now() - prev.ts < 36e5) { if (!DIAG.has(`${SELFTEST_POINTS[id] || id}: ${detail}`)) diag(`${SELFTEST_POINTS[id] || id}: ${detail}`); return; }
        all[id] = { ok: !!ok, ts: Date.now(), since: ok ? null : (prev && !prev.ok ? prev.since : Date.now()), detail: ok ? '' : detail };
        GM_setValue(SELFTEST_KEY, all);
        if (!ok) diag(`${SELFTEST_POINTS[id] || id}: ${detail}`);
    }
    const selftestBroken = () => Object.entries(loadSelftest()).filter(([, x]) => !x.ok);

    function checkApiShapes(building, vehicles) {
        if (building) {
            const ok = building.level !== undefined && Array.isArray(building.extensions) && building.building_type !== undefined;
            selfCheck('api-gebaeude', ok, 'Stufe/Erweiterungen fehlen – Abgleich evtl. falsch.');
        }
        if (vehicles && vehicles.length) {
            selfCheck('api-fahrzeuge', vehicles[0].vehicle_type !== undefined, 'Fahrzeugtyp fehlt – Fahrzeugabgleich evtl. falsch.');
        }
    }

    // S4: Vor einer neuen Version (oder nach einem Spiel-Update) alle Lesestellen auf einmal prüfen – nur GET
    async function runSelftestNow(btn) {
        const all = Object.values(ov.vehByBuilding).flat();
        const crewVeh = all.find((v) => hasCrewTraining(ov.catalog.vehicles[v.vehicle_type]) && Number(v.assigned_personnel_count) > 0) || all[0];
        const refitVeh = all.find((v) => (ov.catalog.vehicles[v.vehicle_type] || {}).canBeRefit);
        const step = (t) => { if (btn) btn.textContent = t; };
        const pause = () => new Promise((r) => setTimeout(r, 300));
        try { step('Personalliste …'); if (crewVeh) await fetchTrainingCounts(crewVeh.building_id); } catch (e) { selfCheck('personalliste', false, e.message); }
        await pause();
        try { step('Zuweisung …'); if (crewVeh) await fetchVehicleCrew(crewVeh.building_id, crewVeh.id); } catch (e) { selfCheck('zuweisung', false, e.message); }
        await pause();
        try {
            step('Umrüsten …');
            if (refitVeh) {
                const lim = await fetchRefitLimits(refitVeh.id);
                selfCheck('umruesten', Object.keys(lim.fields).length > 0, `Felder nicht gefunden (${(ov.catalog.vehicles[refitVeh.vehicle_type] || {}).caption || ''})`);
            }
        } catch (e) { selfCheck('umruesten', false, e.message); }
        await pause();
        try { step('Lehrgänge …'); const raw = await gameJson('/api/schoolings'); selfCheck('lehrgaenge', !!raw && Array.isArray(raw.result), 'Liste der Lehrgänge hat ein anderes Format'); } catch (e) { selfCheck('lehrgaenge', false, e.message); }
        computeEntries();
    }

    function selftestHtml() {
        const all = loadSelftest();
        const rows = Object.entries(SELFTEST_POINTS).map(([id, label]) => {
            const x = all[id];
            if (!x) return statusLine('unk', `${esc(label)} <span class="lwp-sub">– noch nicht benutzt</span>`);
            return x.ok ? statusLine('ok', `${esc(label)} <span class="lwp-sub">– zuletzt ok ${esc(fmtDate(x.ts))}</span>`)
                : statusLine('bad', `${esc(label)} <span class="lwp-sub">– passt nicht mehr seit ${esc(fmtDate(x.since))}: ${esc(x.detail)}</span>`);
        }).join('');
        return `${rows}<p style="margin:6px 0"><button class="btn btn-default btn-xs" data-lwp-selftestnow>🩺 Jetzt prüfen</button>
            <span class="lwp-sub">liest je eine Personalliste, Zuweisungs- und Umrüsten-Seite und die Lehrgänge (nur lesen, ca. 5 s). Einsatzfenster prüft sich beim nächsten Öffnen eines Einsatzes, die Einsatzliste beim wöchentlichen Neuladen.</span></p>
            <p class="lwp-sub">Jede Stelle wird geprüft, sobald der Planer sie benutzt. 🛑 heißt: Das Spiel hat dort vermutlich etwas geändert – dann zeigt der Planer dort evtl. falsche oder keine Werte. Bitte melden.</p>`;
    }

    function diagHtml() {
        if (!DIAG.size) return '';
        return `<div class="lwp-diag"><b>Selbsttest:</b> ${[...DIAG].map(esc).join('<br>')}<br><small>Das Spiel hat vermutlich etwas geändert. Bitte melden, damit der Planer angepasst wird.</small></div>`;
    }

    // ---------------------------------------------------------------
    // Planformular (für Wachen und Vorlagen)
    // ---------------------------------------------------------------
    const DEV = ' <span class="lwp-chip lwp-info" title="weicht von der Vorlage ab">abweichend</span>';

    // values: { level, extensions, vehicles } · opts.base: Vorlage zum Markieren von Abweichungen
    function renderPlanFields(catalog, buildingType, values, opts = {}) {
        const catBuilding = catalog.buildings[buildingType] || { extensions: [], maxLevel: 0 };
        const base = opts.base;

        const extList = (catBuilding.extensions || [])
            .map((e, i) => {
                if (!e) return '';
                const on = !!values.extensions[i];
                const dev = base && on !== !!base.extensions[i] ? DEV : '';
                return `<label style="display:block;font-weight:normal"><input type="checkbox" data-lwp-ext="${i}" ${on ? 'checked' : ''}> ${esc(extensionCaption(catBuilding, i))}${dev}</label>`;
            })
            .join('') || '<p class="text-muted">Dieser Wachentyp hat keine Erweiterungen.</p>';

        const possibleVehicles = Object.entries(catalog.vehicles)
            .filter(([, v]) => (v.possibleBuildings || []).includes(Number(buildingType)))
            .sort((a, b) => a[1].caption.localeCompare(b[1].caption, 'de'));
        const vehList = possibleVehicles.length
            ? possibleVehicles.map(([id, v]) => {
                const n = Number(values.vehicles[id]) || 0;
                const dev = base && n !== (Number(base.vehicles[id]) || 0) ? DEV : '';
                return `<label style="display:inline-block;width:260px;font-weight:normal"><input type="number" min="0" max="99" data-lwp-veh="${id}" value="${n || ''}" style="width:50px"> ${esc(v.caption)}${dev}</label>`;
            }).join('')
            : '<p class="text-muted">Keine Fahrzeuge für diesen Wachentyp im Katalog.</p>';

        const maxLevel = catBuilding.maxLevel || 0;
        const lvlDev = base && (values.level ?? null) !== (base.level ?? null) ? DEV : '';
        const current = opts.currentLevel !== undefined ? `, aktuell ${opts.currentLevel}` : '';
        return `
            <h5><strong>Ausbaustufe</strong></h5>
            ${maxLevel > 0
        ? `<input type="number" min="0" max="${maxLevel}" data-lwp-level value="${values.level ?? ''}" placeholder="–" style="width:70px"> <span class="text-muted">von max. ${maxLevel}${current}</span>${lvlDev}`
        : '<p class="text-muted">Dieser Wachentyp hat keine Ausbaustufen.</p>'}
            <h5 style="margin-top:12px"><strong>Erweiterungen</strong></h5>${extList}
            <h5 style="margin-top:12px"><strong>Fahrzeuge (Soll-Anzahl)</strong></h5><div>${vehList}</div>
            ${renderSpecFields(catalog, values, base)}
            ${renderTrainingFields(catalog, buildingType, values, base, opts.trainIst)}`;
    }

    // Soll-Anzahl Personen pro Ausbildung. trainIst: Ist-Zahlen (nur auf der Wachenseite)
    function renderTrainingFields(catalog, buildingType, values, base, trainIst) {
        const list = trainingsForType(catalog, buildingType)
            .slice()
            .sort((a, b) => (a.staffList || a.caption).localeCompare(b.staffList || b.caption, 'de'));
        const head = '<h5 style="margin-top:12px"><strong>Ausbildungen (Soll-Anzahl Personen)</strong></h5>';
        if (!list.length) return head + '<p class="text-muted">Für diesen Wachentyp gibt es keine Lehrgänge.</p>';
        const tr = values.trainings || {};
        return head + list.map((s) => {
            const n = Number(tr[s.key]) || 0;
            const dev = base && n !== (Number((base.trainings || {})[s.key]) || 0) ? DEV : '';
            const kurs = trainIst ? ((trainIst.inTraining || {})[s.key] || 0) : 0;
            const ist = trainIst ? ` <span class="text-muted">(hat ${trainIst.counts[s.key] || 0}${kurs ? `, ${kurs} im Lehrgang` : ''})</span>` : '';
            return `<label style="display:inline-block;width:260px;font-weight:normal"><input type="number" min="0" max="999" data-lwp-train="${esc(s.key)}" value="${n || ''}" style="width:55px"> ${esc(s.staffList || s.caption)}${ist}${dev}</label>`;
        }).join('');
    }

    // Ausstattung für alle Fahrzeugtypen mit Soll-Anzahl (oder schon gesetzter Ausstattung)
    function renderSpecFields(catalog, values, base) {
        const specs = values.vehicleSpecs || {};
        const baseSpecs = (base && base.vehicleSpecs) || {};
        const typeIds = [...new Set([...Object.keys(onlyPositive(values.vehicles)), ...Object.keys(specs)])]
            .filter((t) => catalog.vehicles[t])
            .sort((a, b) => catalog.vehicles[a].caption.localeCompare(catalog.vehicles[b].caption, 'de'));
        const head = `<h5 style="margin-top:12px"><strong>Fahrzeug-Ausstattung</strong></h5>
            <p class="text-muted" style="margin:0 0 4px;font-size:12px">Leer = egal. Name-Schema mit {wache}, {typ}, {nr}, z. B. „{wache} {typ} {nr}“. Grau = Standardwert des Fahrzeugs.</p>`;
        if (!typeIds.length) return head + '<p class="text-muted">Erst eine Soll-Anzahl bei Fahrzeugen eintragen.</p>';

        const blocks = typeIds.map((t) => {
            const cat = catalog.vehicles[t];
            const s = specs[t] || {};
            const b = baseSpecs[t] || {};
            const inputs = specFieldsFor(cat, t).map((f) => {
                const val = s[f.key] ?? '';
                const dev = base && String(val) !== String(b[f.key] ?? '') ? DEV : '';
                const ph = f.text ? '{wache} {typ} {nr}' : (f.def ? f.def(cat) ?? '' : '');
                const w = f.text ? 200 : 80;
                let range = '';
                let hint = '';
                if (!f.text) {
                    const r = fieldRange(f, t, cat);
                    if (r.min !== null) range += ` min="${r.min}"`;
                    if (r.max !== null) range += ` max="${r.max}"`;
                    hint = r.known && r.max !== null
                        ? ` <span class="text-muted">(${r.min ?? 0}–${r.max})</span>`
                        : ' <span class="text-warning" title="Kein Fahrzeug dieses Typs vorhanden – Grenze wird gelesen, sobald du eins hast">(Grenze ?)</span>';
                }
                return `<label style="display:inline-block;margin:0 10px 4px 0;font-weight:normal;font-size:12px">${esc(f.label)}${hint}<br>
                    <input type="${f.text ? 'text' : 'number'}"${range} data-lwp-spec="${t}" data-lwp-field="${f.key}" value="${esc(val)}" placeholder="${esc(ph)}" style="width:${w}px">${dev}</label>`;
            }).join('');
            return `<div style="border-left:3px solid #ddd;padding-left:8px;margin-bottom:6px"><strong style="font-size:12px">${esc(cat.caption)}</strong><br>${inputs}</div>`;
        }).join('');
        return head + blocks;
    }

    function readPlanFields(root) {
        const f = { level: null, extensions: {}, vehicles: {}, vehicleSpecs: {}, trainings: {} };
        root.querySelectorAll('[data-lwp-train]').forEach((el) => {
            const n = parseInt(el.value, 10);
            if (n > 0) f.trainings[el.dataset.lwpTrain] = n;
        });
        root.querySelectorAll('[data-lwp-spec]').forEach((el) => {
            const v = el.value.trim();
            if (!v) return;
            const t = el.dataset.lwpSpec;
            (f.vehicleSpecs[t] = f.vehicleSpecs[t] || {})[el.dataset.lwpField] = el.type === 'number' ? Number(v) : v;
        });
        const lvl = root.querySelector('[data-lwp-level]');
        if (lvl && lvl.value !== '') f.level = Number(lvl.value);
        root.querySelectorAll('[data-lwp-ext]').forEach((el) => { if (el.checked) f.extensions[el.dataset.lwpExt] = true; });
        root.querySelectorAll('[data-lwp-veh]').forEach((el) => {
            const n = parseInt(el.value, 10);
            if (n > 0) f.vehicles[el.dataset.lwpVeh] = n;
        });
        return f;
    }

    // ---------------------------------------------------------------
    // Wachenseite
    // ---------------------------------------------------------------
    const state = { store: null, plan: null, building: null, vehicles: [], catalog: null, train: null, editing: false, open: true };

    // Statusmarke rechts in jeder Zeile
    function badge(row) {
        if (row.done) return '<span class="lwp-chip lwp-ok">erledigt</span>';
        if (row.unknown) return '<span class="lwp-chip lwp-unk" title="Ausbildungsstand noch nicht geladen">?</span>';
        if (row.status === 'im Bau') return '<span class="lwp-chip lwp-wip">im Bau</span>';
        if (row.wip) return `<span class="lwp-chip lwp-wip">${esc(row.wipText || 'im Lehrgang')}</span>`;
        if (row.parking) return '<span class="lwp-chip lwp-bad">zu wenig Platz</span>';
        return '<span class="lwp-chip lwp-bad">offen</span>';
    }

    const GROUP_ICON = {
        Ausbaustufe: '🏗', Erweiterungen: '🧩', Fahrzeuge: '🚒', Ausstattung: '🔧', Personal: '👥',
        Stellplätze: '🅿', Ausbildungen: '🎓', 'To-dos': '☑',
    };

    // Fortschrittsbalken: Anteil erledigter Punkte (zusammengefasste Fahrzeuge zählen einzeln)
    function progressBar(rows) {
        const total = rows.reduce((s, r) => s + (r.count || 1), 0);
        if (!total) return '';
        const done = total - openCount(rows);
        const pct = Math.round((done / total) * 100);
        return `<div class="lwp-progress" title="${done} von ${total} Punkten erledigt"><i style="width:${pct}%"></i></div>`;
    }

    function warningsHtml(warns) {
        if (!warns.length) return '';
        return warns.map((w) => `<div class="${w.ready ? 'lwp-ready' : 'lwp-warn'}">
            <div><b>${w.ready ? '✅' : '⚠️'} ${esc(w.text)}</b></div>
            ${w.ready
        ? '<div class="lwp-sub">Fahrzeuge, Ausbildungen und Personal scheinen vollständig. Vermutlich kannst du sie im Spiel auf „Einsatzbereit“ schalten.</div>'
        : w.reasons.map((r) => `<div class="lwp-sub">${esc(r)}</div>`).join('')}
        </div>`).join('');
    }

    function renderLinks(r) {
        const simple = (r.links || []).map((l) => `<a class="btn btn-default btn-xs" href="${esc(l.href)}">${esc(l.text)}</a>`).join('');
        // Ausstattung: je Aktion die Fahrzeugnummern als kleine Buttons
        const grouped = (r.linkGroups || []).map((g) => {
            const btns = g.items.map((l) => `<a class="lwp-nr" href="${esc(l.href)}" title="${esc(l.title)}">${l.text ? esc(l.text) : esc(g.label)}</a>`).join('');
            return g.items.length === 1 && !g.items[0].text ? btns : `<span class="lwp-nr-label">${esc(g.label)}</span>${btns}`;
        }).join('<br>');
        return simple + (grouped ? `<div class="lwp-nrs">${grouped}</div>` : '');
    }

    // Wache ohne Plan: passende Vorlage direkt zuweisen (z. B. bei einer neu gebauten Wache)
    function quickAssignHtml() {
        const c = templateCandidates(state.building, state.store.templates, state.catalog);
        if (!c.options.length) return '';
        state.quickOptions = c.options;
        return `<div class="lwp-ready">
            <div><b>Noch kein Plan.</b> Passende Vorlage zuweisen:</div>
            <div style="display:flex;gap:6px;margin-top:5px;flex-wrap:wrap">
                <select class="form-control input-sm" data-lwp-qsel style="width:auto;max-width:100%">
                    ${c.options.map((o) => `<option value="${esc(optionValue(o))}">${esc(optionLabel(o))}</option>`).join('')}
                </select>
                <button class="btn btn-danger btn-sm" data-lwp-qassign>Zuweisen</button>
            </div>
            ${c.exact ? '' : `<div class="lwp-sub" style="margin-top:4px">Noch nicht gebaut: ${esc(c.missing.join(', '))}</div>`}
        </div>`;
    }

    function renderView(rows, eff, cost, warns) {
        let html = warningsHtml(warns);
        if (eff.template) html += `<div class="lwp-tpl">Vorlage <b>${esc(eff.template.name)}</b></div>`;
        html += costLine(cost);
        const noPlanHint = '<p class="lwp-empty">Für diese Wache gibt es noch keinen Plan. Leg mit „Plan bearbeiten“ fest, wie sie aussehen soll, oder übernimm ihren jetzigen Stand mit „Als Vorlage speichern“. Personal und Ausbildungen unten gelten für die vorhandenen Fahrzeuge.</p>';
        if (!state.store.buildings[BUILDING_ID]) html += quickAssignHtml() || noPlanHint;
        // Unterbesetzte Fahrzeuge → direkt zur Personalzuweisung
        const crewVehicles = fillCrewCounts(state.vehicles, state.train); // null-Zähler aus der Personalliste ergänzt
        const under = underStaffed(crewVehicles, state.catalog);
        if (under.length) {
            const missing = under.reduce((s, x) => s + x.req.target - (Number(x.v.assigned_personnel_count) || 0), 0);
            html += statusLine('warn', `👥 ${pl(under.length, 'Fahrzeug', 'Fahrzeuge')} mit Pflichtausbildung nicht voll besetzt (${missing} Plätze frei)`,
                `<a class="btn btn-default btn-xs" href="/vehicles/${under[0].v.id}/zuweisung">Personal zuweisen</a>`);
        }
        // Pflichtausbildung fehlt an Bord (aus der Personalliste der Wache); bei Anhängern das Zugfahrzeug
        const wrong = crewIssues(crewVehicles, state.catalog, state.train).filter((x) => x.kind === 'training' || x.kind === 'tractor');
        for (const x of wrong) {
            const f = crewFix(x);
            html += statusLine('bad', esc(x.fix !== undefined ? `${x.v.caption}: ${x.text}` : x.text),
                x.editHref ? `<a class="btn btn-default btn-xs" href="${x.editHref}">🚚 Zugfahrzeug ändern</a>`
                : f ? `<a class="btn btn-default btn-xs" href="/vehicles/${f.id}/zuweisung">Personal zuweisen${f !== x.v ? ` (${esc(f.caption)})` : ''}</a>` : '');
        }
        // Ausbildungsbedarf der vorhandenen Fahrzeuge: reicht das Personal der Wache überhaupt?
        if (state.train) {
            for (const g of trainingGaps(crewVehicles, state.catalog, state.train)) {
                if (!g.missing && g.trained >= g.need) continue;
                const cap = trainingCaption(state.catalog, g.key, state.catalog.buildings[state.building.building_type]);
                html += g.missing
                    ? statusLine('bad', `🎓 ${pl(g.need, 'Platz braucht', 'Plätze brauchen')} ${esc(cap)}: ${g.trained} ausgebildet${g.inKurs ? `, ${g.inKurs} im Lehrgang` : ''} → ${g.missing} ausbilden`)
                    : statusLine('wip', `🎓 ${esc(cap)}: ${g.inKurs} im Lehrgang – reicht danach`);
            }
        }
        html += fmsHtml();
        if (!rows.length) return html;
        // Gruppen in fester Reihenfolge der Zeilen; Kopf zeigt erledigt/gesamt
        const groups = [];
        for (const r of rows) {
            let g = groups.find((x) => x.name === r.group);
            if (!g) groups.push(g = { name: r.group, rows: [] });
            g.rows.push(r);
        }
        for (const g of groups) {
            const total = g.rows.reduce((s, r) => s + (r.count || 1), 0);
            const done = total - openCount(g.rows);
            html += `<div class="lwp-group"><div class="lwp-group-head"><span>${GROUP_ICON[g.name] || '•'} ${esc(g.name)}</span><span class="lwp-num ${done === total ? 'lwp-num-ok' : ''}">${done}/${total}</span></div>`;
            for (const r of g.rows) {
                const todoBox = r.todoIndex !== undefined
                    ? `<input type="checkbox" data-lwp-todo="${r.todoIndex}" ${r.done ? 'checked' : ''}> `
                    : '';
                const detail = r.group === 'Ausstattung'
                    ? `<div class="lwp-sub">${esc(r.status)}</div>`
                    : '';
                const status = r.group !== 'Ausstattung' && r.status ? `<span class="lwp-num">${esc(r.status)}</span>` : '';
                html += `<div class="lwp-row ${r.done ? 'is-done' : ''}">
                    <div class="lwp-row-main">${todoBox}<span>${esc(r.label)}</span>${detail}${renderLinks(r)}</div>
                    <div class="lwp-row-side">${status}${badge(r)}</div></div>`;
            }
            html += '</div>';
        }
        if (state.plan.notes) {
            html += `<div class="lwp-group"><div class="lwp-group-head"><span>📝 Notizen</span></div><div class="lwp-notes">${esc(state.plan.notes)}</div></div>`;
        }
        return html;
    }

    function renderEdit() {
        const p = state.plan;
        const type = state.building.building_type;
        const eff = effectivePlan(p, state.store);

        const templates = Object.values(state.store.templates)
            .filter((t) => String(t.buildingType) === String(type))
            .sort((a, b) => a.name.localeCompare(b.name, 'de'));
        const tplSelect = `
            <h5><strong>Vorlage</strong></h5>
            <select class="form-control input-sm" data-lwp-tpl style="display:inline-block;width:auto">
                <option value="">– keine –</option>
                ${templates.map((t) => `<option value="${esc(t.id)}" ${t.id === p.templateId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
            </select>
            ${templates.length ? '' : '<span class="text-muted">Vorlagen legst du in der Gesamtübersicht an.</span>'}
            ${eff.template ? '<p class="text-muted" style="margin:4px 0 0">Änderungen hier gelten nur für diese Wache (als „abweichend“ markiert).</p>' : ''}`;

        const todos = p.todos.map((t, i) => `<div><input type="text" class="form-control input-sm" data-lwp-todotext="${i}" value="${esc(t.text)}" style="display:inline-block;width:80%"> <button class="btn btn-danger btn-xs" data-lwp-deltodo="${i}">✕</button></div>`).join('');

        return `${tplSelect}<div style="margin-top:12px"></div>
            ${renderPlanFields(state.catalog, type, eff, { base: eff.template, currentLevel: Number(state.building.level) || 0, trainIst: state.train })}
            <h5 style="margin-top:12px"><strong>To-dos</strong></h5>${todos}
            <button class="btn btn-default btn-xs" data-lwp-addtodo style="margin-top:4px">+ To-do</button>
            <h5 style="margin-top:12px"><strong>Notizen</strong></h5>
            <textarea class="form-control" rows="3" data-lwp-notes>${esc(p.notes)}</textarea>`;
    }

    // keepEmpty: leere To-dos behalten (beim Hinzufügen/Löschen), beim Speichern verwerfen
    function readEditForm(root, keepEmpty = false) {
        const fields = readPlanFields(root);
        const tpl = state.plan.templateId ? state.store.templates[state.plan.templateId] : null;
        const p = { ...emptyPlan(), templateId: tpl ? tpl.id : null, ...(tpl ? toOverrides(fields, tpl) : fields) };
        root.querySelectorAll('[data-lwp-todotext]').forEach((el) => {
            const old = state.plan.todos[el.dataset.lwpTodotext] || {};
            if (keepEmpty || el.value.trim()) p.todos.push({ text: el.value.trim(), done: !!old.done });
        });
        p.notes = root.querySelector('[data-lwp-notes]').value;
        return p;
    }

    // Ist-Zustand der Wache → neue Vorlage. Ausstattung nur, wenn alle Fahrzeuge eines Typs
    // gleich ausgestattet sind und vom Standard abweichen (sonst gibt es keinen eindeutigen Soll-Wert).
    function templateFromCurrent() {
        const b = state.building;
        const cat = state.catalog;
        const tpl = {
            buildingType: b.building_type,
            level: Number(b.level) || 0,
            extensions: {},
            vehicles: {},
            vehicleSpecs: {},
            trainings: {},
        };
        for (const e of b.extensions || []) tpl.extensions[e.type_id] = true;

        const byType = {};
        for (const v of state.vehicles) (byType[v.vehicle_type] = byType[v.vehicle_type] || []).push(v);
        for (const [t, list] of Object.entries(byType)) {
            tpl.vehicles[t] = list.length;
            const catV = cat.vehicles[t];
            if (!catV) continue;
            const spec = {};
            for (const f of specFieldsFor(catV, t)) {
                if (f.text) continue;
                const vals = [...new Set(list.map((v) => actualSpec(f, v, catV)))];
                const def = f.def ? f.def(catV) : null;
                if (vals.length === 1 && vals[0] !== null && vals[0] !== def) spec[f.key] = vals[0];
            }
            if (Object.keys(spec).length) tpl.vehicleSpecs[t] = spec;
        }

        if (state.train) {
            for (const s of trainingsForType(cat, b.building_type)) {
                const n = state.train.counts[s.key] || 0;
                if (n > 0) tpl.trainings[s.key] = n;
            }
        }
        return tpl;
    }

    function saveCurrentAsTemplate() {
        const name = prompt('Name der neuen Vorlage:', `${typeCaption(state.catalog, state.building.building_type)} wie ${state.building.caption}`);
        if (!name || !name.trim()) return;
        const store = loadStore();
        const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const tpl = { id, name: name.trim(), ...templateFromCurrent() };
        store.templates[id] = tpl;
        saveStore(store);
        state.store = store;
        const nVeh = Object.values(tpl.vehicles).reduce((s, n) => s + n, 0);
        alert(`Vorlage „${tpl.name}“ gespeichert:\nStufe ${tpl.level}, ${Object.keys(tpl.extensions).length} Erweiterungen, ${nVeh} Fahrzeuge, `
            + `${Object.keys(tpl.vehicleSpecs).length} Fahrzeugtypen mit Ausstattung, ${Object.keys(tpl.trainings).length} Ausbildungen.\n\n`
            + 'Zuweisen kannst du sie in der Gesamtübersicht oder hier unter „Plan bearbeiten“.');
    }

    function persistPlan(plan) {
        state.plan = plan;
        state.store.buildings[BUILDING_ID] = plan;
        saveStore(state.store);
    }

    // ---------------------------------------------------------------
    // Fahrzeugstatus: Fahrzeuge der Wache einzeln aus dem Dienst nehmen (Status 6) oder zurückholen (2).
    // Im Spiel geprüft (v0.18): Die Fahrzeugseite verlinkt GET /vehicles/{id}/set_fms/6 („Fahrzeug aus
    // Einsatzdienst nehmen“), zurück /set_fms/2. Ein Klick des Spielers = genau ein Fahrzeug, nie mehrere.
    // Fahrzeuge im Einsatz (3, 4, 7 …) werden ausgelassen.
    // ---------------------------------------------------------------
    const fms = { types: null, busy: false, msg: '', skip: new Set(), open: false };
    const fmsOf = (v) => Number(v.fms_real ?? v.fms_show);

    function fmsCandidates(target) {
        return state.vehicles
            .filter((v) => !fms.skip.has(v.id) && (!fms.types || fms.types.has(String(v.vehicle_type))))
            .filter((v) => (target === 6 ? [1, 2].includes(fmsOf(v)) : fmsOf(v) === 6))
            .sort((a, b) => String(a.caption).localeCompare(String(b.caption), 'de', { numeric: true }));
    }

    function fmsHtml() {
        if (!state.vehicles.length) return '';
        const vs = state.vehicles.filter((v) => !fms.types || fms.types.has(String(v.vehicle_type)));
        const off = vs.filter((v) => fmsOf(v) === 6).length;
        const ready = vs.filter((v) => [1, 2].includes(fmsOf(v))).length;
        const busy = vs.length - off - ready;
        const to6 = fmsCandidates(6);
        const to2 = fmsCandidates(2);
        const types = {};
        for (const v of state.vehicles) types[v.vehicle_type] = (types[v.vehicle_type] || 0) + 1;
        const typeBoxes = Object.entries(types)
            .map(([t, n]) => ({ t, n, cap: (state.catalog.vehicles[t] || {}).caption || `Typ ${t}` }))
            .sort((a, b) => a.cap.localeCompare(b.cap, 'de'))
            .map((x) => `<label style="font-weight:normal;margin:0 10px 0 0;white-space:nowrap"><input type="checkbox" data-lwp-fmstype="${esc(x.t)}" ${!fms.types || fms.types.has(x.t) ? 'checked' : ''}> ${esc(x.cap)} (${x.n})</label>`)
            .join('');
        const btn = (target, list, label) => (list.length
            ? `<button class="btn ${target === 6 ? 'btn-default' : 'btn-success'} btn-xs" data-lwp-fms="${target}" ${fms.busy ? 'disabled' : ''} title="${esc(list[0].caption)}">${label}: ${esc(list[0].caption)} <span class="lwp-sub">(noch ${list.length})</span></button>`
            : '');
        return `<div class="lwp-group"><div class="lwp-group-head"><span>🚦 Fahrzeugstatus</span><span class="lwp-num">${ready} bereit · ${off} auf 6${busy ? ` · ${busy} unterwegs` : ''}</span></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin:5px 0">
                ${btn(6, to6, 'Auf Status 6')}
                ${btn(2, to2, 'Wieder einsatzbereit')}
                ${!to6.length && !to2.length ? '<span class="lwp-sub">Nichts umzuschalten.</span>' : ''}
            </div>
            ${fms.msg ? `<div class="lwp-sub">${esc(fms.msg)}</div>` : ''}
            <details style="margin-top:3px" ${fms.open ? 'open' : ''}><summary class="lwp-sub" style="cursor:pointer">Nur bestimmte Fahrzeugtypen${fms.types ? ` (${fms.types.size} gewählt)` : ''}</summary>
                <div style="margin-top:4px;font-size:12px">${typeBoxes}</div></details>
            <div class="lwp-sub" style="margin-top:3px">Jeder Klick schaltet genau ein Fahrzeug um – Fahrzeuge im Einsatz werden ausgelassen.</div>
        </div>`;
    }

    async function fmsStep(root, target) {
        if (fms.busy) return;
        const v = fmsCandidates(target)[0];
        if (!v) return;
        fms.busy = true;
        render(root);
        try {
            // Antwort ganz abwarten, erst dann den neuen Status beim Spiel abfragen
            await (await fetch(`/vehicles/${v.id}/set_fms/${target}`, { credentials: 'same-origin' })).text();
            // Mit dem Spiel abgleichen statt anzunehmen, dass es geklappt hat
            const fresh = await gameJson(`/api/vehicles/${v.id}`).catch(() => null);
            const now = fresh ? fmsOf(fresh) : null;
            if (now !== null && !Number.isNaN(now)) v.fms_real = now;
            if (now === target) fms.msg = `✅ ${v.caption} → Status ${target}`;
            else { fms.skip.add(v.id); fms.msg = `⚠️ ${v.caption}: Das Spiel hat den Status nicht geändert (jetzt ${now ?? '?'}), übersprungen.`; }
        } catch (e) {
            fms.skip.add(v.id);
            fms.msg = `⚠️ ${v.caption}: Fehler beim Umschalten (${e.message}), übersprungen.`;
        }
        fms.busy = false;
        render(root);
    }

    function render(root) {
        const eff = effectivePlan(state.plan, state.store);
        const rows = compare(eff, state.building, state.vehicles, state.catalog, state.train);
        const cost = planCost(eff, state.building, state.vehicles, state.catalog, rows);
        const warns = buildingWarnings(state.building, state.catalog, state.vehicles, state.train);
        const open = openCount(rows);
        const summary = rows.length
            ? (open ? `<span class="lwp-chip lwp-bad">${open} offen</span>` : '<span class="lwp-chip lwp-ok">alles erledigt</span>')
            : '';
        const warnChip = warns.length ? `<span class="lwp-chip lwp-wip lwp-nomark" title="${esc(warns.map(warnText).join('\n'))}">${SYM.warn} ${warns.length}</span>` : '';

        root.innerHTML = `
            <div class="lwp-head" data-lwp-toggle>
                <span class="lwp-title">Wachenplaner</span>
                <span class="lwp-head-chips">${summary}${warnChip}<span class="lwp-caret">${state.open ? '▴' : '▾'}</span></span>
            </div>
            <div class="lwp-stripe"></div>
            ${state.editing ? '' : progressBar(rows)}
            <div class="lwp-body" style="${state.open ? '' : 'display:none'}">
                ${diagHtml()}
                ${state.editing ? renderEdit() : renderView(rows, eff, cost, warns)}
                <div class="lwp-foot">
                    ${state.editing
        ? '<button class="btn btn-success btn-sm" data-lwp-save>Speichern</button> <button class="btn btn-default btn-sm" data-lwp-cancel>Abbrechen</button>'
        : '<button class="btn btn-danger btn-sm" data-lwp-edit>Plan bearbeiten</button> <button class="btn btn-default btn-sm" data-lwp-astemplate title="Aktuellen Stand dieser Wache als neue Vorlage speichern">Als Vorlage speichern</button>'}
                    <span class="lwp-foot-right">
                        <button class="btn btn-link btn-xs" data-lwp-export>Export</button>
                        <button class="btn btn-link btn-xs" data-lwp-import>Import</button>
                    </span>
                </div>
            </div>`;
    }

    function bindEvents(root) {
        // Fahrzeugstatus: ein Fahrzeug pro Klick; Typfilter
        root.addEventListener('click', (ev) => {
            const b = ev.target.closest('[data-lwp-fms]');
            if (!b) return;
            ev.preventDefault();
            ev.stopPropagation();
            fmsStep(root, Number(b.dataset.lwpFms));
        });
        root.addEventListener('change', (ev) => {
            const cb = ev.target.closest('[data-lwp-fmstype]');
            if (!cb) return;
            const all = [...root.querySelectorAll('[data-lwp-fmstype]')];
            const on = all.filter((x) => x.checked).map((x) => x.dataset.lwpFmstype);
            fms.types = on.length === all.length ? null : new Set(on);
            fms.msg = '';
            fms.open = true; // Auswahl offen lassen
            render(root);
        });
        root.addEventListener('click', (ev) => {
            const t = ev.target.closest('[data-lwp-toggle],[data-lwp-edit],[data-lwp-save],[data-lwp-cancel],[data-lwp-addtodo],[data-lwp-deltodo],[data-lwp-export],[data-lwp-import],[data-lwp-astemplate],[data-lwp-qassign]');
            if (!t) return;
            ev.preventDefault();
            if (t.hasAttribute('data-lwp-astemplate')) { saveCurrentAsTemplate(); return; }
            if (t.hasAttribute('data-lwp-qassign')) {
                const store = loadStore();
                const id = resolveOption(store, state.quickOptions || [], root.querySelector('[data-lwp-qsel]').value);
                if (!id) return;
                assignTemplate(store, BUILDING_ID, id);
                saveStore(store);
                markKnown([BUILDING_ID]);
                state.store = store;
                state.plan = getPlan(store);
                render(root);
                return;
            }
            if (t.hasAttribute('data-lwp-toggle')) state.open = !state.open;
            else if (t.hasAttribute('data-lwp-edit')) { state.store = loadStore(); state.plan = getPlan(state.store); state.editing = true; }
            else if (t.hasAttribute('data-lwp-cancel')) { state.plan = getPlan(state.store); state.editing = false; }
            else if (t.hasAttribute('data-lwp-save')) {
                const errors = validateSpecs(state.catalog, readPlanFields(root).vehicleSpecs);
                if (errors.length) { alert(`Wachenplaner – bitte korrigieren:\n\n${errors.join('\n')}`); return; }
                const draft = readEditForm(root);
                const tight = compareParking(effectivePlan(draft, state.store), state.building, state.catalog).filter((r) => !r.done);
                if (tight.length && !confirm(`Wachenplaner – zu wenig Stellplätze (Richtwert):\n\n${tight.map((r) => `${r.label}: ${r.status}`).join('\n')}\n\nTrotzdem speichern?`)) return;
                persistPlan(draft);
                state.editing = false;
            }
            else if (t.hasAttribute('data-lwp-addtodo')) { state.plan = readEditForm(root, true); state.plan.todos.push({ text: '', done: false }); }
            else if (t.hasAttribute('data-lwp-deltodo')) {
                state.plan = readEditForm(root, true);
                state.plan.todos.splice(Number(t.dataset.lwpDeltodo), 1);
            }
            else if (t.hasAttribute('data-lwp-export')) { exportData(); return; }
            else if (t.hasAttribute('data-lwp-import')) { importData(() => { state.store = loadStore(); state.plan = getPlan(state.store); render(root); }); return; }
            render(root);
        });

        root.addEventListener('change', (ev) => {
            // To-do direkt in der Ansicht abhaken
            const box = ev.target.closest('[data-lwp-todo]');
            if (box) {
                const plan = getPlan(state.store);
                plan.todos[Number(box.dataset.lwpTodo)].done = box.checked;
                persistPlan(plan);
                render(root);
                return;
            }
            // Vorlage wechseln (wird erst mit „Speichern“ gespeichert)
            const sel = ev.target.closest('[data-lwp-tpl]');
            if (sel) {
                const draft = readEditForm(root, true);
                if (sel.value) {
                    // Neue Vorlage: Abweichungen zurücksetzen, To-dos und Notizen bleiben
                    state.plan = { ...draft, templateId: sel.value, level: null, extensions: {}, vehicles: {}, vehicleSpecs: {}, trainings: {} };
                } else {
                    // Keine Vorlage: angezeigten Soll-Zustand als eigenen Plan übernehmen
                    state.plan = detachFromTemplate(draft, state.store);
                }
                render(root);
                return;
            }
            // Fahrzeuganzahl geändert → Ausstattungs-Bereich neu aufbauen
            if (ev.target.closest('[data-lwp-veh]')) {
                state.plan = readEditForm(root, true);
                render(root);
            }
        });
    }

    // ---------------------------------------------------------------
    // Export / Import
    // ---------------------------------------------------------------
    function exportData() {
        downloadJson(loadStore(), `lss-wachenplaner-${new Date().toISOString().slice(0, 10)}.json`);
        GM_setValue(EXPORT_KEY, Date.now()); // für die Export-Erinnerung
    }

    function importData(onDone) {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/json,.json';
        input.addEventListener('change', async () => {
            const file = input.files[0];
            if (!file) return;
            let data;
            try {
                data = JSON.parse(await file.text());
            } catch (e) {
                alert('Wachenplaner: Datei ist kein gültiges JSON.');
                return;
            }
            if (!data || data.version !== 1 || typeof data.buildings !== 'object') {
                alert('Wachenplaner: Datei hat nicht das erwartete Format (version 1).');
                return;
            }
            const nB = Object.keys(data.buildings).length;
            const nT = Object.keys(data.templates || {}).length;
            if (!confirm(`Wachenplaner: ${nB} Wachen-Pläne und ${nT} Vorlagen importieren? Vorhandene Einträge mit gleicher ID werden überschrieben.`)) return;
            snapshot('vor Import');
            saveStore(mergeImport(loadStore(), data));
            onDone();
        });
        input.click();
    }

    function mergeImport(current, imported) {
        // Importierte Einträge ersetzen vorhandene mit gleicher ID, alle anderen bleiben.
        return {
            version: 1,
            buildings: Object.assign({}, current.buildings, imported.buildings),
            templates: Object.assign({}, current.templates, imported.templates || {}),
        };
    }

    // ---------------------------------------------------------------
    // Optik: Signalrot des Spiels, eine rot-weiße Warnmarkierung unter dem Kopf als Erkennungszeichen,
    // sonst ruhig. Halbtransparente Flächen + Erkennung des dunklen Spielmodus.
    // ---------------------------------------------------------------
    const CSS = `
.lwp-card{--lwp-red:#C4161C;--lwp-ok:#2E8B57;--lwp-wip:#E0A100;--lwp-info:#2F6DB5;--lwp-unk:#8A9096;
  --lwp-bg:#fff;--lwp-line:rgba(0,0,0,.09);--lwp-soft:rgba(0,0,0,.035);
  background:var(--lwp-bg);border:1px solid var(--lwp-line);border-radius:6px;overflow:hidden;
  font-variant-numeric:tabular-nums;box-shadow:0 2px 10px rgba(0,0,0,.08);margin-bottom:12px}
.lwp-card.lwp-dark{--lwp-bg:#262a2e;--lwp-line:rgba(255,255,255,.1);--lwp-soft:rgba(255,255,255,.045);color:#e4e6e8}
.lwp-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:var(--lwp-red);color:#fff;cursor:pointer;user-select:none}
.lwp-title{font-weight:700;font-size:15px}
.lwp-head-chips{display:flex;gap:6px;align-items:center}
.lwp-head-money{margin-right:auto;margin-left:14px;font-weight:700;font-size:15px}
.lwp-head-alert{color:#fff!important;background:rgba(0,0,0,.25);padding:1px 6px;border-radius:8px;text-decoration:none}
.lwp-head-sub{font-weight:400;font-size:12px;opacity:.9}
.lwp-caret{margin-left:4px;font-size:14px}
.lwp-stripe{height:6px;background:repeating-linear-gradient(-45deg,var(--lwp-red) 0 9px,#fff 9px 18px)}
.lwp-progress{height:4px;background:var(--lwp-soft)}
.lwp-progress i{display:block;height:100%;background:var(--lwp-ok);transition:width .5s ease}
.lwp-body{padding:10px 12px 9px}
.lwp-chip{display:inline-block;padding:0 7px;border-radius:9px;font-size:11px;font-weight:600;line-height:18px;white-space:nowrap;color:#fff;background:var(--lwp-unk)}
.lwp-ok{background:var(--lwp-ok)}.lwp-bad{background:var(--lwp-red)}.lwp-wip{background:var(--lwp-wip);color:#2b2200}.lwp-info{background:var(--lwp-info)}
/* Symbole zusätzlich zur Farbe (Rot-Grün-Schwäche): Form unterscheidet die Fälle, hinten am Chip */
.lwp-chip.lwp-ok::after{content:" ✔"}
.lwp-chip.lwp-bad::after{content:" ✖"}
.lwp-chip.lwp-wip:not(.lwp-nomark)::after{content:" ⏳"}
.lwp-num-ok::after{content:" ✔"}
.lwp-afford{margin-left:4px}
.lwp-head .lwp-chip.lwp-bad{background:#fff;color:var(--lwp-red)}
.lwp-head .lwp-chip.lwp-ok{background:#fff;color:var(--lwp-ok)}
.lwp-group{margin-top:12px}
.lwp-group-head{display:flex;justify-content:space-between;align-items:baseline;font-weight:600;font-size:12.5px;padding-bottom:3px;border-bottom:2px solid var(--lwp-line)}
.lwp-num{font-size:12px;opacity:.75;margin-right:6px}
.lwp-group-head .lwp-num{margin-right:0}
.lwp-num-ok{color:var(--lwp-ok);opacity:1}
.lwp-row{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;padding:5px 1px;border-bottom:1px solid var(--lwp-line);font-size:13px}
.lwp-row.is-done{opacity:.55}
.lwp-row-side{white-space:nowrap;display:flex;align-items:center}
.lwp-row-main .btn{margin-left:6px}
.lwp-sub{font-size:11.5px;opacity:.72;margin-top:1px}
.lwp-nrs{margin-top:4px;font-size:11px;line-height:22px}
.lwp-nr-label{margin-right:4px;opacity:.75}
.lwp-nr{display:inline-block;min-width:22px;text-align:center;padding:0 5px;margin-right:3px;border:1px solid var(--lwp-line);border-radius:3px;text-decoration:none!important;font-weight:600;line-height:18px}
.lwp-nr:hover,.lwp-nr:focus-visible{background:var(--lwp-red);color:#fff;border-color:var(--lwp-red)}
.lwp-cost{margin:2px 0 4px;padding:7px 10px;background:var(--lwp-soft);border-left:3px solid var(--lwp-red);border-radius:0 4px 4px 0}
.lwp-cost-total{font-size:13px}
.lwp-cost-parts{font-size:11.5px;opacity:.75;display:flex;flex-wrap:wrap;gap:2px 12px;margin-top:2px}
.lwp-warn,.lwp-diag{margin-bottom:8px;padding:6px 10px;border-radius:0 4px 4px 0;font-size:12px}
.lwp-warn{background:rgba(224,161,0,.14);border-left:3px solid var(--lwp-wip)}
.lwp-ready{margin-bottom:8px;padding:6px 10px;border-radius:0 4px 4px 0;font-size:12px;background:rgba(46,139,87,.12);border-left:3px solid var(--lwp-ok)}
.lwp-warn .lwp-sub,.lwp-ready .lwp-sub{opacity:.85}
.lwp-diag{background:rgba(47,109,181,.12);border-left:3px solid var(--lwp-info)}
.lwp-tpl{font-size:12px;opacity:.8;margin-bottom:4px}
.lwp-empty{font-size:12.5px;opacity:.85;margin:6px 0 2px;max-width:60ch}
.lwp-notes{white-space:pre-wrap;font-size:12.5px;padding-top:4px}
.lwp-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:12px;padding-top:9px;border-top:1px solid var(--lwp-line)}
.lwp-foot-right{margin-left:auto}
.lwp-card h5{font-size:12.5px;margin:12px 0 5px}
.lwp-card a:focus-visible,.lwp-card button:focus-visible,.lwp-card input:focus-visible{outline:2px solid var(--lwp-info);outline-offset:1px}
.lwp-modal{position:absolute;top:4%;left:4%;right:4%;bottom:4%;margin:0;display:flex;flex-direction:column}
.lwp-kpis{display:flex;gap:28px;flex-wrap:wrap;padding:10px 15px 4px}
.lwp-kpi b{display:block;font-size:20px;line-height:1.2}
.lwp-kpi span{font-size:11.5px;opacity:.7}
.lwp-kpi.is-warn b{color:var(--lwp-wip)}
.lwp-line{display:flex;align-items:center;gap:8px;margin-bottom:4px;padding:5px 9px;border-left:3px solid var(--lwp-unk);border-radius:0 4px 4px 0;background:rgba(127,127,127,.07);font-size:12px}
.lwp-line.is-bad{border-left-color:var(--lwp-red);background:rgba(200,40,40,.08)}
.lwp-line.is-ok{border-left-color:var(--lwp-ok);background:rgba(46,139,87,.10)}
.lwp-line.is-warn,.lwp-line.is-wip{border-left-color:var(--lwp-wip);background:rgba(224,161,0,.12)}
.lwp-line.is-unk,.lwp-line.is-off{border-left-color:var(--lwp-unk)}
.lwp-sym{flex:0 0 auto}
.lwp-line-text{flex:1 1 auto;min-width:0}
.lwp-line-act{margin-left:auto;white-space:nowrap;display:flex;gap:4px}
.lwp-section{margin:4px 0 14px}
.lwp-section>summary{cursor:pointer;font-weight:600;font-size:13px;padding:4px 0}
.lwp-cal-time{flex:0 0 58px;font-variant-numeric:tabular-nums;font-weight:600;opacity:.85}
.lwp-cal-ok{color:var(--lwp-ok);opacity:1}
.lwp-cal-wip{color:#8A5F00;opacity:1}.lwp-dark .lwp-cal-wip{color:var(--lwp-wip)}
.lwp-cal-unk{color:var(--lwp-unk)}
.lwp-cal-mark{font-size:13px;margin-left:4px}
.lwp-tabs{display:flex;gap:2px;padding:8px 15px 0;border-bottom:1px solid var(--lwp-line)}
.lwp-tabs a{padding:6px 12px;border-radius:4px 4px 0 0;text-decoration:none!important;color:inherit;opacity:.75;border-bottom:3px solid transparent}
.lwp-tabs a.is-active{opacity:1;font-weight:600;border-bottom-color:var(--lwp-red)}
.lwp-scroll{flex:1 1 auto;overflow:auto;padding:0 15px 15px}
.lwp-table{width:100%;font-size:12.5px;border-collapse:collapse}
.lwp-table th{position:sticky;top:0;background:var(--lwp-bg);z-index:1;text-align:left;padding:7px 6px;border-bottom:2px solid var(--lwp-line);font-weight:600}
.lwp-table td{padding:6px;border-bottom:1px solid var(--lwp-line);vertical-align:top}
.lwp-table tr.is-affordable td:first-child{box-shadow:inset 3px 0 var(--lwp-ok)}
.lwp-right,.lwp-table th.lwp-right,.lwp-table td.lwp-right{text-align:right;white-space:nowrap}
.lwp-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:8px 15px}
.lwp-toolbar .form-control{width:auto;display:inline-block}
.lwp-bulk{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0 15px 6px;padding:6px 10px;background:var(--lwp-soft);border-radius:4px;font-size:12px}
@media (prefers-reduced-motion:reduce){.lwp-progress i{transition:none}}
.lwp-modal .lwp-head{flex-wrap:wrap}
.lwp-tabs{flex-wrap:wrap}
.lwp-tabs a{white-space:nowrap}
@media (max-width:760px){
.lwp-modal{top:1%;left:1%;right:1%;bottom:1%}
.lwp-modal .lwp-head-money{flex:1 1 100%;order:5;margin:2px 0 0;font-size:13px}
.lwp-tabs{padding:6px 8px 0}
.lwp-tabs a{padding:5px 8px}
.lwp-kpis{gap:14px;padding:8px 10px 2px}
.lwp-scroll{padding:0 8px 10px}
.lwp-toolbar{padding:6px 8px}
.lwp-line{flex-wrap:wrap}
.lwp-line-act{white-space:normal;flex-wrap:wrap;margin-left:22px}
}
@media (max-height:520px){
.lwp-modal{top:1%;bottom:1%;overflow:auto}
.lwp-modal .lwp-scroll{flex:none;overflow:visible}
}
.lwp-aao-pick,.lwp-care-pick,.lwp-ems-pick,.lwp-pers-pick{outline:3px solid #1565c0 !important;outline-offset:-3px;box-shadow:0 0 0 4px #fff inset !important;padding-left:7px !important;padding-right:7px !important}
.lwp-aao-hint .lwp-line{font-size:13px;border-left-width:5px;padding:6px 10px;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.lwp-aao-hint .lwp-sym{font-size:18px;line-height:1}
.lwp-aao-chip{display:inline-block;padding:2px 8px;border-radius:4px;font-weight:700;font-size:13.5px;box-shadow:0 0 0 1px rgba(0,0,0,.25)}
.lwp-aao-detail{font-size:11.5px;opacity:.8}
.lwp-delta{margin-top:4px;font-size:11.5px;font-weight:600;opacity:.85}
.lwp-zuw{display:inline-flex;flex-wrap:wrap;gap:3px;align-items:center;font-size:12px}
.lwp-mini{display:flex;justify-content:flex-end;align-items:center;gap:6px;margin:-4px 0 6px}
.lwp-chipline{flex-wrap:wrap;gap:6px}
.lwp-chip[data-lvl]{color:inherit!important;display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:12px;background:rgba(127,127,127,.12);font-size:12.5px;white-space:nowrap;max-width:100%}
@media (max-width:700px){.lwp-chip[data-lvl]{display:inline-block;white-space:normal}.lwp-aao-pick,.lwp-care-pick,.lwp-ems-pick,.lwp-pers-pick{max-width:max(100%,110px);white-space:normal!important;text-align:left}}
.lwp-chip[data-lvl] .lwp-sym{font-size:15px}
.lwp-chip.is-bad{background:rgba(200,40,40,.14)}.lwp-chip.is-warn,.lwp-chip.is-wip{background:rgba(224,161,0,.18)}.lwp-chip.is-ok{background:rgba(46,139,87,.14)}
.lwp-aao-mark,.lwp-care-mark,.lwp-ems-mark,.lwp-pers-mark{display:inline-block;margin-right:4px;padding:0 5px;border-radius:3px;background:#1565c0;color:#fff;font-weight:700;box-shadow:0 0 0 1px #fff}
/* Reiter Vorlagen: nach Wachentyp gruppiert, Fahrzeuge als Typ-Schilder wie im Spiel */
.lwp-tplnew{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin:12px 0 4px;padding:9px 10px;background:var(--lwp-soft);border-radius:6px}
.lwp-tplnew-form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;flex:1 1 420px}
.lwp-tplnew-form input{flex:1 1 200px;min-width:0}.lwp-tplnew-form select{flex:0 1 220px;min-width:0}
.lwp-tplgroup{margin-top:16px}
.lwp-tplgroup-head{display:flex;align-items:baseline;gap:8px;margin:0 0 8px;padding-left:8px;border-left:4px solid var(--lwp-red);font-size:14px;font-weight:700;line-height:1.3}
.lwp-tplgroup-head span{font-size:11.5px;font-weight:400;opacity:.7}
.lwp-tplgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:8px}
.lwp-tplcard{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--lwp-line);border-radius:6px;background:var(--lwp-bg)}
.lwp-tplcard.is-used{border-color:rgba(46,139,87,.45)}
.lwp-tplcard-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.lwp-tplcard-head h4{margin:0;font-size:14px;font-weight:700;line-height:1.3;overflow-wrap:anywhere}
.lwp-tplcard-use{font-size:11.5px;white-space:nowrap;opacity:.7}
.lwp-tplcard.is-used .lwp-tplcard-use{opacity:1;color:var(--lwp-ok);font-weight:600}
.lwp-tplcard-facts{display:flex;flex-wrap:wrap;gap:2px 14px;font-size:12px}
.lwp-tplcard-line{line-height:1.4}
.lwp-vtags{display:flex;flex-wrap:wrap;gap:4px}
.lwp-vtag{display:inline-block;padding:1px 6px;border:1px solid rgba(127,127,127,.35);border-radius:3px;background:rgba(127,127,127,.1);font-size:11.5px;line-height:17px;white-space:nowrap}
.lwp-vtag b{font-weight:700}
.lwp-vtag.is-more{background:none;border-style:dashed;opacity:.8}
.lwp-da-bar{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin-bottom:10px}
.lwp-da-bar input{width:240px;max-width:100%}
.lwp-da-seg{display:inline-flex;gap:4px}
.lwp-da-card.is-off{border-left:4px solid var(--lwp-red)}
.lwp-da-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.lwp-da-pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11.5px;font-weight:600;line-height:18px;white-space:nowrap;background:rgba(127,127,127,.14)}
.lwp-da-pill.is-ok{background:rgba(46,139,87,.15)}.lwp-da-pill.is-bad{background:rgba(200,40,40,.15)}.lwp-da-pill.is-wip{background:rgba(224,161,0,.18)}
.lwp-da-sec{margin-top:2px;padding-top:6px;border-top:1px solid var(--lwp-line);font-size:11.5px;font-weight:700;opacity:.85}
details.lwp-da-sec summary{cursor:pointer}
.lwp-da-list{list-style:none;margin:4px 0 0;padding:0;font-weight:normal;opacity:1}
.lwp-da-list li{display:flex;align-items:center;gap:6px;padding:3px 0;font-size:12.5px;border-bottom:1px dashed var(--lwp-line)}
.lwp-da-list li:last-child{border-bottom:0}
.lwp-da-level{padding:5px 8px;border-radius:5px;background:rgba(46,139,87,.08)}
.lwp-da-sums{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0 10px}
.lwp-da-sums .lwp-kpi{display:flex;flex-direction:column;padding:6px 12px;border-radius:6px;background:var(--lwp-soft);min-width:150px}
.lwp-da-sums .lwp-kpi b{font-size:17px}
.lwp-da-sums .lwp-kpi span{font-size:11.5px;opacity:.75}
.lwp-da-name{flex:1;min-width:0;overflow-wrap:anywhere}
.lwp-da-price{font-variant-numeric:tabular-nums;white-space:nowrap;opacity:.8}
.lwp-tplcard-actions{display:flex;align-items:center;gap:2px;margin-top:auto;padding-top:6px;border-top:1px solid var(--lwp-line)}
.lwp-tplcard-actions .lwp-danger{margin-left:auto}
.lwp-danger{color:var(--lwp-red)!important}
.lwp-sgbox{margin:12px 0 18px;padding:10px 12px;border:1px dashed rgba(127,127,127,.45);border-radius:6px}
.lwp-tplcard.is-suggest{background:var(--lwp-soft)}.lwp-tplcard.is-done{opacity:.6}
.lwp-card.lwp-dark .lwp-danger{color:#ff7b7f!important}
@media (max-width:600px){.lwp-tplgrid{grid-template-columns:1fr}}
/* ===== Design v0.42: eine Schrift, mehr Luft, weiche Flächen – Signalrot + Warnstreifen bleiben das Erkennungszeichen ===== */
.lwp-card{--lwp-r:8px;--lwp-hover:rgba(127,127,127,.07);font-family:"Segoe UI",system-ui,-apple-system,Roboto,"Helvetica Neue",Arial,sans-serif;font-size:13px;line-height:1.45;color:#1f2328}
.lwp-card.lwp-dark{color:#e4e6e8}
.lwp-card.lwp-modal{border-radius:12px;box-shadow:0 18px 50px rgba(0,0,0,.35),0 2px 8px rgba(0,0,0,.15);border:none}
.lwp-head{padding:10px 16px}
.lwp-title{font-size:16px;letter-spacing:.1px}
.lwp-head .btn{border-radius:6px;border:none;background:rgba(255,255,255,.92);color:#7a0d11;font-weight:600}
.lwp-head .btn:hover,.lwp-head .btn:focus-visible{background:#fff}
.lwp-card .btn{border-radius:6px;font-family:inherit}
.lwp-card .btn-xs{padding:2px 8px}
.lwp-card .btn-default{border-color:rgba(127,127,127,.35)}
.lwp-card .btn-default:hover{background:var(--lwp-hover)}
.lwp-card .form-control{border-radius:6px;font-family:inherit;box-shadow:none;border-color:rgba(127,127,127,.4)}
.lwp-card .form-control:focus{border-color:var(--lwp-info);box-shadow:0 0 0 3px rgba(47,109,181,.18)}
.lwp-card input[type=checkbox]{accent-color:var(--lwp-red)}
/* Kennzahlen als Kacheln */
.lwp-kpis{gap:10px;padding:12px 16px 4px}
.lwp-kpi{min-width:120px;padding:8px 14px;border-radius:var(--lwp-r);background:var(--lwp-soft)}
.lwp-kpi b{font-size:22px;font-weight:700;line-height:1.15}
.lwp-kpi span{font-size:12px;opacity:.72}
/* Reiterleiste */
.lwp-tabs{gap:2px;padding:10px 16px 0;border-bottom:1px solid var(--lwp-line)}
.lwp-tabs a{padding:7px 12px 8px;border-radius:6px 6px 0 0;opacity:.72;border-bottom:3px solid transparent;transition:background .12s}
.lwp-tabs a:hover{opacity:1;background:var(--lwp-hover)}
.lwp-tabs a.is-active{opacity:1;font-weight:700;border-bottom-color:var(--lwp-red);background:none}
.lwp-scroll{padding:4px 16px 18px}
.lwp-toolbar{gap:8px;padding:10px 16px}
.lwp-bulk{margin:0 16px 8px;padding:8px 10px;border-radius:var(--lwp-r)}
/* Tabellen */
.lwp-table{font-size:12.5px;border-collapse:separate;border-spacing:0;margin-top:8px;border:1px solid var(--lwp-line);border-radius:var(--lwp-r)}
.lwp-table th{background:var(--lwp-bg);box-shadow:inset 0 -1px var(--lwp-line);border-bottom:none;padding:9px 10px;font-size:12px;font-weight:600;opacity:1;color:inherit}
.lwp-table th:first-child{border-top-left-radius:var(--lwp-r)}.lwp-table th:last-child{border-top-right-radius:var(--lwp-r)}
.lwp-table td{padding:9px 10px}
.lwp-table tbody tr:last-child td{border-bottom:none}
.lwp-table tbody tr:hover td{background:var(--lwp-hover)}
.lwp-table a{font-weight:600}
/* Gruppen- und Abschnittsköpfe: roter Seitenbalken */
.lwp-group{margin-top:16px}
.lwp-group-head{align-items:center;padding:2px 0 2px 9px;border-bottom:none;border-left:4px solid var(--lwp-red);font-size:13.5px;font-weight:700;margin-bottom:6px}
.lwp-section{margin:8px 0 16px}
.lwp-section>summary{font-size:14px;font-weight:700;padding:6px 0 6px 9px;border-left:4px solid var(--lwp-red);list-style-position:inside}
.lwp-section>summary:hover{background:var(--lwp-hover)}
.lwp-row{padding:8px 4px;font-size:13px}
.lwp-row:hover{background:var(--lwp-hover)}
/* Hinweiszeilen, Kacheln, Kästen */
.lwp-line{padding:7px 11px;border-radius:0 var(--lwp-r) var(--lwp-r) 0;font-size:12.5px;margin-bottom:6px}
.lwp-warn,.lwp-diag,.lwp-ready,.lwp-cost{border-radius:0 var(--lwp-r) var(--lwp-r) 0;padding:8px 12px}
.lwp-chip{border-radius:10px;padding:0 8px}
.lwp-section-box{border-radius:var(--lwp-r)!important}
.lwp-empty{font-size:13px;opacity:.8;margin:14px 0}
.lwp-sub{font-size:12px;opacity:.7}
@media (prefers-reduced-motion:reduce){.lwp-tabs a{transition:none}}
@media (max-width:760px){.lwp-kpi{min-width:0;flex:1 1 40%}.lwp-tabs{padding:6px 8px 0}.lwp-scroll{padding:4px 8px 12px}}
/* Reiter Wachen: offene Punkte als Liste mit Bezeichnung links */
.lwp-details{font-size:12px;line-height:1.5}
.lwp-kv{display:grid;grid-template-columns:110px 1fr;gap:8px;padding:1px 0}
.lwp-kv b{font-weight:600;opacity:.75}
.lwp-kv-warn{margin-bottom:3px;padding:2px 8px;border-radius:6px;background:rgba(224,161,0,.12)}
/* Reiter Ausbaubar: Stufen-Balken (Strich = Planstufe), Kennzahlen in der Leiste */
.lwp-lvlbar{position:relative;height:5px;margin:4px 0 0 auto;width:110px;border-radius:3px;background:var(--lwp-soft);box-shadow:inset 0 0 0 1px var(--lwp-line)}
.lwp-lvlbar i{display:block;height:100%;border-radius:3px;background:var(--lwp-red)}
.lwp-lvlbar u{position:absolute;top:-3px;bottom:-3px;width:2px;margin-left:-1px;background:currentColor;opacity:.7;text-decoration:none}
.lwp-stat{display:inline-flex;align-items:baseline;gap:5px;padding:4px 10px;border-radius:var(--lwp-r);background:var(--lwp-soft);font-size:12px}
.lwp-stat b{font-size:14px}
.lwp-table tr.is-affordable td:first-child{box-shadow:inset 4px 0 var(--lwp-ok)}
@media (max-width:760px){.lwp-kv{grid-template-columns:1fr;gap:0}}
/* v0.43.2: Jeder Reiter steckt in EINEM scrollbaren Bereich (zentral im Gerüst) – kein Reiter kann das Scrollen mehr vergessen.
   Innen ist .lwp-scroll nur noch Abstand. Mindesthöhe: Ist der Kopf (Kennzahlen, Reiter, Hinweise) auf kleinen Bildschirmen
   sehr hoch, scrollt das ganze Fenster mit – so bleibt der Inhalt immer erreichbar. */
.lwp-modal{overflow:auto}
.lwp-modal>.lwp-tabpane{flex:1 1 auto;min-height:min(260px,55vh);overflow:auto;-webkit-overflow-scrolling:touch}
.lwp-modal>.lwp-tabpane .lwp-scroll{flex:none;overflow:visible}
.lwp-card.lwp-dark a{color:#8ab4ff}
.lwp-card.lwp-dark a:hover{color:#b3ceff}
.lwp-card.lwp-dark a[data-lwp-tab],.lwp-card.lwp-dark a[data-lwp-group]{color:#c9cdd3}
.lwp-card.lwp-dark a[data-lwp-group].is-active{color:#fff}
.lwp-card.lwp-dark a[data-lwp-tab].active,.lwp-card.lwp-dark .active>a[data-lwp-tab],.lwp-card.lwp-dark a[data-lwp-tab][aria-selected=true]{color:#fff}
.lwp-card.lwp-dark .btn:not(.btn-success):not(.btn-danger):not(.btn-primary){background:#2d3035;color:#e8e8e8;border-color:#4a4f57}
.lwp-card.lwp-dark .btn:not(.btn-success):not(.btn-danger):not(.btn-primary):hover{background:#383c42}
.lwp-card.lwp-dark .form-control,.lwp-card.lwp-dark select,.lwp-card.lwp-dark input[type=text],.lwp-card.lwp-dark input[type=number]{background:#24272b;color:#e8e8e8;border-color:#4a4f57}
.lwp-card.lwp-dark .lwp-danger{color:#ff8a8a}
/* Aufklappen: eigener Pfeil. Das Spiel setzt summary auf display:block, damit verschwindet der Pfeil des Browsers */
.lwp-card summary{list-style:none;cursor:pointer}
.lwp-card summary::-webkit-details-marker{display:none}
.lwp-card summary::before{content:'▸';display:inline-block;flex:none;width:1.15em;font-size:1.25em;line-height:.8;font-weight:700;color:var(--lwp-red)}
.lwp-card details[open]>summary::before{content:'▾'}
.lwp-card summary:focus-visible{outline:2px solid var(--lwp-red);outline-offset:1px}
.lwp-section:not([open]){margin:6px 0}
.lwp-section .lwp-section{margin:6px 0 10px}
.lwp-section .lwp-section>summary{font-size:13px;border-left-width:2px}
.lwp-section>summary .lwp-sub{font-weight:400}
.lwp-rowsec>summary{padding:1px 0}
.lwp-rowsec[open]>summary{margin-bottom:4px;opacity:.75}
.lwp-moneysec>summary{display:flex;gap:10px;padding:5px 0}
[data-lwp-sec^="feat-"] td:nth-child(1){width:96px}[data-lwp-sec^="feat-"] td:nth-child(2){width:34%}
.lwp-allsec{margin-left:auto;align-self:center;white-space:nowrap;padding-right:12px}
.lwp-card .lwp-usebar{display:inline-block;width:60px;height:7px;border-radius:4px;background:var(--lwp-soft);vertical-align:middle;position:relative;overflow:hidden;margin-right:4px}
.lwp-card .lwp-usebar::after{content:'';position:absolute;left:0;top:0;bottom:0;width:var(--p);background:var(--lwp-red)}
/* ===== v0.68.0 (Auswahl des Nutzers 25.12.2026: Übersicht D, Wachen D, Handy B) =====
   Rot steht nur noch für Probleme und den Kopf: Abschnitte, Pfeile und Balken sind neutral. */
.lwp-card{--lwp-mark:#c3c8ce;--lwp-arrow:#6b7178;--lwp-badbg:#fbdcdc;--lwp-warnbg:#fbedc2;--lwp-headbg:#f1f2f4;--lwp-open:#fbe0b0}
.lwp-card.lwp-dark{--lwp-mark:#5a616a;--lwp-arrow:#aab0b7;--lwp-badbg:#5a2629;--lwp-warnbg:#4d3f15;--lwp-headbg:#33383d;--lwp-open:#6b4d10}
.lwp-group-head,.lwp-section>summary,.lwp-tplgroup-head{border-left-color:var(--lwp-mark)}
.lwp-cost{border-left-color:var(--lwp-info)}
.lwp-card summary::before{color:var(--lwp-arrow)}
.lwp-card summary:focus-visible{outline-color:var(--lwp-info)}
.lwp-lvlbar i,.lwp-card .lwp-usebar::after{background:var(--lwp-info)}
/* ❔ ist ein weißes Zeichen: auf hellem Grund abdunkeln, sonst kaum zu sehen */
.lwp-card:not(.lwp-dark) .lwp-line.is-unk>.lwp-sym,.lwp-card:not(.lwp-dark) .lwp-ntile.is-unk span,.lwp-card:not(.lwp-dark) .lwp-box.is-unk>summary>span{filter:brightness(.5)}
.lwp-modal .lwp-tabpane select,.lwp-modal .lwp-tabpane input,.lwp-modal .lwp-tabpane textarea{max-width:100%}
/* Hinweise in einer Zeile */
.lwp-modal>.lwp-notice{flex:none;margin:8px 16px 0;border-radius:var(--lwp-r);background:rgba(224,161,0,.14);font-size:12.5px}
.lwp-notice>summary{padding:5px 12px}
.lwp-notice .lwp-warn,.lwp-notice .lwp-diag{margin:0 10px 8px;border-radius:var(--lwp-r);border-left:none}
/* Reiterzeile */
.lwp-navrow{flex:none;display:flex;border-bottom:1px solid var(--lwp-line)}
.lwp-navrow .lwp-tabs{border-bottom:none;flex:1 1 auto}
.lwp-tabs i{font-style:normal}
.lwp-tab-s,.lwp-headmore{display:none!important}
.lwp-headmenu{display:flex;gap:6px}
/* Unterreiter als zusammenhängende Leiste */
.lwp-subtabs{box-sizing:border-box;flex:none;align-self:flex-start;display:flex;gap:2px;max-width:calc(100% - 32px);margin:10px 16px 0;padding:3px;border-radius:9px;background:rgba(127,127,127,.15)}
.lwp-subtabs button{flex:none;padding:5px 13px;border:none;border-radius:7px;background:none;color:inherit;font:inherit;white-space:nowrap;cursor:pointer}
.lwp-subtabs button:hover{background:var(--lwp-hover)}
.lwp-subtabs button.is-active{background:var(--lwp-bg);font-weight:700;box-shadow:0 1px 3px rgba(0,0,0,.3)}
/* Kennzahlen der Wachen-Liste in einer Zeile */
.lwp-modal>.lwp-kpis{flex:none;gap:4px 22px;padding:10px 16px 0}
.lwp-modal>.lwp-kpis .lwp-kpi{flex:none;min-width:0;padding:0;background:none}
.lwp-modal>.lwp-kpis .lwp-kpi b{display:inline;font-size:15px;margin-right:4px;color:inherit}
.lwp-modal>.lwp-kpis .lwp-kpi span{font-size:13px;opacity:.85}
.lwp-ntiles{display:none}
/* Übersicht: vier Themenkästen */
.lwp-boxes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start;margin-top:10px}
.lwp-boxcol{display:grid;grid-template-columns:minmax(0,1fr);gap:14px}
.lwp-sub.lwp-cal-ok,.lwp-sub.lwp-cal-wip{opacity:1}.lwp-dark .lwp-cal-ok{color:#6fcf97}
.lwp-dark .lwp-subtabs button.is-active{background:#565d66;color:#fff}
.lwp-box{border:1px solid var(--lwp-line);border-radius:10px;overflow:hidden}
.lwp-card .lwp-box>summary{display:flex;align-items:center;gap:7px;padding:9px 14px;font-size:14px;background:var(--lwp-headbg)}
.lwp-box.is-bad>summary{background:var(--lwp-badbg)}.lwp-box.is-warn>summary{background:var(--lwp-warnbg)}
.lwp-box>summary em{margin-left:auto;font-style:normal;font-size:12.5px;text-align:right}
.lwp-box-body{padding:4px 14px 10px}
.lwp-box .lwp-line{margin:0;padding:7px 0;border-left:none;border-radius:0;border-bottom:1px solid var(--lwp-line);background:none;font-size:13px}
.lwp-box .lwp-line-text a b{font-weight:600}
.lwp-box-sub{margin:10px 0 0;font-size:12px;font-weight:700;opacity:.75}
.lwp-box-more{margin:7px 0 0}
.lwp-box .lwp-delta{display:inline;margin:0 0 0 4px}
.lwp-box .lwp-section{margin:8px 0 0}
.lwp-box .lwp-section>summary{font-size:13px;font-weight:600;border-left:none;padding:4px 0}
.lwp-box .lwp-group{margin-top:8px}
.lwp-box .lwp-group-head{margin:0;padding:0;border-left:none;font-size:12px;opacity:.75}
.lwp-box .lwp-row{padding:6px 0}
.lwp-box .lwp-empty{margin:8px 0}
.lwp-box table{display:block;overflow-x:auto}
/* Wachen: ein Feld je Bereich */
.lwp-mxtable .lwp-mx{text-align:center;padding-left:4px;padding-right:4px}
.lwp-mxtable .lwp-mxrow>td{border-bottom:none;padding-bottom:2px}
.lwp-mxtable .lwp-mxdet>td{padding-top:0;padding-bottom:8px}
.lwp-mxtable tbody tr:hover td{background:none}
.lwp-mx.is-open span{display:inline-block;min-width:26px;padding:1px 7px;border-radius:5px;background:var(--lwp-open);font-weight:700}
.lwp-mx.is-ok span{color:var(--lwp-ok);font-weight:700}.lwp-dark .lwp-mx.is-ok span{color:#6fcf97}
.lwp-mx.is-unk span{display:inline-block;min-width:26px;padding:1px 7px;border-radius:5px;background:rgba(127,127,127,.25);font-weight:700}
.lwp-mx.is-none span{opacity:.45}
.lwp-mxcost{font-weight:600}
.lwp-mxkey{margin:8px 0 0}
@media (max-width:900px){.lwp-boxes{grid-template-columns:minmax(0,1fr)}.lwp-boxcol{display:contents}[data-lwp-sec="kal"]{order:1}[data-lwp-sec="st-wachen"]{order:2}}
@media (max-width:760px){
/* Handy: volle Fläche, eine Kopfzeile, Reiter unten am Rand */
.lwp-card.lwp-modal{top:0;left:0;right:0;bottom:0;border-radius:0}
.lwp-modal .lwp-head{flex-wrap:nowrap;padding:8px 10px;position:relative}
.lwp-modal .lwp-title{font-size:15px}
.lwp-modal .lwp-head-money{flex:0 1 auto;order:0;margin:0 auto 0 4px;white-space:nowrap}
.lwp-modal .lwp-head-money .lwp-head-sub{display:none}
.lwp-modal .lwp-head-chips .btn{padding:4px 11px}
.lwp-headmore{display:inline-block!important}
.lwp-headmenu{display:none}
.lwp-head-chips.is-open .lwp-headmenu{display:flex;position:absolute;right:10px;top:100%;z-index:6;padding:8px;border-radius:0 0 8px 8px;background:var(--lwp-red);box-shadow:0 6px 14px rgba(0,0,0,.35)}
.lwp-modal>.lwp-notice{margin:8px 10px 0}
.lwp-modal>.lwp-notice:not([open])>summary .lwp-notice-text{display:none}
.lwp-navrow{display:contents}
.lwp-allsec{align-self:flex-end;margin:4px 0 0;padding-right:6px}
.lwp-modal .lwp-navrow .lwp-tabs{order:9;flex:none;position:sticky;bottom:0;z-index:5;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:0;padding:0 2px env(safe-area-inset-bottom,0);background:var(--lwp-bg);border-top:1px solid var(--lwp-mark)}
.lwp-modal .lwp-tabs a{padding:5px 0 7px;border-radius:0;border-bottom:none;border-top:3px solid transparent;text-align:center;font-size:10.5px;line-height:1.3;opacity:.85}
.lwp-modal .lwp-tabs a.is-active{border-top-color:var(--lwp-red)}
.lwp-tabs i{display:block;font-size:19px;line-height:1.35}
.lwp-tab-l{display:none}.lwp-tab-s{display:inline!important}
.lwp-subtabs{max-width:calc(100% - 20px);margin:8px 10px 0;overflow-x:auto;scrollbar-width:none}
.lwp-subtabs::-webkit-scrollbar{display:none}
.lwp-subtabs button{padding:7px 12px}
.lwp-modal>.lwp-kpis{gap:2px 14px;padding:8px 10px 0}
.lwp-ntiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}
.lwp-ntile{display:block;padding:8px 11px;border:1px solid var(--lwp-line);border-radius:8px;background:var(--lwp-headbg);color:inherit!important;text-decoration:none!important}
.lwp-ntile.is-bad{background:var(--lwp-badbg)}.lwp-ntile.is-warn{background:var(--lwp-warnbg)}
.lwp-ntile span{display:block;font-size:12px}.lwp-ntile b{display:block;font-size:18px;line-height:1.3}.lwp-ntile small{display:block;font-size:11.5px;opacity:.85}
.lwp-box .lwp-line:has([data-lwp-fact=crew]),.lwp-box .lwp-line:has([data-lwp-fact=train]),.lwp-box .lwp-line:has([data-lwp-fact=off]),.lwp-box .lwp-line:has([data-lwp-fact=aus]),.lwp-box .lwp-line:has([data-lwp-fact=plan]),.lwp-box .lwp-line:has([data-lwp-fact=warn]){display:none}
.lwp-box-body{padding:2px 10px 10px}
.lwp-box .lwp-line{flex-wrap:nowrap}
.lwp-box .lwp-line-act{margin-left:auto}
/* Wachen-Liste: je Wache ein Block, nur was offen ist als Schild mit Namen */
.lwp-mxtable,.lwp-mxtable tbody{display:block}.lwp-mxtable thead{display:none}
.lwp-mxtable .lwp-mxrow{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:flex-start;padding:10px 10px 2px}
.lwp-mxtable .lwp-mxrow>td{padding:0}
.lwp-mxtable .lwp-mxname{flex:1 1 calc(100% - 130px);min-width:0;max-width:calc(100% - 110px)}
.lwp-mxtable .lwp-mxcost{order:1;margin-left:auto}
.lwp-mxtable .lwp-mx{display:none}
.lwp-mxtable .lwp-mx.is-open,.lwp-mxtable .lwp-mx.is-unk{order:2;display:block;padding:1px 8px;border-radius:5px;background:var(--lwp-open);font-size:12px}
.lwp-mxtable .lwp-mx.is-open::before,.lwp-mxtable .lwp-mx.is-unk::before{content:attr(data-l) ' '}
.lwp-mxtable .lwp-mx.is-unk{background:rgba(127,127,127,.25)}
.lwp-mxtable .lwp-mx.is-open span,.lwp-mxtable .lwp-mx.is-unk span{min-width:0;padding:0;background:none}
.lwp-modal .lwp-table .lwp-right{white-space:normal}
.lwp-modal .lwp-table:not(.lwp-mxtable) th,.lwp-modal .lwp-table:not(.lwp-mxtable) td{padding:8px 5px}
.lwp-tplnew,.lwp-tplnew-form{flex-wrap:wrap;min-width:0;max-width:100%}
.lwp-modal .lwp-table .lwp-right .btn{margin:0 0 4px 4px}
.lwp-mxtable .lwp-mxdet{display:block;border-bottom:1px solid var(--lwp-line)}
.lwp-mxtable .lwp-mxdet>td:first-child{display:none}
.lwp-mxtable .lwp-mxdet>td{display:block;padding:2px 10px 10px;border:none}
.lwp-mxkey{display:none}
}
/* v0.69: Zellen im Einsatzfenster – Original-Knöpfe, Kurztext per ::before */
#lwp-cells{margin:6px 0;padding:6px 10px;border:1px solid rgba(128,128,128,.5);border-radius:4px;font-size:13px}
a.btn.lwp-cell{font-size:0;padding:4px 9px;margin:0 4px 4px 0}
a.btn.lwp-cell::before{content:attr(data-lwp);font-size:13px;line-height:1.4}
a.btn.lwp-cell:not(.is-best):not(.btn-danger){background:#fff;border-color:#bbb;color:#333;text-shadow:none}
a.btn.lwp-cell:not(.is-best):not(.btn-danger):hover,a.btn.lwp-cell:not(.is-best):not(.btn-danger):focus{background:#e8e8e8}
a.btn.lwp-cell.is-best::before{font-weight:700}
.lwp-cells .prison-select{display:inline}
.lwp-cells[data-lwp-mode="shut"] .prison-select,.lwp-cells[data-lwp-mode="top"] a.lwp-cell:not(.is-top){display:none}
.lwp-cellmore{margin-bottom:4px}
@media (max-width:760px){
.lwp-cells[data-lwp-mode="top"] a.lwp-cell.is-top,.lwp-cells[data-lwp-mode="all"] a.lwp-cell{display:block;text-align:left;padding:9px 12px;margin:0 0 6px}
.lwp-cellmore{padding:7px 12px}
}
/* v0.71: Startmeldung; Handy: Knopf in der Kopfzeile, Meldung klappt darunter auf */
#lwp-notice{position:fixed;right:16px;bottom:16px;width:min(440px,calc(100vw - 32px));z-index:9990;margin:0}
#lwp-mob{display:flex;flex:none;margin:0 8px 0 4px;border-radius:5px;overflow:hidden;background:#fff}
#lwp-mob button{min-width:38px;height:36px;padding:0 8px;border:0;background:#fff;color:#a01818;font-size:17px;font-weight:700;line-height:36px}
#lwp-mob button[hidden]{display:none}
#lwp-mob button+button{border-left:1px solid #c9a0a0;font-size:14px}
#lwp-mob button[aria-expanded="true"]{background:#f3d9d9}
@media (max-width:991px){
#lwp-notice.in-head{display:none;top:var(--lwp-top,60px);bottom:auto;left:8px;right:8px;width:auto;max-height:calc(100vh - var(--lwp-top,60px) - var(--lwp-foot,8px));max-height:calc(100dvh - var(--lwp-top,60px) - var(--lwp-foot,8px));overflow:hidden}
#lwp-notice.in-head.is-shown{display:flex;flex-direction:column}
#lwp-notice.in-head>*{flex:none}
#lwp-notice.in-head .lwp-body{display:block!important;flex:0 1 auto;min-height:0;max-height:none!important}
#lwp-notice.in-head .lwp-head{flex-wrap:wrap;position:relative;padding-right:52px}
#lwp-notice.in-head .lwp-head-chips{flex-wrap:wrap}
#lwp-notice.in-head .lwp-caret{display:none}
#lwp-notice.in-head [data-lwp-nclose]{position:absolute;right:8px;top:6px;min-width:36px;min-height:34px;font-size:15px}
}
`;

    function injectStyles() {
        if (document.getElementById('lwp-style')) return;
        const s = document.createElement('style');
        s.id = 'lwp-style';
        s.textContent = CSS;
        document.head.appendChild(s);
    }

    // Dunkler Spielmodus: Hintergrundhelligkeit des Body messen
    function applyTheme(el) {
        const m = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g);
        if (!m) return;
        const [r, g, b] = m.map(Number);
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        el.classList.toggle('lwp-dark', m.length < 4 || Number(m[3]) > 0 ? lum < 0.4 : false);
    }

    // ---------------------------------------------------------------
    // Position: breite Fenster → rechts in die freie Fläche, sonst unter die Überschrift
    // ---------------------------------------------------------------
    const RIGHT_MIN_WIDTH = 1500; // ab dieser Fensterbreite ist rechts genug Platz
    const RIGHT_PANEL_WIDTH = 440;

    function placePanel(root, anchor) {
        if (window.innerWidth >= RIGHT_MIN_WIDTH) {
            const top = anchor
                ? anchor.getBoundingClientRect().bottom + window.scrollY + 10
                : 80;
            root.style.cssText = `position:absolute;top:${top}px;right:30px;width:${RIGHT_PANEL_WIDTH}px;z-index:10;margin:0;`;
        } else {
            root.style.cssText = 'margin-top:10px;clear:both;display:block;width:100%;';
        }
    }

    async function init() {
        injectStyles();
        const root = document.createElement('div');
        root.className = 'lwp-card';
        root.id = 'lwp-panel';
        applyTheme(root);
        root.innerHTML = '<div class="lwp-head"><span class="lwp-title">Wachenplaner</span><span class="lwp-head-chips">lädt …</span></div><div class="lwp-stripe"></div>';

        // Unter die Überschrift der Wache setzen, sonst oben in den Inhalt
        const anchor = document.querySelector('h1');
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(root, anchor.nextSibling);
        else document.body.prepend(root);

        placePanel(root, anchor);
        window.addEventListener('resize', () => placePanel(root, anchor));

        try {
            const [catalog, building, vehicles] = await Promise.all([loadCatalog(), loadBuilding(), loadVehicles()]);
            state.catalog = catalog;
            state.building = building;
            state.vehicles = vehicles;
            await ensureLimits(sampleVehiclesByType(vehicles), catalog);
            state.store = loadStore();
            state.plan = getPlan(state.store);

            // Schulen bekommen statt des Wachenplans den Ausbildungsbedarf aller Wachen
            if ((catalog.buildings[building.building_type] || {}).school !== undefined) {
                initSchool(root);
                return;
            }

            // Ausbildungsstand nur laden, wenn der Wachentyp Lehrgänge kennt
            state.train = trainingsForType(catalog, building.building_type).length
                ? await fetchTrainingCounts(BUILDING_ID).catch(() => null)
                : null;
            checkApiShapes(building, vehicles);
            render(root);
            bindEvents(root);
            highlightExtensionFromHash();
            enhanceVehicleTable(catalog, vehicles).catch(() => null);
        } catch (e) {
            console.error('[Wachenplaner]', e);
            root.innerHTML = `<div class="lwp-head"><span class="lwp-title">Wachenplaner</span></div><div class="lwp-stripe"></div>
                <div class="lwp-body"><div class="lwp-diag">Die Daten der Wache konnten nicht geladen werden (${esc(e.message)}). Lade die Seite neu; bleibt der Fehler, hat sich vermutlich etwas im Spiel geändert.</div></div>`;
        }
    }

    // ---------------------------------------------------------------
    // Schule: Ausbildungsbedarf für den gewählten Lehrgang + Personal vorauswählen.
    // Das Script hakt nur Kästchen an – „Ausbilden“ klickt der Spieler selbst.
    // ---------------------------------------------------------------
    // In der Schule zählt jede Minute: wer gerade angemeldet wurde, muss sofort mitzählen
    const TRAIN_FRESH = 5 * 60 * 1000;
    const SEATS_PER_ROOM = 10;
    const SCHOOL_UNTRAINED_KEY = 'lwp_school_untrained';
    const school = { buildings: [], vehByBuilding: {}, needs: [], extra: null, busy: false, msg: '', onlyUntrained: GM_getValue(SCHOOL_UNTRAINED_KEY, true) };

    // Hat die Person schon irgendeine Ausbildung? Die Auswahlbox trägt pro Lehrgang ein Attribut "true"/"false".
    let allTrainingKeys = null;
    function hasAnyTraining(cb) {
        if (!allTrainingKeys) allTrainingKeys = Object.values(state.catalog.schoolings || {}).flat().map((s) => s.key);
        return allTrainingKeys.some((k) => cb.getAttribute(k) === 'true');
    }

    // Passende Personen einer Wache für einen Lehrgang, ungebundene zuerst
    // need.has (Doppelausbildung): nur Leute MIT dieser Ausbildung, die auf need.veh sitzen zuerst
    function schoolCandidates(bid, key, need = null) {
        const boundTo = (cb) => {
            const tr = cb.closest('tr');
            return tr && tr.cells[3] ? tr.cells[3].textContent.trim() : '';
        };
        const isBound = (cb) => !!boundTo(cb);
        if (need && need.has) {
            const onVeh = (cb) => (boundTo(cb) === need.veh ? 0 : isBound(cb) ? 2 : 1);
            return stationBoxes(bid)
                .filter((cb) => cb.getAttribute(key) === 'false' && cb.getAttribute(need.has) === 'true' && !cb.disabled && !cb.checked)
                .sort((a, b) => onVeh(a) - onVeh(b));
        }
        return stationBoxes(bid)
            .filter((cb) => cb.getAttribute(key) === 'false' && !cb.disabled && !cb.checked)
            .filter((cb) => !school.onlyUntrained || !hasAnyTraining(cb))
            .sort((a, b) => Number(isBound(a)) - Number(isBound(b)));
    }

    const selectedCourseKey = () => {
        const sel = document.querySelector('select[name="education_select"]');
        return sel && sel.value ? sel.value.split(':')[0] : '';
    };

    function schoolCapacityLeft() {
        // Das Spiel führt selbst einen Zähler freier Plätze – den bevorzugt nutzen
        const free = document.getElementById('schooling_free');
        if (free && free.textContent.trim() !== '' && !Number.isNaN(Number(free.textContent.trim()))) {
            return Number(free.textContent.trim());
        }
        const rooms = Number((document.querySelector('select[name="building_rooms_use"]') || {}).value) || 1;
        const checked = document.querySelectorAll('input.schooling_checkbox:checked').length;
        return rooms * SEATS_PER_ROOM - checked;
    }

    const stationBoxes = (bid) => [...document.querySelectorAll(`input.schooling_checkbox[building_id="${bid}"]`)];

    // Bedarf aller Wachen für einen Lehrgang; lädt fehlende/alte Ausbildungsstände nach
    async function computeSchoolNeeds(key, root) {
        const store = loadStore();
        // Soll je Wache = geplante Anzahl oder – falls höher – was die Fahrzeuge für volle Besetzung brauchen
        // Dazu: Fahrzeuge, die für nicht einsatzbereite Erweiterungen erst noch gekauft werden müssen –
        // ohne ausgebildetes Personal wäre der Kauf sinnlos.
        const relevant = school.buildings
            .map((b) => {
                const vs = school.vehByBuilding[b.id] || [];
                const eff = effectivePlan(Object.assign(emptyPlan(), store.buildings[b.id] || {}), store);
                const fromVehicles = crewDemand(eff, vs, state.catalog).trainings[key] || 0;
                const extNeeds = extensionVehicleNeeds(b, vs, state.catalog).filter((x) => x.trainings[key]);
                const fromExt = extNeeds.reduce((s, x) => s + x.trainings[key], 0);
                const planned = Number(eff.trainings[key]) || 0;
                const reasons = [];
                if (fromVehicles) reasons.push(`vorhandene/geplante Fahrzeuge: ${fromVehicles}`);
                extNeeds.forEach((x) => reasons.push(`${x.ext}, Fahrzeug fehlt noch: ${x.trainings[key]}`));
                if (planned > fromVehicles + fromExt) reasons.push(`Plan: ${planned}`);
                return { b, eff, soll: Math.max(planned, fromVehicles + fromExt), reasons };
            })
            .filter((x) => x.soll > 0);
        let cache = loadTrainCache();
        const stale = relevant.filter((x) => !cache[x.b.id] || Date.now() - cache[x.b.id].ts > TRAIN_FRESH);
        let i = 0;
        for (const x of stale) {
            i++;
            root.querySelector('[data-lwp-schoolbody]').innerHTML = `<p class="text-muted">Ausbildungsstand wird geladen … ${i}/${stale.length}</p>`;
            try { await fetchTrainingCounts(x.b.id); } catch (e) { console.warn('[Wachenplaner]', e); }
            await new Promise((r) => setTimeout(r, 250));
        }
        cache = loadTrainCache();
        // Doppelausbildung aus der Übersicht (#…&lwp-st=…&lwp-n=…&lwp-has=…): Leute, die schon eine Ausbildung haben, zusätzlich ausbilden
        const ex = school.extra && school.extra.key === key ? school.extra : null;
        const exB = ex ? school.buildings.find((b) => String(b.id) === String(ex.st)) : null;
        const exRow = exB ? (() => {
            const kursBound = ((((cache[exB.id] || {}).bound || {})[ex.veh] || {}).kurs || {})[key] || 0;
            return { pickId: `x${exB.id}`, b: exB, soll: ex.n, ist: 0, inKurs: kursBound, has: ex.has, veh: ex.veh,
                reasons: [`Doppelausbildung für den AAO-Zug: Leute von ${ex.veh} (haben ${trainingCaption(state.catalog, ex.has, state.catalog.buildings[exB.building_type])})`],
                missing: Math.max(0, ex.n - kursBound) };
        })() : null;
        return [...(exRow && exRow.missing ? [exRow] : []), ...relevant.map((x) => {
            const soll = x.soll;
            const ist = (cache[x.b.id] && cache[x.b.id].counts[key]) || 0;
            const inKurs = (cache[x.b.id] && (cache[x.b.id].inTraining || {})[key]) || 0;
            return { b: x.b, soll, ist, inKurs, reasons: x.reasons, missing: Math.max(0, soll - ist - inKurs) };
        }).filter((n) => n.missing > 0)
            .sort((a, b) => b.missing - a.missing || String(a.b.caption).localeCompare(String(b.b.caption), 'de'))];
    }

    function renderSchool(root) {
        const key = selectedCourseKey();
        const body = root.querySelector('[data-lwp-schoolbody]');
        if (!key) { body.innerHTML = '<p class="lwp-empty">Wähle oben einen Lehrgang aus. Dann siehst du hier, welche Wachen dafür Leute brauchen.</p>'; return; }
        const caption = trainingCaption(state.catalog, key, state.catalog.buildings[state.building.building_type]);
        if (!school.needs.length) {
            body.innerHTML = `<p class="lwp-empty">Für „${esc(caption)}“ braucht gerade keine Wache Leute. Du kannst trotzdem alle freien Plätze füllen.</p>
                <div class="lwp-kpis" style="padding:0 0 4px"><div class="lwp-kpi"><b data-lwp-seats>${schoolCapacityLeft()}</b><span>freie Plätze</span></div></div>
                ${schoolControls()}${school.msg}`;
            return;
        }
        const total = school.needs.reduce((s, n) => s + n.missing, 0);
        body.innerHTML = `
            <div class="lwp-kpis" style="padding:0 0 6px">
                <div class="lwp-kpi"><b>${total}</b><span>Personen fehlen</span></div>
                <div class="lwp-kpi"><b>${school.needs.length}</b><span>Wachen</span></div>
                <div class="lwp-kpi"><b data-lwp-seats>${schoolCapacityLeft()}</b><span>freie Plätze</span></div>
            </div>
            <table class="lwp-table">
                <thead><tr><th>Wache</th><th>Wofür</th><th class="lwp-right">Soll</th><th class="lwp-right">Hat</th><th class="lwp-right">Im Lehrgang</th><th class="lwp-right">Fehlt</th><th></th></tr></thead>
                <tbody>${school.needs.map((n) => `<tr>
                    <td>${esc(n.b.caption)}</td><td class="lwp-sub">${(n.reasons || []).map(esc).join('<br>')}</td><td class="lwp-right">${n.soll}</td><td class="lwp-right">${n.ist}</td><td class="lwp-right">${n.inKurs || '–'}</td><td class="lwp-right"><b>${n.missing}</b></td>
                    <td class="lwp-right"><button class="btn btn-default btn-xs" data-lwp-pick="${n.pickId || n.b.id}" ${school.busy ? 'disabled' : ''}>Auswählen</button></td></tr>`).join('')}
                </tbody></table>
            <div class="lwp-foot">
                <button class="btn btn-danger btn-sm" data-lwp-pickall ${school.busy ? 'disabled' : ''}>Bedarf auffüllen, bis die Plätze voll sind</button>
            </div>
            ${schoolControls()}
            <p class="lwp-sub" style="margin-top:6px">Angehakt werden nur Leute ohne „${esc(caption)}“${school.onlyUntrained ? ' und ohne jede andere Ausbildung' : ''}, ungebundene zuerst${school.needs.some((n) => n.has) ? ' – bei der Doppelausbildung dagegen nur Leute, die die andere Ausbildung schon haben, zuerst die vom genannten Fahrzeug' : ''}. „Ausbilden“ klickst du selbst.
                Wer gerade im Lehrgang ist, zählt schon mit.</p>
            ${school.msg}`;
    }

    // Wache in der Schulliste aufklappen (lädt das Personal per Spiel-Funktion) und warten
    async function openStationPanel(bid) {
        if (stationBoxes(bid).length) return true;
        const heading = document.querySelector(`.personal-select-heading[building_id="${bid}"]`);
        if (!heading) return false;
        heading.click();
        for (let i = 0; i < 75; i++) {
            await new Promise((r) => setTimeout(r, 200));
            if (stationBoxes(bid).length) return true;
        }
        return false;
    }

    // Wählt bis zu n passende Personen einer Wache aus. Liefert Anzahl ausgewählter.
    async function pickForStation(need, key) {
        if (!(await openStationPanel(need.b.id))) return { picked: 0, error: `${need.b.caption}: nicht in der Liste dieser Schule` };
        const boxes = stationBoxes(need.b.id);
        const already = boxes.filter((cb) => cb.checked && cb.getAttribute(key) === 'false' && (!need.has || cb.getAttribute(need.has) === 'true')).length;
        const candidates = schoolCandidates(need.b.id, key, need);
        const n = Math.min(need.missing - already, schoolCapacityLeft(), candidates.length);
        for (let i = 0; i < n; i++) candidates[i].click(); // Klick, damit die Spielzähler mitlaufen
        let note = '';
        if (candidates.length < need.missing - already) {
            note = ` (nur ${candidates.length} ${need.has ? `mit ${trainingCaption(state.catalog, need.has, state.catalog.buildings[need.b.building_type])}` : school.onlyUntrained ? 'ohne jede Ausbildung' : 'ohne diese Ausbildung'} vorhanden)`;
        }
        return { picked: Math.max(0, n), note };
    }

    // Alle freien Plätze füllen: erst Wachen mit Bedarf, dann alle übrigen Wachen der Schulliste
    async function fillAllSeats(root) {
        const key = selectedCourseKey();
        if (!key) return;
        school.busy = true;
        renderSchool(root);
        const order = [
            ...school.needs.map((n) => String(n.b.id)),
            ...[...document.querySelectorAll('.personal-select-heading[building_id]')].map((h) => h.getAttribute('building_id')),
        ].filter((id, i, a) => a.indexOf(id) === i);
        const lines = [];
        let total = 0;
        for (const bid of order) {
            if (schoolCapacityLeft() <= 0) break;
            if (!(await openStationPanel(bid))) continue;
            const cands = schoolCandidates(bid, key);
            const n = Math.min(schoolCapacityLeft(), cands.length);
            for (let i = 0; i < n; i++) cands[i].click();
            await new Promise((r) => setTimeout(r, 300)); // Spielzähler „frei“ nachziehen lassen
            if (n) {
                total += n;
                const b = school.buildings.find((x) => String(x.id) === bid);
                lines.push(`${b ? b.caption : bid}: ${n} ausgewählt`);
            }
        }
        school.busy = false;
        school.msg = `<div class="lwp-diag" style="margin:8px 0 0">${total ? lines.map(esc).join('<br>') : 'Niemand Passendes gefunden.'}
            ${schoolCapacityLeft() > 0 ? `<br>Noch ${schoolCapacityLeft()} Plätze frei: ${school.onlyUntrained ? 'Es gibt nicht mehr Personal ohne jede Ausbildung.' : 'Es gibt nicht mehr passendes Personal.'}` : ''}
            <br><b>Jetzt prüfen und „Ausbilden“ klicken.</b></div>`;
        renderSchool(root);
    }

    function schoolControls() {
        return `<div class="lwp-foot" style="margin-top:8px">
            <label style="font-weight:normal;margin:0"><input type="checkbox" data-lwp-untrained ${school.onlyUntrained ? 'checked' : ''}> Nur Personal ohne jede Ausbildung</label>
            <button class="btn btn-default btn-sm" data-lwp-fillall ${school.busy ? 'disabled' : ''} style="margin-left:auto">Alle freien Plätze füllen</button>
        </div>`;
    }

    async function runPick(root, ids) {
        const key = selectedCourseKey();
        school.busy = true;
        renderSchool(root);
        const lines = [];
        for (const id of ids) {
            if (schoolCapacityLeft() <= 0) { lines.push('Alle Plätze belegt.'); break; }
            const need = school.needs.find((n) => String(n.pickId || n.b.id) === String(id));
            if (!need) continue;
            const r = await pickForStation(need, key);
            await new Promise((res) => setTimeout(res, 300)); // Spielzähler „frei“ nachziehen lassen
            lines.push(r.error ? r.error : `${need.b.caption}: ${r.picked} ausgewählt${r.note || ''}`);
        }
        school.busy = false;
        school.msg = `<div class="lwp-diag" style="margin:8px 0 0">${lines.map(esc).join('<br>')}<br><b>Jetzt prüfen und „Ausbilden“ klicken.</b></div>`;
        renderSchool(root);
    }

    // Schneller Lehrgangswechsel: nur das Ergebnis der letzten Anfrage zählt
    let schoolRefreshSeq = 0;
    async function refreshSchool(root) {
        const seq = ++schoolRefreshSeq;
        const key = selectedCourseKey();
        school.msg = '';
        const needs = key ? await computeSchoolNeeds(key, root) : [];
        if (seq !== schoolRefreshSeq || key !== selectedCourseKey()) return;
        school.needs = needs;
        renderSchool(root);
    }

    // Aus der Übersicht „Zur Schule“ (#lwp-course=key): Lehrgang nur in der Auswahl vorbelegen.
    // Kein Start, keine Teilnehmer – das bleibt ein Klick des Spielers.
    function preselectCourse() {
        const m = location.hash.match(/^#lwp-course=([\w-]+)/);
        const sel = document.querySelector('select[name="education_select"]');
        if (!m || !sel) return;
        const hp = (k) => { const x = location.hash.match(new RegExp(`[#&]${k}=([^&]*)`)); return x ? decodeURIComponent(x[1]) : null; };
        school.extra = hp('lwp-st') && hp('lwp-has') ? { key: m[1], st: hp('lwp-st'), n: Number(hp('lwp-n')) || 0, has: hp('lwp-has'), veh: hp('lwp-veh') || '' } : null;
        const opt = [...sel.options].find((o) => o.value.split(':')[0] === m[1]);
        if (!opt) { pageNote(`📋 Der Lehrgang „${esc(trainingCaption(state.catalog, m[1]))}“ wird an dieser Schule nicht angeboten.`); return; }
        if (sel.value !== opt.value) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        pageNote(`📋 Lehrgang <b>${esc(opt.textContent.trim())}</b> vorausgewählt. Teilnehmer und Start wählst du selbst – der Planer hilft rechts.`);
    }

    async function initSchool(root) {
        root.innerHTML = `
            <div class="lwp-head"><span class="lwp-title">Ausbildungsbedarf</span><span class="lwp-head-chips">🎓</span></div>
            <div class="lwp-stripe"></div>
            <div class="lwp-body" data-lwp-schoolbody><p class="lwp-empty">lädt …</p></div>`;
        try {
            const [buildings, vehicles] = await Promise.all([gameList('/api/buildings'), gameList('/api/vehicles')]);
            // Nur Wachen, die in DIESE Schule dürfen. Derselbe Lehrgangsschlüssel kann an mehreren Schulen
            // vorkommen (z. B. gw_wasserrettung: Feuerwehr-, Rettungs- und THW-Schule).
            // Maßgeblich ist die Wachenliste der Schulseite; fehlt sie, der Katalog (Wachentyp → schools).
            const onPage = new Set([...document.querySelectorAll('.personal-select-heading[building_id]')].map((h) => String(h.getAttribute('building_id'))));
            const schoolType = Number(state.building.building_type);
            school.buildings = buildings.filter((b) => (onPage.size
                ? onPage.has(String(b.id))
                : ((state.catalog.buildings[b.building_type] || {}).schools || []).map(Number).includes(schoolType)));
            school.vehByBuilding = {};
            for (const v of vehicles) (school.vehByBuilding[v.building_id] = school.vehByBuilding[v.building_id] || []).push(v);
        } catch (e) {
            root.querySelector('[data-lwp-schoolbody]').innerHTML = `<div class="lwp-diag">Die Wachen konnten nicht geladen werden (${esc(e.message)}). Lade die Seite neu.</div>`;
            return;
        }
        if (!document.querySelector('select[name="education_select"]')) {
            diag('Schulseite: Die Lehrgangsauswahl wurde nicht gefunden – Vorauswahl funktioniert evtl. nicht.');
            root.querySelector('[data-lwp-schoolbody]').insertAdjacentHTML('afterbegin', diagHtml());
        }
        preselectCourse();
        await refreshSchool(root);

        const course = document.querySelector('select[name="education_select"]');
        if (course) course.addEventListener('change', () => refreshSchool(root));
        // Freie Plätze aktuell halten, wenn Räume oder Häkchen geändert werden
        document.addEventListener('change', (ev) => {
            if (ev.target.matches('[data-lwp-untrained]')) {
                school.onlyUntrained = ev.target.checked;
                GM_setValue(SCHOOL_UNTRAINED_KEY, school.onlyUntrained);
                renderSchool(root);
                return;
            }
            if (ev.target.matches('input.schooling_checkbox, select[name="building_rooms_use"]')) {
                const seats = root.querySelector('[data-lwp-seats]');
                if (seats) seats.textContent = schoolCapacityLeft();
            }
        });
        root.addEventListener('click', (ev) => {
            const one = ev.target.closest('[data-lwp-pick]');
            if (one) { ev.preventDefault(); runPick(root, [one.dataset.lwpPick]); return; }
            if (ev.target.closest('[data-lwp-pickall]')) { ev.preventDefault(); runPick(root, school.needs.map((n) => n.pickId || n.b.id)); return; }
            if (ev.target.closest('[data-lwp-fillall]')) { ev.preventDefault(); fillAllSeats(root); }
        });
    }

    // ---------------------------------------------------------------
    // Gesamtübersicht (Hauptseite): Reiter „Wachen“ und „Vorlagen“
    // ---------------------------------------------------------------
    const ov = {
        el: null,
        tab: 'start',
        store: null,
        catalog: null,
        buildings: [],
        vehByBuilding: {},
        entries: [],
        selected: new Set(),
        editTpl: null, // Vorlage, die gerade bearbeitet wird (Kopie)
        credits: null, // Kontostand (Credits) aus /api/credits
        filter: { text: '', type: '', onlyOpen: true, showUnplanned: false, onlyProblems: false },
    };

    // Handy (v0.71.0, Variante B): 📋 und Zahl der Startmeldung in der Kopfzeile zwischen Coins und ☰ – unten bleibt die Leiste des
    // Spiels (#navbar-mobile-footer) frei. Im Spiel geprüft 26.12.2026: Kopfzeile = Elternelement von button#main-navbar-toggle,
    // sichtbar unter 992 px Breite (hidden-md). Rückgabe false, wenn es sie nicht gibt.
    function addMobileEntry() {
        const toggle = document.getElementById('main-navbar-toggle');
        if (!toggle || !toggle.closest('.hidden-md')) return false;
        if (document.getElementById('lwp-mob')) return true;
        injectStyles();
        const box = document.createElement('div');
        box.id = 'lwp-mob';
        box.innerHTML = '<button type="button" data-lwp-mob="plan" aria-label="Wachenplaner öffnen">📋</button><button type="button" data-lwp-mob="notice" aria-label="Meldung zeigen" aria-expanded="false" hidden></button>';
        box.addEventListener('click', (e) => {
            const b = e.target.closest('[data-lwp-mob]');
            if (!b) return;
            e.preventDefault();
            e.stopPropagation(); // Menü des Spiels nicht mit auf-/zuklappen
            if (b.dataset.lwpMob === 'plan') { showMobileNotice(false); openOverview(); } else showMobileNotice();
        });
        toggle.before(box);
        return true;
    }
    const mobileHead = () => { const b = document.getElementById('lwp-mob'); return b && b.offsetParent ? b : null; };

    function addMenuEntry() {
        const mobile = addMobileEntry();
        const a = document.createElement('a');
        a.href = '#';
        a.textContent = '📋 Wachenplaner';
        a.addEventListener('click', (e) => { e.preventDefault(); openOverview(); });

        const nav = document.querySelector('#navbar-main-collapse ul.navbar-right')
            || document.querySelector('#navbar-main-collapse ul.nav')
            || document.querySelector('ul.navbar-nav');
        // Schwebender Knopf unten links – wenn die Navigation fehlt oder der Eintrag darin nicht zu sehen ist
        // (Handy: volle Kopfleiste bricht um, der Eintrag rutscht unsichtbar hinter die Karte)
        const floating = () => {
            if (document.getElementById('lwp-menu-float')) return;
            const f = a.cloneNode(true);
            f.id = 'lwp-menu-float';
            f.className = 'btn btn-danger btn-sm';
            f.style.cssText = `position:fixed;bottom:${document.getElementById('navbar-mobile-footer') ? 70 : 15}px;left:15px;z-index:9999;box-shadow:0 2px 6px rgba(0,0,0,.4)`;
            f.addEventListener('click', (e) => { e.preventDefault(); openOverview(); });
            document.body.appendChild(f);
        };
        if (!nav) { floating(); return; }
        const li = document.createElement('li');
        li.appendChild(a);
        nav.insertBefore(li, nav.firstChild);
        setTimeout(() => {
            const r = a.getBoundingClientRect();
            const bar = (nav.closest('nav, .navbar') || nav).getBoundingClientRect();
            const hidden = !r.width || !r.height || r.bottom > bar.bottom + 2 || r.right > window.innerWidth;
            if (mobile && window.innerWidth < 992) return; // 📋 steht schon in der Kopfzeile
            if (hidden || window.innerWidth < 992) floating();
        }, 1500);
    }

    async function loadOverviewData(fresh = false) {
        const [catalog, buildings, vehicles, credits] = await Promise.all([
            loadCatalog(), gameList('/api/buildings', { fresh }), gameList('/api/vehicles', { fresh }),
            gameJson('/api/credits').catch(() => null),
        ]);
        ov.catalog = catalog;
        ov.buildings = buildings;
        // Nur den Kontostand übernehmen, keine weiteren Kontodaten
        ov.credits = credits && credits.credits_user_current !== undefined ? Number(credits.credits_user_current) : null;
        if (credits) selfCheck('api-credits', ov.credits !== null, 'Kontostand nicht gefunden.');
        checkApiShapes(buildings[0], vehicles);
        // Grenzen für alle eigenen umrüstbaren Fahrzeugtypen (je ein Fahrzeug, max. einmal pro Woche)
        await ensureLimits(sampleVehiclesByType(vehicles), catalog);
        // AAO-Liste (1 Std. gemerkt): Besatzung prüft, ob die AAO eines Anhängers genug Ausgebildete mitbringt
        try { await aaoListCached(); } catch (e) { console.warn('[Wachenplaner] AAO-Liste', e); }
        ov.vehByBuilding = {};
        for (const v of vehicles) (ov.vehByBuilding[v.building_id] = ov.vehByBuilding[v.building_id] || []).push(v);
        ov.fms6 = trackFms6(vehicles);
        ov.store = loadStore();
        try { cleanupStorage(buildings, vehicles); } catch (e) { console.warn('[Wachenplaner] Aufräumen', e); }
        ov.calEvents = null; // Kalender beim nächsten Öffnen des Reiters neu laden
        computeEntries();
    }

    const computeEntries = () => withHold(computeEntriesNow);
    function computeEntriesNow() {
        ov.train = loadTrainCache();
        ov.entries = ov.buildings.map((b) => {
            const saved = ov.store.buildings[b.id];
            const eff = effectivePlan(Object.assign(emptyPlan(), saved || {}), ov.store);
            // Fahrzeugbedarf nur bei geplanten Wachen – sonst stünden bei 100+ Gebäuden lange Listen ohne Auftrag
            const rows = compare(eff, b, ov.vehByBuilding[b.id] || [], ov.catalog, ov.train[b.id] || null, { derived: !!saved });
            const steps = planSteps(eff, b, ov.vehByBuilding[b.id] || [], ov.catalog, rows);
            const cost = planCost(eff, b, ov.vehByBuilding[b.id] || [], ov.catalog, rows);
            return {
                b,
                typeCaption: typeCaption(ov.catalog, b.building_type),
                template: eff.template,
                hasPlan: !!saved && rows.length > 0,
                // Geplante Ausbildungen oder Ausbildungsbedarf der Fahrzeuge
                needsTraining: rows.some((r) => r.group === 'Ausbildungen'),
                open: rows.filter((r) => !r.done),
                openN: openCount(rows),
                groups: groupCounts(rows),
                warns: buildingWarnings(b, ov.catalog, ov.vehByBuilding[b.id] || [], ov.train[b.id] || null),
                steps,
                cost,
            };
        });
    }

    // Ausbildungsstand aller Wachen mit geplanten Ausbildungen nacheinander laden (nur GET)
    async function loadAllTrainings(btn) {
        // Auch Wachen mit Hinweisen: deren Gründe (fehlende Ausbildung) brauchen die Personalliste
        const ids = ov.entries.filter((e) => e.needsTraining || e.warns.length).map((e) => e.b.id);
        if (!ids.length) { alert('Keine Wache braucht den Ausbildungsstand: weder geplante Ausbildungen noch Hinweise.'); return; }
        btn.disabled = true;
        const summary = ov.el.querySelector('[data-lwp-ovsummary]');
        let i = 0;
        for (const id of ids) {
            i++;
            summary.textContent = `Ausbildungsstand wird geladen … ${i}/${ids.length}`;
            try { await fetchTrainingCounts(id); } catch (e) { console.warn('[Wachenplaner] Personal nicht lesbar', id, e); }
            await new Promise((r) => setTimeout(r, 250)); // Spielserver schonen
        }
        computeEntries();
        renderOverview();
    }

    function saveOverviewStore() {
        saveStore(ov.store);
        computeEntries();
    }

    function filteredEntries() {
        const f = ov.filter;
        const text = f.text.trim().toLowerCase();
        return ov.entries
            // „nur Probleme“ zeigt alle Wachen mit Hinweisen, egal ob geplant
            .filter((e) => (f.onlyProblems ? e.warns.length > 0 : (f.showUnplanned || e.hasPlan)))
            .filter((e) => f.onlyProblems || !f.onlyOpen || !e.hasPlan || e.open.length > 0)
            .filter((e) => !f.type || String(e.b.building_type) === f.type)
            .filter((e) => !text || String(e.b.caption).toLowerCase().includes(text))
            .sort((a, b) => b.openN - a.openN
                || String(a.b.caption).localeCompare(String(b.b.caption), 'de'));
    }

    // ---------- Reiter „Wachen“ ----------
    // Offene Punkte kompakt: eine Zeile pro Gruppe; nicht geladene Ausbildungen als ein Hinweis
    function groupedOpen(open) {
        const lines = [];
        const byGroup = new Map();
        let unknown = 0;
        for (const r of open) {
            if (r.unknown) { unknown++; continue; }
            const g = r.group === 'To-dos' ? 'To-do' : r.group;
            if (!byGroup.has(g)) byGroup.set(g, []);
            const label = r.label.replace(/ \(für die Fahrzeuge\)$/, '');
            const status = r.status && r.group !== 'Ausstattung' ? ` ${r.status}` : '';
            byGroup.get(g).push(`${label}${status}`);
        }
        for (const [g, items] of byGroup) lines.push(`<div class="lwp-kv"><b>${esc(g)}:</b><span>${esc(items.join(', '))}</span></div>`);
        if (unknown) lines.push(`<span class="lwp-sub">Ausbildungsstand nicht geladen (${unknown} Lehrgänge betroffen) – „Ausbildungsstand laden“ klicken</span>`);
        return lines;
    }

    // Spalten der Wachen-Liste (v0.68.0, Auswahl des Nutzers: „Tabelle mit einem Feld je Bereich“)
    const WL_COLS = [['Ausbaustufe', 'Stufe'], ['Erweiterungen', 'Erweiterung'], ['Fahrzeuge', 'Fahrzeuge'], ['Stellplätze', 'Stellplätze'],
        ['Ausstattung', 'Ausstattung'], ['Personal', 'Personal'], ['Ausbildungen', 'Ausbildung'], ['To-dos', 'To-do']];
    // Je Bereich: wie viele Punkte offen (zählt wie openCount), wie viele unbekannt, wie viele insgesamt
    function groupCounts(rows) {
        const g = {};
        for (const r of rows) {
            const x = g[r.group] = g[r.group] || { open: 0, unknown: 0, total: 0 };
            const n = r.count || 1;
            x.total += n;
            if (r.unknown) x.unknown += n; else if (!r.done) x.open += n;
        }
        return g;
    }
    // Ein Feld: Zahl = offen, ✔ = fertig, ? = Ausbildungsstand nicht geladen, – = nicht geplant (nie nur Farbe)
    function groupCell(x, label) {
        const kind = !x || !x.total ? 'none' : x.open ? 'open' : x.unknown ? 'unk' : 'ok';
        const txt = { none: '–', open: x && x.open, unk: '?', ok: '✔' }[kind];
        const tip = { none: 'nicht geplant', open: `${x && x.open} offen`, unk: 'Ausbildungsstand nicht geladen', ok: label === 'Stellplätze' ? 'der ganze Plan passt hinein' : 'fertig' }[kind];
        return `<td class="lwp-mx is-${kind}" data-l="${label}" title="${label}: ${tip}"><span>${txt}</span></td>`;
    }

    function renderOverviewTable() {
        const list = filteredEntries();
        ov.el.querySelector('[data-lwp-ovsummary]').textContent = `${list.length} Wachen angezeigt`;

        const body = list.map((e) => {
            const pk = freeParking(e.b, ov.vehByBuilding[e.b.id] || [], ov.catalog);
            // negativ = Rechnung passt für diesen Gebäudetyp nicht (im Spiel gesehen: SEG, Polizeihubschrauber) → lieber nichts zeigen
            const park = !pk || pk.free < 0 ? '' : ` · <span title="Stellplätze: ${pk.total - pk.free} von ${pk.total} belegt${pk.abTotal ? `, ${pk.abLabel} ${pk.abTotal - pk.abFree} von ${pk.abTotal}` : ''}">🅿️ ${pk.free > 0 ? `${pk.free} frei` : 'voll'}${pk.abTotal ? ` · ${pk.abLabel === 'Abrollbehälter' ? 'AB' : esc(pk.abLabel)} ${pk.abFree > 0 ? `${pk.abFree} frei` : 'voll'}` : ''}</span>`;
            const details = [
                ...e.warns.map((w) => `<div class="lwp-kv-warn">${w.ready ? SYM.ok : SYM.warn} ${esc(warnText(w))}</div>`),
                ...groupedOpen(e.open),
            ].join('');
            const state = !e.hasPlan ? 'kein Plan' : e.openN ? `${e.openN} offen` : e.open.length ? 'Ausbildungsstand nicht geladen' : `${SYM.ok} alles erledigt`;
            const sum = [e.warns.length ? `${SYM.warn} ${pl(e.warns.length, 'Hinweis', 'Hinweise')}` : '', state].filter(Boolean).join(' · ');
            return `<tr class="lwp-mxrow">
                <td class="lwp-mxsel"><input type="checkbox" data-lwp-sel="${e.b.id}" ${ov.selected.has(String(e.b.id)) ? 'checked' : ''} aria-label="${esc(e.b.caption)} auswählen"></td>
                <td class="lwp-mxname"><a href="/buildings/${e.b.id}" data-lwp-open="${e.b.id}"><b>${esc(e.b.caption)}</b></a><div class="lwp-sub">${esc(e.typeCaption)}${e.template ? `, Vorlage ${esc(e.template.name)}` : ''}${park}</div></td>
                ${WL_COLS.map(([g, label]) => groupCell(e.hasPlan ? e.groups[g] : null, label)).join('')}
                <td class="lwp-right lwp-mxcost">${e.cost.total ? fmtCredits(e.cost.total) : '<span class="lwp-sub">–</span>'}</td></tr>
            <tr class="lwp-mxdet"><td></td><td colspan="${WL_COLS.length + 2}" class="lwp-details">${details ? section(`wl-${e.b.id}`, sum, details, false, 'lwp-rowsec') : `<span class="lwp-sub">${sum}</span>`}</td></tr>`;
        }).join('');

        ov.el.querySelector('[data-lwp-ovbody]').innerHTML = body
            || `<tr><td colspan="${WL_COLS.length + 3}"><p class="lwp-empty">Keine Wache passt zu diesen Filtern. Nimm einen Haken heraus oder leere die Suche.</p></td></tr>`;
        showSelection();
    }
    // Zahl der ausgewählten Wachen; ist etwas gewählt, klappt die Leiste „Vorlage zuweisen“ auf (ohne sich das zu merken)
    function showSelection() {
        ov.el.querySelector('[data-lwp-selcount]').textContent = `${ov.selected.size} ausgewählt`;
        const d = ov.el.querySelector('[data-lwp-sec="w-bulk"]');
        if (d && ov.selected.size && !d.open) { d.dataset.lwpWas = '1'; d.open = true; }
    }

    // ---------- Vorlagen automatisch zuordnen ----------
    // ov.assign: [{ b, options, selected, checked, note }] – nur Wachen, für deren Typ es Vorlagen gibt
    function buildAssignList() {
        const list = [];
        for (const b of ov.buildings) {
            const c = templateCandidates(b, ov.store.templates, ov.catalog);
            if (!c.options.length) continue;
            const current = (ov.store.buildings[b.id] || {}).templateId || null;
            const first = c.options[0];
            const same = current && first.kind === 'tpl' && first.tpl.id === current;
            let note = c.exact ? 'passt' : `im Aufbau, fehlt: ${c.missing.join(', ')}`;
            if (current) note = same ? 'hat diese Vorlage schon' : `hat schon „${(ov.store.templates[current] || {}).name || '?'}“`;
            list.push({ b, options: c.options, selected: optionValue(first), checked: !current, note });
        }
        return list.sort((a, b) => typeCaption(ov.catalog, a.b.building_type).localeCompare(typeCaption(ov.catalog, b.b.building_type), 'de')
            || String(a.b.caption).localeCompare(String(b.b.caption), 'de', { numeric: true }));
    }

    function renderAssignView() {
        const rows = ov.assign.map((a, i) => `<tr>
            <td><input type="checkbox" data-lwp-acheck="${i}" ${a.checked ? 'checked' : ''} aria-label="${esc(a.b.caption)} zuordnen"></td>
            <td><b>${esc(a.b.caption)}</b><div class="lwp-sub">${esc(typeCaption(ov.catalog, a.b.building_type))}</div></td>
            <td><select class="form-control input-sm" data-lwp-asel="${i}" style="width:auto;max-width:100%">
                ${a.options.map((o) => `<option value="${esc(optionValue(o))}" ${optionValue(o) === a.selected ? 'selected' : ''}>${esc(optionLabel(o))}</option>`).join('')}
            </select></td>
            <td class="lwp-sub">${esc(a.note)}</td></tr>`).join('');
        const n = ov.assign.filter((a) => a.checked).length;
        return `
            <div class="lwp-toolbar">
                <span>Vorschlag pro Wache: die Vorlage, deren Erweiterungen die Wache alle schon hat. Passen mehrere gleich gut, gibt es eine Kombination.</span>
            </div>
            <div class="lwp-bulk">
                <span><b data-lwp-acount>${n}</b> ausgewählt</span>
                <button class="btn btn-danger btn-xs" data-lwp-aapply>Ausgewählte zuweisen</button>
                <button class="btn btn-link btn-xs" data-lwp-aall>alle ohne Vorlage auswählen</button>
                <button class="btn btn-link btn-xs" data-lwp-anone>Auswahl leeren</button>
                <button class="btn btn-default btn-xs" data-lwp-acancel style="margin-left:auto">Zurück zur Liste</button>
            </div>
            <div class="lwp-scroll">
                <table class="lwp-table">
                    <thead><tr><th></th><th>Wache</th><th>Vorlage</th><th>Hinweis</th></tr></thead>
                    <tbody>${rows || '<tr><td colspan="4"><p class="lwp-empty">Für keinen deiner Wachentypen gibt es eine Vorlage. Leg unter Wachen → „Vorlagen“ welche an, z. B. mit „Aus meinen Wachen vorschlagen“.</p></td></tr>'}</tbody>
                </table>
            </div>`;
    }

    function applyAssignments() {
        const chosen = ov.assign.filter((a) => a.checked);
        if (!chosen.length) { alert('Bitte zuerst Wachen anhaken.'); return; }
        const combos = new Set(chosen.filter((a) => a.selected.startsWith('combo:')).map((a) => a.options.find((o) => optionValue(o) === a.selected).name));
        if (!confirm(`${chosen.length} Wachen eine Vorlage zuweisen?${combos.size ? `\nDabei werden ${combos.size} Kombi-Vorlagen neu angelegt.` : ''}\nBisherige Stufe, Erweiterungen und Fahrzeuge dieser Wachen werden durch die Vorlage ersetzt. To-dos und Notizen bleiben. Vorher wird ein Schnappschuss angelegt.`)) return;
        snapshot('vor automatischer Zuordnung');
        for (const a of chosen) {
            const id = resolveOption(ov.store, a.options, a.selected);
            if (id) assignTemplate(ov.store, a.b.id, id);
        }
        ov.assign = null;
        saveOverviewStore();
        renderOverview();
    }

    function renderWachenTab() {
        if (ov.assign) return renderAssignView();
        const types = [...new Set(ov.entries.map((e) => e.b.building_type))]
            .map((t) => ({ t, caption: typeCaption(ov.catalog, t) }))
            .sort((a, b) => a.caption.localeCompare(b.caption, 'de'));
        const templates = Object.values(ov.store.templates).sort((a, b) => a.name.localeCompare(b.name, 'de'));
        const f = ov.filter;
        return `
            <div class="lwp-toolbar">
                <input type="search" class="form-control input-sm" data-lwp-ovtext placeholder="Wache suchen" value="${esc(f.text)}" aria-label="Wache suchen">
                <select class="form-control input-sm" data-lwp-ovtype aria-label="Wachentyp">
                    <option value="">Alle Wachentypen</option>
                    ${types.map((x) => `<option value="${x.t}" ${String(x.t) === f.type ? 'selected' : ''}>${esc(x.caption)}</option>`).join('')}
                </select>
                <label style="font-weight:normal;margin:0"><input type="checkbox" data-lwp-ovopen ${f.onlyOpen ? 'checked' : ''}> nur mit offenen Punkten</label>
                <label style="font-weight:normal;margin:0"><input type="checkbox" data-lwp-ovunplanned ${f.showUnplanned ? 'checked' : ''}> auch Wachen ohne Plan</label>
                <label style="font-weight:normal;margin:0"><input type="checkbox" data-lwp-ovproblems ${f.onlyProblems ? 'checked' : ''}> nur Wachen mit Hinweisen</label>
                <span class="lwp-sub" data-lwp-ovsummary style="margin-left:auto"></span>
            </div>
            <div style="padding:0 16px">${section('w-bulk', '🗂️ Vorlage zuweisen und Ausbildungsstand', `<div class="lwp-bulk" style="margin:0">
                <span data-lwp-selcount></span>
                <select class="form-control input-sm" data-lwp-bulktpl style="width:auto" aria-label="Vorlage">
                    <option value="">Vorlage wählen</option>
                    ${templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${esc(typeCaption(ov.catalog, t.buildingType))})</option>`).join('')}
                </select>
                <button class="btn btn-danger btn-xs" data-lwp-bulkassign>Vorlage zuweisen</button>
                <button class="btn btn-default btn-xs" data-lwp-bulkdetach>Vorlage entfernen</button>
                <button class="btn btn-link btn-xs" data-lwp-selall>Alle angezeigten auswählen</button>
                <button class="btn btn-link btn-xs" data-lwp-selnone>Auswahl leeren</button>
                <button class="btn btn-default btn-xs" data-lwp-autoopen style="margin-left:auto" title="Schlägt für jede Wache die passende Vorlage vor">Vorlagen automatisch zuordnen</button>
                <button class="btn btn-default btn-xs" data-lwp-loadtrain title="Liest die Personalliste jeder Wache mit geplanten Ausbildungen">🎓 Ausbildungsstand laden</button>
            </div>`, false)}</div>
            <div class="lwp-scroll">
                <table class="lwp-table lwp-mxtable">
                    <thead><tr><th></th><th>Wache</th>${WL_COLS.map(([, label]) => `<th class="lwp-mx">${label}</th>`).join('')}<th class="lwp-right">Credits bis Soll</th></tr></thead>
                    <tbody data-lwp-ovbody></tbody>
                </table>
                <p class="lwp-sub lwp-mxkey">Zahl = so viele Punkte offen · ✔ fertig · ? Ausbildungsstand nicht geladen · – nicht geplant · Stellplätze ✔ = der ganze Plan passt hinein</p>
            </div>`;
    }

    // ---------- Reiter „Nächste Schritte“ ----------
    // Alle Schritte aller geplanten Wachen, günstigste zuerst. Grün markiert: was der Kontostand
    // der Reihe nach noch abdeckt.
    // Alle offenen Schritte mit Kosten, günstigste zuerst (auch für die Übersicht: die ersten 3)
    function nextStepsList() {
        // Geplante Schritte + Käufe, die eine nicht einsatzbereite Erweiterung einsatzbereit machen
        // Steht der Kauf schon im Plan der Wache (z. B. „1× MZB kaufen“), nicht doppelt aufführen
        const plannedBuy = (e, w) => e.hasPlan && e.steps.some((s) => s.kind === 'veh' && (w.fix.typeIds || [String(w.fix.typeId)]).includes(s.typeId));
        const fixes = ov.entries.flatMap((e) => e.warns
            .filter((w) => w.fix && !plannedBuy(e, w))
            .map((w) => ({ kind: 'fix', typeId: String(w.fix.typeId), label: `${w.fix.trainFirst ? 'Erst ausbilden, dann ' : ''}${w.fix.label} (für ${w.text.replace(/ ist nicht einsatzbereit$/, '')})`, cost: w.fix.cost, href: buyHref(e.b.id, [w.fix.typeId, ...(w.fix.typeIds || [])], 1), b: e.b })));
        const steps = ov.entries
            .filter((e) => e.hasPlan)
            .flatMap((e) => e.steps.map((s) => {
                // Geplanter Kauf, für den erst Personal ausgebildet werden muss (Hinweis aus der Erweiterung)
                const train = s.kind === 'veh' && e.warns.some((w) => w.fix && w.fix.trainFirst && (w.fix.typeIds || [String(w.fix.typeId)]).includes(s.typeId));
                return { ...s, label: train ? `Erst ausbilden, dann ${s.label}` : s.label, b: e.b };
            }))
            .concat(fixes)
            .filter((s) => s.cost > 0)
            .sort((a, b) => a.cost - b.cost || String(a.b.caption).localeCompare(String(b.b.caption), 'de'));
        return orderByParking(steps, (b) => {
            const fp = freeParking(b, (ov.vehByBuilding || {})[b.id] || [], ov.catalog);
            if (!fp) return null;
            const cap = parkingCapacity({}, b, ov.catalog);
            return { free: fp.free, abFree: fp.abFree, abTypes: cap ? cap.abTypes : new Set() };
        }, (b, extId) => {
            const ext = ((ov.catalog.buildings[b.building_type] || {}).extensions || [])[extId] || {};
            const lots = Number(ext.givesParkingLots) || 0;
            return isAbExt(ext) ? { gen: 0, ab: lots } : { gen: lots, ab: 0 };
        });
    }
    // Käufe brauchen freie Stellplätze. Reicht der Platz einer Wache nicht, rückt der Kauf hinter ihren Ausbau
    // (Stufe/Stellplatz-Erweiterung) und bekommt „Erst ausbauen, dann …“. Ohne passenden Ausbau ans Ende.
    // parkingOf(b) → { free, abFree, abTypes } oder null (unbekannt → nichts umsortieren)
    // extLots(b, extId) → { gen, ab } Stellplätze, die eine Erweiterung bringt
    function orderByParking(steps, parkingOf, extLots) {
        const st = new Map();
        const state = (b) => {
            if (!st.has(b.id)) st.set(b.id, { p: parkingOf(b), wait: [] });
            return st.get(b.id);
        };
        const out = [];
        const take = (s, x) => {
            const ab = x.p.abTypes.has(String(s.typeId));
            const n = s.cnt || Number((String(s.label).match(/^(\d+)×/) || [])[1]) || 1;
            if ((ab ? x.p.abFree : x.p.free) < n) return false;
            if (ab) x.p.abFree -= n; else x.p.free -= n;
            return true;
        };
        const blocked = (s) => ({ ...s, cnt: Number((String(s.label).match(/^(\d+)×/) || [])[1]) || 1, label: `Erst ausbauen (zu wenig Stellplätze), dann ${s.label}`, parkWait: true });
        for (const s of steps) {
            const x = state(s.b);
            if (!x.p) { out.push(s); continue; }
            if ((s.kind === 'veh' || s.kind === 'fix') && s.typeId) {
                if (take(s, x)) out.push(s); else x.wait.push(blocked(s));
                continue;
            }
            // Umrüsten nach dem Kauf folgt seinem Kauf
            if (s.kind === 'refit' && s.afterBuy && x.wait.some((w) => w.typeId === s.afterBuy)) { x.wait.push(s); continue; }
            out.push(s);
            if (s.kind === 'level' && s.toLevel > (Number(s.b.level) || 0)) x.p.free += s.toLevel - (Number(s.b.level) || 0);
            else if (s.kind === 'ext' && s.extId >= 0) { const l = extLots(s.b, s.extId); x.p.free += l.gen; x.p.abFree += l.ab; } else continue;
            const still = [];
            for (const w of x.wait) {
                if (w.kind === 'refit') { (still.some((y) => y.typeId === w.afterBuy) ? still : out).push(w); continue; }
                if (take(w, x)) out.push(w); else still.push(w);
            }
            x.wait = still;
        }
        for (const x of st.values()) out.push(...x.wait);
        return out;
    }
    const STEP_KIND = { level: 'Ausbau', ext: 'Erweiterung', veh: 'Kauf', refit: 'Umrüsten', fix: 'Einsatzbereit machen' };
    // V4: die nächsten 3 Schritte als kurze Liste für die Übersicht
    function nextStepsPreview(n = 3, steps = nextStepsList()) {
        if (!steps.length) return '';
        let sum = 0;
        const rows = steps.slice(0, n).map((s) => {
            sum += s.cost;
            const ok = ov.credits !== null && sum <= ov.credits;
            return statusLine(ok ? 'ok' : 'wip', `<a href="/buildings/${s.b.id}" data-lwp-open="${s.b.id}">${esc(s.b.caption)}</a> · ${esc(s.label)} · <b>${fmtCredits(s.cost)}</b> Credits${ok ? '' : ' (Kontostand reicht noch nicht)'}`,
                s.href ? `<a class="btn btn-default btn-xs" href="${esc(s.href)}" data-lwp-href="${esc(s.href)}">Öffnen</a>` : '');
        }).join('');
        return `${rows}
            <p class="lwp-box-more"><a href="#" data-lwp-tab="schritte">Alle ${steps.length} Schritte anzeigen →</a> <span class="lwp-sub">günstigste zuerst</span></p>`;
    }
    // Ausbau und Erweiterung direkt per Klick (wie „Ausbau & Dienst“, gleiche Rückfrage). Stufe: immer nur die nächste.
    function stepClickButton(s) {
        const dis = da.busy ? ' disabled' : '';
        if (s.kind === 'ext' && s.extId >= 0) {
            const cap = String(s.label).replace(/ bauen$/, '');
            // Gleichnamige (Stellplätze) gehen nur nacheinander: Knopf nur für die kleinste noch fehlende Nummer
            const catB = ov.catalog.buildings[s.b.building_type] || {};
            const have = new Set((s.b.extensions || []).map((e) => Number(e.type_id)));
            const name = ((catB.extensions || [])[s.extId] || {}).caption;
            const earlier = Object.entries(catB.extensions || {}).some(([id, e]) => e && e.caption === name && Number(id) < s.extId && !have.has(Number(id)));
            if (earlier) return '<span class="lwp-sub" title="Gleiche Erweiterungen baut das Spiel nur nacheinander">erst die davor</span>';
            return `<button class="btn btn-success btn-xs" data-lwp-da="bau" data-b="${s.b.id}" data-t="${s.extId}" data-price="${s.cost}" data-cap="${esc(cap)}"${dis}>bauen</button>`;
        }
        if (s.kind === 'level') {
            const catB = ov.catalog.buildings[s.b.building_type] || {};
            const lvl = Number(s.b.level) || 0;
            const price = Number(((catB.levelPrices && catB.levelPrices.credits) || [])[lvl]) || 0;
            return `<button class="btn btn-success btn-xs" data-lwp-da="stufe" data-b="${s.b.id}" data-t="${lvl}" data-price="${price}" data-cap="Ausbau auf Stufe ${lvl + 1}" title="nächste Stufe: ${fmtCredits(price)} Credits"${dis}>Stufe ${lvl + 1}</button>`;
        }
        return '';
    }

    const STEPS_TOP = 20; // so viele Schritte stehen offen da, der Rest zum Aufklappen
    function renderSchritteTab() {
        const steps = nextStepsList();
        if (!steps.length) {
            return '<div class="lwp-scroll"><p class="lwp-empty" style="margin-top:14px">Es gibt keine offenen Schritte mit Kosten. Plane Wachen oder weise Vorlagen zu, dann erscheinen hier die nächsten Käufe.</p></div>';
        }
        let sum = 0;
        let affordable = 0;
        const rows = steps.map((s) => {
            sum += s.cost;
            const ok = ov.credits !== null && sum <= ov.credits;
            if (ok) affordable++;
            const action = stepClickButton(s) || (s.href
                ? `<a class="btn btn-default btn-xs" href="${esc(s.href)}" data-lwp-href="${esc(s.href)}">Öffnen</a>`
                : '');
            return `<tr class="${ok ? 'is-affordable' : ''}">
                <td><a href="/buildings/${s.b.id}" data-lwp-open="${s.b.id}">${esc(s.b.caption)}</a></td>
                <td><span class="lwp-sub">${STEP_KIND[s.kind]}</span><br>${esc(s.label)}</td>
                <td class="lwp-right">${fmtCredits(s.cost)}</td>
                <td class="lwp-right lwp-sub">${fmtCredits(sum)}${ok ? '<span class="lwp-afford" title="mit deinem Kontostand bezahlbar">✅</span>' : ''}</td>
                <td class="lwp-right">${action}</td></tr>`;
        });
        const table = (list) => `<table class="lwp-table">
                    <thead><tr><th>Wache</th><th>Schritt</th><th class="lwp-right">Credits</th><th class="lwp-right">Summe</th><th></th></tr></thead>
                    <tbody>${list.join('')}</tbody></table>`;
        const intro = ov.credits === null
            ? 'Der Kontostand ist nicht verfügbar, daher ohne Budget-Markierung.'
            : `Mit deinem Kontostand von ${fmtCredits(ov.credits)} Credits schaffst du die ersten ${affordable} von ${steps.length} Schritten (mit ✅ markiert).`;
        return `
            <div class="lwp-toolbar"><span>${esc(intro)}</span></div>
            <div class="lwp-scroll">
                ${da.last ? statusLine(da.last.level, esc(da.last.text)) : ''}
                ${featOn('shoplist') ? shoppingHtml(steps) : ''}
                ${section('schritte-top', rows.length > STEPS_TOP ? `💶 Die ${STEPS_TOP} günstigsten Schritte` : `💶 Alle Schritte (${rows.length})`, table(rows.slice(0, STEPS_TOP)))}
                ${rows.length > STEPS_TOP ? section('schritte-rest', `… ${pl(rows.length - STEPS_TOP, 'weiterer Schritt', 'weitere Schritte')} (ab ${fmtCredits(steps[STEPS_TOP].cost)} Credits)`, table(rows.slice(STEPS_TOP)), false) : ''}
                <p class="lwp-sub" style="margin-top:8px">Richtwerte aus dem Katalog; Umrüsten kostet den Kaufpreis des Fahrzeugs oder 10 Coins. Fahrzeuge kaufst du im Spiel; Ausbau und Erweiterung startet der grüne Knopf direkt (mit Rückfrage und Preis).</p>
            </div>`;
    }

    // Alle Gebäude unter der Höchststufe (Kachel „Ausbaubar“, Kopfzeile), egal ob geplant – günstigste nächste Stufe zuerst
    function ausbauList() {
        return ov.buildings.map((b) => {
            const catB = ov.catalog.buildings[b.building_type] || {};
            const max = Number(catB.maxLevel) || 0;
            const lvl = Number(b.level) || 0;
            if (!max || lvl >= max) return null;
            const prices = (catB.levelPrices && catB.levelPrices.credits) || [];
            const next = Number(prices[lvl]) || 0;
            let toMax = 0;
            for (let i = lvl; i < max; i++) toMax += Number(prices[i]) || 0;
            const planned = getPlan(ov.store, b.id);
            const eff = effectivePlan(planned, ov.store);
            return { b, lvl, max, next, toMax, planLevel: isSet(eff.level) ? Number(eff.level) : null, typeCaption: typeCaption(ov.catalog, b.building_type) };
        }).filter(Boolean);
    }


    // Reiter „Besatzung“: Fahrzeuge leer, unterbesetzt oder ohne Pflichtausbildung an Bord
    // Personalliste nötig: jede Wache mit Fahrzeugen/Anhängern mit Pflichtausbildung –
    // auch leere Fahrzeuge, sonst fehlt der Ausbildungsbedarf („genug da, nur zuweisen“ oder „ausbilden“)
    const needsCrewCheck = (vs, catalog) => vs.some((v) => !!((catalog.vehicles[v.vehicle_type] || {}).staff || {}).training);
    // Fahrzeug, dessen Personal man ändern muss (bei Anhängern das Zugfahrzeug, null = keins vorhanden)
    // Welche Schulen eine Wache nutzen darf (Feuerwehr / Rettung / THW …) – trennt Sammelzeilen je Schulart
    const schoolGroupOf = (b) => (((ov.catalog.buildings[b.building_type] || {}).schools) || []).join(',');
    const crewFix = (x) => (x.fix !== undefined ? x.fix : x.v);

    // Besatzung + Ausbildungsbedarf aller Wachen (einmal je Rendern berechnet)
    // gaps: nur Handlungsbedarf – 🛑 ausbilden, ⏳ reicht nach Lehrgang, ✅ genug da → nur zuweisen
    // Ergebnis gemerkt (v0.64.0), bis sich Wachen, Fahrzeuge oder Personallisten ändern – computeEntries setzt ov.train dabei
    // immer neu. Vorher rechnete jeder Reiterwechsel alles neu (im Spiel gemessen: rund 0,45 s bei 125 Gebäuden).
    let crewMemo = null;
    const crewForget = () => { crewMemo = null; };
    function crewOverview(withUnder = false) {
        const m = crewMemo;
        if (!m || m.train !== ov.train || m.veh !== ov.vehByBuilding || m.list !== ov.buildings || m.cat !== ov.catalog) {
            crewMemo = { train: ov.train, veh: ov.vehByBuilding, list: ov.buildings, cat: ov.catalog, res: {} };
        }
        const k = withUnder ? 'under' : 'std';
        const fresh = !crewMemo.res[k];
        const r = crewMemo.res[k] || (crewMemo.res[k] = crewCompute(withUnder));
        if (fresh) courseNeedSave(r.gaps);
        return { issues: r.issues.slice(), gaps: r.gaps.slice(), unknownStations: r.unknownStations }; // Kopien: Aufrufer sortieren
    }
    function crewCompute(withUnder) {
        const issues = [];
        const gaps = [];
        const tour = [];
        let unknownStations = 0;
        rememberFleetCrew(ov.vehByBuilding, ov.catalog); // für AAO-Fahrzeuge anderer Wachen (GW-Wasserrettung)
        for (const b of ov.buildings) {
            const tr = ov.train[b.id] || null;
            const vs = fillCrewCounts(ov.vehByBuilding[b.id] || [], tr);
            // Fahrzeuge auf Status 6 stehen im eigenen Abschnitt „Außer Dienst“ → hier nicht noch einmal melden
            // (ihr Ausbildungsbedarf zählt weiter mit, damit man sie wieder in Dienst nehmen kann)
            const iss = crewIssues(vs, ov.catalog, tr).filter((x) => fmsOf(x.v) !== 6).map((x) => ({ ...x, b }));
            issues.push(...iss);
            const list = trainingGaps(vs, ov.catalog, tr);
            addTourStops(tour, iss, list, b);
            if (list.some((g) => g.unknown)) { unknownStations++; continue; }
            for (const g of list) {
                const ids = new Set(g.vehicles.map((v) => v.id));
                // Nur sichtbare Probleme zählen: unvollständig (⚠️) nur, wenn der Haken dafür gesetzt ist
                const affected = iss.filter((x) => x.kind !== 'unknown' && (withUnder || x.level !== 'warn') && (!x.key || x.key === g.key)
                    && (ids.has(x.v.id) || (x.fix && ids.has(x.fix.id))));
                const cap = trainingCaption(ov.catalog, g.key, ov.catalog.buildings[b.building_type]);
                const base = `${pl(g.need, 'Platz braucht', 'Plätze brauchen')} ${cap}: ${g.trained} ausgebildet`;
                let level;
                let text;
                if (g.missing) { level = 'bad'; text = `${base}${g.inKurs ? `, ${g.inKurs} im Lehrgang` : ''} → ${g.missing} ausbilden`; }
                else if (g.trained < g.need) {
                    level = 'wip';
                    const end = kursEnd(b.id, g.key);
                    text = `${base}, ${g.inKurs} im Lehrgang – reicht danach${end ? ` (fertig ${fmtDate(end)})` : ''}`;
                }
                else if (affected.length) {
                    level = 'ok';
                    // Anhänger haben kein eigenes Personal → das Zugfahrzeug nennen, dem man zuweisen muss
                    const names = [...new Set(affected.map((x) => (x.fix && x.fix !== x.v
                        ? `${String(x.fix.caption).trim()} (Ausbildung fehlt, ${((ov.catalog.vehicles[x.v.vehicle_type] || {}).tractiveVehicles || []).map(Number).includes(Number(x.fix.vehicle_type)) ? 'zieht' : 'für'} ${String(x.v.caption).trim()})`
                        : `${String(x.v.caption).trim()} (${x.kind === 'empty' ? 'leer' : x.kind === 'under' ? 'unvollständig' : 'Ausbildung fehlt'})`)))];
                    text = `genug ${cap} da (${g.trained} für ${pl(g.need, 'Platz', 'Plätze')}) – zuweisen bei: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` und ${names.length - 4} weitere` : ''}`;
                }
                else continue;
                // Schon im Lehrgang zugewiesene (⏳) brauchen nichts mehr
                const fixes = [...new Map(affected.filter((x) => x.level !== 'wip').map(crewFix).filter(Boolean).map((v) => [v.id, v])).values()];
                gaps.push({ ...g, b, cap, level, text, fixVeh: fixes[0] || null, fixes });
            }
        }
        GM_setValue(TOUR_KEY, { ts: Date.now(), list: tour });
        return { issues, gaps, unknownStations };
    }

    // Rundgang über alle Wachen: 🛑-Fahrzeuge, die man durch ZUWEISEN beheben kann (Ausbildung an der Wache vorhanden).
    // Fehlt die Ausbildung an der Wache ganz (→ ausbilden), hilft Zuweisen nicht → nicht in den Rundgang.
    function addTourStops(tour, iss, gapList, b) {
        const missing = new Set(gapList.filter((g) => g.missing || g.unknown).map((g) => g.key));
        for (const x of iss) {
            const fv = crewFix(x);
            if (x.level !== 'bad' || !fv || tour.some((t) => t.id === fv.id)) continue;
            const keys = x.key ? [x.key] : trainingRules(ov.catalog.vehicles[fv.vehicle_type]).map((r) => r.key);
            if (keys.some((k) => missing.has(k))) continue;
            tour.push({ id: fv.id, b: b.id, bc: String(b.caption), c: String(fv.caption).trim(), nr: sameNameNr(fv), why: String(x.text || '') });
        }
    }

    const secOpen = (name, def) => (ov.secOpen && name in ov.secOpen ? ov.secOpen[name] : def);
    // Aufklappbarer Bereich. def = Zustand ohne eigene Wahl; abweichende Wahl merkt sich der Planer je Gerät (secRemember)
    const section = (name, title, inner, def = true, cls = 'lwp-section') => {
        const open = secOpen(name, def);
        return `<details class="${cls}" data-lwp-sec="${esc(name)}" data-lwp-def="${def ? 1 : 0}" data-lwp-was="${open ? 1 : 0}" ${open ? 'open' : ''}><summary>${title}</summary>${inner}</details>`;
    };
    const SECOPEN_KEY = 'lwp_secopen';
    // Nur Abweichungen vom Standard speichern, sonst wächst die Liste (jede Wache hat einen eigenen Bereich)
    function secRemember(list) {
        const saved = { ...(GM_getValue(SECOPEN_KEY, null) || {}) };
        ov.secOpen = ov.secOpen || {};
        for (const d of list) {
            const k = d.dataset.lwpSec;
            const open = d.dataset.lwpWas === '1';
            ov.secOpen[k] = open;
            if (open === (d.dataset.lwpDef === '1')) delete saved[k]; else saved[k] = open;
        }
        GM_setValue(SECOPEN_KEY, saved);
    }
    // „Alle auf / Alle zu“: in der Wachen-Liste nur die Zeilen, sonst alle Bereiche der offenen Seite
    function secAll(open) {
        const pane = ov.el.querySelector('[data-lwp-tabpane]');
        const rows = pane.querySelectorAll('.lwp-rowsec');
        const list = [...(rows.length ? rows : pane.querySelectorAll('[data-lwp-sec]'))].filter((d) => d.open !== open);
        for (const d of list) { d.dataset.lwpWas = open ? '1' : '0'; d.open = open; }
        if (list.length) secRemember(list);
    }
    const stationLink = (b) => `<a href="/buildings/${b.id}" data-lwp-open="${b.id}"><b>${esc(b.caption)}</b></a>`;
    const hrefBtn = (href, label, title = '') => `<a class="btn btn-default btn-xs" href="${href}" data-lwp-href="${href}"${title ? ` title="${esc(title)}"` : ''}>${label}</a>`;
    // Fahrzeugname als Link aufs Fahrzeug (öffnet im Spiel-Fenster)
    const vehLink = (v, label) => `<a href="/vehicles/${v.id}" data-lwp-href="/vehicles/${v.id}"><b>${label || esc(String(v.caption).trim())}</b></a>`;
    const zuwHref = (v) => `/vehicles/${v.id}/zuweisung`;
    // Mehrere Fahrzeuge (gleichnamig oder mehrere betroffen): je eins ein kleiner Zuweisen-Knopf, gleichnamige nummeriert
    // „Bt-Kombi Nr. 2, 3, 4“ statt viermal denselben Namen
    function vehNames(list) {
        const by = new Map();
        for (const v of list) { const c = String(v.caption).trim(); (by.get(c) || by.set(c, []).get(c)).push(v); }
        return [...by.entries()].map(([c, l]) => {
            const nrs = l.map(sameNameNr).filter(Boolean).sort((a, d) => a - d);
            return nrs.length ? `<b>${esc(c)}</b> Nr. ${l.slice().sort((a, d) => sameNameNr(a) - sameNameNr(d)).map((v) => `<span title="Fahrzeug #${v.id}">${sameNameNr(v)}</span>`).join(', ')}` : l.map((v) => vehLink(v)).join(', ');
        }).join(', ');
    }

    // Nummer unter gleichnamigen Fahrzeugen derselben Wache (nach Alter/ID) – gleich wie „Nr. 2 von 4“ in den Texten
    function sameNameNr(v) {
        const c = String(v.caption).trim();
        const l = (ov.vehByBuilding[v.building_id] || []).filter((x) => String(x.caption).trim() === c).sort((a, d) => a.id - d.id);
        return l.length > 1 ? l.findIndex((x) => x.id === v.id) + 1 : 0;
    }
    function zuwButtons(list, max = 6) {
        const caps = new Set(list.map((v) => String(v.caption).trim()));
        const btns = list.slice(0, max).map((v) => {
            const c = String(v.caption).trim();
            const nr = sameNameNr(v);
            return hrefBtn(zuwHref(v), nr ? (caps.size > 1 ? `${esc(c)} Nr. ${nr}` : `Nr. ${nr}`) : esc(c), `${c}${nr ? ` Nr. ${nr}` : ''} · Fahrzeug #${v.id}`);
        });
        return `<span class="lwp-zuw">👥 Zuweisen: ${btns.join(' ')}${list.length > max ? ` +${list.length - max}` : ''}</span>`;
    }

    // Ende des Lehrgangs für Wache + Ausbildung (aus dem Kalender-Speicher, falls gelesen)
    function kursEnd(bId, key) {
        const ends = Object.values(loadCal().rooms || {}).filter((r) => r.key === key && r.stations && r.stations[bId] && r.end).map((r) => r.end);
        return ends.length ? Math.max(...ends) : null;
    }

    // E3: Leute im Lehrgang kann man schon jetzt zuweisen – spart das Umbesetzen, wenn er endet
    function kursPreview(gaps, n = 3) {
        const list = gaps.filter((g) => g.level === 'wip' && g.fixes.length);
        if (!list.length) return '';
        return section('st-kurs', `🎓 Im Lehrgang – schon jetzt zuweisen <span class="lwp-sub">(${list.length} insgesamt · zählt ab Abschluss)</span>`, `${list.slice(0, n).map((g) => statusLine('wip', `${stationLink(g.b)} · ${esc(g.cap)}: ${g.inKurs} im Lehrgang${(() => { const e = kursEnd(g.b.id, g.key); return e ? ` (fertig ${esc(fmtDate(e))})` : ''; })()} – zuweisen bei ${vehNames(g.fixes)}`,
                g.fixes.length > 1 ? zuwButtons(g.fixes) : hrefBtn(zuwHref(g.fixes[0]), '👥 Personal zuweisen'))).join('')}
            ${list.length > n ? '<p><a href="#" data-lwp-tab="besatzung">Alle unter Personal →</a></p>' : ''}`);
    }

    // D4: die wichtigsten Besatzungs-Probleme für die Übersicht – schnellste zuerst:
    // 1. genug Ausgebildete da, nur zuweisen · 2. Fahrzeug ganz leer · 3. Ausbildung fehlt (Schule)
    function crewTopPreview(issues, gaps, n = 3) {
        const zuw = (veh) => hrefBtn(`/vehicles/${veh.id}/zuweisung`, '👥 Personal zuweisen');
        const quick = gaps.filter((g) => g.level === 'ok' && g.fixVeh)
            .map((g) => ({ lvl: 'warn', html: `${stationLink(g.b)} · ${esc(g.cap)}: genug Ausgebildete da – nur zuweisen bei ${vehNames(g.fixes)}`,
                act: g.fixes.length > 1 ? zuwButtons(g.fixes) : zuw(g.fixVeh), id: g.fixVeh.id }));
        const empty = issues.filter((x) => x.kind === 'empty')
            .map((x) => ({ lvl: 'bad', html: `${stationLink(x.b)} · ${vehLink(x.v)} ${esc(x.text)}`, act: zuw(x.v), id: x.v.id }));
        const train = gaps.filter((g) => g.level === 'bad')
            .map((g) => {
                const best = schoolsFor(g.key, ov.buildings, ov.catalog, undefined, [g.b])[0];
                return { lvl: 'bad', html: `${stationLink(g.b)} · ${esc(g.cap)}: ${g.missing}× ausbilden`, act: best ? hrefBtn(schoolHref(best, g.key), '🎓 Zur Schule') : '', id: `t${g.b.id}${g.key}` };
            });
        const seen = new Set();
        const all = [...quick, ...empty, ...train].filter((x) => !seen.has(x.id) && seen.add(x.id));
        if (!all.length) return '';
        return `${all.slice(0, n).map((x) => statusLine(x.lvl, x.html, x.act)).join('')}
            <p class="lwp-box-more"><a href="#" data-lwp-tab="besatzung">Alle ${all.length} Besatzungs-Punkte anzeigen →</a></p>`;
    }

    // N1: Freie Schulräume jetzt belegen. Je Lehrgang (meiste Fehlende zuerst) so viele Räume wie nötig
    // (je SEATS_PER_ROOM Plätze) aus den Schulen mit den meisten freien Räumen. Ein Raum = ein Lehrgang.
    function roomPlan(gaps) {
        const byKey = new Map();
        for (const g of gaps.filter((x) => x.level === 'bad')) {
            const gk = `${g.key}|${schoolGroupOf(g.b)}`;
            const e = byKey.get(gk) || { key: g.key, cap: g.cap, missing: 0, stations: new Set(), st: g.b };
            e.missing += g.missing;
            e.stations.add(g.b.id);
            byKey.set(gk, e);
        }
        const left = {}; // freie Räume je Schule, die noch nicht verplant sind
        const picks = [];
        const noRoom = [];
        for (const e of [...byKey.values()].sort((a, c) => c.missing - a.missing)) {
            let need = Math.ceil(e.missing / SEATS_PER_ROOM);
            let seats = e.missing;
            const list = schoolsFor(e.key, ov.buildings, ov.catalog, undefined, [e.st]);
            for (const s of list) {
                if (!(s.b.id in left)) left[s.b.id] = s.free;
                while (need > 0 && left[s.b.id] > 0) {
                    picks.push({ s, key: e.key, cap: e.cap, persons: Math.min(seats, SEATS_PER_ROOM), stations: e.stations.size });
                    left[s.b.id]--; need--; seats -= SEATS_PER_ROOM;
                }
            }
            if (need > 0) noRoom.push({ ...e, rooms: need, own: list.length > 0, nextFree: list.map((s) => s.nextFree).filter(Boolean).sort((a, c) => a - c)[0] || null });
        }
        // Schulen, deren freie Räume nach der Verteilung übrig bleiben
        const spare = ov.buildings.filter((b) => (ov.catalog.buildings[b.building_type] || {}).school).map((b) => {
            const first = ((ov.catalog.schoolings || {})[(ov.catalog.buildings[b.building_type] || {}).school] || [])[0];
            const s = first ? schoolsFor(first.key, [b], ov.catalog)[0] : null;
            return s ? { b, n: b.id in left ? left[b.id] : s.free } : null;
        }).filter((x) => x && x.n > 0);
        return { picks, noRoom, spare };
    }

    function roomPlanHtml(gaps, n = Infinity) {
        const { picks, noRoom, spare } = roomPlan(gaps);
        if (!picks.length && !noRoom.length && !spare.length) return '';
        const lines = picks.slice(0, n).map((p) => statusLine('bad',
            `${esc(p.s.b.caption)}: 1 Raum → <b>${esc(p.cap)}</b> <span class="lwp-sub">${pl(p.persons, 'Person', 'Personen')} von ${pl(p.stations, 'Wache', 'Wachen')}</span>`,
            hrefBtn(schoolHref(p.s, p.key), '🎓 Lehrgang starten'))).join('')
            + (picks.length > n ? `<p class="lwp-sub">… und ${picks.length - n} weitere Räume – <a href="#" data-lwp-tab="besatzung">alle unter Personal →</a></p>` : '')
            + (noRoom.length ? noRoom.map((e) => statusLine(e.own ? 'wip' : 'unk', `<b>${esc(e.cap)}</b>: noch ${pl(e.rooms, 'Raum', 'Räume')} nötig – ${e.own ? `alle passenden Räume belegt${e.nextFree ? `, frei ab ${esc(fmtDate(e.nextFree))}` : ''}` : 'keine eigene Schule, Verbandsschule nutzen'}`)).join('') : '')
            + spare.map((x) => statusLine('ok', `${esc(x.b.caption)}: ${pl(x.n, 'Raum', 'Räume')} frei – kein dringender Bedarf <span class="lwp-sub">(Lehrgänge für geplante Fahrzeuge zeigt die Schule selbst)</span>`,
                hrefBtn(`/buildings/${x.b.id}`, 'Zur Schule'))).join('');
        return section(n === Infinity ? 'raeume' : 'st-raeume', `🏫 Freie Schulräume jetzt belegen <span class="lwp-sub">(${pl(picks.length, 'Raum', 'Räume')} sinnvoll nutzbar · je ${SEATS_PER_ROOM} Plätze)</span>`, lines);
    }

    function schoolSummaryLines(gaps) {
        const byKey = new Map();
        for (const g of gaps.filter((x) => x.level === 'bad')) {
            const gk = `${g.key}|${schoolGroupOf(g.b)}`;
            const e = byKey.get(gk) || { key: g.key, cap: g.cap, missing: 0, stations: 0, st: g.b };
            e.missing += g.missing;
            e.stations++;
            byKey.set(gk, e);
        }
        return [...byKey.values()].sort((a, c) => c.missing - a.missing).map((e) => {
            const key = e.key;
            const best = schoolsFor(key, ov.buildings, ov.catalog, undefined, [e.st])[0];
            const where = !best ? 'keine eigene Schule – Verbandsschule nutzen'
                : best.free ? `${esc(best.b.caption)}: ${best.free} von ${best.rooms} Räumen frei (je ${SEATS_PER_ROOM} Plätze)`
                    : `${esc(best.b.caption)}: alle Räume belegt${best.nextFree ? `, frei ab ${fmtDate(best.nextFree)}` : ''}`;
            return statusLine(best && best.free ? 'bad' : 'wip',
                `<b>${esc(e.cap)}</b>: ${pl(e.missing, 'Person', 'Personen')} an ${pl(e.stations, 'Wache', 'Wachen')} ausbilden<div class="lwp-sub">${where}</div>`,
                best ? hrefBtn(schoolHref(best, key), 'Zur Schule') : '');
        }).join('');
    }

    function fms6List() {
        const since = ov.fms6 || {};
        return ov.buildings.flatMap((b) => (ov.vehByBuilding[b.id] || []).filter((v) => fmsOf(v) === 6).map((v) => ({ v, b, ts: since[v.id] || Date.now() })))
            .sort((a, c) => a.ts - c.ts || String(a.b.caption).localeCompare(String(c.b.caption), 'de', { numeric: true }));
    }

    function renderBesatzungTab() {
        const f = ov.crewFilter || (ov.crewFilter = { under: false });
        const { issues, gaps, unknownStations } = crewOverview(f.under);
        const list = issues.filter((x) => f.under || x.level !== 'warn');
        const cnt = (l) => issues.filter((x) => x.level === l).length;
        const toLoad = crewLoadIds().length;
        const gapCnt = (l) => gaps.filter((g) => g.level === l).length;

        const gapLines = gaps.sort((a, c) => ['bad', 'wip', 'ok'].indexOf(a.level) - ['bad', 'wip', 'ok'].indexOf(c.level)
            || String(a.b.caption).localeCompare(String(c.b.caption), 'de', { numeric: true }))
            .map((g) => {
                const best = g.level !== 'ok' ? schoolsFor(g.key, ov.buildings, ov.catalog, undefined, [g.b])[0] : null;
                const act = g.level === 'wip' ? (g.fixes.length > 1 ? zuwButtons(g.fixes) : g.fixes.length ? hrefBtn(zuwHref(g.fixes[0]), '👥 Schon jetzt zuweisen') : '')
                    : g.level === 'ok' && g.fixes.length > 1 ? zuwButtons(g.fixes)
                    : g.level === 'ok' && g.fixVeh ? hrefBtn(zuwHref(g.fixVeh), `👥 Personal zuweisen (${esc(String(g.fixVeh.caption).trim())})`)
                        : best ? hrefBtn(schoolHref(best, g.key), '🎓 Zur Schule') : '';
                return statusLine(g.level, `${stationLink(g.b)} · ${esc(g.text)}`, act);
            }).join('');
        const ausbildung = `
            ${roomPlanHtml(gaps)}
            ${section('lehrgang', '🎓 Ausbildung je Lehrgang', schoolSummaryLines(gaps) || statusLine('ok', 'Kein Lehrgang nötig.'))}
            ${section('lueckejewache', `🚒 Ausbildung je Wache (${gaps.length})`, gapLines || statusLine('ok', 'Kein Ausbildungsbedarf für die vorhandenen Fahrzeuge (geladene Wachen).'))}
            ${unknownStations ? statusLine('unk', `${pl(unknownStations, 'Wache', 'Wachen')}: Ausbildungsstand noch nicht gelesen – „Personal prüfen“ klicken`) : ''}
            <p class="lwp-sub">Zählt nur vorhandene Fahrzeuge (volle Besatzung). Geplante Fahrzeuge rechnet die Schulseite zusätzlich mit.
            „Zur Schule“ öffnet die Schule mit vorausgewähltem Lehrgang – Teilnehmer und Start wählst du dort selbst.</p>`;

        const crewLines = list.map((x) => {
            const fx = crewFix(x);
            // Texte mit Fahrzeugnamen vorne (Ausbildung/unbekannt) nicht doppelt beschriften
            const cap = String(x.v.caption).trim();
            const named = String(x.text).startsWith(cap);
            const txt = named ? `${x.group ? `<b>${esc(cap)}</b>` : vehLink(x.v)}${esc(String(x.text).slice(cap.length))}` : `${vehLink(x.v)} – ${esc(x.text)}`;
            // Gleichnamige Fahrzeuge: unklar, welches betroffen ist → jedes einzeln anbieten + „Genau prüfen“ (liest die Zuweisungsseiten)
            const act = x.group
                ? `${zuwButtons(x.group)} <button class="btn btn-default btn-xs" data-lwp-vehcheck="${x.b.id}:${x.group.map((v) => v.id).join(',')}" title="Liest die Zuweisungsseite jedes Fahrzeugs (nur lesen) und zeigt danach genau, welches betroffen ist">🔍 Genau prüfen</button>`
                : x.editHref ? hrefBtn(x.editHref, '🚚 Zugfahrzeug ändern')
                : x.schoolKey ? (() => { const best = schoolsFor(x.schoolKey, ov.buildings, ov.catalog, undefined, [x.b])[0]; return `${best ? hrefBtn(schoolHref(best, x.schoolKey, x.dbl ? { ...x.dbl, st: x.b.id } : null), '🎓 Zur Schule') : ''}${fx ? ` ${hrefBtn(zuwHref(fx), `👥 ${esc(fx.caption)}`)}` : ''}`; })()
                : fx ? hrefBtn(zuwHref(fx), `👥 Personal zuweisen${fx !== x.v ? ` (${esc(fx.caption)})` : ''}`) : '';
            return statusLine(x.level, `${stationLink(x.b)} · ${txt}`, act);
        }).join('');
        const besatzung = `
            <label style="font-weight:normal;margin:0 0 6px;display:block"><input type="checkbox" data-lwp-crewunder ${f.under ? 'checked' : ''}> auch unvollständig besetzte zeigen (${SYM.warn} ${cnt('warn')})</label>
            ${crewLines || statusLine('ok', 'Keine Auffälligkeiten.')}
            <p class="lwp-sub">Nur Fahrzeuge mit Pflichtausbildung – alle anderen besetzt das Spiel beim Alarmieren mit freiem Personal.
            ${SYM.bad} = leer oder Pflichtausbildung fehlt an Bord. ${SYM.unk} = Personalliste der Wache noch nicht gelesen.
            Das Spiel zeigt bei „Gebunden an“ nur den Fahrzeugnamen – gleichnamige Fahrzeuge einer Wache werden zusammengezählt.
            Bei gleichnamigen Fahrzeugen liest „Genau prüfen“ (oder „Personal prüfen“) die Zuweisungsseite jedes Fahrzeugs und zeigt dann genau das betroffene („Nr. 2 von 4“ = zweitältestes).
            „Personal zuweisen“ öffnet die Zuweisung mit Planer-Hilfe: dort ein Klick = eine Person.</p>`;

        const off = fms6List();
        const offLines = off.map((x) => {
            const crew = Number(x.v.assigned_personnel_count) || 0;
            return statusLine('off', `${stationLink(x.b)} · <b>${esc(x.v.caption)}</b> <span class="lwp-sub">${esc(x.v.vehicle_type_caption || (ov.catalog.vehicles[x.v.vehicle_type] || {}).caption || '')}</span>
                ${crew ? ` · ${crew} Personen gebunden` : ''} · Status 6 gesehen seit ${esc(fmtDate(x.ts))}`,
            hrefBtn(`/vehicles/${x.v.id}`, 'Fahrzeug'));
        }).join('');
        const ausserDienst = `${offLines || statusLine('ok', 'Kein Fahrzeug außer Dienst.')}
            <p class="lwp-sub">Das Spiel nennt keinen Zeitpunkt – „gesehen seit“ zählt ab dem ersten Öffnen des Planers, ältere zuerst. Umschalten machst du im Spiel bzw. auf der Wachenseite.</p>`;

        return `
            <div class="lwp-toolbar">
                <span>${SYM.bad} ${gapCnt('bad')} Ausbildungslücken · ${SYM.bad} ${cnt('bad')} Fahrzeuge falsch/leer · ${SYM.unk} ${cnt('unk')} unbekannt · ${SYM.off} ${off.length} außer Dienst</span>
                ${issues.some((x) => x.group) ? `<button class="btn btn-default btn-sm" data-lwp-vehcheckall style="margin-left:auto" title="Liest die Zuweisungsseite jedes gleichnamigen Fahrzeugs (nur lesen)">🔍 Gleichnamige genau prüfen (${issues.filter((x) => x.group).length})</button>` : ''}
                <button class="btn btn-default btn-sm" data-lwp-crewload ${issues.some((x) => x.group) ? '' : 'style="margin-left:auto"'} ${toLoad ? '' : 'disabled'}>👥 Personal prüfen${toLoad ? ` (${toLoad} Wachen)` : ''}</button>
            </div>
            <div class="lwp-scroll">
                ${section('ausbildung', `🎓 Ausbildungsbedarf (${gapCnt('bad')} ${SYM.bad} · ${gapCnt('wip')} ${SYM.wip} · ${gapCnt('ok')} ${SYM.ok})`, ausbildung)}
                ${featOn('whocan') ? section('werkann', '🔎 Wer kann was? <span class="lwp-sub">(Ausbildung suchen)</span>', whoCanHtml()) : ''}
                ${section('besatzung', `👥 Fahrzeuge (${cnt('bad')} ${SYM.bad} · ${cnt('unk')} ${SYM.unk})`, besatzung)}
                ${section('fms6', `${SYM.off} Außer Dienst – Status 6 (${off.length})`, ausserDienst, false)}
            </div>`;
    }

    // Wachen mit Ausbildungspflicht-Fahrzeugen, deren Personalliste fehlt oder älter als 1 Std. ist
    function crewLoadIds() {
        return ov.buildings
            .filter((b) => needsCrewCheck(ov.vehByBuilding[b.id] || [], ov.catalog))
            .filter((b) => { const t = ov.train[b.id]; return !t || !t.bound || Date.now() - t.ts > 36e5; })
            .map((b) => b.id);
    }

    async function loadCrew(btn) {
        const ids = crewLoadIds();
        btn.disabled = true;
        await ensureCrewMax(ov.buildings.flatMap((b) => ov.vehByBuilding[b.id] || []), ov.catalog,
            (n, all) => { btn.textContent = `Besatzungsgrößen ${n}/${all} …`; });
        let i = 0;
        for (const id of ids) {
            btn.textContent = `lädt ${++i}/${ids.length} …`;
            try { await fetchTrainingCounts(id); } catch (e) { console.warn('[Wachenplaner] Personal nicht lesbar', id, e); }
            await new Promise((r) => setTimeout(r, 250)); // Spielserver schonen
        }
        computeEntries();
        await checkSameNameGroups(btn);
        renderOverview();
    }

    // Gleichnamige Fahrzeuge mit offenem Ausbildungs-/Unbekannt-Punkt einzeln lesen (nur GET, 300 ms Abstand)
    async function checkSameNameGroups(btn, only = null) {
        const todo = only || crewOverview(true).issues.filter((x) => x.group)
            .flatMap((x) => x.group.filter((v) => (Number(v.assigned_personnel_count) || 0) && !vehCrewOf(ov.train[x.b.id], v)).map((v) => [x.b.id, v.id]));
        const uniq = [...new Map(todo.map((t) => [t[1], t])).values()];
        let i = 0;
        for (const [bid, vid] of uniq) {
            if (btn) btn.textContent = `Fahrzeuge einzeln ${++i}/${uniq.length} …`;
            try { await fetchVehicleCrew(bid, vid); } catch (e) { console.warn('[Wachenplaner] Zuweisung nicht lesbar', vid, e); }
            await new Promise((r) => setTimeout(r, 300));
        }
        computeEntries();
    }

    // Kalender in der „Übersicht“ (bis v0.62 eigener Reiter): die nächsten 5 Termine, der Rest zum Aufklappen
    // (Lehrgangsräume und Wachen im Bau, nur GET)
    function kalenderHtml() {
        if (!ov.calEvents) {
            if (!ov.calLoading) {
                ov.calLoading = true;
                collectCalendar(ov.buildings, ov.vehByBuilding, ov.catalog)
                    .then((ev) => { ov.calEvents = ev; })
                    .catch((e) => { console.error('[Wachenplaner] Kalender', e); ov.calEvents = []; diag(`Kalender konnte nicht geladen werden (${e.message}).`); })
                    .finally(() => {
                        ov.calLoading = false;
                        crewForget(); // Lehrgangs-Enden stehen auch in den Ausbildungstexten
                        if (ov.tab !== 'start' || !ov.el || ov.el.style.display === 'none') return;
                        // Nur den Kalender austauschen – die ganze Übersicht neu zu zeichnen kostete im Spiel fast 1 s
                        const box = ov.el.querySelector('[data-lwp-sec="kal"]');
                        if (box && ov.calEvents && ov.calEvents.length) box.outerHTML = kalenderHtml(); else renderKeepScroll();
                    });
            }
            return themeBox('kal', '', '📅 Kalender', '', '<p class="lwp-empty">⏳ Lade Lehrgänge und Bauten …</p>');
        }
        const ev = ov.calEvents;
        const courses = ev.filter((e) => e.kind === 'course').length;
        const rest = ev.slice(5);
        return themeBox('kal', '', '📅 Kalender', `${pl(courses, 'Lehrgangstermin', 'Lehrgangstermine')} · ${ev.length - courses} im Bau`, `${calendarHtml(ev.slice(0, 5), 'data-lwp-open')}
            ${rest.length ? section('kal-rest', `… ${pl(rest.length, 'weiterer Termin', 'weitere Termine')}`, calendarHtml(rest, 'data-lwp-open'), false) : ''}
            <p class="lwp-sub" style="margin-top:8px"><button class="btn btn-default btn-xs" data-lwp-calreload>🔄 Neu</button> ✅ = reicht danach, 🛑 = reicht noch nicht (nach zuletzt geladenem Ausbildungsstand). „ca.“ = Bauende geschätzt.</p>`);
    }

    function bulkAssign(tplId) {
        const tpl = ov.store.templates[tplId];
        if (!tpl) { alert('Bitte zuerst eine Vorlage wählen.'); return; }
        const ids = [...ov.selected];
        if (!ids.length) { alert('Bitte zuerst Wachen auswählen.'); return; }
        const fits = ids.filter((id) => {
            const b = ov.buildings.find((x) => String(x.id) === id);
            return b && String(b.building_type) === String(tpl.buildingType);
        });
        const skipped = ids.length - fits.length;
        if (!fits.length) { alert(`Keine der ausgewählten Wachen ist vom Typ „${typeCaption(ov.catalog, tpl.buildingType)}“.`); return; }
        const msg = `Vorlage „${tpl.name}“ ${fits.length} Wachen zuweisen?\n`
            + 'Bisherige Stufe, Erweiterungen und Fahrzeuge dieser Wachen werden durch die Vorlage ersetzt. To-dos und Notizen bleiben.'
            + (skipped ? `\n${skipped} Wachen haben einen anderen Typ und werden übersprungen.` : '');
        if (!confirm(msg)) return;
        snapshot('vor Vorlage zuweisen');
        for (const id of fits) {
            const plan = getPlan(ov.store, id);
            ov.store.buildings[id] = { ...plan, templateId: tpl.id, level: null, extensions: {}, vehicles: {}, vehicleSpecs: {}, trainings: {} };
        }
        ov.selected.clear();
        saveOverviewStore();
        renderOverview();
    }

    function bulkDetach() {
        const ids = [...ov.selected].filter((id) => (ov.store.buildings[id] || {}).templateId);
        if (!ids.length) { alert('Keine der ausgewählten Wachen hat eine Vorlage.'); return; }
        if (!confirm(`Vorlage bei ${ids.length} Wachen entfernen? Der aktuelle Soll-Zustand bleibt als eigener Plan erhalten.`)) return;
        snapshot('vor Vorlage entfernen');
        for (const id of ids) ov.store.buildings[id] = detachFromTemplate(getPlan(ov.store, id), ov.store);
        ov.selected.clear();
        saveOverviewStore();
        renderOverview();
    }

    // ---------- Vorlagen aus den eigenen Wachen vorschlagen ----------
    // Kern = was ≥ CORE_SHARE der Wachen eines Typs haben; Varianten = Erweiterungen, die ≥ 2 Wachen,
    // aber nicht die Mehrheit haben. Fahrzeuganzahl = häufigste Anzahl. Nichts wird ohne Klick angelegt.
    const CORE_SHARE = 0.6;
    const SUGGEST_IGNORE_KEY = 'lwp_suggest_ignore';
    const IGNORE_GROUPS = [
        { id: 'trailer', label: 'Anhänger-Stellplätze und Anhänger', ext: /Anhänger-Stellplatz/i },
        { id: 'wlf', label: 'WLF', veh: /^WLF$/i },
        { id: 'ab', label: 'Abrollbehälter-Stellplätze und Abrollbehälter', ext: /Abrollbehälter-Stellplatz/i },
    ];
    const suggest = { list: null, created: new Set(), ignore: Object.assign({ trailer: true, wlf: true, ab: true }, GM_getValue(SUGGEST_IGNORE_KEY, {})) };

    // Welche Erweiterungen und Fahrzeugtypen gerade ignoriert werden (pro Wachentyp)
    function ignoredFor(catB, catalog) {
        const exts = new Set();
        const vehs = new Set();
        for (const g of IGNORE_GROUPS) {
            if (!suggest.ignore[g.id]) continue;
            (catB.extensions || []).forEach((e, i) => {
                if (!e || !g.ext || !g.ext.test(e.caption)) return;
                exts.add(String(i));
                // Fahrzeuge, die nur auf diese Stellplätze gehören (z. B. Anhänger, Abrollbehälter)
                (e.parkingLotReservations || []).flat().forEach((t) => vehs.add(String(t)));
            });
            if (g.veh) for (const [t, c] of Object.entries(catalog.vehicles)) if (g.veh.test(c.caption)) vehs.add(t);
        }
        return { exts, vehs };
    }

    const mode = (arr) => {
        const c = {};
        arr.forEach((x) => { c[x] = (c[x] || 0) + 1; });
        return Object.entries(c).sort((a, b) => b[1] - a[1] || Number(b[0]) - Number(a[0]))[0];
    };

    // Fahrzeuge einer Gruppe von Wachen: Typen, die ≥ share der Wachen haben, mit häufigster Anzahl
    function commonVehicles(stations, vehByBuilding, ignoreVeh, onlyTypes = null, share = CORE_SHARE) {
        const perType = {};
        // Wachen ohne (relevante) Fahrzeuge sind noch im Aufbau und verwässern das Muster → nicht mitzählen
        stations = stations.filter((b) => (vehByBuilding[b.id] || []).some((v) => !ignoreVeh.has(String(v.vehicle_type))));
        if (!stations.length) return {};
        for (const b of stations) {
            const c = {};
            for (const v of vehByBuilding[b.id] || []) {
                const t = String(v.vehicle_type);
                if (ignoreVeh.has(t) || (onlyTypes && !onlyTypes.has(t))) continue;
                c[t] = (c[t] || 0) + 1;
            }
            for (const [t, n] of Object.entries(c)) (perType[t] = perType[t] || []).push(n);
        }
        const out = {};
        for (const [t, counts] of Object.entries(perType)) {
            if (counts.length / stations.length >= share) out[t] = Number(mode(counts)[0]);
        }
        return out;
    }

    // Gleiche Umrüstung bei den meisten Fahrzeugen eines Typs → als Ausstattung übernehmen
    function commonSpecs(stations, vehByBuilding, vehicleTypes, catalog) {
        const specs = {};
        for (const t of Object.keys(vehicleTypes)) {
            const cat = catalog.vehicles[t];
            if (!cat || !cat.canBeRefit) continue;
            const list = stations.flatMap((b) => (vehByBuilding[b.id] || []).filter((v) => String(v.vehicle_type) === t));
            if (!list.length) continue;
            const spec = {};
            for (const f of SPEC_FIELDS) {
                if (!f.refit) continue;
                const vals = list.map((v) => actualSpec(f, v, cat));
                const [val, n] = mode(vals.map(String));
                if (val !== 'null' && n / list.length >= CORE_SHARE && Number(val) !== (f.def ? f.def(cat) : null)) spec[f.key] = Number(val);
            }
            if (Object.keys(spec).length) specs[t] = spec;
        }
        return specs;
    }

    // Ausbildungen einer Gruppe von Wachen aus den gelesenen Personallisten (lwp_train): Ausbildungen, die ≥ CORE_SHARE
    // der gelesenen Wachen haben, mit der häufigsten Anzahl. → { trainings, known } (known = Wachen mit gelesener Liste)
    function commonTrainings(stations, buildingType, train = loadTrainCache()) {
        const allowed = new Set(trainingsForType(ov.catalog, buildingType).map((x) => x.key));
        const known = stations.filter((b) => train[b.id] && train[b.id].counts);
        const per = {};
        for (const b of known) {
            for (const [k, n] of Object.entries(train[b.id].counts)) if (n > 0 && allowed.has(k)) (per[k] = per[k] || []).push(n);
        }
        const trainings = {};
        for (const [k, arr] of Object.entries(per)) if (arr.length / known.length >= CORE_SHARE) trainings[k] = Number(mode(arr)[0]);
        return { trainings, known: known.length };
    }

    function computeSuggestions() {
        const out = [];
        const train = loadTrainCache();
        const byType = {};
        // Spezialisierte Wachen (Spiel: building.specialization, z. B. Wasserrettung, Flughafen, Werkfeuerwehr) haben ein
        // eigenes Muster → eigene Gruppe, schon ab 1 Wache; sie verwässern sonst auch die normale Feuerwache
        const specOf = (b) => (b.specialization && b.specialization.active && b.specialization.type) || '';
        for (const b of ov.buildings) {
            const g = `${b.building_type}|${specOf(b)}`;
            (byType[g] = byType[g] || []).push(b);
        }
        for (const [group, stations] of Object.entries(byType)) {
            const [type, spec] = group.split('|');
            const catB = ov.catalog.buildings[type];
            if (!catB || catB.school !== undefined || catB.isDispatchCenter || catB.isStagingArea || stations.length < (spec ? 1 : 2)) continue;
            const specCaption = spec ? String(stations[0].specialization.caption || spec).replace(/-?Spezialisierung$/, '').trim() : '';
            const baseName = spec ? `${catB.caption} (${specCaption})` : catB.caption;
            const ign = ignoredFor(catB, ov.catalog);
            const n = stations.length;
            const extsOf = (b) => (b.extensions || []).map((e) => String(e.type_id)).filter((id) => !ign.exts.has(id));

            // Stufe: häufigste Stufe der ausgebauten Wachen (Stufe 0 = noch nicht ausgebaut)
            const built = stations.filter((b) => Number(b.level) > 0);
            const level = built.length ? Number(mode(built.map((b) => Number(b.level)))[0]) : null;

            const extCount = {};
            stations.forEach((b) => extsOf(b).forEach((id) => { extCount[id] = (extCount[id] || 0) + 1; }));
            const core = Object.keys(extCount).filter((id) => extCount[id] / n >= CORE_SHARE);
            // Fahrzeuge, die eine Variante freischaltet, gehören nicht in den Kern
            const unlockedBy = (id) => new Set(((catB.extensions || [])[id] || {}).unlocksVehicleTypes?.map(String) || []);
            // Variante ab 2 Wachen; Sonder-Erweiterungen mit eigenen Fahrzeugen (Werkfeuerwehr, Flughafen …) schon ab 1 Wache
            const variantExts = Object.keys(extCount).filter((id) => extCount[id] / n < CORE_SHARE && (extCount[id] >= 2 || (!spec && unlockedBy(id).size > 0)));
            const variantVehTypes = new Set(variantExts.flatMap((id) => [...unlockedBy(id)]));
            const coreVehicles = commonVehicles(stations, ov.vehByBuilding, ign.vehs);
            for (const t of variantVehTypes) delete coreVehicles[t];

            const make = (name, extIds, vehicles, matchStations) => ({
                id: `${type}:${spec}:${extIds.slice().sort().join(',')}`,
                name,
                buildingType: Number(type),
                level,
                extensions: Object.fromEntries(extIds.map((id) => [id, true])),
                vehicles,
                vehicleSpecs: commonSpecs(matchStations, ov.vehByBuilding, vehicles, ov.catalog),
                ...(() => { const ct = commonTrainings(matchStations, type, train); return { trainings: ct.trainings, trainKnown: ct.known }; })(),
                matches: matchStations,
            });
            const hasAll = (b, ids) => { const s = new Set(extsOf(b)); return ids.every((id) => s.has(id)); };

            out.push(make(spec ? baseName : `${catB.caption} Basis`, core, coreVehicles, stations.filter((b) => hasAll(b, core))));
            for (const id of variantExts) {
                const withIt = stations.filter((b) => extsOf(b).includes(id));
                const extra = commonVehicles(withIt, ov.vehByBuilding, ign.vehs, unlockedBy(id));
                out.push(make(`${baseName} + ${extensionCaption(catB, id)}`, [...core, id], { ...coreVehicles, ...extra }, withIt));
            }
        }
        return out.sort((a, b) => typeCaption(ov.catalog, a.buildingType).localeCompare(typeCaption(ov.catalog, b.buildingType), 'de') || b.matches.length - a.matches.length);
    }

    // Wachen in Vorschlägen, deren Personalliste noch nicht gelesen ist
    function suggestMissingTrain() {
        const train = loadTrainCache();
        const ids = new Set();
        for (const s of suggest.list || []) for (const b of s.matches) if (!(train[b.id] && train[b.id].counts)) ids.add(String(b.id));
        return [...ids];
    }
    // Fehlende Personallisten lesen (nur GET, mit Pause) und Vorschläge neu berechnen – startet beim Öffnen der Vorschläge selbst
    async function suggestLoadTrain() {
        if (suggest.loading) return;
        const ids = suggestMissingTrain();
        if (!ids.length) return;
        suggest.loading = { i: 0, n: ids.length };
        renderOverview();
        for (const [i, id] of ids.entries()) {
            if (!suggest.list) break; // Vorschläge geschlossen
            suggest.loading.i = i + 1;
            const el = ov.el && ov.el.querySelector('[data-lwp-sgprog]');
            if (el) el.textContent = `⏳ Ausbildungen werden gelesen … ${i + 1}/${ids.length} Wachen`;
            try { await fetchTrainingCounts(id); } catch (e) { console.warn('[Wachenplaner] Personal nicht lesbar', id, e); }
            await new Promise((r) => setTimeout(r, 250)); // Spielserver schonen
        }
        suggest.loading = null;
        if (suggest.list) suggest.list = computeSuggestions();
        renderOverview();
    }

    // Vorschlag → neue Vorlage. Kopiert jeden Teil aus TPL_PARTS (tief), damit nichts fehlt und spätere
    // Änderungen an der Vorlage den Vorschlag nicht verändern.
    function templateFromSuggestion(s, id, name) {
        const tpl = { id, name, buildingType: s.buildingType, level: s.level };
        for (const k of TPL_PARTS) tpl[k] = JSON.parse(JSON.stringify(s[k] || {}));
        return tpl;
    }

    function renderSuggestions() {
        if (!suggest.list) return '';
        const catB = (t) => ov.catalog.buildings[t] || {};
        const cards = suggest.list.map((s, i) => {
            const exts = Object.keys(s.extensions).map((id) => extensionCaption(catB(s.buildingType), id));
            const trs = Object.entries(s.trainings || {}).sort((a, b) => b[1] - a[1])
                .map(([k, n]) => `${n}× ${trainingCaption(ov.catalog, k, catB(s.buildingType))}`);
            const trTxt = !s.trainKnown ? '❔ noch nicht gelesen'
                : `${trs.length ? trs.join(', ') : 'keine'}${s.trainKnown < s.matches.length ? ` (aus ${s.trainKnown} von ${s.matches.length} Wachen)` : ''}`;
            const done = suggest.created.has(s.id);
            return `<article class="lwp-tplcard is-suggest${done ? ' is-done' : ''}">
                <div class="lwp-tplcard-head"><h4>${esc(s.name)}</h4><span class="lwp-tplcard-use">passt zu ${s.matches.length} ${s.matches.length === 1 ? 'Wache' : 'Wachen'}</span></div>
                <div class="lwp-sub">z. B. ${esc(s.matches.slice(0, 3).map((b) => b.caption.trim()).join(', '))}</div>
                <div class="lwp-tplcard-facts"><span>🏗️ Stufe ${s.level ?? '–'}</span><span title="${esc(exts.join(', '))}">🧩 ${exts.length ? `${exts.length} ${exts.length === 1 ? 'Erweiterung' : 'Erweiterungen'}` : 'keine Erweiterungen'}</span></div>
                <div class="lwp-vtags">${vehicleTagsHtml(s.vehicles, s.vehicleSpecs)}</div>
                ${exts.length ? `<div class="lwp-sub lwp-tplcard-line">Erweiterungen: ${esc(exts.join(', '))}</div>` : ''}
                <div class="lwp-sub lwp-tplcard-line">🎓 Ausbildungen: ${esc(trTxt)}</div>
                <div class="lwp-tplcard-actions">${done
        ? '<span class="lwp-chip lwp-ok">angelegt</span>'
        : suggest.loading ? '<span class="lwp-sub">⏳ wartet auf Ausbildungen</span>'
            : `<button class="btn btn-danger btn-xs" data-lwp-sgcreate="${i}">Als Vorlage anlegen</button>`}</div>
            </article>`;
        }).join('');
        const missing = suggestMissingTrain().length;
        const boxes = IGNORE_GROUPS.map((g) => `<label style="font-weight:normal;margin:0 12px 0 0"><input type="checkbox" data-lwp-sgignore="${g.id}" ${suggest.ignore[g.id] ? 'checked' : ''}> ${esc(g.label)} ignorieren</label>`).join('');
        return `<div class="lwp-group lwp-sgbox">
            <div class="lwp-group-head"><span>Vorschläge aus deinen Wachen</span><button class="btn btn-link btn-xs" data-lwp-sgclose>ausblenden</button></div>
            <div class="lwp-sub" style="margin:4px 0 6px">Kern = was mindestens ${Math.round(CORE_SHARE * 100)} % deiner Wachen eines Typs haben, mit der häufigsten Fahrzeuganzahl. Varianten = Erweiterungen, die mehrere, aber nicht die meisten Wachen haben.</div>
            <div style="margin-bottom:6px;font-size:12px">${boxes}</div>
            ${suggest.loading ? `<div style="margin-bottom:6px" data-lwp-sgprog>⏳ Ausbildungen werden gelesen … ${suggest.loading.i}/${suggest.loading.n} Wachen</div>`
        : missing ? `<div style="margin-bottom:6px">${statusLine('unk', `Von ${missing} Wachen ließ sich das Personal nicht lesen – deren Ausbildungen fehlen in den Vorschlägen.`)}
                <button class="btn btn-default btn-xs" data-lwp-sgtrain>Nochmal lesen</button></div>` : ''}
            ${cards ? `<div class="lwp-tplgrid">${cards}</div>` : '<p class="lwp-empty">Keine Muster gefunden: Es braucht mindestens 2 Wachen desselben Typs (spezialisierte Wachen schon ab 1).</p>'}
        </div>`;
    }

    // ---------- Reiter „Vorlagen“ ----------
    // Fahrzeuge als Typ-Schilder wie in der Fahrzeugliste des Spiels („6× HLF 20“), die meisten zuerst
    function vehicleTagsHtml(vehicles, specs = {}, max = 10) {
        const list = Object.entries(onlyPositive(vehicles)).sort((a, b) => b[1] - a[1]);
        if (!list.length) return '<span class="lwp-sub">keine Fahrzeuge geplant</span>';
        const tag = ([t, n]) => `<span class="lwp-vtag"${specs[t] ? ' title="umgerüstet"' : ''}><b>${n}×</b> ${esc((ov.catalog.vehicles[t] || {}).caption || `Typ ${t}`)}${specs[t] ? ' ⚙' : ''}</span>`;
        const rest = list.length - max;
        return list.slice(0, max).map(tag).join('') + (rest > 0 ? `<span class="lwp-vtag is-more">+${rest} weitere Typen</span>` : '');
    }

    // ---------- Reiter „Vorlagen“ ----------
    function renderVorlagenTab() {
        if (ov.editTpl) return renderTemplateEditor();
        const usage = {};
        for (const p of Object.values(ov.store.buildings)) if (p.templateId) usage[p.templateId] = (usage[p.templateId] || 0) + 1;
        const types = Object.entries(ov.catalog.buildings)
            .map(([t, c]) => ({ t, caption: c.caption }))
            .sort((a, b) => a.caption.localeCompare(b.caption, 'de'));

        // nach Wachentyp gruppiert
        const groups = {};
        for (const t of Object.values(ov.store.templates)) (groups[t.buildingType] = groups[t.buildingType] || []).push(t);
        const groupHtml = Object.entries(groups)
            .sort((a, b) => typeCaption(ov.catalog, a[0]).localeCompare(typeCaption(ov.catalog, b[0]), 'de'))
            .map(([type, list]) => {
                const catB = ov.catalog.buildings[type] || {};
                const cards = list.sort((a, b) => a.name.localeCompare(b.name, 'de')).map((t) => {
                    const exts = Object.keys(onlyTrue(t.extensions)).map((id) => extensionCaption(catB, id));
                    const trs = Object.entries(onlyPositive(t.trainings)).sort((a, b) => b[1] - a[1])
                        .map(([k, n]) => `${n}× ${trainingCaption(ov.catalog, k, catB)}`);
                    const nVeh = Object.values(onlyPositive(t.vehicles)).reduce((s, n) => s + n, 0);
                    const used = usage[t.id] || 0;
                    return `<article class="lwp-tplcard${used ? ' is-used' : ''}">
                        <div class="lwp-tplcard-head">
                            <h4>${esc(t.name)}</h4>
                            <span class="lwp-tplcard-use">${used ? `✔ an ${used} ${used === 1 ? 'Wache' : 'Wachen'}` : 'an keiner Wache'}</span>
                        </div>
                        <div class="lwp-tplcard-facts">
                            <span title="Ausbaustufe">🏗️ Stufe ${t.level ?? '–'}</span>
                            <span title="${esc(exts.join(', '))}">🧩 ${exts.length} ${exts.length === 1 ? 'Erweiterung' : 'Erweiterungen'}</span>
                            <span>🚒 ${nVeh} Fahrzeuge</span>
                            <span title="${esc(trs.join(', '))}">🎓 ${trs.length ? `${trs.length} Ausbildungen` : 'keine Ausbildungen'}</span>
                        </div>
                        <div class="lwp-vtags">${vehicleTagsHtml(t.vehicles, t.vehicleSpecs || {})}</div>
                        ${exts.length ? `<div class="lwp-sub lwp-tplcard-line">Erweiterungen: ${esc(exts.join(', '))}</div>` : ''}
                        ${trs.length ? `<div class="lwp-sub lwp-tplcard-line">Ausbildungen: ${esc(trs.join(', '))}</div>` : ''}
                        <div class="lwp-tplcard-actions">
                            <button class="btn btn-default btn-xs" data-lwp-tpledit="${esc(t.id)}">Bearbeiten</button>
                            <button class="btn btn-link btn-xs" data-lwp-tplcopy="${esc(t.id)}">Duplizieren</button>
                            ${featOn('tplfile') ? `<button class="btn btn-link btn-xs" data-lwp-tplfile="${esc(t.id)}" title="Diese Vorlage als Datei weitergeben (ohne Wachen und Fahrzeugnamen)">📤 Als Datei</button>` : ''}
                            <button class="btn btn-link btn-xs lwp-danger" data-lwp-tpldel="${esc(t.id)}">Löschen</button>
                        </div>
                    </article>`;
                }).join('');
                return section(`tpl-${type}`, `${esc(typeCaption(ov.catalog, type))} <span class="lwp-sub">${list.length} ${list.length === 1 ? 'Vorlage' : 'Vorlagen'}</span>`, `<div class="lwp-tplgrid">${cards}</div>`);
            }).join('');

        return `
            <div class="lwp-scroll">
                <div class="lwp-tplnew">
                    <div class="lwp-tplnew-form">
                        <input type="text" class="form-control input-sm" data-lwp-newname placeholder="Name, z. B. Standard-Feuerwache" aria-label="Name der neuen Vorlage">
                        <select class="form-control input-sm" data-lwp-newtype aria-label="Wachentyp">
                            ${types.map((x) => `<option value="${esc(x.t)}">${esc(x.caption)}</option>`).join('')}
                        </select>
                        <button class="btn btn-danger btn-sm" data-lwp-tplnew>Vorlage anlegen</button>
                    </div>
                    <button class="btn btn-default btn-sm" data-lwp-sgopen>Aus meinen Wachen vorschlagen</button>
                    ${featOn('tplfile') ? `<button class="btn btn-default btn-sm" data-lwp-tplread title="Vorlagen-Datei eines Mitspielers einlesen, vorhandene Vorlagen bleiben unverändert">📥 Vorlage einlesen</button>` : ''}
                </div>
                ${renderSuggestions()}
                ${groupHtml || '<p class="lwp-empty">Noch keine Vorlagen. Leg oben eine an, lass dir welche aus deinen Wachen vorschlagen oder speichere eine fertige Wache als Vorlage.</p>'}
            </div>`;
    }

    function renderTemplateEditor() {
        const t = ov.editTpl;
        return `
            <div class="lwp-scroll" style="padding-top:12px" data-lwp-tplform>
                <div class="lwp-toolbar" style="padding:0 0 8px">
                    <label style="margin:0">Name <input type="text" class="form-control input-sm" data-lwp-tplname value="${esc(t.name)}" style="min-width:280px"></label>
                    <span class="lwp-sub">für ${esc(typeCaption(ov.catalog, t.buildingType))}</span>
                </div>
                ${renderPlanFields(ov.catalog, t.buildingType, t)}
                <div class="lwp-foot">
                    <button class="btn btn-success btn-sm" data-lwp-tplsave>Vorlage speichern</button>
                    <button class="btn btn-default btn-sm" data-lwp-tplcancel>Abbrechen</button>
                </div>
            </div>`;
    }

    function newTemplateId() {
        return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    // ---------- Gerüst ----------
    // ---------- Reiter „Sicherung“ ----------
    function exportReminder() {
        if (!hasData(ov.store)) return '';
        const last = GM_getValue(EXPORT_KEY, 0);
        if (last && Date.now() - last < EXPORT_REMIND) return '';
        const when = last ? `zuletzt am ${fmtDate(last)}` : 'noch nie';
        return `<div class="lwp-warn" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <span>Deine Pläne wurden ${when} als Datei gesichert. Nur eine Datei schützt sie, wenn Chrome oder Tampermonkey neu installiert werden.</span>
            <button class="btn btn-default btn-xs" data-lwp-ovexport style="margin-left:auto">Jetzt als Datei sichern</button></div>`;
    }

    function renderSicherungTab() {
        const backups = loadBackups();
        const last = GM_getValue(EXPORT_KEY, 0);
        const count = (d) => `${Object.keys(d.buildings || {}).length} Wachen-Pläne, ${Object.keys(d.templates || {}).length} Vorlagen`;
        const rows = backups.map((b, i) => `<tr>
            <td>${esc(fmtDate(b.ts))}</td><td>${esc(b.reason)}</td><td>${esc(count(b.data))}</td>
            <td class="lwp-right" style="white-space:nowrap">
                <button class="btn btn-default btn-xs" data-lwp-bkdl="${i}">Als Datei</button>
                <button class="btn btn-default btn-xs" data-lwp-restore="${i}">Wiederherstellen</button>
            </td></tr>`).join('');
        return `
            <div class="lwp-toolbar">
                <span>Aktuell: ${esc(count(ov.store))}. Datei-Export ${last ? `zuletzt am ${esc(fmtDate(last))}` : 'noch nie'}.</span>
                <span class="lwp-sub" data-lwp-listsrc title="Wachen-/Fahrzeuglisten lädt der Planer selbst vom Spiel; der Katalog (Personal, Preise, Typen) ist eingebaut und lässt sich unten aus dem Spiel auffrischen">Spieldaten: ${['/api/buildings', '/api/vehicles'].map((u) => `${u.slice(5) === 'buildings' ? 'Wachen' : 'Fahrzeuge'} ${listSource[u] === 'lssm' ? '✅ übernommen' : listSource[u] === 'spiel' ? '⬇️ selbst geladen' : '–'}`).join(', ')} · Katalog: ${catalogStandText()}</span>
                <button class="btn btn-danger btn-sm" data-lwp-ovexport style="margin-left:auto">Jetzt als Datei sichern</button>
                <button class="btn btn-default btn-sm" data-lwp-ovimport>Datei einlesen</button>
            </div>
            <div class="lwp-scroll">
                ${syncBoxHtml()}
                ${section('backups', `💾 Schnappschüsse (${backups.length})`, `<p class="lwp-sub" style="margin:4px 0 8px">Der Planer legt automatisch Schnappschüsse an: höchstens alle 12 Stunden und vor Import, Zuweisen und Löschen von Vorlagen. Die letzten ${BACKUP_MAX} bleiben erhalten. Beim Wiederherstellen wird der jetzige Stand vorher selbst gesichert.</p>
                <table class="lwp-table">
                    <thead><tr><th>Zeitpunkt</th><th>Anlass</th><th>Inhalt</th><th></th></tr></thead>
                    <tbody>${rows || '<tr><td colspan="4"><p class="lwp-empty">Noch kein Schnappschuss. Der erste entsteht beim nächsten Speichern.</p></td></tr>'}</tbody>
                </table>`)}
                ${section('katalog', `📚 Katalog (${unknownTypes().length ? `${SYM.warn} ${unknownTypes().length} unbekannt` : SYM.ok})`, catalogHtml(), unknownTypes().length > 0 || katRun.busy)}
                ${section('speicher', '🧹 Speicher', storageHtml(), false)}
                ${section('selftest', `🩺 Selbsttest – liest der Planer das Spiel noch richtig? (${selftestBroken().length ? `${SYM.bad} ${selftestBroken().length}` : SYM.ok})`, selftestHtml(), selftestBroken().length > 0)}
            </div>`;
    }

    // D3: Kennzahlen merken und mit einem älteren Stand vergleichen. „base“ ist der letzte Stand, der mindestens 12 Std.
    // alt ist – so zeigt die Übersicht ungefähr „seit gestern“, auch wenn man sie mehrmals am Tag öffnet.
    const KPI_KEY = 'lwp_kpihist';
    const KPI_GAP = 12 * 3600e3;
    function kpiDeltas(vals, now = Date.now()) {
        const h = GM_getValue(KPI_KEY, null) || {};
        // last = Stand zu Beginn des aktuellen 12-Std.-Fensters; läuft es ab, wird er zum Vergleichsstand (base)
        if (!h.last) h.last = { ts: now, vals };
        else if (now - h.last.ts >= KPI_GAP) { h.base = h.last; h.last = { ts: now, vals }; }
        GM_setValue(KPI_KEY, h);
        if (!h.base) return {};
        const d = new Date(h.base.ts);
        const since = `seit ${d.getDate()}.${d.getMonth() + 1}.`;
        const out = {};
        for (const [k, v] of Object.entries(vals)) {
            const diff = v - (h.base.vals[k] ?? v);
            if (diff) out[k] = `${diff < 0 ? '▼' : '▲'} ${Math.abs(diff)} ${diff < 0 ? 'weniger' : 'mehr'} ${since}`;
        }
        return out;
    }

    // Reiter (v0.63.0, Wunsch vom 25.12.2026): 6 Hauptreiter, der Rest als Unterreiter. ov.tab ist immer die einzelne Seite
    // (z. B. „schritte“) – Kacheln und Links springen damit weiter direkt ans Ziel, der Hauptreiter ergibt sich daraus.
    const TAB_GROUPS = [
        ['start', '🏠 Übersicht', [['start', 'Übersicht']]],
        ['wachen', '🚒 Wachen', [['wachen', 'Liste'], ['schritte', 'Nächste Schritte'], ['dienst', 'Ausbau & Dienst'], ['umruesten', 'Umrüsten'], ['besatzung', 'Personal'], ['vorlagen', 'Vorlagen']]],
        ['einsaetze', '🚨 Einsätze & AAO', [['einsaetze', 'Einsätze & AAO']]],
        ['verband', '🤝 Verband', [['verband', 'Verband']]],
        ['geld', '💰 Credits', [['geld', 'Credits']]],
        ['einstellungen', '⚙️ Einstellungen', [['einstellungen', 'Funktionen'], ['sicherung', 'Sicherung & Abgleich']]],
    ];
    const TAB_SHORT = { einsaetze: 'Einsätze', einstellungen: 'Mehr' }; // Reiterleiste unten am Handy: schmale Namen
    const LASTSUB_KEY = 'lwp_lastsub'; // zuletzt offener Unterreiter je Hauptreiter (je Gerät)
    const groupOf = (tab) => TAB_GROUPS.find((x) => x[2].some((p) => p[0] === tab)) || TAB_GROUPS[0];
    // Klick auf einen Hauptreiter → welche Seite? Zuletzt offene, sonst die erste (rein, testbar)
    function groupPage(id, last) {
        const pages = (TAB_GROUPS.find((x) => x[0] === id) || TAB_GROUPS[0])[2].map((p) => p[0]);
        return pages.includes((last || {})[id]) ? last[id] : pages[0];
    }
    function tabNav(body) {
        const g = groupOf(ov.tab);
        const main = TAB_GROUPS.map(([id, label, pages]) => `<a href="#" class="${g[0] === id ? 'is-active' : ''}" data-lwp-group="${id}" data-lwp-pages="${pages.map((p) => p[0]).join(' ')}"${g[0] === id ? ' aria-current="page"' : ''}>${((i) => `<i>${label.slice(0, i)}</i> <span class="lwp-tab-l">${label.slice(i + 1)}</span><span class="lwp-tab-s">${TAB_SHORT[id] || label.slice(i + 1)}</span>`)(label.indexOf(' '))}</a>`).join('');
        const subs = g[2].length < 2 ? '' : `<nav class="lwp-subtabs" aria-label="Unterreiter">${g[2].map(([id, label]) => `<button type="button" class="${ov.tab === id ? 'is-active' : ''}" data-lwp-tab="${id}" aria-pressed="${ov.tab === id}">${label}</button>`).join('')}</nav>`;
        const all = !/data-lwp-sec=/.test(body) ? '' : '<span class="lwp-allsec"><button type="button" class="btn btn-link btn-xs" data-lwp-secall="1" title="Alle Themen dieser Seite aufklappen">▾ Alle auf</button><button type="button" class="btn btn-link btn-xs" data-lwp-secall="0" title="Alle Themen dieser Seite einklappen">▸ Alle zu</button></span>';
        return `<div class="lwp-navrow"><nav class="lwp-tabs">${main}</nav>${all}</div>${subs}`;
    }

    // Reiter „Übersicht“ (Start): Kennzahlen als Kacheln, ein Klick springt in den passenden Reiter
    function renderStartTab() {
        const { issues, gaps, unknownStations } = crewOverview();
        const planned = ov.entries.filter((e) => e.hasPlan);
        const openTotal = planned.reduce((s, e) => s + e.openN, 0);
        const costTotal = planned.reduce((s, e) => s + e.cost.total, 0);
        const warnTotal = ov.entries.filter((e) => e.warns.length).length;
        const crewBad = issues.filter((x) => x.level === 'bad').length;
        const crewUnk = issues.filter((x) => x.level === 'unk').length;
        const badGaps = gaps.filter((g) => g.level === 'bad');
        const missing = badGaps.reduce((s, g) => s + g.missing, 0);
        const assignOnly = gaps.filter((g) => g.level === 'ok').length;
        const off = fms6List();
        const offCrewed = off.filter((x) => (Number(x.v.assigned_personnel_count) || 0) > 0).length;
        const aus = ausbauList();
        const affordable = ov.credits !== null ? aus.filter((x) => x.next && x.next <= ov.credits).length : null;
        const schools = ov.buildings.filter((b) => (ov.catalog.buildings[b.building_type] || {}).school);
        const sInfo = schools.map((b) => {
            const catB = ov.catalog.buildings[b.building_type] || {};
            const key = ((ov.catalog.schoolings || {})[catB.school] || [])[0];
            return key ? schoolsFor(key.key, [b], ov.catalog)[0] : null;
        }).filter(Boolean);
        const free = sInfo.reduce((s, x) => s + x.free, 0);
        const rooms = sInfo.reduce((s, x) => s + x.rooms, 0);

        const refits = refitList();
        const refitOpen = refits.reduce((s, r) => s + r.open, 0);
        const refitNow = refits.reduce((s, r) => s + r.todo.length, 0);
        const refitCost = refits.reduce((s, r) => s + r.cost, 0);
        const delta = kpiDeltas({ crew: crewBad, train: missing, school: free, off: off.length, aus: aus.length, plan: openTotal, warn: warnTotal, refit: refitOpen });
        // Jede Kennzahl von früher (Kacheln) steht jetzt als Zeile in ihrem Themenkasten, mit Sprung auf die passende Seite
        const since = (k) => (delta[k] ? ` <span class="lwp-delta">${delta[k]}</span>` : '');
        const fact = (key, tab, level, html) => statusLine(level, `<span data-lwp-fact="${key}">${html}${since(key)}</span>`, `<a href="#" class="btn btn-default btn-xs" data-lwp-tab="${tab}">Ansehen</a>`);
        const steps = nextStepsList();
        const toLoad = crewLoadIds().length;

        // 1 · Personal
        const crewLvl = crewBad ? 'bad' : crewUnk ? 'unk' : 'ok';
        const trainLvl = missing ? 'bad' : unknownStations ? 'unk' : 'ok';
        const persLvl = [crewLvl, trainLvl].includes('bad') ? 'bad' : [crewLvl, trainLvl].includes('unk') ? 'unk' : 'ok';
        const personal = themeBox('st-personal', persLvl, 'Personal',
            [crewBad ? pl(crewBad, 'Fahrzeug', 'Fahrzeuge') : '', missing ? pl(missing, 'Person', 'Personen') : ''].filter(Boolean).join(' · ') || (persLvl === 'ok' ? 'alles passt' : 'ungeprüft'),
            `${fact('crew', 'besatzung', crewLvl, crewBad ? `<b>${pl(crewBad, 'Fahrzeug', 'Fahrzeuge')}</b> leer oder ohne Pflichtausbildung${crewUnk ? ` · ${crewUnk} unbekannt` : ''}` : crewUnk ? `Besatzung: ${crewUnk} unbekannt – „Personal prüfen“` : 'Besatzung: alle geprüften Fahrzeuge passen')}
            ${fact('train', 'besatzung', trainLvl, missing ? `Ausbildung: <b>${pl(missing, 'Person', 'Personen')}</b> ${missing === 1 ? 'fehlt' : 'fehlen'} an ${pl(badGaps.length, 'Stelle', 'Stellen')}${assignOnly ? ` · ${assignOnly}× nur zuweisen` : ''}` : unknownStations ? `Ausbildung: ${pl(unknownStations, 'Wache', 'Wachen')} ungeprüft` : `Ausbildung: ${assignOnly ? `${assignOnly}× genug da – nur zuweisen` : 'kein Bedarf für vorhandene Fahrzeuge'}`)}
            ${toLoad ? statusLine('unk', `<span title="Personalliste fehlt oder ist älter als 1 Std. – Besatzung und Ausbildung dort ungenau">👥 Personal veraltet: ${pl(toLoad, 'Wache', 'Wachen')}</span>`, '<button class="btn btn-default btn-xs" data-lwp-crewload>Personal prüfen</button>') : ''}
            ${((x) => (x ? `<div class="lwp-box-sub">Zuerst erledigen</div>${x}` : ''))(crewTopPreview(issues, gaps, 3))}
            ${roomPlanHtml(gaps, 3)}
            ${kursPreview(gaps, 3)}`);

        // 2 · Ausbau & Plan
        const planLvl = openTotal || aus.length || refitOpen ? 'warn' : 'ok';
        const plan = themeBox('st-plan', planLvl, 'Ausbau &amp; Plan', openTotal ? pl(openTotal, 'offener Punkt', 'offene Punkte') : 'nichts offen',
            `${fact('plan', 'schritte', openTotal ? 'warn' : 'ok', `${pl(planned.length, 'Wache', 'Wachen')} geplant${costTotal ? ` · <b>${fmtCredits(costTotal)}</b> Credits bis zum Soll` : ' · nichts mehr zu bezahlen'} · <b>${pl(openTotal, 'Punkt', 'Punkte')}</b> offen`)}
            ${fact('aus', 'dienst', aus.length ? 'warn' : 'ok', aus.length ? `<b>${aus.length} Gebäude</b> ausbaubar${affordable !== null ? ` · ${affordable} sofort bezahlbar` : ''}` : 'Alle Gebäude auf Höchststufe')}
            ${fact('refit', 'umruesten', refitOpen ? 'warn' : 'ok', refitOpen ? `<b>${pl(refitOpen, 'Fahrzeug', 'Fahrzeuge')}</b> umrüsten · ${refitNow} jetzt sinnvoll · ca. ${fmtCredits(refitCost)} Credits` : 'Umrüsten: alles fertig')}
            ${((x) => (x ? `<div class="lwp-box-sub">Nächste Schritte</div>${x}` : ''))(nextStepsPreview(3, steps))}`);

        // 4 · Wachen: Hinweise zuerst, darunter der Rest
        const warnE = ov.entries.filter((e) => e.warns.length);
        const wachen = themeBox('st-wachen', warnTotal || off.length ? 'warn' : 'ok', 'Wachen', warnTotal ? `${warnTotal} mit Hinweisen` : 'keine Hinweise',
            `${fact('warn', 'wachen', warnTotal ? 'warn' : 'ok', warnTotal ? `${pl(warnTotal, 'Wache', 'Wachen')} mit Hinweisen` : 'Keine Wache mit Hinweisen')}
            ${warnE.slice(0, 3).map((e) => statusLine('warn', `${stationLink(e.b)} · ${esc(warnText(e.warns[0]))}${e.warns.length > 1 ? ` <span class="lwp-sub">+${e.warns.length - 1}</span>` : ''}`, hrefBtn(`/buildings/${e.b.id}`, 'Öffnen'))).join('')}
            ${fact('off', 'besatzung', off.length ? 'warn' : 'ok', off.length ? `<b>${pl(off.length, 'Fahrzeug', 'Fahrzeuge')}</b> außer Dienst (Status 6) · ${offCrewed} davon mit Personal` : 'Alle Fahrzeuge im Dienst')}
            ${fact('school', 'besatzung', free ? 'ok' : schools.length ? 'wip' : 'unk', schools.length ? `Schulen: ${free} von ${rooms} Räumen frei` : 'Keine eigene Schule – Verbandsschulen nutzen')}
            ${lageStuckHtml()}
            ${lageKhHtml()}`);
        // Handy (Entwurf 3B): sechs Zahlen-Kacheln oben; die gleichen Zeilen in den Kästen blendet die Optik dort aus
        const num = (key, tab, level, title, value, sub = '') => `<a href="#" class="lwp-ntile is-${level}" data-lwp-tab="${tab}" data-lwp-num="${key}"><span>${SYM[level]} ${title}</span><b>${value}</b>${sub || delta[key] ? `<small>${[delta[key], sub].filter(Boolean).join(' · ')}</small>` : ''}</a>`;
        const nums = [
            num('crew', 'besatzung', crewLvl, 'Besatzung fehlt', pl(crewBad, 'Fahrzeug', 'Fahrzeuge'), crewUnk ? `${crewUnk} unbekannt` : ''),
            num('train', 'besatzung', trainLvl, 'Ausbildung fehlt', pl(missing, 'Person', 'Personen'), [unknownStations ? `${pl(unknownStations, 'Wache', 'Wachen')} ungeprüft` : '', assignOnly ? `${assignOnly}× nur zuweisen` : ''].filter(Boolean).join(' · ')),
            num('off', 'besatzung', off.length ? 'warn' : 'ok', 'Außer Dienst', pl(off.length, 'Fahrzeug', 'Fahrzeuge'), offCrewed ? `${offCrewed} mit Personal` : ''),
            num('aus', 'dienst', aus.length ? 'warn' : 'ok', 'Ausbaubar', `${aus.length} Gebäude`, affordable ? `${affordable} sofort bezahlbar` : ''),
            num('plan', 'schritte', openTotal ? 'warn' : 'ok', 'Plan offen', pl(openTotal, 'Punkt', 'Punkte'), costTotal ? `${fmtCredits(costTotal)} Credits` : ''),
            num('warn', 'wachen', warnTotal ? 'warn' : 'ok', 'Hinweise', pl(warnTotal, 'Wache', 'Wachen')),
        ].join('');
        return `<div class="lwp-scroll"><div class="lwp-ntiles">${nums}</div><div class="lwp-boxes"><div class="lwp-boxcol">${personal}${kalenderHtml()}</div><div class="lwp-boxcol">${plan}${wachen}</div></div></div>`;
    }
    // Themenkasten der Übersicht (v0.68.0): einklappbar wie jedes Thema; Symbol und Text in der Kopfzeile, Farbe nur dazu
    function themeBox(name, level, title, info, inner) {
        return section(name, `${level ? `<span aria-hidden="true">${SYM[level]}</span> ` : ''}<b>${title}</b>${info ? `<em>${info}</em>` : ''}`, `<div class="lwp-box-body">${inner}</div>`, true, `lwp-box${level ? ` is-${level}` : ''}`);
    }

    // Hinweise über den Reitern in einer Zeile (Sicherung, Selbsttest), Einzelheiten beim Aufklappen
    function noticeBar() {
        const list = [exportReminder() ? 'Pläne nicht als Datei gesichert' : '', DIAG.size ? 'Selbsttest meldet etwas' : ''].filter(Boolean);
        if (!list.length) return '';
        return section('hinweise', `${SYM.warn} <b>${pl(list.length, 'Hinweis', 'Hinweise')}</b><span class="lwp-notice-text">: ${list.join(' · ')}</span>`, `${exportReminder()}${diagHtml()}`, false, 'lwp-notice');
    }

    function overviewKpis() {
        const planned = ov.entries.filter((e) => e.hasPlan);
        const openTotal = planned.reduce((s, e) => s + e.openN, 0);
        const costTotal = planned.reduce((s, e) => s + e.cost.total, 0);
        const warnTotal = ov.entries.filter((e) => e.warns.length).length;
        const kpi = (val, label, cls = '') => `<div class="lwp-kpi ${cls}"><b>${val}</b><span>${label}</span></div>`;
        return `<div class="lwp-kpis">
            ${kpi(planned.length, 'Wachen geplant')}
            ${kpi(openTotal, 'offene Punkte')}
            ${kpi(fmtCredits(costTotal), 'Credits bis zum Soll')}
            ${kpi(warnTotal ? `⚠️ ${warnTotal}` : '0 ✔', 'Wachen mit Hinweisen', warnTotal ? 'is-warn' : '')}
        </div>`;
    }

    // D1: Kontostand groß in der Kopfzeile, dazu wie viele Ausbaustufen er sofort bezahlt
    function headMoney() {
        if (ov.credits === null) return '';
        const n = ausbauList().filter((x) => x.next && x.next <= ov.credits).length;
        return `<span class="lwp-head-money">💰 ${fmtCredits(ov.credits)} Credits${n ? ` <span class="lwp-head-sub">· ${pl(n, 'Ausbau', 'Ausbauten')} sofort bezahlbar</span>` : ''}</span>`;
    }

    const renderOverview = () => withHold(renderOverviewNow);
    function renderOverviewNow() {
        const body = ov.tab === 'start' ? renderStartTab()
            : ov.tab === 'wachen' ? renderWachenTab()
            : ov.tab === 'schritte' ? renderSchritteTab()
                : ov.tab === 'sicherung' ? renderSicherungTab()
                        : ov.tab === 'besatzung' ? renderBesatzungTab()
                        : ov.tab === 'einsaetze' ? renderEinsAaoTab()
                        : ov.tab === 'umruesten' ? renderUmruestenTab()
                        : ov.tab === 'dienst' ? renderDienstTab()
                        : ov.tab === 'verband' ? renderVerbandTab()
                        : ov.tab === 'geld' ? renderGeldTab()
                        : ov.tab === 'einstellungen' ? renderEinstellungenTab()
                        : renderVorlagenTab();
        ov.el.innerHTML = `
            <div class="lwp-card lwp-modal" role="dialog" aria-label="Wachenplaner">
                <div class="lwp-head" style="cursor:default">
                    <span class="lwp-title">Wachenplaner</span>
                    ${headMoney()}
                    ${selftestBroken().length ? `<a href="#" class="lwp-head-sub lwp-head-alert" data-lwp-tab="sicherung" title="Der Planer liest eine Stelle im Spiel nicht mehr richtig – Details unter Einstellungen → Sicherung → Selbsttest">🛑 Spiel geändert? (${selftestBroken().length})</a>` : ''}
                    ${ov.refreshing ? '<span class="lwp-refreshing lwp-head-sub">⏳ aktualisiere …</span>' : ''}
                    <span class="lwp-head-chips">
                        <button class="btn btn-default btn-xs lwp-headmore" data-lwp-headmore aria-label="Mehr: Export, Import, Neu laden" aria-expanded="false">⋯</button>
                        <span class="lwp-headmenu">
                            <button class="btn btn-default btn-xs" data-lwp-ovexport>Export</button>
                            <button class="btn btn-default btn-xs" data-lwp-ovimport>Import</button>
                            <button class="btn btn-default btn-xs" data-lwp-ovreload>Neu laden</button>
                        </span>
                        <button class="btn btn-default btn-xs" data-lwp-ovclose aria-label="Schließen">✕</button>
                    </span>
                </div>
                <div class="lwp-stripe"></div>
                ${noticeBar()}
                ${tabNav(body)}
                ${ov.tab === 'wachen' ? overviewKpis() : ''}
                <div class="lwp-tabpane" data-lwp-tabpane>${body}</div>
            </div>`;
        applyTheme(ov.el.querySelector('.lwp-card'));
        if (ov.tab === 'wachen' && !ov.assign) renderOverviewTable();
        // Handy: Unterreiter lassen sich wischen – der offene soll immer zu sehen sein
        const sub = ov.el.querySelector('.lwp-subtabs .is-active');
        if (sub) sub.parentElement.scrollLeft = sub.offsetLeft - sub.parentElement.offsetLeft - 40;
    }

    function closeOverview() {
        if (ov.el) ov.el.style.display = 'none';
    }

    // quick = false: nach Import/Wiederherstellen nie den alten Stand zeigen
    async function openOverview(fresh = false, quick = true) {
        injectStyles();
        if (!ov.el) {
            ov.el = document.createElement('div');
            ov.el.id = 'lwp-overview';
            ov.el.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.5)';
            document.body.appendChild(ov.el);
            bindOverviewEvents();
            setInterval(() => { liveTick().catch((e) => console.warn('[Wachenplaner] Live', e)); }, 4000);
        }
        ov.el.style.display = 'block';
        if (!ov.secOpen) ov.secOpen = { ...(GM_getValue(SECOPEN_KEY, null) || {}) };
        ov.editTpl = null;
        // Abgleich im Hintergrund (beim Öffnen immer, auch kurz nach dem letzten); kam etwas von anderen Geräten
        // (Pläne oder Einsätze), neu einlesen und neu zeichnen – sonst zeigt der Reiter Einsätze den alten Stand
        syncNow(true).then((r) => {
            if (!r || !(r.here || r.log) || !ov.entries) return;
            if (r.here) { ov.store = loadStore(); computeEntries(); }
            if (ov.el.style.display !== 'none' && !ov.editTpl) renderOverview();
        }).catch(() => null);
        // Seit dem letzten Laden im Spiel umbesetzt (Zuweisungsseite merkt die Wache)? Dann deren Personalliste neu lesen
        // (nur GET, mit Pause), Fahrzeuge frisch holen und auch den offenen Reiter neu zeichnen – sonst steht dort der alte Stand.
        const dirty = crewDirtyIds();
        if (dirty.length && ov.entries) {
            ov.refreshing = true;
            renderOverview();
            try { await refreshCrewDirty(dirty); await loadOverviewData(true); ov.loadedAt = Date.now(); } catch (e) { console.warn('[Wachenplaner] Nachladen nach Zuweisung', e); }
            ov.refreshing = false;
            if (ov.el.style.display !== 'none') renderOverview();
            return;
        }
        // D5: Schon einmal geladen (höchstens 10 Min. her)? Sofort den letzten Stand zeigen, im Hintergrund aktualisieren.
        // Nach dem Laden wird nur die Übersicht neu gezeichnet – in anderen Reitern stört kein Neuaufbau beim Arbeiten.
        if (quick && !fresh && ov.entries && ov.loadedAt && Date.now() - ov.loadedAt < 10 * 60e3) {
            ov.refreshing = true;
            renderOverview();
            loadOverviewData(false).then(() => {
                ov.loadedAt = Date.now();
                ov.refreshing = false;
                if (ov.el.style.display === 'none') return;
                if (ov.tab === 'start') renderOverview();
                else { const r = ov.el.querySelector('.lwp-refreshing'); if (r) r.remove(); }
            }).catch((e) => { ov.refreshing = false; console.warn('[Wachenplaner] Aktualisieren fehlgeschlagen', e); });
            return;
        }
        const small = (inner) => `<div class="lwp-card" style="position:absolute;top:38%;left:50%;transform:translateX(-50%);width:min(420px,90%)">
            <div class="lwp-head" style="cursor:default"><span class="lwp-title">Wachenplaner</span></div><div class="lwp-stripe"></div><div class="lwp-body">${inner}</div></div>`;
        ov.el.innerHTML = small('<p class="lwp-empty">Lade alle Wachen und Fahrzeuge …</p>');
        applyTheme(ov.el.querySelector('.lwp-card'));
        try {
            // Jedes Öffnen liest die Pläne neu (können sich in der Wachenseite geändert haben).
            // Wachen/Fahrzeuge kommen bis 60 s aus dem Zwischenspeicher, „Neu laden“ holt sie frisch.
            const dirtyNow = crewDirtyIds();
            if (dirtyNow.length) await refreshCrewDirty(dirtyNow);
            await loadOverviewData(fresh || dirtyNow.length > 0);
            ov.loadedAt = Date.now();
            ov.refreshing = false;
            renderOverview();
        } catch (e) {
            console.error('[Wachenplaner]', e);
            ov.el.innerHTML = small(`<div class="lwp-diag">Die Daten konnten nicht geladen werden (${esc(e.message)}). Prüfe, ob du eingeloggt bist, und lade neu.</div>
                <div class="lwp-foot"><button class="btn btn-default btn-sm" data-lwp-ovreload>Neu laden</button><button class="btn btn-link btn-sm" data-lwp-ovclose>Schließen</button></div>`);
        }
    }

    // Live: Ist die Übersicht offen und wird in einem anderen Tab zugewiesen (Zuweisungsseite markiert die Wache),
    // liest sie die betroffenen Wachen nach (nur GET) und zeichnet sich neu – ohne Schließen/Öffnen.
    // Wartet, bis 8 s lang nichts mehr zugewiesen wurde (nicht nach jedem Klick alles neu laden).
    // Nicht in Reitern mit Eingaben (Vorlagen, Sicherung, Formulare), dort ginge Getipptes verloren.
    // „Ausbau & Dienst“ nicht live: dort darf während eines Klicks nichts neu aufgebaut werden. AAO nur als Unterseite live.
    const LIVE_TABS = ['start', 'wachen', 'schritte', 'besatzung', 'umruesten'];
    const isLiveTab = (tab) => LIVE_TABS.includes(tab) || (tab === 'einsaetze' && ov.einsSub === 'aao');
    // Zusammengelegte Reiter (v0.45.0): alte Namen (Kacheln, Links) führen auf den neuen Reiter
    function openTabId(id) {
        if (id === 'aao') { ov.einsSub = 'aao'; return 'einsaetze'; }
        if (id === 'einsaetze' && !ov.einsSub) ov.einsSub = 'einsaetze';
        if (id === 'kalender' || id === 'lage') return 'start';
        return id === 'ausbau' ? 'dienst' : id;
    }
    function renderEinsAaoTab() {
        const sub = ov.einsSub === 'aao' ? 'aao' : 'einsaetze';
        const b = (id, label) => `<button class="btn btn-xs ${sub === id ? 'btn-danger' : 'btn-default'}" data-lwp-esub="${id}" aria-pressed="${sub === id}">${label}</button>`;
        return `<div class="lwp-toolbar"><span class="lwp-da-seg">${b('einsaetze', '📊 Einsätze auswerten')}${b('aao', '🚨 AAO prüfen')}</span></div>`
            + (sub === 'aao' ? renderAaoTab() : renderEinsaetzeTab());
    }
    function liveDirtyDue(d, now, quietMs = 8000) {
        const ts = Object.values(d || {}).map(dirtyTs).filter((t) => now - t < 864e5);
        return ts.length > 0 && now - Math.max(...ts) >= quietMs;
    }
    async function liveTick() {
        if (!ov.el || ov.el.style.display === 'none' || ov.refreshing || !ov.entries || ov.editTpl || ov.assign) return;
        if (!isLiveTab(ov.tab || 'start')) return;
        if (!liveDirtyDue(GM_getValue(CREWDIRTY_KEY, {}), Date.now())) return;
        const sc = ov.el.querySelector('.lwp-modal');
        const top = sc ? sc.scrollTop : 0;
        const open = { ...(ov.secOpen || {}) };
        ov.refreshing = true;
        const r = ov.el.querySelector('.lwp-head-chips');
        if (r && !ov.el.querySelector('.lwp-refreshing')) r.insertAdjacentHTML('beforebegin', '<span class="lwp-refreshing lwp-head-sub">⏳ aktualisiere nach Zuweisung …</span>');
        try { await refreshCrewDirty(crewDirtyIds()); await loadOverviewData(true); ov.loadedAt = Date.now(); } catch (e) { console.warn('[Wachenplaner] Live-Aktualisierung', e); }
        ov.refreshing = false;
        if (ov.el.style.display === 'none' || ov.editTpl || ov.assign) return;
        ov.secOpen = { ...open, ...(ov.secOpen || {}) };
        renderOverview();
        const sc2 = ov.el.querySelector('.lwp-modal');
        if (sc2) sc2.scrollTop = top;
    }

    function bindOverviewEvents() {
        // Auf-/zugeklappte Bereiche merken (toggle blubbert nicht → capture)
        ov.el.addEventListener('toggle', (ev) => {
            const d = ev.target;
            if (!d || !d.matches || !d.matches('[data-lwp-sec]')) return;
            // Beim Zeichnen meldet der Browser jeden offenen Bereich einmal – nur echte Klicks merken
            if (d.open === (d.dataset.lwpWas === '1')) return;
            d.dataset.lwpWas = d.open ? '1' : '0';
            secRemember([d]);
        }, true);
        ov.el.addEventListener('click', (ev) => {
            const t = ev.target;
            const on = (sel) => t.closest(sel);
            if (t === ov.el || on('[data-lwp-ovclose]')) { closeOverview(); return; }
            if (on('[data-lwp-syncsave],[data-lwp-syncnow],[data-lwp-syncoff]')) { syncBoxClick(t); return; }
            if ((ov.tab === 'dienst' || ov.tab === 'schritte') && daClick(t)) return;
            if (ov.tab === 'schritte' && shoppingClick(t)) return;
            if (ov.tab === 'vorlagen' && templateFileClick(t)) return;
            if (ov.tab === 'geld' && geldClick(t)) return;
            if (ov.tab === 'einstellungen' && einstellungenClick(t)) return;
            const sall = on('[data-lwp-secall]');
            if (sall) { secAll(sall.dataset.lwpSecall === '1'); return; }
            const esub = on('[data-lwp-esub]');
            if (esub) { ev.preventDefault(); ov.einsSub = esub.dataset.lwpEsub; renderOverview(); return; }
            const more = on('[data-lwp-headmore]');
            if (more) { more.setAttribute('aria-expanded', String(more.parentElement.classList.toggle('is-open'))); return; }
            if (on('[data-lwp-ovreload]')) { openOverview(true); return; }
            if (on('[data-lwp-ovexport]')) { exportData(); renderOverview(); return; }
            const dl = on('[data-lwp-bkdl]');
            if (dl) {
                const b = loadBackups()[Number(dl.dataset.lwpBkdl)];
                if (b) downloadJson(b.data, `lss-wachenplaner-schnappschuss-${new Date(b.ts).toISOString().slice(0, 16).replace(':', '-')}.json`);
                return;
            }
            const rs = on('[data-lwp-restore]');
            if (rs) {
                const b = loadBackups()[Number(rs.dataset.lwpRestore)];
                if (!b || !confirm(`Stand vom ${fmtDate(b.ts)} wiederherstellen?\nDer jetzige Stand wird vorher als Schnappschuss gesichert.`)) return;
                restoreBackup(Number(rs.dataset.lwpRestore));
                openOverview(false, false);
                return;
            }
            if (on('[data-lwp-ovimport]')) { importData(() => openOverview(false, false)); return; }
            if (on('[data-lwp-calreload]')) { ov.calEvents = null; renderOverview(); return; }
            if (on('[data-lwp-vbreload]')) { ov.vb = null; renderOverview(); return; }
            if (on('[data-lwp-swsignal]')) { swSignalToggle(); renderKeepScroll(); return; }
            const st = on('[data-lwp-selftestnow]');
            if (st) { st.disabled = true; runSelftestNow(st).then(() => { (ov.secOpen = ov.secOpen || {}).selftest = true; renderOverview(); }); return; }
            if (on('[data-lwp-katalog]')) { refreshCatalog(); return; }
            if (on('[data-lwp-cleanup]')) { cleanupStorage(ov.buildings, Object.values(ov.vehByBuilding).flat(), true); (ov.secOpen = ov.secOpen || {}).speicher = true; renderOverview(); return; }
            if (on('[data-lwp-orphans]')) { removeOrphanPlans(); (ov.secOpen = ov.secOpen || {}).speicher = true; renderOverview(); return; }

            const grp = on('[data-lwp-group]');
            const tab = grp || on('[data-lwp-tab]');
            if (tab) {
                ev.preventDefault();
                const last = GM_getValue(LASTSUB_KEY, null) || {};
                ov.tab = openTabId(grp ? groupPage(grp.dataset.lwpGroup, last) : tab.dataset.lwpTab);
                const gid = groupOf(ov.tab)[0];
                if (last[gid] !== ov.tab) GM_setValue(LASTSUB_KEY, { ...last, [gid]: ov.tab });
                ov.editTpl = null; ov.assign = null;
                renderOverview();
                return;
            }

            const link = on('[data-lwp-open],[data-lwp-href]');
            if (link) {
                ev.preventDefault();
                closeOverview();
                const url = link.dataset.lwpHref || `/buildings/${link.dataset.lwpOpen}`;
                // Im Spiel-Fenster (Lightbox) öffnen, wie bei Klicks auf der Karte
                if (typeof unsafeWindow.lightboxOpen === 'function') unsafeWindow.lightboxOpen(url);
                else location.href = url;
                return;
            }

            // Reiter „Wachen“: Auswahl und Vorlagen zuweisen
            if (on('[data-lwp-selall]')) { filteredEntries().forEach((e) => ov.selected.add(String(e.b.id))); renderOverviewTable(); return; }
            if (on('[data-lwp-selnone]')) { ov.selected.clear(); renderOverviewTable(); return; }
            if (on('[data-lwp-bulkassign]')) { bulkAssign(ov.el.querySelector('[data-lwp-bulktpl]').value); return; }
            if (on('[data-lwp-bulkdetach]')) { bulkDetach(); return; }
            if (on('[data-lwp-crewload]')) { loadCrew(on('[data-lwp-crewload]')); return; }
            if (on('[data-lwp-wholoads]')) { whoLoad(on('[data-lwp-wholoads]')); return; }
            const va = on('[data-lwp-vehcheckall]');
            if (va) { va.disabled = true; checkSameNameGroups(va).then(() => renderOverview()); return; }
            const vc = on('[data-lwp-vehcheck]');
            if (vc) {
                const [bid, ids] = vc.dataset.lwpVehcheck.split(':');
                vc.disabled = true;
                checkSameNameGroups(vc, ids.split(',').map((id) => [Number(bid), Number(id)])).then(() => renderOverview());
                return;
            }
            if (on('[data-lwp-aaoload]')) { loadAao(on('[data-lwp-aaoload]')); return; }
            if (on('[data-lwp-ewload]')) { loadEinsatzwert(on('[data-lwp-ewload]')); return; }
            if (on('[data-lwp-loadtrain]')) { loadAllTrainings(on('[data-lwp-loadtrain]')); return; }

            // Reiter „Vorlagen“
            // Automatische Zuordnung
            if (on('[data-lwp-autoopen]')) { ov.assign = buildAssignList(); renderOverview(); return; }
            if (on('[data-lwp-acancel]')) { ov.assign = null; renderOverview(); return; }
            if (on('[data-lwp-aapply]')) { applyAssignments(); return; }
            if (on('[data-lwp-aall]') || on('[data-lwp-anone]')) {
                const all = !!on('[data-lwp-aall]');
                ov.assign.forEach((a) => { a.checked = all ? !(ov.store.buildings[a.b.id] || {}).templateId : false; });
                renderOverview();
                return;
            }
            if (on('[data-lwp-sgtrain]')) { suggestLoadTrain(); return; }
            if (on('[data-lwp-sgopen]')) { suggest.list = computeSuggestions(); suggest.created.clear(); renderOverview(); suggestLoadTrain(); return; }
            if (on('[data-lwp-sgclose]')) { suggest.list = null; renderOverview(); return; }
            const sg = on('[data-lwp-sgcreate]');
            if (sg) {
                const s = suggest.list[Number(sg.dataset.lwpSgcreate)];
                if (!s) return;
                // Gleichen Namen nicht überschreiben – Zähler anhängen
                const names = new Set(Object.values(ov.store.templates).map((x) => x.name));
                let name = s.name;
                for (let k = 2; names.has(name); k++) name = `${s.name} (${k})`;
                const id = newTemplateId();
                ov.store.templates[id] = templateFromSuggestion(s, id, name);
                suggest.created.add(s.id);
                saveOverviewStore();
                renderOverview();
                return;
            }
            if (on('[data-lwp-tplnew]')) {
                const name = ov.el.querySelector('[data-lwp-newname]').value.trim();
                if (!name) { alert('Bitte einen Namen für die Vorlage eingeben.'); return; }
                const buildingType = Number(ov.el.querySelector('[data-lwp-newtype]').value);
                ov.editTpl = { id: newTemplateId(), name, buildingType, level: null, extensions: {}, vehicles: {} };
                renderOverview();
                return;
            }
            const edit = on('[data-lwp-tpledit]');
            if (edit) { ov.editTpl = JSON.parse(JSON.stringify(ov.store.templates[edit.dataset.lwpTpledit])); renderOverview(); return; }
            const copy = on('[data-lwp-tplcopy]');
            if (copy) {
                const src = ov.store.templates[copy.dataset.lwpTplcopy];
                ov.editTpl = { ...JSON.parse(JSON.stringify(src)), id: newTemplateId(), name: `${src.name} (Kopie)` };
                renderOverview();
                return;
            }
            const del = on('[data-lwp-tpldel]');
            if (del) {
                const id = del.dataset.lwpTpldel;
                const users = Object.keys(ov.store.buildings).filter((b) => ov.store.buildings[b].templateId === id);
                const msg = `Vorlage „${ov.store.templates[id].name}“ löschen?`
                    + (users.length ? `\n${users.length} Wachen nutzen sie. Ihr aktueller Soll-Zustand bleibt als eigener Plan erhalten.` : '');
                if (!confirm(msg)) return;
                for (const b of users) ov.store.buildings[b] = detachFromTemplate(getPlan(ov.store, b), ov.store);
                snapshot('vor Vorlage löschen');
                delete ov.store.templates[id];
                saveOverviewStore();
                renderOverview();
                return;
            }
            if (on('[data-lwp-tplsave]')) {
                const form = ov.el.querySelector('[data-lwp-tplform]');
                const name = form.querySelector('[data-lwp-tplname]').value.trim();
                if (!name) { alert('Bitte einen Namen eingeben.'); return; }
                const fields = readPlanFields(form);
                const errors = validateSpecs(ov.catalog, fields.vehicleSpecs);
                if (errors.length) { alert(`Wachenplaner – bitte korrigieren:\n\n${errors.join('\n')}`); return; }
                ov.store.templates[ov.editTpl.id] = { ...ov.editTpl, name, ...fields };
                ov.editTpl = null;
                saveOverviewStore();
                renderOverview();
                return;
            }
            if (on('[data-lwp-tplcancel]')) { ov.editTpl = null; renderOverview(); }
        });

        ov.el.addEventListener('input', (ev) => {
            if (ev.target.matches('[data-lwp-ovtext]')) { ov.filter.text = ev.target.value; renderOverviewTable(); }
        });
        ov.el.addEventListener('change', (ev) => {
            const t = ev.target;
            if (t.matches('[data-lwp-daq]')) { da.q = t.value; renderOverview(); return; }
            if (t.matches('[data-lwp-refitmode]')) {
                const all = loadRefitTargets();
                all[t.dataset.lwpRefitmode] = { mode: t.value };
                GM_setValue(REFIT_TARGET_KEY, all);
                (ov.secOpen = ov.secOpen || {})[`refit-${t.dataset.lwpRefitmode}`] = true;
                renderOverview();
                return;
            }
            // Vorlagen-Editor: Fahrzeuganzahl geändert → Ausstattungs-Bereich neu aufbauen
            const tplForm = t.closest('[data-lwp-tplform]');
            if (tplForm && t.matches('[data-lwp-veh]')) {
                ov.editTpl = { ...ov.editTpl, name: tplForm.querySelector('[data-lwp-tplname]').value, ...readPlanFields(tplForm) };
                renderOverview();
                return;
            }
            // Automatische Zuordnung: Haken und Auswahl je Wache
            if (t.matches('[data-lwp-acheck]')) {
                ov.assign[Number(t.dataset.lwpAcheck)].checked = t.checked;
                const c = ov.el.querySelector('[data-lwp-acount]');
                if (c) c.textContent = ov.assign.filter((a) => a.checked).length;
                return;
            }
            if (t.matches('[data-lwp-asel]')) {
                const a = ov.assign[Number(t.dataset.lwpAsel)];
                a.selected = t.value;
                a.checked = true; // wer auswählt, will zuweisen
                renderOverview();
                return;
            }
            // Vorschläge: Ausschluss-Haken ändern → merken und neu berechnen
            if (t.matches('[data-lwp-sgignore]')) {
                suggest.ignore[t.dataset.lwpSgignore] = t.checked;
                setSyncedSetting(SUGGEST_IGNORE_KEY, suggest.ignore);
                suggest.list = computeSuggestions();
                renderOverview();
                return;
            }
            if (geldChange(t) || einstellungenChange(t)) return;
            if (t.matches('[data-lwp-sel]')) {
                if (t.checked) ov.selected.add(t.dataset.lwpSel);
                else ov.selected.delete(t.dataset.lwpSel);
                showSelection();
                return;
            }
            if (t.matches('[data-lwp-who]')) { ov.who = t.value; renderKeepScroll(); return; }
            if (t.matches('[data-lwp-crewunder]')) { ov.crewFilter = { under: t.checked }; renderOverview(); return; }
            if (t.matches('[data-lwp-aaosearch]')) { ov.aaoSearch = t.value; renderOverview(); return; }
            if (t.matches('[data-lwp-aaoseen]')) { ov.aaoSeenOnly = t.checked; renderOverview(); return; }
            if (t.matches('[data-lwp-aaoswap]')) { setSyncedSetting(AAO_SWAP_KEY, Number(t.value)); aaoSwapLoad(); const lb = ov.el.querySelector('[data-lwp-aaoload]'); if (ov.aao && !ov.aao.error && lb) loadAao(lb); else ov.aao = null; return; }
            if (t.matches('[data-lwp-lvltype]')) { ov.lvlFilter = { type: t.value }; renderOverview(); return; }
            if (t.matches('[data-lwp-ovtype]')) ov.filter.type = t.value;
            else if (t.matches('[data-lwp-ovopen]')) ov.filter.onlyOpen = t.checked;
            else if (t.matches('[data-lwp-ovunplanned]')) ov.filter.showUnplanned = t.checked;
            else if (t.matches('[data-lwp-ovproblems]')) ov.filter.onlyProblems = t.checked;
            else return;
            renderOverviewTable();
        });
        document.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && ov.el && ov.el.style.display !== 'none') closeOverview();
        });
    }

    // ---------------------------------------------------------------
    // Fahrzeug bearbeiten / umrüsten: Soll-Werte vorausfüllen (nur mit #lwp).
    // Es wird NICHTS abgeschickt – Speichern klickt der Spieler selbst.
    // ---------------------------------------------------------------
    function setFieldValue(el, value) {
        el.value = String(value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function showBanner(form, html, cls) {
        const div = document.createElement('div');
        div.className = `alert ${cls}`;
        div.innerHTML = html;
        form.parentNode.insertBefore(div, form);
    }

    async function prefillVehicleForm() {
        const vehicleId = vehMatch[1];
        const mode = vehMatch[2];
        const form = document.querySelector(mode === 'edit' ? `form[action$="/vehicles/${vehicleId}"]` : 'form[action*="refit"]')
            || document.querySelector('form');
        if (!form) return;

        try {
            let vehicle;
            try { vehicle = await gameJson(`/api/vehicles/${vehicleId}`); } catch (e) {
                vehicle = (await gameJson('/api/vehicles')).find((v) => String(v.id) === vehicleId);
            }
            if (!vehicle) throw new Error('Fahrzeug nicht gefunden');
            const [catalog, building, vehicles] = await Promise.all([
                loadCatalog(),
                gameJson(`/api/buildings/${vehicle.building_id}`),
                gameJson(`/api/buildings/${vehicle.building_id}/vehicles`)
                    .catch(async () => (await gameJson('/api/vehicles')).filter((v) => v.building_id === vehicle.building_id)),
            ]);
            const store = loadStore();
            const eff = effectivePlan(Object.assign(emptyPlan(), store.buildings[vehicle.building_id] || {}), store);
            const fromHash = REFIT_HASH && mode === 'refit'
                ? Object.fromEntries(REFIT_HASH[1].split(',').map((p) => p.split(':')).map(([k, x]) => [k, Number(x)])) : null;
            const spec = fromHash || eff.vehicleSpecs[vehicle.vehicle_type];
            if (!spec) {
                showBanner(form, '📋 Wachenplaner: Für diesen Fahrzeugtyp ist in dieser Wache keine Ausstattung geplant.', 'alert-info');
                return;
            }
            const catVehicle = catalog.vehicles[vehicle.vehicle_type];
            const sameType = vehicles.filter((v) => v.vehicle_type === vehicle.vehicle_type).sort((a, b) => a.id - b.id);
            const target = targetForVehicle(spec, vehicle, building, sameType, catVehicle);

            const done = [];
            const problems = [];
            for (const f of SPEC_FIELDS) {
                if (!(f.key in target)) continue;
                const want = target[f.key];
                if (mode === 'edit' && f.edit) {
                    const el = form.querySelector(`[name="${f.edit}"]`);
                    if (!el) { problems.push(`${f.label}: Feld nicht gefunden`); continue; }
                    if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === String(want))) {
                        problems.push(`${f.label}: ${want} ist hier nicht wählbar`);
                        continue;
                    }
                    setFieldValue(el, want);
                    done.push(`${f.text ? 'Name' : f.label}: ${want}`);
                }
                if (mode === 'refit' && f.refit) {
                    // Das Umrüsten-Formular hat pro Wert ein Zahlenfeld, einen Schieber und ein verstecktes Feld
                    const hidden = form.querySelector(`[name="${f.refit}"]`);
                    const box = hidden && hidden.parentElement;
                    const num = box && box.querySelector('input[type="number"]');
                    if (!num) { problems.push(`${f.label}: Feld nicht gefunden`); continue; }
                    let value = want;
                    if (num.max !== '' && value > Number(num.max)) { problems.push(`${f.label}: ${want} über Maximum ${num.max}, auf ${num.max} gesetzt`); value = Number(num.max); }
                    if (num.min !== '' && value < Number(num.min)) { problems.push(`${f.label}: ${want} unter Minimum ${num.min}, auf ${num.min} gesetzt`); value = Number(num.min); }
                    setFieldValue(num, value);
                    const range = box.querySelector('input[type="range"]');
                    if (range) setFieldValue(range, value);
                    hidden.value = String(value);
                    done.push(`${f.label}: ${value}`);
                }
            }
            if (mode === 'refit') {
                // Spieldaten zeigen eine laufende Umrüstung (48 Std.) nicht → Abschicken des Spielers merken,
                // damit der Reiter „Umrüsten“ das Fahrzeug nicht noch einmal anbietet. Nur merken, nichts auslösen.
                form.addEventListener('submit', () => {
                    const all = GM_getValue(REFITTING_KEY, {}) || {};
                    all[vehicleId] = Date.now();
                    GM_setValue(REFITTING_KEY, all);
                });
                const name = form.querySelector('[name="vehicle_fitting_template[template_caption]"]');
                if (name && !name.value.trim()) setFieldValue(name, 'Wachenplaner');
            }

            const list = done.length ? `<br>${done.map(esc).join(' · ')}` : '';
            const warn = problems.length ? `<br><strong>Achtung:</strong> ${problems.map(esc).join(' · ')}` : '';
            showBanner(form,
                done.length
                    ? `📋 <strong>Wachenplaner</strong> hat die Soll-Werte eingetragen. Bitte prüfen und selbst speichern.${list}${warn}`
                    : `📋 Wachenplaner: Auf dieser Seite gibt es nichts vorauszufüllen.${warn}`,
                problems.length ? 'alert-warning' : 'alert-success');
        } catch (e) {
            console.error('[Wachenplaner]', e);
            showBanner(form, `📋 Wachenplaner: Vorausfüllen fehlgeschlagen (${esc(e.message)}).`, 'alert-danger');
        }
    }

    // ---------------------------------------------------------------
    // Kalender: Wann enden Lehrgänge und Bauten, und was wird danach möglich?
    // Lehrgänge (im Spiel geprüft, v0.16): /api/schoolings → {result:[{id, education_title, running,
    // finish_time, building_id}]}; Schulen in /api/buildings tragen schoolings[{id, education (Schlüssel),
    // education_end_time}]; die Raumseite /schoolings/{id} listet Teilnehmer mit Link auf ihre Wache.
    // Bauten: Erweiterung mit available:false = im Bau. Das Bauende steht nicht in der API → Wachenseite
    // lesen; findet sich dort keine Zeit, Schätzung aus erstem Sehen + Bauzeit aus dem Katalog („ca.“).
    // Alles nur GET; Raumteilnehmer und Bauenden werden gemerkt, bis der Termin vorbei ist.
    // ---------------------------------------------------------------
    const CAL_KEY = 'lwp_cal'; // { rooms: {raumId: {end, key, title, stations:{wachenId:n}}}, builds: {"wache:typ": {end, estimated, seen}} }

    // Lese-Version: Steigt, wenn parseBuildEnd neue Formen kennt → gemerkte Schätzungen sofort neu lesen statt erst nach 1 Std.
    const BUILD_PARSER = 2;
    const loadCal = () => Object.assign({ rooms: {}, builds: {} }, GM_getValue(CAL_KEY, {}) || {});

    // "7 Tage", "12 Stunden", "1 Tag 6 Stunden" → Millisekunden (0, wenn nicht lesbar)
    function durationMs(text) {
        let ms = 0;
        const s = String(text || '');
        const unit = { tag: 864e5, tage: 864e5, stunde: 36e5, stunden: 36e5, std: 36e5, minute: 6e4, minuten: 6e4, min: 6e4 };
        for (const m of s.matchAll(/(\d+)\s*(Tage?|Stunden?|Std\.?|Minuten?|Min\.?)/gi)) {
            ms += Number(m[1]) * (unit[m[2].toLowerCase().replace('.', '')] || 0);
        }
        return ms;
    }

    // Restzeit oder Endzeit aus dem Status-Feld einer Erweiterungszeile lesen.
    // Mögliche Formen: Endzeit im Attribut data-end-time (seit 12/2026, Millisekunden), Countdown-Script mit Sekunden,
    // „noch 2 Tage 04:10:00“, „fertig am 09.12.2026 14:24“.
    function parseBuildEnd(cell, now) {
        const html = cell.innerHTML;
        const attr = html.match(/data-end-time=["']?(\d{9,})/);
        if (attr) {
            const v = Number(attr[1]);
            return v < 1e12 ? v * 1000 : v; // Sekunden oder Millisekunden
        }
        const text = cell.textContent.replace(/\s+/g, ' ');
        const sec = html.match(/[Cc]ountdown\w*\(\s*["']?(\d{2,})/);
        if (sec) return now + Number(sec[1]) * 1000;
        const date = text.match(/(\d{2})\.(\d{2})\.(\d{4})[^\d]+(\d{1,2}):(\d{2})/);
        if (date) return new Date(Number(date[3]), Number(date[2]) - 1, Number(date[1]), Number(date[4]), Number(date[5])).getTime();
        const clock = text.match(/(?:(\d+)\s*Tage?\s*)?(\d{1,2}):(\d{2}):(\d{2})/);
        if (clock) return now + ((Number(clock[1] || 0) * 24 + Number(clock[2])) * 3600 + Number(clock[3]) * 60 + Number(clock[4])) * 1000;
        const words = durationMs(text);
        return /noch|verbleib|restzeit/i.test(text) && words ? now + words : null;
    }

    // Erweiterungen im Bau: { "wache:typ": {end, estimated} } – liest die Wachenseite nur für Wachen,
    // deren Bauende noch unbekannt oder nur geschätzt ist.
    async function loadBuilds(buildings, catalog, cal) {
        const now = Date.now();
        const active = {};
        for (const b of buildings) {
            const catB = catalog.buildings[b.building_type] || {};
            const inBau = (b.extensions || []).filter((e) => e.available === false);
            if (!inBau.length) continue;
            let page = null;
            for (const e of inBau) {
                const id = `${b.id}:${e.type_id}`;
                const prev = cal.builds[id];
                // Bekannte Endzeit behalten; geschätzte höchstens einmal pro Stunde neu von der Wachenseite lesen
                // Ohne Endzeit (keine Bauzeit im Katalog) ebenfalls höchstens einmal pro Stunde nachsehen
                const recent = now - ((prev && prev.checked) || 0) < 36e5 && (prev && prev.parser) === BUILD_PARSER;
                if (prev && ((prev.end > now && (!prev.estimated || recent)) || (prev.end === null && recent))) { active[id] = prev; continue; }
                const ext = (catB.extensions || [])[e.type_id] || {};
                let end = null;
                try {
                    if (page === null) {
                        const res = await fetch(`/buildings/${b.id}`, { credentials: 'same-origin' });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        page = new DOMParser().parseFromString(await res.text(), 'text/html');
                        await new Promise((r) => setTimeout(r, 150)); // Spielserver schonen
                    }
                    const row = [...page.querySelectorAll('#ausbauten tbody tr')]
                        .find((tr) => (tr.querySelector('b') || {}).textContent?.trim() === (e.caption || ext.caption));
                    if (row) end = parseBuildEnd(row.lastElementChild, now);
                } catch (err) { page = false; }
                const seen = (prev && prev.seen) || now;
                active[id] = end
                    ? { end, estimated: false, seen }
                    : { end: seen + (durationMs(ext.duration) || 0), estimated: true, seen, checked: now, parser: BUILD_PARSER };
                if (!end && !durationMs(ext.duration)) active[id].end = null;
            }
        }
        if (Object.keys(active).length && !Object.values(active).some((x) => !x.estimated)) {
            diag('Bauende: Das Spiel zeigt keine lesbare Restzeit – Fertigstellung ist nur geschätzt (erstes Sehen + Bauzeit).');
        }
        cal.builds = active;
        return active;
    }

    // Laufende Lehrgänge: { raumId: {end, key, title, stations:{wachenId:n}} }
    async function loadCourses(buildings, catalog, cal) {
        const now = Date.now();
        let list = [];
        try {
            const raw = await gameJson('/api/schoolings');
            selfCheck('lehrgaenge', !!raw && Array.isArray(raw.result), 'Liste der Lehrgänge hat ein anderes Format');
            list = (raw.result || []).filter((r) => r.running);
        } catch (e) {
            diag('Lehrgänge: /api/schoolings ist nicht lesbar – Kalender ohne Lehrgänge.');
            return {}; // gemerkte Räume behalten, nur diesmal nichts zeigen
        }
        // Schlüssel des Lehrgangs: aus den eigenen Schulen, sonst über den Titel aus dem Katalog
        const keyById = {};
        for (const b of buildings) for (const s of b.schoolings || []) keyById[s.id] = s.education;
        const all = Object.values(catalog.schoolings || {}).flat();
        const keyByTitle = (t) => {
            const s = all.find((x) => x.caption === t || x.staffList === t || x.caption.replace(/ Lehrgang$/, '') === t);
            return s ? s.key : null;
        };
        const own = new Set(buildings.map((b) => String(b.id)));
        const rooms = {};
        for (const r of list) {
            // "2026-12-09 14:24:10 +0100" → ISO "2026-12-09T14:24:10+01:00"
            const iso = String(r.finish_time || '').trim().replace(' ', 'T').replace(/\s*([+-]\d{2}):?(\d{2})$/, '$1:$2');
            const end = new Date(iso).getTime() || null;
            if (end && end < now) continue;
            const prev = cal.rooms[r.id];
            // Nur Räume mit gelesenen Teilnehmern merken – leere/fehlgeschlagene beim nächsten Mal neu lesen
            if (prev && Object.keys(prev.stations || {}).length) { rooms[r.id] = { ...prev, end }; continue; }
            const stations = {};
            try {
                const res = await fetch(`/schoolings/${r.id}`, { credentials: 'same-origin' });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const html = await res.text();
                const d = new DOMParser().parseFromString(html, 'text/html');
                for (const a of d.querySelectorAll('table tbody tr a[href^="/buildings/"]')) {
                    const id = a.getAttribute('href').split('/')[2];
                    if (own.has(id)) stations[id] = (stations[id] || 0) + 1;
                }
                await new Promise((res) => setTimeout(res, 150));
            } catch (e) { /* Raum ohne Teilnehmerliste: trotzdem mit Endzeit zeigen */ }
            rooms[r.id] = { end, key: keyById[r.id] || keyByTitle(r.education_title), title: r.education_title, school: r.building_id, stations };
        }
        cal.rooms = rooms;
        return rooms;
    }

    // Ausbildungsbedarf einer Wache je Schlüssel – gleiche Rechnung wie in der Schule:
    // max(Plan, volle Besatzung aller vorhandenen/geplanten Fahrzeuge + Fahrzeuge für nicht einsatzbereite Erweiterungen)
    function stationTrainingNeed(b, vehicles, catalog, store) {
        const eff = effectivePlan(Object.assign(emptyPlan(), store.buildings[b.id] || {}), store);
        const need = { ...crewDemand(eff, vehicles, catalog).trainings };
        for (const x of extensionVehicleNeeds(b, vehicles, catalog)) {
            for (const [k, n] of Object.entries(x.trainings)) need[k] = (need[k] || 0) + n;
        }
        for (const [k, n] of Object.entries(eff.trainings || {})) need[k] = Math.max(need[k] || 0, Number(n) || 0);
        return need;
    }

    // Alle Termine als Liste: [{ end, estimated, kind:'course'|'build', b, title, effect, tone }]
    // Startmeldung und Übersicht können gleichzeitig laden: dann nur einmal beim Spiel abfragen
    // und den gemerkten Stand nicht gegenseitig überschreiben.
    let calFetch = null;
    function fetchCalData(buildings, catalog) {
        if (!calFetch) {
            calFetch = (async () => {
                const cal = loadCal();
                const rooms = await loadCourses(buildings, catalog, cal);
                const builds = await loadBuilds(buildings, catalog, cal);
                GM_setValue(CAL_KEY, cal);
                return { rooms, builds };
            })().finally(() => { calFetch = null; });
        }
        return calFetch;
    }

    async function collectCalendar(buildings, vehByBuilding, catalog) {
        const { rooms, builds } = await fetchCalData(buildings, catalog);
        const byId = Object.fromEntries(buildings.map((b) => [String(b.id), b]));
        const train = loadTrainCache();
        const store = loadStore();
        const events = [];

        // Lehrgänge pro Wache und Schlüssel zusammenfassen (mehrere Räume gleicher Endzeit)
        const perStation = {};
        for (const [rid, r] of Object.entries(rooms)) {
            const ids = Object.keys(r.stations || {});
            if (!ids.length) {
                events.push({ end: r.end, kind: 'course', b: byId[r.school] || null, title: `Lehrgang ${r.title}`, effect: 'Teilnehmer nicht lesbar', tone: 'unk', rid });
                continue;
            }
            for (const id of ids) {
                const k = `${id}|${r.key || r.title}|${r.end}`;
                perStation[k] = perStation[k] || { id, key: r.key, title: r.title, end: r.end, n: 0 };
                perStation[k].n += r.stations[id];
            }
        }
        for (const c of Object.values(perStation)) {
            const b = byId[c.id];
            if (!b) continue;
            const cap = c.key ? trainingCaption(catalog, c.key) : c.title;
            const t = train[c.id];
            const need = c.key ? (stationTrainingNeed(b, vehByBuilding[c.id] || [], catalog, store)[c.key] || 0) : 0;
            let effect = `+${c.n} ${cap}`;
            let tone = 'info';
            if (need && t) {
                const after = (t.counts[c.key] || 0) + c.n;
                if (after >= need) { effect += ` → reicht dann (${after}/${need})`; tone = 'ok'; } else { effect += ` → dann ${after}/${need}, fehlen noch ${need - after}`; tone = 'wip'; }
                const buy = extensionVehicleNeeds(b, vehByBuilding[c.id] || [], catalog).find((x) => x.trainings[c.key]);
                if (buy && after >= need) effect += `, dann ${catalog.vehicles[buy.typeId].caption} für ${buy.ext} kaufen`;
            } else if (need) {
                effect += ` (Bedarf ${need}, Ausbildungsstand nicht geladen)`;
            }
            events.push({ end: c.end, kind: 'course', b, title: `Lehrgang ${cap}`, effect, tone });
        }

        // Bauten: was ist nach Fertigstellung nötig, damit die Erweiterung einsatzbereit ist?
        for (const [id, x] of Object.entries(builds)) {
            const [bid, typeId] = id.split(':');
            const b = byId[bid];
            if (!b) continue;
            const catB = catalog.buildings[b.building_type] || {};
            const ext = (catB.extensions || [])[typeId] || {};
            const types = (ext.unlocksVehicleTypes || []).map(String).filter((t) => catalog.vehicles[t]);
            const has = (vehByBuilding[bid] || []).some((v) => types.includes(String(v.vehicle_type)));
            let effect = 'danach einsatzbereit schalten';
            let tone = 'ok';
            if (types.length && !has) {
                const cheapest = types.slice().sort((a, c) => (catalog.vehicles[a].credits || 0) - (catalog.vehicles[c].credits || 0))[0];
                const cv = catalog.vehicles[cheapest];
                effect = `braucht ${cv.caption} (${fmtCredits(cv.credits)} Credits)`;
                tone = 'info';
                const t = train[bid];
                const missing = Object.entries(vehicleTrainingFull(cheapest, catalog))
                    .map(([k, n]) => ({ k, n, have: t ? (t.counts[k] || 0) + ((t.inTraining || {})[k] || 0) : null }))
                    .filter((m) => m.have === null || m.have < m.n);
                if (missing.length) {
                    effect += `; Ausbildung ${missing.map((m) => `${trainingCaption(catalog, m.k)} ${m.have === null ? '?' : m.have}/${m.n}`).join(', ')} – jetzt Lehrgang starten, dann ist beides gleichzeitig fertig`;
                    tone = 'wip';
                }
            }
            events.push({ end: x.end, estimated: x.estimated, kind: 'build', b, title: `${extensionCaption(catB, Number(typeId))} im Bau`, effect, tone });
        }
        return events.sort((a, c) => (a.end || Infinity) - (c.end || Infinity));
    }

    const dayLabel = (ts) => {
        const d = new Date(ts); const t = new Date();
        const diff = Math.round((new Date(d.toDateString()) - new Date(t.toDateString())) / 864e5);
        if (diff === 0) return 'Heute';
        if (diff === 1) return 'Morgen';
        return d.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit' });
    };
    const timeLabel = (e) => (e.end ? `${e.estimated ? 'ca. ' : ''}${new Date(e.end).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : '?');
    const CAL_ICON = { course: '🎓', build: '🏗️' };
    // Symbole zusätzlich zur Farbe (Rot-Grün-Schwäche): Form statt nur Farbe unterscheidet die Fälle
    const CAL_MARK = {
        ok: { sym: '✅', title: 'reicht' },
        wip: { sym: '🛑', title: 'reicht nicht' },
        unk: { sym: '❔', title: 'unbekannt' },
    };

    // Termine nach Tagen gruppiert; linkAttr = Attribut, mit dem der jeweilige Bereich Wachen öffnet
    function calendarHtml(events, linkAttr) {
        if (!events.length) return '<p class="lwp-empty">Gerade laufen keine Lehrgänge und nichts ist im Bau.</p>';
        const groups = [];
        for (const e of events) {
            const label = e.end ? dayLabel(e.end) : 'Ende unbekannt';
            if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, list: [] });
            groups[groups.length - 1].list.push(e);
        }
        return groups.map((g) => `<div class="lwp-group"><div class="lwp-group-head"><span>${esc(g.label)}</span><span class="lwp-num">${g.list.length}</span></div>
            ${g.list.map((e) => `<div class="lwp-row"><span class="lwp-cal-time">${esc(timeLabel(e))}</span><div class="lwp-row-main" style="flex:1">
                ${CAL_ICON[e.kind]} ${e.b ? `<a href="/buildings/${e.b.id}" ${linkAttr}="${e.b.id}"><b>${esc(e.b.caption)}</b></a> · ` : ''}${esc(e.title)}
                <div class="lwp-sub lwp-cal-${e.tone}">${esc(e.effect)}${CAL_MARK[e.tone] ? ` <span class="lwp-cal-mark" title="${CAL_MARK[e.tone].title}">${CAL_MARK[e.tone].sym}</span>` : ''}</div>
            </div></div>`).join('')}</div>`).join('');
    }

    // ---------------------------------------------------------------
    // Meldung beim Spielstart: Was ist nicht einsatzbereit, und was fehlt dafür?
    // Nutzt nur gemerkte Ausbildungsstände; fehlen welche, lädt ein Knopf gezielt nur diese Wachen.
    // ---------------------------------------------------------------
    const NOTICE_HIDE_KEY = 'lwp_notice_hidden'; // Datum (JJJJ-MM-TT), an dem „Heute ausblenden“ geklickt wurde
    const NOTICE_DELAY = 4000;                    // erst nach dem Spielstart laden
    // Lokales Datum (nicht UTC), damit „Heute“ um Mitternacht wechselt
    const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

    // Reihenfolge = Wichtigkeit in der Meldung
    const NOTICE_CATS = [
        { id: 'ready', title: 'Vermutlich einschaltbar', hint: 'Alles scheint da zu sein. Im Spiel auf „Einsatzbereit“ schalten.' },
        { id: 'vehicle', title: 'Fahrzeug fehlt' },
        { id: 'partial', title: 'Fahrzeuge unvollständig' },
        { id: 'training', title: 'Ausbildung fehlt' },
        { id: 'staff', title: 'Personal fehlt' },
        { id: 'unknown', title: 'Grund noch unbekannt', hint: 'Ausbildungsstand dieser Wachen ist noch nicht geladen.' },
        { id: 'other', title: 'Sonstiges' },
    ];

    function noticeCategory(w) {
        if (w.ready) return 'ready';
        if (w.fix && w.fix.trainFirst) return 'training'; // Kauf allein hilft nicht: erst ausbilden
        const r = w.reasons.join(' ');
        if (/kein Fahrzeug|keine Fahrzeuge/.test(r)) return 'vehicle';
        if (/erst \d+ von \d+ Fahrzeugen/.test(r)) return 'partial';
        if (/^Ausbildung | Ausbildung /.test(` ${r}`)) return 'training';
        if (/Personal/.test(r)) return 'staff';
        if (/nicht geladen/.test(r)) return 'unknown';
        return 'other';
    }

    // Auf- oder zugeklappt wird gemerkt: wer sie zuklappt, sieht beim nächsten Start nur die schmale Leiste
    const NOTICE_OPEN_KEY = 'lwp_notice_open';
    const notice = { el: null, items: [], fresh: [], soon: [], catalog: null, open: GM_getValue(NOTICE_OPEN_KEY, true) };
    const NOTICE_SOON = 24 * 36e5; // „Demnächst fertig“: Termine der nächsten 24 Stunden

    // ---------------------------------------------------------------
    // Neue Wachen erkennen: Der Planer merkt sich alle bekannten Gebäude-IDs. Beim allerersten Start
    // gelten alle vorhandenen als bekannt; danach ist jede weitere „neu“, bis sie eine Vorlage hat
    // oder mit „Später“ weggeklickt wird.
    // ---------------------------------------------------------------
    const KNOWN_KEY = 'lwp_known_buildings';

    function markKnown(ids) {
        const known = new Set((GM_getValue(KNOWN_KEY, null) || []).map(String));
        ids.forEach((id) => known.add(String(id)));
        GM_setValue(KNOWN_KEY, [...known]);
    }

    function findNewBuildings(buildings, catalog, store) {
        const stored = GM_getValue(KNOWN_KEY, null);
        if (!stored) { markKnown(buildings.map((b) => b.id)); return []; } // erster Start: nichts ist neu
        const known = new Set(stored.map(String));
        return buildings
            .filter((b) => !known.has(String(b.id)))
            .filter((b) => { const c = catalog.buildings[b.building_type] || {}; return !c.isDispatchCenter && !c.isStagingArea; })
            .filter((b) => !(store.buildings[b.id] || {}).templateId)
            .map((b) => ({ b, ...templateCandidates(b, store.templates, catalog) }));
    }

    async function collectNotice() {
        const [catalog, buildings, vehicles] = await Promise.all([
            loadCatalog(), gameList('/api/buildings'), gameList('/api/vehicles'),
        ]);
        const vb = {};
        for (const v of vehicles) (vb[v.building_id] = vb[v.building_id] || []).push(v);
        const train = loadTrainCache();
        const items = [];
        for (const b of buildings) {
            for (const w of buildingWarnings(b, catalog, vb[b.id] || [], train[b.id] || null)) {
                if (!/einsatzbereit/.test(w.text)) continue; // nur „nicht einsatzbereit“, keine Werbe-Hinweise
                items.push({ b, w, cat: noticeCategory(w) });
            }
        }
        notice.catalog = catalog;
        notice.fresh = findNewBuildings(buildings, catalog, loadStore());
        // Termine der nächsten 24 Stunden (Lehrgänge und Bauten)
        try {
            const soon = Date.now() + NOTICE_SOON;
            notice.soon = (await collectCalendar(buildings, vb, catalog)).filter((e) => e.end && e.end <= soon);
        } catch (e) { console.warn('[Wachenplaner] Kalender', e); notice.soon = []; }
        return items;
    }

    function renderFresh() {
        if (!notice.fresh.length) return '';
        return `<div class="lwp-group"><div class="lwp-group-head"><span>Neue Wachen</span><span class="lwp-num">${notice.fresh.length}</span></div>
            <div class="lwp-sub" style="margin:3px 0">Gleich mit einer Vorlage planen, dann zeigt der Planer, was noch fehlt.</div>
            ${notice.fresh.map((f, i) => `<div class="lwp-row"><div class="lwp-row-main">
                <a href="/buildings/${f.b.id}" data-lwp-nopen="${f.b.id}"><b>${esc(f.b.caption)}</b></a>
                <span class="lwp-sub">${esc(typeCaption(notice.catalog, f.b.building_type))}</span>
                ${f.options.length
        ? `<div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap">
                        <select class="form-control input-sm" data-lwp-fsel="${i}" style="width:auto;max-width:100%">
                            ${f.options.map((o) => `<option value="${esc(optionValue(o))}">${esc(optionLabel(o))}</option>`).join('')}
                        </select>
                        <button class="btn btn-danger btn-xs" data-lwp-fassign="${i}">Zuweisen</button>
                        <button class="btn btn-link btn-xs" data-lwp-flater="${i}">Später</button></div>`
        : `<div class="lwp-sub">Für diesen Wachentyp gibt es noch keine Vorlage. <button class="btn btn-link btn-xs" data-lwp-flater="${i}">OK</button></div>`}
            </div></div>`).join('')}</div>`;
    }

    function renderNotice() {
        const items = notice.items;
        const stations = new Set(items.map((i) => i.b.id)).size;
        const fixCost = items.filter((i) => i.cat === 'vehicle').reduce((s, i) => s + (i.w.fix ? i.w.fix.cost : 0), 0);
        const unknownIds = [...new Set(items.filter((i) => i.cat === 'unknown').map((i) => i.b.id))];
        const ready = items.filter((i) => i.cat === 'ready').length;

        const sections = NOTICE_CATS.map((c) => {
            const list = items.filter((i) => i.cat === c.id);
            if (!list.length) return '';
            const extra = c.id === 'vehicle' && fixCost ? `, ca. ${fmtCredits(fixCost)} Credits` : '';
            return `<div class="lwp-group"><div class="lwp-group-head"><span>${esc(c.title)}</span><span class="lwp-num">${list.length}${extra}</span></div>
                ${c.hint ? `<div class="lwp-sub" style="margin:3px 0">${esc(c.hint)}</div>` : ''}
                ${list.map((i) => `<div class="lwp-row"><div class="lwp-row-main">
                    <a href="/buildings/${i.b.id}" data-lwp-nopen="${i.b.id}"><b>${esc(i.b.caption)}</b></a>
                    <span>${esc(i.w.text.replace(/ ist nicht einsatzbereit$/, '').replace(/^Wache ist auf „nicht einsatzbereit“ geschaltet$/, 'ganze Wache'))}</span>
                    ${c.id !== 'ready' && c.id !== 'unknown' && i.w.reasons.length ? `<div class="lwp-sub">${esc(i.w.reasons.join('; '))}</div>` : ''}
                </div></div>`).join('')}</div>`;
        }).join('');

        notice.el.innerHTML = `
            <div class="lwp-head" data-lwp-ntoggle>
                <span class="lwp-title">${items.length ? 'Nicht einsatzbereit' : 'Wachenplaner'}</span>
                <span class="lwp-head-chips">
                    ${notice.fresh.length ? `<span class="lwp-chip lwp-info">${notice.fresh.length} neu</span>` : ''}
                    ${notice.soon.length ? `<span class="lwp-chip lwp-info">${notice.soon.length} bald fertig</span>` : ''}
                    ${items.length ? `<span class="lwp-chip lwp-bad">${items.length} in ${stations} Wachen</span>` : ''}
                    ${ready ? `<span class="lwp-chip lwp-ok">${ready} einschaltbar</span>` : ''}
                    <span class="lwp-caret">${notice.open ? '▾' : '▴'}</span>
                    <button class="btn btn-default btn-xs" data-lwp-nclose aria-label="Schließen">✕</button>
                </span>
            </div>
            <div class="lwp-stripe"></div>
            <div class="lwp-body" style="${notice.open ? '' : 'display:none'};max-height:55vh;overflow:auto">
                ${renderFresh()}
                ${notice.soon.length ? `<div class="lwp-group-head" style="margin-top:4px"><span>Demnächst fertig (24 Std.)</span></div>${calendarHtml(notice.soon, 'data-lwp-nopen')}` : ''}
                ${sections}
                <div class="lwp-foot">
                    ${unknownIds.length ? `<button class="btn btn-default btn-xs" data-lwp-nload>Ausbildungsstand für ${unknownIds.length} Wachen laden</button>` : ''}
                    <button class="btn btn-link btn-xs" data-lwp-nhide>Heute ausblenden</button>
                    <span class="lwp-foot-right lwp-sub" data-lwp-nstatus></span>
                </div>
            </div>`;
        mobileBadge();
    }

    // Handy: Zahl in der Kopfzeile, die Meldung selbst klappt erst auf Tippen darunter auf
    function mobileBadge() {
        const b = document.querySelector('#lwp-mob [data-lwp-mob="notice"]');
        if (!b) return;
        const on = !!(notice.el && notice.el.isConnected);
        const n = notice.items.length;
        const [sym, num, name] = n ? ['', n, 'nicht einsatzbereit'] : notice.fresh.length ? ['🆕', notice.fresh.length, 'neue Wachen'] : ['⏳', notice.soon.length, 'bald fertig'];
        b.hidden = !on || !num;
        b.textContent = `${sym}${num}`;
        b.setAttribute('aria-label', `${num} ${name} – Meldung zeigen`);
        if (notice.el) notice.el.classList.add('in-head');
    }
    function showMobileNotice(on) {
        const b = document.querySelector('#lwp-mob [data-lwp-mob="notice"]');
        if (!b || !notice.el) return;
        const show = notice.el.classList.toggle('is-shown', on === undefined ? !notice.el.classList.contains('is-shown') : on);
        b.setAttribute('aria-expanded', String(show));
        // direkt unter die Kopfzeile, bis über die Leiste des Spiels
        const top = Math.max(8, Math.round(document.getElementById('lwp-mob').getBoundingClientRect().bottom) + 8);
        const foot = document.getElementById('navbar-mobile-footer');
        notice.el.style.setProperty('--lwp-top', `${top}px`);
        notice.el.style.setProperty('--lwp-foot', `${(foot ? foot.offsetHeight : 0) + 8}px`);
    }

    async function initStartNotice() {
        if (GM_getValue(NOTICE_HIDE_KEY, '') === today()) return;
        await new Promise((r) => setTimeout(r, NOTICE_DELAY));
        let items;
        try { items = await collectNotice(); } catch (e) { console.warn('[Wachenplaner] Startmeldung', e); return; }
        if (!items.length && !notice.fresh.length && !notice.soon.length) return; // nichts zu melden → keine Meldung
        injectStyles();
        notice.items = items;
        notice.el = document.createElement('div');
        notice.el.className = 'lwp-card';
        notice.el.id = 'lwp-notice';
        applyTheme(notice.el);
        document.body.appendChild(notice.el);
        renderNotice();

        notice.el.addEventListener('click', async (ev) => {
            const t = ev.target;
            // Handy: ✕ und Kopfzeile klappen nur zu, die Zahl oben bleibt
            if (mobileHead() && t.closest('[data-lwp-nclose], [data-lwp-ntoggle]')) { showMobileNotice(false); return; }
            if (t.closest('[data-lwp-nclose]')) { notice.el.remove(); return; }
            if (t.closest('[data-lwp-nhide]')) { GM_setValue(NOTICE_HIDE_KEY, today()); notice.el.remove(); mobileBadge(); return; }
            // Neue Wache: Vorlage zuweisen oder auf später verschieben
            const fa = t.closest('[data-lwp-fassign]');
            if (fa) {
                const i = Number(fa.dataset.lwpFassign);
                const f = notice.fresh[i];
                const store = loadStore();
                const id = resolveOption(store, f.options, notice.el.querySelector(`[data-lwp-fsel="${i}"]`).value);
                if (!id) return;
                assignTemplate(store, f.b.id, id);
                saveStore(store);
                markKnown([f.b.id]);
                notice.fresh.splice(i, 1);
                renderNotice();
                return;
            }
            const fl = t.closest('[data-lwp-flater]');
            if (fl) {
                const i = Number(fl.dataset.lwpFlater);
                markKnown([notice.fresh[i].b.id]);
                notice.fresh.splice(i, 1);
                renderNotice();
                return;
            }
            const link = t.closest('[data-lwp-nopen]');
            if (link) {
                ev.preventDefault();
                if (mobileHead()) showMobileNotice(false); // Handy: sonst läge die Meldung über dem geöffneten Fenster
                const url = `/buildings/${link.dataset.lwpNopen}`;
                if (typeof unsafeWindow.lightboxOpen === 'function') unsafeWindow.lightboxOpen(url);
                else location.href = url;
                return;
            }
            const load = t.closest('[data-lwp-nload]');
            if (load) {
                load.disabled = true;
                const ids = [...new Set(notice.items.filter((i) => i.cat === 'unknown').map((i) => i.b.id))];
                const status = notice.el.querySelector('[data-lwp-nstatus]');
                let n = 0;
                for (const id of ids) {
                    status.textContent = `lädt ${++n}/${ids.length} …`;
                    try { await fetchTrainingCounts(id); } catch (e) { /* einzelne Wache überspringen */ }
                    await new Promise((r) => setTimeout(r, 250));
                }
                try {
                    notice.items = await collectNotice();
                } catch (e) {
                    console.warn('[Wachenplaner] Startmeldung', e);
                    status.textContent = `⚠️ Neu laden fehlgeschlagen (${e.message})`;
                    load.disabled = false;
                    return;
                }
                notice.open = true;
                renderNotice();
                return;
            }
            if (t.closest('[data-lwp-ntoggle]')) {
                notice.open = !notice.open;
                GM_setValue(NOTICE_OPEN_KEY, notice.open);
                renderNotice();
            }
        });
    }

    // ---------------------------------------------------------------
    // Personalzuweisung (/vehicles/{id}/zuweisung). Im Spiel geprüft: Jede Zeile tr#personal_… trägt
    // data-filterable-by (Ausbildungen); Knopf .btn-success = frei, .btn-warning = an anderes Fahrzeug
    // gebunden, .btn-assigned = schon auf diesem Fahrzeug. Jeder Knopf ist eine sofortige Spielaktion –
    // das Script drückt pro Klick des Spielers genau einen davon, nie mehrere hintereinander.
    // ---------------------------------------------------------------
    // Soll-Besatzung = eingestellte Besatzung; Ausbildung: {all} → alle, {min:n} → n Leute
    // Spieler-Wunsch „ganzes Fahrzeug nur mit Ausbildung“ (2026-12-15: fürs ganze Spiel): Verlangt das Spiel weniger
    // Ausgebildete als Plätze (MTW-TeSi 1 von 7, GW-Verpflegung 1 + 2 von 6), werden die übrigen Plätze der Ausbildung mit
    // der größten Mindestzahl zugeschlagen (GW-Verpflegung: 1 Verpflegungseinheit + 5 Verpflegungshelfer) – nie „alle
    // brauchen alles“. Damit rechnen Zuweisung, Übersicht, Ausbildungsbedarf und Schule gleich. Die Spielregel bleibt in
    // staff._gameTraining (Abgleich mit der roten Spiel-Meldung). Schalter je Typ auf der Zuweisungsseite, '*' = alle.
    // Nicht für Arzt-/Führungsplätze (GRTW/NAW/GW-Bergrettung: 1 Notarzt, FuStW (DGL): 1 Dienstgruppenleiter)
    const WISH_SKIP_KEYS = ['notarzt', 'police_service_group_leader'];
    const CREWWISH_KEY = 'lwp_crewwish';
    const crewWishes = () => gmHeld(CREWWISH_KEY, { '*': true }) || {};
    const wishOn = (t) => { const w = crewWishes(); return t in w ? !!w[t] : !!w['*']; };
    // Je Schulart: Mindestzahlen (ohne „alle müssen“) und Platzzahl
    const wishGroups = (cat) => {
        const max = Number(cat && cat.staff && cat.staff.max) || 0;
        const tr = (cat && cat.staff && (cat.staff._gameTraining || cat.staff.training)) || {};
        return Object.entries(tr).map(([g, rules]) => {
            const mins = Object.entries(rules || {}).filter(([, r]) => !r.all && Number(r.min) > 0);
            const hasAll = Object.values(rules || {}).some((r) => r.all);
            const sum = mins.reduce((a, [, r]) => a + Number(r.min), 0);
            return { g, rules, mins, ok: !hasAll && mins.length === 1 && Object.keys(rules || {}).length === 1 && !WISH_SKIP_KEYS.includes(mins[0][0]) && sum < max, max, sum };
        });
    };
    const canWishFull = (cat) => !!cat && !cat.isTrailer && wishGroups(cat).some((x) => x.ok);
    function applyCrewWishes(catalog) {
        for (const [t, cat] of Object.entries((catalog && catalog.vehicles) || {})) {
            if (!wishOn(t) || !canWishFull(cat) || cat.staff._gameTraining) continue;
            const training = {};
            for (const x of wishGroups(cat)) {
                if (!x.ok) { training[x.g] = x.rules; continue; }
                const [bigKey] = x.mins.slice().sort((a, b) => Number(b[1].min) - Number(a[1].min))[0];
                const rest = x.sum - Number(x.rules[bigKey].min);
                training[x.g] = { ...x.rules, [bigKey]: { ...x.rules[bigKey], min: x.max - rest, wish: true } };
            }
            cat.staff = { ...cat.staff, _gameTraining: cat.staff.training, training };
        }
        return catalog;
    }
    function assignRequirement(vehicle, cat) {
        // Reihenfolge: gelesene Seite dieses Fahrzeugs (gleiche Einstellung) → Typ-Maximum aus dem Spiel →
        // Katalog; Einstellung deckelt nur nach unten; mehr Zugewiesene als Maximum gibt es nicht.
        const st = crewMaxStore();
        const ov = ovOf(vehicle);
        const seen = st.veh[vehicle.id];
        let target;
        if (seen && seen.ov === ov) target = seen.max;
        else {
            const learned = st.types[vehicle.vehicle_type];
            const typeMax = learned ? learned.max : Number((cat.staff && cat.staff.max) ?? cat.maxPersonnel) || 0;
            target = ov === null ? typeMax : Math.min(ov, typeMax);
        }
        target = Math.max(target, Number(vehicle.assigned_personnel_count) || 0);
        // Derselbe Lehrgang kann unter mehreren Schularten stehen (z. B. Notarzt bei Feuerwehr UND
        // Rettungsdienst) – das sind Alternativen, kein doppelter Bedarf → je Lehrgang nur einmal (größter Wert).
        const byKey = {};
        const t = cat.staff && cat.staff.training;
        if (t) {
            for (const group of Object.values(t)) {
                for (const [key, r] of Object.entries(group)) {
                    const n = r.all ? target : Math.min(target, Number(r.min) || 0);
                    byKey[key] = Math.max(byKey[key] || 0, n);
                }
            }
        }
        const needs = Object.entries(byKey).map(([key, n]) => ({ key, n }));
        return { target, needs };
    }

    // Nur Fahrzeuge mit Pflichtausbildung brauchen feste Besatzung – ohne Ausbildung nimmt das Spiel
    // beim Alarmieren freies Personal der Wache (FuStW, HLF, RTW …), Zuweisen ist dort egal.
    const hasCrewTraining = (cat) => !!(cat && cat.staff && cat.staff.training && Object.keys(cat.staff.training).length);

    // Das Spiel meldet bei manchen Fahrzeugen assigned_personnel_count = null, obwohl Personal gebunden ist
    // (im Spiel geprüft: WLF 1 mit 3 Gebundenen → API null, Zuweisungsseite lädt mit „0“ und zählt erst per JS hoch).
    // Ist die Personalliste der Wache bekannt, zählen dort die an den Fahrzeugnamen Gebundenen. Bei gleichnamigen
    // Fahrzeugen bekommen die null-Fahrzeuge den Rest, den die anderen nicht schon belegen. Liefert Kopien.
    function fillCrewCounts(vehicles, train) {
        if (!train || !train.bound) return vehicles;
        const isNull = (v) => v.assigned_personnel_count === null || v.assigned_personnel_count === undefined;
        if (!vehicles.some(isNull)) return vehicles;
        const byCap = {};
        for (const v of vehicles) (byCap[String(v.caption).trim()] = byCap[String(v.caption).trim()] || []).push(v);
        const fill = {};
        for (const [cap, list] of Object.entries(byCap)) {
            const nulls = list.filter(isNull);
            if (!nulls.length) continue;
            const known = list.filter((v) => !isNull(v)).reduce((s, v) => s + (Number(v.assigned_personnel_count) || 0), 0);
            let rest = Math.max(0, ((train.bound[cap] || {}).n || 0) - known);
            // Genau gelesene Einzelfahrzeuge zuerst, der Rest teilt sich auf
            for (const v of nulls.filter((x) => vehCrewOf(train, x))) { fill[v.id] = vehCrewOf(train, v).n; rest = Math.max(0, rest - fill[v.id]); }
            nulls.filter((x) => fill[x.id] === undefined).forEach((v, i, arr) => {
                const share = Math.ceil(rest / (arr.length - i));
                fill[v.id] = share;
                rest -= share;
            });
        }
        return vehicles.map((v) => (fill[v.id] !== undefined ? { ...v, assigned_personnel_count: fill[v.id] } : v));
    }

    // Fahrzeuge mit Pflichtausbildung, die noch nicht voll besetzt sind (nach Spieldaten)
    function underStaffed(vehicles, catalog) {
        return vehicles
            .filter((v) => hasCrewTraining(catalog.vehicles[v.vehicle_type]))
            .map((v) => ({ v, req: assignRequirement(v, catalog.vehicles[v.vehicle_type] || {}) }))
            .filter((x) => x.req.target > 0 && (Number(x.v.assigned_personnel_count) || 0) < x.req.target)
            .sort((a, b) => a.v.id - b.v.id);
    }

    // Ausbildungsregeln eines Fahrzeugs je Lehrgang: [{ key, all, min }]. Mehrere Lehrgänge in EINER Schulart sind
    // getrennte Pflichten (GW-Bt: 1 Betreuungshelfer UND 2 Verpflegungshelfer). Derselbe Lehrgang in mehreren
    // Schularten (Notarzt bei Feuerwehr und Rettungsdienst) ist eine Alternative → nur einmal, größter Wert.
    function trainingRules(cat) {
        const t = cat && cat.staff && cat.staff.training;
        const byKey = {};
        for (const group of Object.values(t || {})) {
            for (const [key, r] of Object.entries(group || {})) {
                const o = byKey[key] = byKey[key] || { key, all: false, min: 0 };
                if (r.all) o.all = true;
                o.min = Math.max(o.min, Number(r.min) || 0);
            }
        }
        return Object.values(byKey);
    }
    // Katalog staff.trainingAtScene: so viele Ausgebildete müssen AM EINSATZ sein, egal in welchem Fahrzeug sie sitzen
    // (Pferdetransporter groß 4 Reiter, Anh Pferd 2, Dekon-P 6, Boote 4, AB-Gefahrgut/AB-Einsatzleitung 1).
    // Die Regel am Fahrzeug selbst steht dort oft auf {min:0} → ohne diese Zahl fiele der Bedarf ganz weg. Liefert [{key, n}].
    function atSceneNeeds(cat) {
        const n = Number(cat && cat.staff && cat.staff.trainingAtScene) || 0;
        if (!n) return [];
        return trainingRules(cat).map((r) => ({ key: r.key, n: Math.max(n, r.min) }));
    }
    // Bedarf der ganzen Wache je „am Einsatz“-Lehrgang: Σ trainingAtScene + feste Mindestzahlen ({min:n}) anderer Fahrzeuge
    // mit demselben Lehrgang (Pferdetransporter klein: 2 Reiter an Bord). „Alle müssen“-Fahrzeuge (GW-Wasserrettung)
    // erhöhen nichts: ihre Leute stehen ohnehin am Einsatz. Ergebnis: { key: { n, vehicles } }
    function stationAtScene(vehicles, catalog) {
        const out = {};
        const catOf = (v) => catalog.vehicles[v.vehicle_type] || {};
        // Anhänger/AB fahren nur mit Zugfahrzeug: Jedes Zugfahrzeug der Wache zieht höchstens einen davon gleichzeitig
        // (THW: 3 Boot-Anhänger, 1 LKW 7 Lkr 19 tm → 1 Boot → 4 Leute, nicht 12)
        const usedTractor = new Set();
        const canGo = (v) => {
            const c = catOf(v);
            if (!c.isTrailer) return true;
            const types = (c.tractiveVehicles || []).map(Number);
            const t = vehicles.find((x) => !usedTractor.has(x.id ?? x) && types.includes(Number(x.vehicle_type)));
            if (!t) return false;
            usedTractor.add(t.id ?? t);
            return true;
        };
        for (const v of vehicles) {
            if (!atSceneNeeds(catOf(v)).length || !canGo(v)) continue;
            for (const a of atSceneNeeds(catOf(v))) {
                const o = out[a.key] = out[a.key] || { n: 0, vehicles: [] };
                o.n += a.n;
                o.vehicles.push(v);
            }
        }
        for (const v of vehicles) {
            if (atSceneNeeds(catOf(v)).length) continue;
            for (const r of trainingRules(catOf(v))) {
                if (!out[r.key] || r.all || !r.min) continue;
                out[r.key].n += r.min;
                out[r.key].vehicles.push(v);
            }
        }
        return out;
    }

    // Zuweisungsseite: Fahrzeuge ohne Sitz-Pflicht, die aber Ausgebildete ZUM EINSATZ bringen (Pferdetransporter groß:
    // 4 Reiter am Einsatz, 2 Plätze; Zugfahrzeug Pferdetransport zieht den Anh mit 2 Pferden → Reiter sitzen im Zugfahrzeug).
    // Dort sollen Ausgebildete sitzen, sonst kommen die Tiere ohne Reiter an. Weicher Bedarf (`scene`): nie „sitzt falsch“.
    function addSceneNeeds(req, vehicle, siblings, catalog) {
        const add = (key, n, why) => {
            n = Math.min(n, req.target);
            if (n <= 0) return;
            const o = req.needs.find((x) => x.key === key);
            // Feste Sitz-Pflicht hat Vorrang; Katalog-Regel {min:0} (Pferdetransporter groß) ist keine
            if (o) { if ((o.scene || !o.n) && o.n < n) { o.n = n; o.why = why; o.scene = true; } return; }
            req.needs.push({ key, n, scene: true, why });
        };
        const cat = catalog.vehicles[vehicle.vehicle_type] || {};
        for (const a of atSceneNeeds(cat)) if (!cat.isTrailer) add(a.key, a.n, `${a.n} am Einsatz nötig, ${req.target} Plätze hier`);
        // Anhänger der Wache, die dieses Fahrzeug zieht (fest zugeordnet oder zufällig mit passendem Typ)
        const sum = {};
        for (const t of siblings || []) {
            const tc = catalog.vehicles[t.vehicle_type] || {};
            if (!tc.isTrailer || !atSceneNeeds(tc).length) continue;
            const fixed = t.tractive_vehicle_id && !t.tractive_random;
            const mine = fixed ? String(t.tractive_vehicle_id) === String(vehicle.id)
                : (tc.tractiveVehicles || []).map(Number).includes(Number(vehicle.vehicle_type));
            if (!mine) continue;
            for (const a of atSceneNeeds(tc)) {
                const s = sum[a.key] = sum[a.key] || { n: 0, names: [] };
                s.n = Math.max(s.n, a.n); // zieht immer nur einen Anhänger gleichzeitig
                s.names.push(String(t.caption).trim());
            }
        }
        // Mehr „am Einsatz“ als Plätze (Pferdetransporter groß: 4 Reiter, 2 Plätze): der Rest fährt in einem Begleitfahrzeug
        // der Familie mit – Typen, die einen Anhänger mit demselben Lehrgang ziehen dürfen und selbst keine Regel haben
        // (Zugfahrzeug Pferdetransport). Verteilt auf alle Begleitfahrzeuge der Wache (BP 5: 3× groß, 3× Zugfahrzeug → je 2).
        const ownRule = (c, key) => atSceneNeeds(c).length || trainingRules(c).some((r) => r.key === key && (r.all || r.min));
        for (const key of new Set(Object.values(catalog.vehicles).flatMap((c) => (c.isTrailer ? atSceneNeeds(c).map((a) => a.key) : [])))) {
            const carrierTypes = new Set(Object.values(catalog.vehicles)
                .filter((c) => c.isTrailer && atSceneNeeds(c).some((a) => a.key === key))
                .flatMap((c) => (c.tractiveVehicles || []).map(Number))
                .filter((t) => !ownRule(catalog.vehicles[t] || {}, key)));
            if (!carrierTypes.has(Number(vehicle.vehicle_type))) continue;
            let deficit = 0;
            const names = [];
            for (const s of siblings || []) {
                const sc = catalog.vehicles[s.vehicle_type] || {};
                if (sc.isTrailer) continue;
                for (const a of atSceneNeeds(sc)) {
                    if (a.key !== key) continue;
                    const seats = assignRequirement(s, sc).target;
                    if (a.n > seats) { deficit += a.n - seats; names.push(String(s.caption).trim()); }
                }
            }
            const carriers = (siblings || []).filter((s) => carrierTypes.has(Number(s.vehicle_type))).length || 1;
            const share = Math.ceil(deficit / carriers);
            if (!share) continue;
            const t = sum[key] ? sum[key].n : 0;
            add(key, t + share, `${t ? `${t} für den Anhänger + ` : ''}${share} für ${[...new Set(names)].join(', ')} (haben zu wenig eigene Plätze)`);
        }
        for (const [k, s] of Object.entries(sum)) add(k, s.n, `für ${[...new Set(s.names)].join(', ')} (Zugfahrzeug)`);
    }

    // Zugewiesene im Lehrgang: reichen sie nach Abschluss, ist es kein Fehler mehr, sondern ⏳ „wird“
    const kursLevel = (trained, kurs, need) => ({ level: kurs && trained + kurs >= need ? 'wip' : 'bad', kurs });
    const kursText = (trained, kurs, need) => (!kurs ? '' : trained + kurs >= need
        ? ` – ${kurs} davon im Lehrgang zugewiesen, reicht danach` : ` – ${kurs} im Lehrgang zugewiesen, reicht noch nicht`);

    // Besatzung prüfen: leer, unterbesetzt, Pflichtausbildung fehlt an Bord, Leute ohne Ausbildung auf „alle müssen“-Fahrzeugen.
    // train.bound (aus der Personalliste) kennt nur Fahrzeugnamen → gleichnamige Fahrzeuge einer Wache werden zusammengezählt.
    // Ergebnis: [{ v, level:'bad'|'warn'|'unk', text }]
    const CREW_STALE = 6 * 36e5; // ab hier gilt die gemerkte Personalliste einer Wache als unsicher
    function crewIssues(vehicles, catalog, train) {
        const out = [];
        const byCaption = {};
        for (const v of vehicles) (byCaption[String(v.caption).trim()] = byCaption[String(v.caption).trim()] || []).push(v);
        for (const v of vehicles) {
            if (!hasCrewTraining(catalog.vehicles[v.vehicle_type])) continue; // freies Personal reicht
            const req = assignRequirement(v, catalog.vehicles[v.vehicle_type] || {});
            const has = Number(v.assigned_personnel_count) || 0;
            if (req.target > 0 && has === 0) out.push({ v, level: 'bad', kind: 'empty', text: `nicht besetzt (0 von ${req.target})` });
            else if (has < req.target) out.push({ v, level: 'warn', kind: 'under', text: `nur ${has} von ${req.target} besetzt` });
        }
        for (const [cap, list] of Object.entries(byCaption)) {
            const cat = catalog.vehicles[list[0].vehicle_type] || {};
            const t = cat.staff && cat.staff.training;
            if (!t) continue;
            const crew = list.reduce((s, v) => s + (Number(v.assigned_personnel_count) || 0), 0);
            if (!crew) continue; // leer → oben schon gemeldet
            // Gleichnamige: einzeln gelesene Fahrzeuge (Zuweisungsseite, „Genau prüfen“) genau prüfen, ihre Leute von der
            // Personalliste abziehen – der Rest gilt nur noch für die ungeprüften. Bleibt eines übrig, ist es genau dieses.
            const sorted = [...list].sort((a, c) => a.id - c.id);
            const cnt = (v) => Number(v.assigned_personnel_count) || 0;
            const nr = (v) => (list.length > 1 ? `${cap} (Nr. ${sorted.indexOf(v) + 1} von ${list.length}, #${v.id})` : cap);
            let known = list.length > 1 ? sorted.filter((v) => cnt(v) && vehCrewOf(train, v)) : [];
            // Einzelstände passen nicht mehr zur Personalliste (Leute getauscht, Zahl gleich) → ältere verwerfen, notfalls alle
            if (known.length && train && train.bound) {
                const raw = train.bound[cap] || { n: 0, keys: {} };
                const fits = (ks) => ks.reduce((s, v) => s + vehCrewOf(train, v).n, 0) <= raw.n
                    && trainingRules(cat).every((r) => {
                        const has = ks.reduce((s, v) => s + Math.min(vehCrewOf(train, v).n, vehCrewOf(train, v).keys[r.key] || 0), 0);
                        const lack = ks.reduce((s, v) => s + vehCrewOf(train, v).n, 0) - has;
                        return has <= (raw.keys[r.key] || 0) && lack <= raw.n - Math.min(raw.n, raw.keys[r.key] || 0);
                    });
                if (!fits(known)) known = known.filter((v) => vehCrewOf(train, v).ts > (train.ts || 0));
                if (!fits(known)) known = [];
            }
            for (const rule of trainingRules(cat)) {
                const caption = trainingCaption(catalog, rule.key, cat);
                for (const v of known) {
                    const e = vehCrewOf(train, v);
                    const need = rule.all ? e.n : Math.min(rule.min, e.n);
                    const trained = Math.min(e.n, e.keys[rule.key] || 0);
                    if (trained < need) {
                        const kurs = (e.kurs || {})[rule.key] || 0;
                        out.push({ v, key: rule.key, kind: 'training', ...kursLevel(trained, kurs, need), text: (rule.all
                            ? `${nr(v)}: ${need - trained} von ${e.n} ohne Ausbildung ${caption}`
                            : `${nr(v)}: nur ${trained} von ${need} mit Ausbildung ${caption}`) + kursText(trained, kurs, need) });
                    }
                }
            }
            const rest = sorted.filter((v) => cnt(v) && !known.includes(v));
            const restCrew = rest.reduce((s, v) => s + cnt(v), 0);
            if (!restCrew) continue;
            const one = rest.length === 1;
            const name = one ? nr(rest[0]) : `${cap} (${rest.length} ${known.length ? 'noch nicht einzeln geprüfte ' : ''}Fahrzeuge gleichen Namens)`;
            const group = one ? null : rest;
            // Personalliste minus einzeln bekannte Besatzungen
            const b = train && train.bound ? (() => {
                const raw = train.bound[cap] || { n: 0, keys: {} };
                const r = { n: raw.n, keys: { ...raw.keys }, kurs: { ...(raw.kurs || {}) } };
                for (const v of known) {
                    const e = vehCrewOf(train, v);
                    r.n -= e.n;
                    for (const [k, n] of Object.entries(e.keys)) r.keys[k] = (r.keys[k] || 0) - n;
                    for (const [k, n] of Object.entries(e.kurs || {})) r.kurs[k] = (r.kurs[k] || 0) - n;
                }
                return r;
            })() : null;
            for (const rule of trainingRules(cat)) {
                const need = rule.all ? restCrew : rest.reduce((s, v) => s + Math.min(rule.min, cnt(v)), 0);
                if (!need) continue;
                const caption = trainingCaption(catalog, rule.key, cat);
                if (!b) { out.push({ v: rest[0], group, level: 'unk', kind: 'unknown', text: `${name}: Ausbildung ${caption} an Bord unbekannt – Personal prüfen` }); continue; }
                // Weniger Gebundene als das Spiel jetzt an Besatzung meldet → Personalliste stammt von vor einer Zuweisung
                if (b.n < restCrew) { out.push({ v: rest[0], group, level: 'unk', kind: 'unknown', text: `${name}: Personalliste veraltet (seit der letzten Zuweisung) – Personal prüfen` }); continue; }
                // Pro Person zählt eine passende Ausbildung; Summe über Schlüssel kann doppelt zählen → durch Besatzung deckeln
                const trained = Math.max(0, Math.min(b.n, restCrew, b.keys[rule.key] || 0)); // Gebundene im Lehrgang zählen nicht zur Besatzung
                if (trained < need) {
                    const kurs = Math.max(0, (b.kurs || {})[rule.key] || 0);
                    out.push({ v: rest[0], group, key: rule.key, kind: 'training', ...kursLevel(trained, kurs, need), text: (rule.all
                        ? `${name}: ${need - trained} von ${restCrew} ohne Ausbildung ${caption}`
                        : `${name}: nur ${trained} von ${need} mit Ausbildung ${caption}`) + kursText(trained, kurs, need) });
                }
            }
        }
        out.push(...atSceneIssues(vehicles, catalog, train));
        out.push(...trailerIssues(vehicles, catalog, train, byCaption));
        out.push(...tractorSeatIssues(vehicles, catalog));
        out.push(...aaoTeamIssues(vehicles, catalog, train));
        // Alte Personalliste (anderes Gerät, direkt im Spiel umbesetzt): Ausbildungs-Probleme nicht als Tatsache zeigen
        const age = train && train.ts ? Date.now() - train.ts : 0;
        if (age > CREW_STALE) {
            const h = Math.round(age / 36e5);
            for (const x of out) {
                if (x.kind !== 'training' || x.level === 'wip') continue;
                x.level = 'unk';
                x.stale = true;
                x.text += ` – ❔ Stand der Personalliste: vor ${h < 48 ? `${h} Std.` : `${Math.round(h / 24)} Tagen`}, „Personal prüfen“ liest neu`;
            }
        }
        const rank = { bad: 0, unk: 1, warn: 2, wip: 3 };
        return out.sort((a, c) => rank[a.level] - rank[c.level]);
    }

    // --- AAO als „Zug“: welche Fahrzeuge der Wache rücken mit einem Anhänger zusammen aus? ---------------------
    // Quelle: gemerkte /api/v1/aaos.json (lwp_aaolist) + gelernte AAO-Klassen je Fahrzeugtyp (lwp_aaoclasses).
    // Ein AAO-Eintrag enthält einen Typ über vehicle_types („[66]“ / „66,67“) oder über eine seiner Klassen.
    const AAO_CLASS_ALT = { thw_tauchkraftwagen_or_gw_taucher: ['thw_tauchkraftwagen', 'gw_taucher'], ktw_or_rtw: ['ktw', 'rtw'], naw_or_rtw_and_nef: ['naw', 'rtw', 'nef'] };
    function aaoCountOf(aao, type, typeClasses) {
        let n = 0;
        for (const [k, raw] of Object.entries(aao.vehicle_types || {})) {
            if (String(k).replace(/[[\]\s]/g, '').split(',').map(Number).includes(Number(type))) n += Number(raw) || 0;
        }
        const own = typeClasses[type] || [];
        for (const [cls, raw] of Object.entries(aao.vehicle_classes || {})) {
            if (cls === 'equipment_mode' || !(Number(raw) > 0)) continue;
            if ([cls, ...(AAO_CLASS_ALT[cls] || [])].some((c) => own.includes(c))) n += Number(raw) || 0;
        }
        return n;
    }
    // Für einen Anhänger: [{ caption, members: [Fahrzeuge der Wache, die mit dieser AAO mitkommen] }]
    // Zugfahrzeug kommt immer mit (das Spiel holt es zum Anhänger). Gibt es mehr Fahrzeuge eines Typs als die AAO
    // verlangt, kommen die mit den meisten Leuten zuerst in die Auswahl (welches das Spiel nimmt, ist offen).
    function aaoTeamsFor(trailer, vehicles, catalog) {
        const list = ((gmHeld('lwp_aaolist', null) || {}).list) || [];
        const typeClasses = ((gmHeld('lwp_aaoclasses', null) || {}).types) || {};
        const cat = catalog.vehicles[trailer.vehicle_type] || {};
        const tractorTypes = (cat.tractiveVehicles || []).map(Number);
        const fixed = trailer.tractive_vehicle_id && !trailer.tractive_random ? vehicles.find((x) => x.id === trailer.tractive_vehicle_id) : null;
        const tractor = fixed || vehicles.find((x) => tractorTypes.includes(Number(x.vehicle_type)) && inService(x)) || null;
        const out = [];
        for (const a of list) {
            if (!aaoCountOf(a, trailer.vehicle_type, typeClasses)) continue;
            const members = tractor ? [tractor] : [];
            const byType = {};
            for (const x of vehicles) if (x !== tractor && x !== trailer && inService(x) && !(catalog.vehicles[x.vehicle_type] || {}).isTrailer) (byType[x.vehicle_type] = byType[x.vehicle_type] || []).push(x);
            for (const [t, xs] of Object.entries(byType)) {
                const n = aaoCountOf(a, t, typeClasses);
                if (n) members.push(...xs.sort((p, q) => (Number(q.assigned_personnel_count) || 0) - (Number(p.assigned_personnel_count) || 0)).slice(0, n));
            }
            // Was die Wache für diese AAO nicht selbst stellt, holt das Spiel von anderen Wachen
            // (Wunsch: THW-Tauchkraftwagen + Boot, GW-Wasserrettung von der Feuerwehr)
            const outside = [];
            const own = (t) => [trailer, ...members].filter((m) => String(m.vehicle_type) === String(t)).length;
            for (const [k, raw] of Object.entries(a.vehicle_types || {})) {
                const types = String(k).replace(/[[\]\s]/g, '').split(',').filter(Boolean);
                const n = (Number(raw) || 0) - types.reduce((s, t) => s + own(t), 0);
                if (n > 0) outside.push({ types, n });
            }
            for (const [cls, raw] of Object.entries(a.vehicle_classes || {})) {
                if (cls === 'equipment_mode' || !(Number(raw) > 0)) continue;
                const cs = [cls, ...(AAO_CLASS_ALT[cls] || [])];
                const types = Object.keys(typeClasses).filter((t) => (typeClasses[t] || []).some((c) => cs.includes(c)));
                const n = Number(raw) - types.reduce((s, t) => s + own(t), 0);
                if (n > 0 && types.length) outside.push({ types, n });
            }
            out.push({ caption: String(a.caption || 'AAO').trim(), members, outside });
        }
        return out;
    }
    // Fahrzeuge mit „alle müssen“-Ausbildung auf allen Wachen (von der Übersicht gemerkt): { typ: [{ b, n }] }
    const FLEET_KEY = 'lwp_fleetcrew';
    function rememberFleetCrew(vehByBuilding, catalog) {
        const types = {};
        for (const [bid, vs] of Object.entries(vehByBuilding || {})) {
            for (const v of vs) {
                if (!inService(v) || !trainingRules(catalog.vehicles[v.vehicle_type] || {}).some((r) => r.all)) continue;
                (types[v.vehicle_type] = types[v.vehicle_type] || []).push({ b: String(bid), n: Number(v.assigned_personnel_count) || 0 });
            }
        }
        GM_setValue(FLEET_KEY, { ts: Date.now(), types });
        if (gmHold) delete gmHold[FLEET_KEY];
    }
    // Wie viele mit Ausbildung `key` bringt ein Fahrzeug dieser Typen von einer ANDEREN Wache sicher mit?
    // Nur wenn auf jedem dieser Typen alle die Ausbildung haben müssen (GW-Wasserrettung) – dann zählt die
    // kleinste Besatzung dieser Fahrzeuge (welches das Spiel schickt, ist offen). Sonst 0.
    function outsideTrained(types, key, bid, catalog) {
        if (!types.every((t) => trainingRules(catalog.vehicles[t] || {}).some((r) => r.key === key && r.all))) return 0;
        const fleet = ((gmHeld(FLEET_KEY, null) || {}).types) || {};
        const crews = types.flatMap((t) => fleet[t] || []).filter((x) => x.b !== String(bid) && x.n > 0).map((x) => x.n);
        return crews.length ? Math.min(...crews) : 0;
    }
    // Bringt die AAO des Anhängers genug Ausgebildete mit? (Boot: 4× GW-Wasserrettung; LKW hat nur 2 Plätze →
    // die anderen 2 sollen auf einem Fahrzeug sitzen, das in derselben AAO steht, sonst muss man nachalarmieren)
    function aaoTeamIssues(vehicles, catalog, train) {
        const out = [];
        if (!train || !train.bound) return out;
        for (const t of vehicles) {
            const cat = catalog.vehicles[t.vehicle_type] || {};
            for (const a of atSceneNeeds(cat)) {
                if (!cat.isTrailer) continue;
                const caption = trainingCaption(catalog, a.key, cat);
                for (const tm of aaoTeamsFor(t, vehicles, catalog)) {
                    // Personalliste älter als die letzte Zuweisung → nicht falsch warnen (meldet atSceneIssues/crewIssues als ❔)
                    const crewByCap = {};
                    for (const m of tm.members) { const c = String(m.caption).trim(); crewByCap[c] = (crewByCap[c] || 0) + (Number(m.assigned_personnel_count) || 0); }
                    if (Object.entries(crewByCap).some(([c, n]) => ((train.bound[c] || {}).n || 0) < n)) continue;
                    // Gleichnamige Fahrzeuge teilen sich die Zählung „Gebunden an“ → je Name nur einmal verbrauchen
                    const left = {};
                    let have = 0;
                    for (const m of tm.members) {
                        const cap = String(m.caption).trim();
                        if (!(cap in left)) left[cap] = (((train.bound[cap] || {}).keys || {})[a.key] || 0);
                        const k = Math.min(left[cap], Number(m.assigned_personnel_count) || 0);
                        left[cap] -= k;
                        have += k;
                    }
                    // Von anderen Wachen (GW-Wasserrettung der Feuerwehr) – alle an Bord haben die Ausbildung
                    let ext = 0;
                    const extNames = [];
                    for (const o of tm.outside || []) {
                        const k = outsideTrained(o.types, a.key, t.building_id, catalog) * o.n;
                        if (k > 0) { ext += k; extNames.push((catalog.vehicles[o.types[0]] || {}).caption || 'Fahrzeug'); }
                    }
                    have += ext;
                    if (have >= a.n) continue;
                    const trainedOn = (m) => Math.min((((train.bound[String(m.caption).trim()] || {}).keys || {})[a.key] || 0), seatsOf(m, catalog));
                    const room = (m) => Math.max(0, seatsOf(m, catalog) - trainedOn(m));
                    const rank = (m) => { const c = catalog.vehicles[m.vehicle_type] || {}; return !hasCrewTraining(c) ? 1 : trainingRules(c).some((r) => r.key === a.key) ? 0 : 2; };
                    const fix = tm.members.filter((m) => room(m) > 0).sort((p, q) => rank(p) - rank(q) || room(q) - room(p))[0] || null;
                    const missing = a.n - have;
                    // Fahrzeug verlangt selbst eine andere Ausbildung (Tauchkraftwagen: GW-Taucher) → die Leute brauchen beide
                    const otherKeys = fix ? trainingRules(catalog.vehicles[fix.vehicle_type] || {}).filter((r) => r.key !== a.key && r.all).map((r) => r.key) : [];
                    const other = otherKeys.map((k) => trainingCaption(catalog, k, catalog.vehicles[fix.vehicle_type]));
                    let where;
                    let schoolKey = null;
                    let dbl = null;
                    if (!fix) where = ' – kein Fahrzeug dieser AAO hat noch Platz: ein Fahrzeug mit Platz in die AAO aufnehmen';
                    else if (!otherKeys.length) where = ` – ${missing} weitere auf ${String(fix.caption).trim()} (fährt in dieser AAO mit); fehlen an der Wache Ausgebildete, für dieses Fahrzeug ausbilden`;
                    else {
                        // Doppelausbildung: Auf dem Fahrzeug dürfen nur Leute mit seiner eigenen Pflicht sitzen (Tauchkraftwagen: GW-Taucher).
                        // Freie Leute mit BEIDEN Ausbildungen → zuweisen; sonst die Besatzung dort zusätzlich ausbilden.
                        const pairs = train.freePairs || {};
                        const both = Math.min(...otherKeys.map((k) => pairs[[a.key, k].sort().join('|')] || 0));
                        const fname = String(fix.caption).trim();
                        if (both >= missing) where = ` – ${missing} freie Leute mit ${caption} + ${other.join(' + ')} auf ${fname} zuweisen (fährt in dieser AAO mit)`;
                        else {
                            schoolKey = a.key;
                            const n = missing - both;
                            dbl = { n, has: otherKeys[0], veh: String(fix.caption).trim() };
                            dbl.kurs = (((train.bound[dbl.veh] || {}).kurs || {})[a.key]) || 0;
                            where = ` – Doppelausbildung: ${n} ${n === 1 ? 'Person' : 'Leute'} von ${fname} (haben ${other.join(' + ')}) zusätzlich in ${caption} ausbilden${both ? `, dazu ${both} freie mit beiden Ausbildungen zuweisen` : ''} – dann reicht der Zug ohne weiteres Fahrzeug`;
                        }
                    }
                    // Mehrere Anhänger derselben AAO (THW: MzB, SchlB, MzAB an einem LKW) → eine Meldung
                    const dup = out.find((x) => x._grp === `${tm.caption}|${a.key}`);
                    if (dup) { dup._more.push(String(t.caption).trim()); dup.text = dup._text + ` (gilt auch für ${dup._more.join(', ')})`; continue; }
                    const text = `AAO „${tm.caption}“ bringt nur ${have} von ${a.n} mit Ausbildung ${caption} mit${ext ? ` (davon ${ext} mit ${[...new Set(extNames)].join(', ')} anderer Wachen)` : ''}${where}`;
                    const wip = dbl && dbl.kurs >= dbl.n;
                    const text2 = wip ? `${text} – ⏳ ${dbl.kurs} davon schon im Lehrgang, danach zuweisen` : text;
                    out.push({ v: t, fix, schoolKey: wip ? null : schoolKey, dbl, key: a.key, level: wip ? 'wip' : 'bad', kind: 'training', text: text2, _text: text2, _grp: `${tm.caption}|${a.key}`, _more: [] });
                }
            }
        }
        return out;
    }

    // „Am Einsatz“-Lehrgänge: Ausgebildete, die an IRGENDEIN Fahrzeug der Wache gebunden sind (auch Zugfahrzeug,
    // GW-Wasserrettung, GW-Gefahrgut), gegen den Bedarf aus stationAtScene
    function atSceneIssues(vehicles, catalog, train) {
        const out = [];
        for (const [key, st] of Object.entries(stationAtScene(vehicles, catalog))) {
            if (!st.n) continue;
            const caption = trainingCaption(catalog, key, catalog.vehicles[(st.vehicles[0] || {}).vehicle_type]);
            const names = [...new Set(st.vehicles.map((v) => (catalog.vehicles[v.vehicle_type] || {}).caption || v.caption))].join(', ');
            const first = st.vehicles[0];
            // Anhänger: Personal gehört ins Zugfahrzeug → das als „hier zuweisen“ nennen
            const fc = catalog.vehicles[first.vehicle_type] || {};
            const fix = fc.isTrailer ? vehicles.find((x) => (fc.tractiveVehicles || []).map(Number).includes(Number(x.vehicle_type))) || null : first;
            if (!train || !train.bound) { out.push({ v: first, fix, key, level: 'unk', kind: 'unknown', text: `${names}: Ausbildung ${caption} am Einsatz unbekannt – Personal prüfen` }); continue; }
            const have = Object.values(train.bound).reduce((s, b) => s + ((b.keys || {})[key] || 0), 0);
            if (have >= st.n) continue;
            // Zu wenige – aber ist die Personalliste älter als die letzte Zuweisung? Dann nicht falsch warnen
            const crewByCap = {};
            for (const v of vehicles) { const c = String(v.caption).trim(); crewByCap[c] = (crewByCap[c] || 0) + (Number(v.assigned_personnel_count) || 0); }
            if (Object.entries(crewByCap).some(([c, n]) => ((train.bound[c] || {}).n || 0) < n)) {
                out.push({ v: first, fix, key, level: 'unk', kind: 'unknown', text: `${names}: Personalliste veraltet (seit der letzten Zuweisung) – Personal prüfen` });
                continue;
            }
            // Anhänger steht in einer AAO → die genauere Meldung „AAO … bringt nur x von n“ kommt aus aaoTeamIssues
            if (st.vehicles.some((x) => (catalog.vehicles[x.vehicle_type] || {}).isTrailer && aaoTeamsFor(x, vehicles, catalog).length)) continue;
            // Freie Plätze für diesen Lehrgang: Höchstbesatzung minus schon Ausgebildete darauf.
            // Zugfahrzeug voll (LKW 7 Lkr 19 tm: 2 Plätze, Boot braucht 4) → anderes Fahrzeug der Wache vorschlagen.
            const room = (x) => {
                const c = catalog.vehicles[x.vehicle_type] || {};
                if (c.isTrailer) return 0;
                return Math.max(0, assignRequirement(x, c).target - (((train.bound[String(x.caption).trim()] || {}).keys || {})[key] || 0));
            };
            // Fahrzeuge, die mit dem Anhänger in derselben AAO ausrücken, zuerst – die fahren ohnehin mit
            const team = new Set(st.vehicles.flatMap((t) => aaoTeamsFor(t, vehicles, catalog).flatMap((tm) => tm.members.map((m) => m.id))));
            const fitRank = (x) => {
                const c = catalog.vehicles[x.vehicle_type] || {};
                const base = !hasCrewTraining(c) ? 1 : trainingRules(c).some((r) => r.key === key) ? 0 : 2;
                return (team.has(x.id) ? 0 : 10) + base;
            };
            const missing = st.n - have;
            const target = fix && room(fix) > 0 ? fix
                // Reihenfolge: Fahrzeug, das genau diesen Lehrgang verlangt → ohne Pflichtausbildung → mit anderem Lehrgang
                // (sonst fehlt dort dann dessen Lehrgang); bei Gleichstand das mit mehr freien Plätzen
                : vehicles.filter((x) => room(x) > 0).sort((a, c) => fitRank(a) - fitRank(c) || room(c) - room(a))[0] || null;
            const where = !target ? ' – an der Wache ist kein Platz mehr frei'
                : fix && target !== fix ? ` – ${String(fix.caption).trim()} ist voll, ${missing} weitere auf ein anderes Fahrzeug der Wache (z. B. ${String(target.caption).trim()})`
                    : '';
            // Spielbedingt: kein erlaubtes Zugfahrzeug hat genug Plätze (THW-Boote: LKW 7 Lkr 19 tm, 2 Plätze, Boot braucht 4)
            const tooSmall = st.vehicles.some((x) => {
                const c = catalog.vehicles[x.vehicle_type] || {};
                const n = Number(c.staff && c.staff.trainingAtScene) || 0;
                return c.isTrailer && n && Math.max(0, ...(c.tractiveVehicles || []).map((ty) => seatsOf({ vehicle_type: ty }, catalog))) < n;
            });
            const always = tooSmall ? '. Kein Zugfahrzeug-Typ hat dafür genug Plätze – ein zweites Fahrzeug mit Ausgebildeten muss immer mitfahren (in der AAO mitalarmieren)' : '';
            out.push({ v: first, fix: target, key, level: 'bad', kind: 'training', text: `${names}: ${st.n}× Ausbildung ${caption} am Einsatz nötig, an Fahrzeuge der Wache gebunden: ${have}${where}${always}` });
        }
        return out;
    }

    // Status 6 = außer Dienst: rückt nicht aus → zählt weder als AAO-Mitfahrer noch als empfohlenes Zugfahrzeug
    const inService = (x) => Number(x.fms_real ?? x.fms_show) !== 6;
    // Plätze eines Fahrzeugs (oder eines Typs ohne Fahrzeug): echte Höchstbesatzung wie bei der Zuweisung
    function seatsOf(x, catalog) {
        const c = catalog.vehicles[x.vehicle_type] || {};
        return assignRequirement({ max_personnel_override: null, assigned_personnel_count: 0, ...x }, c).target;
    }
    // Zugfahrzeug zu klein für den Anhänger: Boot braucht 4 Ausgebildete am Einsatz, GW-Taucher hat nur 2 Plätze →
    // ein zweites Fahrzeug müsste mitfahren. Gibt es an der Wache ein erlaubtes Zugfahrzeug mit genug Plätzen
    // (GW-Wasserrettung: 6), soll der Anhänger fest daran hängen. Zufälliges Zugfahrzeug: Spiel kann das kleine nehmen.
    // Gibt es keinen Typ mit genug Plätzen (THW-Boote: nur LKW 7 Lkr 19 tm, 2 Plätze), meldet das atSceneIssues im Text.
    function tractorSeatIssues(vehicles, catalog) {
        const out = [];
        for (const v of vehicles) {
            const cat = catalog.vehicles[v.vehicle_type] || {};
            const need = Number(cat.staff && cat.staff.trainingAtScene) || 0;
            if (!cat.isTrailer || !need) continue;
            const types = (cat.tractiveVehicles || []).map(Number);
            const here = vehicles.filter((x) => types.includes(Number(x.vehicle_type)));
            const big = here.filter((x) => inService(x) && seatsOf(x, catalog) >= need).sort((a, c) => seatsOf(c, catalog) - seatsOf(a, catalog));
            const fixed = v.tractive_vehicle_id && !v.tractive_random ? vehicles.find((x) => x.id === v.tractive_vehicle_id) : null;
            const small = fixed ? (seatsOf(fixed, catalog) < need ? [fixed] : []) : here.filter((x) => seatsOf(x, catalog) < need);
            if (!small.length || !big.length) continue;
            const s = small[0];
            const what = fixed ? `Zugfahrzeug ${String(s.caption).trim()}` : `Zugfahrzeug zufällig – kann ${String(s.caption).trim()} nehmen`;
            out.push({ v, fix: null, editHref: `/vehicles/${v.id}/edit`, level: 'bad', kind: 'tractor',
                text: `${what}: nur ${seatsOf(s, catalog)} Plätze, braucht ${need} Ausgebildete am Einsatz – fest auf ${String(big[0].caption).trim()} (${seatsOf(big[0], catalog)} Plätze) stellen, dann muss kein zweites Fahrzeug mit` });
        }
        return out;
    }

    // Anhänger/Abrollbehälter ohne eigene Besatzung (z. B. Anh Waldbrand, AB-Waldbrand, AB-Gefahrgut):
    // Die Ausbildung muss im Zugfahrzeug sitzen. Festes Zugfahrzeug (tractive_vehicle_id) → nur das zählt,
    // sonst reicht ein passendes Zugfahrzeug der Wache (Typen aus catalog.tractiveVehicles).
    // Ergebnis-Einträge tragen `fix` = Fahrzeug, dessen Personal man ändern muss (null = keins vorhanden).
    function trailerIssues(vehicles, catalog, train, byCaption) {
        const out = [];
        const crewOf = (v) => Number(v.assigned_personnel_count) || 0;
        for (const v of vehicles) {
            const cat = catalog.vehicles[v.vehicle_type] || {};
            const t = cat.staff && cat.staff.training;
            if (!t || !cat.isTrailer || assignRequirement(v, cat).target > 0) continue;
            const fixed = v.tractive_vehicle_id && !v.tractive_random
                ? vehicles.find((x) => x.id === v.tractive_vehicle_id) : null;
            const types = (cat.tractiveVehicles || []).map(Number);
            const cands = fixed ? [fixed] : vehicles.filter((x) => types.includes(Number(x.vehicle_type)));
            const tName = fixed ? `Zugfahrzeug ${fixed.caption}`
                : `Zugfahrzeug (${[...new Set(types.map((ty) => (catalog.vehicles[ty] || {}).caption).filter(Boolean))].join(', ') || '?'})`;
            if (!cands.length) {
                out.push({ v, fix: null, level: 'bad', kind: 'tractor', text: `kein ${tName} an der Wache` });
                continue;
            }
            const manned = cands.filter((c) => crewOf(c) > 0);
            if (!manned.length) {
                out.push({ v, fix: cands[0], level: 'bad', kind: 'tractor', text: `${tName} nicht besetzt` });
                continue;
            }
            for (const rule of trainingRules(cat)) {
                const caption = trainingCaption(catalog, rule.key, cat);
                if (!train || !train.bound) {
                    out.push({ v, fix: manned[0], level: 'unk', kind: 'unknown', text: `${tName}: Ausbildung ${caption} an Bord unbekannt – Personal prüfen` });
                    continue;
                }
                // Gleichnamige Fahrzeuge teilen sich die Zählung aus „Gebunden an“ → pro Fahrzeug auf dessen Besatzung deckeln
                const check = (c) => {
                    const cap = String(c.caption).trim();
                    const b = train.bound[cap] || { n: 0, keys: {} };
                    const groupCrew = (byCaption[cap] || [c]).reduce((s, x) => s + crewOf(x), 0);
                    if (b.n < groupCrew) return { c, trained: 0, need: 0, ok: false, stale: true };
                    const trained = Math.min(crewOf(c), b.n, groupCrew, b.keys[rule.key] || 0);
                    const need = rule.all ? crewOf(c) : rule.min;
                    return { c, trained, need, ok: trained >= need };
                };
                const res = manned.map(check);
                if (res.some((r) => r.ok)) continue;
                if (res.some((r) => r.stale)) {
                    out.push({ v, fix: manned[0], level: 'unk', kind: 'unknown', text: `${tName}: Personalliste veraltet (seit der letzten Zuweisung) – Personal prüfen` });
                    continue;
                }
                const best = res.sort((a, b) => b.trained - a.trained)[0];
                out.push({ v, fix: best.c, key: rule.key, level: 'bad', kind: 'training', text: rule.all
                    ? `${tName}: Besatzung braucht komplett Ausbildung ${caption} (${best.trained} von ${best.need})`
                    : `${tName}: braucht ${best.need}× Ausbildung ${caption} an Bord (hat ${best.trained})` });
            }
        }
        return out;
    }

    // Ausbildungsbedarf der VORHANDENEN Fahrzeuge einer Wache je Lehrgang (Plan-Bedarf rechnet die Schule extra).
    // Anhänger/AB: Bedarf im Zugfahrzeug – nur wenn das Zugfahrzeug den Lehrgang nicht ohnehin schon braucht.
    // Ergebnis: [{ key, need, trained, inKurs, missing, unknown, vehicles }]
    function trainingGaps(vehicles, catalog, train) {
        const need = {};
        const vehOf = {};
        const trailerNeed = {};
        for (const v of vehicles) {
            const cat = catalog.vehicles[v.vehicle_type] || {};
            const t = cat.staff && cat.staff.training;
            if (!t) continue;
            const req = assignRequirement(v, cat);
            if (req.target > 0) {
                for (const n of req.needs) {
                    if (!n.n) continue;
                    need[n.key] = (need[n.key] || 0) + n.n;
                    (vehOf[n.key] = vehOf[n.key] || []).push(v);
                }
            } else if (cat.isTrailer) {
                const types = (cat.tractiveVehicles || []).map(Number);
                const tractors = vehicles.filter((x) => types.includes(Number(x.vehicle_type)));
                const reqOf = (x) => assignRequirement(x, catalog.vehicles[x.vehicle_type] || {});
                for (const group of Object.values(t)) {
                    for (const [k, r] of Object.entries(group)) {
                        // Ein Zugfahrzeug der Wache braucht den Lehrgang selbst (z. B. MZB hinter GW-Wasserrettung) → schon gezählt
                        if (tractors.some((x) => reqOf(x).needs.some((n) => n.key === k && n.n > 0))) continue;
                        const tractor = tractors[0];
                        const tReq = tractor ? reqOf(tractor) : { target: 1, needs: [] };
                        const n = r.all ? Math.max(1, tReq.target) : Number(r.min) || 0;
                        if (!n) continue;
                        trailerNeed[k] = Math.max(trailerNeed[k] || 0, n);
                        (vehOf[k] = vehOf[k] || []).push(tractor || v);
                    }
                }
            }
        }
        for (const [k, n] of Object.entries(trailerNeed)) need[k] = (need[k] || 0) + n;
        // „Am Einsatz“-Bedarf (Pferde, Dekon-P, Boote): mindestens so viele Ausgebildete an der Wache
        for (const [k, st] of Object.entries(stationAtScene(vehicles, catalog))) {
            if (st.n <= (need[k] || 0)) continue;
            need[k] = st.n;
            vehOf[k] = [...new Set([...(vehOf[k] || []), ...st.vehicles])];
        }
        return Object.entries(need).map(([key, n]) => {
            if (!train) return { key, need: n, trained: 0, inKurs: 0, missing: 0, unknown: true, vehicles: vehOf[key] || [] };
            const trained = (train.counts || {})[key] || 0;
            const inKurs = (train.inTraining || {})[key] || 0;
            return { key, need: n, trained, inKurs, missing: Math.max(0, n - trained - inKurs), unknown: false, vehicles: vehOf[key] || [] };
        });
    }

    // Eigene Schulen, die einen Lehrgang anbieten, mit freien Räumen (aus /api/buildings, nur Lesen)
    // Räume = Startklassenräume + fertige „Weiterer Klassenraum“; belegt = laufende Lehrgänge
    // stations: Wachen, deren Leute dort lernen sollen – nur Schulen, in die diese Wachen dürfen
    // (THW-Wache → THW-Bundesschule, auch wenn die Feuerwehrschule denselben Lehrgang anbietet)
    function schoolsFor(key, buildings, catalog, now = Date.now(), stations = null) {
        const groups = Object.entries(catalog.schoolings || {}).filter(([, list]) => list.some((x) => x.key === key)).map(([g]) => g);
        const allowed = (stations || []).map((st) => ((catalog.buildings[st.building_type] || {}).schools || []).map(Number)).filter((l) => l.length);
        return buildings
            .filter((b) => groups.includes((catalog.buildings[b.building_type] || {}).school))
            .filter((b) => allowed.every((l) => l.includes(Number(b.building_type))))
            .map((b) => {
                const catB = catalog.buildings[b.building_type] || {};
                const rooms = (Number(catB.startClassrooms) || 1)
                    + (b.extensions || []).filter((e) => /klassenraum/i.test(e.caption || '') && e.available && e.enabled !== false).length;
                const running = (b.schoolings || []).map((x) => new Date(x.education_end_time).getTime())
                    .filter((end) => !(end < now)); // unlesbares Ende → als belegt zählen
                const ends = running.filter((end) => end > now).sort((a, c) => a - c);
                return { b, rooms, free: Math.max(0, rooms - running.length), nextFree: ends[0] || null };
            })
            .sort((a, c) => c.free - a.free || (a.nextFree || 0) - (c.nextFree || 0));
    }

    // extra (Doppelausbildung): { st: Wache, n: Anzahl, has: Ausbildung, die sie schon haben, veh: Fahrzeugname }
    const schoolHref = (school, key, extra = null) => `/buildings/${school.b.id}#lwp-course=${encodeURIComponent(key)}${extra ? `&lwp-st=${extra.st}&lwp-n=${extra.n}&lwp-has=${encodeURIComponent(extra.has)}&lwp-veh=${encodeURIComponent(extra.veh)}` : ''}`;

    // Fahrzeuge auf Status 6: seit wann der Planer sie so sieht (das Spiel liefert keinen Zeitpunkt)
    const FMS6_KEY = 'lwp_fms6';
    function trackFms6(vehicles) {
        const prev = GM_getValue(FMS6_KEY, {}) || {};
        const now = Date.now();
        const next = {};
        for (const v of vehicles) if (fmsOf(v) === 6) next[v.id] = prev[v.id] || now;
        GM_setValue(FMS6_KEY, next);
        return next;
    }

    const asg = { vehicle: null, cat: null, catalog: null, req: null, next: null, busy: false };

    function parseAssignRows() {
        return [...document.querySelectorAll('tbody tr[id^="personal_"]')].map((tr) => {
            const btn = tr.querySelector('a.btn');
            const edu = tr.querySelector('[data-education-key]'); // im Lehrgang (zuweisbar, im Spiel geprüft)
            let keys = [];
            try { keys = JSON.parse(tr.getAttribute('data-filterable-by') || '[]'); } catch (e) { /* ohne Ausbildung */ }
            // „Gebunden an“: Link aufs Fahrzeug (im Spiel geprüft: <a href="/vehicles/99544616">GW-Verpflegung</a>)
            const bl = [...tr.querySelectorAll('a[href^="/vehicles/"]')].find((a) => !a.classList.contains('btn'));
            const bm = bl && bl.getAttribute('href').match(/^\/vehicles\/(\d+)\/?$/);
            return {
                tr, btn, keys,
                boundId: bm ? bm[1] : null,
                kurs: edu ? edu.getAttribute('data-education-key') : null,
                // Name ohne unser eigenes Symbol (lwp-asg-mark)
                name: tr.cells[0] ? [...tr.cells[0].childNodes].filter((n) => !(n.classList && n.classList.contains('lwp-asg-mark'))).map((n) => n.textContent).join('').trim() : '',
                assigned: !!btn && btn.classList.contains('btn-assigned'),
                free: !!btn && btn.classList.contains('btn-success'),
                elsewhere: !!btn && btn.classList.contains('btn-warning'),
                available: /Verfügbar/.test((tr.cells[2] || {}).textContent || ''),
            };
        });
    }

    // Wer passt als Nächstes? Erst fehlende Ausbildung auffüllen, dann restliche Plätze mit Leuten
    // ohne Ausbildung (Spezialisten nicht verbrauchen). Freie vor gebundenen, verfügbare zuerst.
    function assignPlan(rows) {
        const { target, needs } = asg.req;
        const assigned = rows.filter((r) => r.assigned);
        const open = Math.max(0, target - assigned.length);
        // Mehrere Pflichten möglich (GW-Bt: 1× Betreuung UND 2× Verpflegung) → jede einzeln zählen.
        // Im passenden Lehrgang zählen schon mit – sie haben die Ausbildung, sobald er endet.
        const has = (r, key) => r.keys.includes(key) || r.kurs === key;
        const status = needs.filter((n) => n.n > 0).map((n) => {
            const trainedIn = assigned.filter((r) => r.keys.includes(n.key)).length;
            const kursIn = assigned.filter((r) => !r.keys.includes(n.key) && r.kurs === n.key).length;
            return { ...n, trainedIn, kursIn, missing: Math.max(0, n.n - trainedIn - kursIn) };
        });
        const missingKeys = status.filter((s) => s.missing > 0).map((s) => s.key);
        const trainedMissing = status.reduce((s, x) => s + x.missing, 0);
        const need = status.find((s) => s.missing > 0) || status[0] || null;
        // „Alle müssen“-Pflicht (n ≥ Plätze): wer sie nicht hat, sitzt falsch
        const allKeys = status.filter((s) => s.n >= target && !s.scene).map((s) => s.key);
        const untrainedWrong = assigned.filter((r) => allKeys.some((k) => !has(r, k)));
        // Entbehrlich: hält keine Ausbildung, die ohne ihn/sie zu knapp würde
        const holders = (k) => assigned.filter((r) => has(r, k)).length;
        const spare = (r) => status.every((s) => !has(r, s.key) || holders(s.key) > s.n);
        const covers = (r) => missingKeys.filter((k) => r.keys.includes(k)).length;
        // Woanders gebunden: Würde das Umsetzen dort eine Pflicht-Ausbildung unterschreiten, wandert die Lücke nur
        // (2× GW-Küche: Person von Nr. 2 auf Nr. 1 → jetzt fehlt sie auf Nr. 2). Solche Leute nie vorschlagen.
        const donorReq = (vid) => {
            const v = (asg.siblings || []).find((x) => String(x.id) === String(vid));
            return v && asg.catalog ? assignRequirement(v, asg.catalog.vehicles[v.vehicle_type] || {}) : null;
        };
        const atDonor = (vid) => rows.filter((x) => x.boundId === vid);
        const breaksDonor = (r) => {
            if (!r.elsewhere || !r.boundId) return false;
            const req = donorReq(r.boundId);
            return !!req && req.needs.some((n) => n.n > 0 && has(r, n.key) && atDonor(r.boundId).filter((x) => has(x, n.key)).length <= n.n);
        };
        // Danach Spender bevorzugen, die über ihrer Platzzahl liegen (dort entsteht keine neue Lücke)
        const donorShort = (r) => {
            if (!r.elsewhere || !r.boundId) return 0;
            const req = donorReq(r.boundId);
            return req && atDonor(r.boundId).length <= req.target ? 1 : 0;
        };
        const byPref = (a, b) => (Number(b.available) - Number(a.available)) || (Number(b.free) - Number(a.free))
            || (donorShort(a) - donorShort(b)) || (a.keys.length - b.keys.length);
        let candidates = [];
        let blocked = [];
        if (open > 0) {
            // „Alle müssen“-Pflichten (ELW 2 Drohne: ELW 2 UND Drohne) → nur wer jede davon hat (oder gerade lernt)
            const pool0 = rows.filter((r) => !r.assigned && (r.free || r.elsewhere) && allKeys.every((k) => has(r, k)));
            blocked = pool0.filter((r) => breaksDonor(r) && (covers(r) > 0 || missingKeys.includes(r.kurs)));
            const pool = pool0.filter((r) => !breaksDonor(r));
            // Fehlt Ausbildung: erst Ausgebildete (wer mehrere fehlende hat zuerst), dann Leute im passenden Lehrgang
            candidates = trainedMissing > 0
                ? pool.filter((r) => covers(r) > 0).sort((a, b) => (covers(b) - covers(a)) || byPref(a, b))
                    .concat(pool.filter((r) => !covers(r) && missingKeys.includes(r.kurs)).sort(byPref))
                : pool.filter((r) => !r.keys.length && !r.kurs).sort(byPref);
            // Mehr Plätze als Pflichten (GW-Verpflegung: 6 Plätze, 3 mit Ausbildung): Niemand Ausgebildetes frei →
            // die übrigen Plätze trotzdem mit Leuten ohne Ausbildung füllen, die Pflicht-Plätze bleiben frei
            if (trainedMissing > 0 && !candidates.length && open > trainedMissing && !allKeys.length) {
                candidates = pool.filter((r) => !r.keys.length && !r.kurs).sort(byPref);
            }
            if (!trainedMissing && !candidates.length) candidates = pool.slice().sort(byPref); // notfalls auch Ausgebildete
        }
        // Überbesetzt (z. B. Besatzung verkleinert): Überzählige, zuerst die Entbehrlichen.
        // Achtung: Das Spiel blendet mit „Personal ohne passende Ausbildung ausblenden“ genau diese aus.
        const surplusCount = Math.max(0, assigned.length - target);
        const surplus = assigned.slice().sort((a, b) => Number(spare(b)) - Number(spare(a))).slice(0, surplusCount);
        // Voll, aber Ausbildung fehlt: Falsch- bzw. Entbehrlich-Besetzte können raus
        const removable = surplus.length ? surplus
            : (open === 0 && trainedMissing > 0 ? (untrainedWrong.length ? untrainedWrong : assigned.filter(spare)) : []);
        return { assigned, open, need, status, missingKeys, trainedMissing, untrainedWrong, candidates, surplus, removable, blocked };
    }

    function renderAssign(root) {
        const rows = parseAssignRows();
        const p = assignPlan(rows);
        // Markierung: passende Leute grün und nach oben (nur Darstellung, Spieltabelle bleibt sonst gleich)
        rows.forEach((r) => { r.tr.style.boxShadow = ''; r.tr.querySelectorAll('.lwp-asg-mark').forEach((m) => m.remove()); });
        const tbody = rows[0] && rows[0].tr.parentNode;
        p.candidates.slice().reverse().forEach((r) => {
            r.tr.style.boxShadow = `inset 4px 0 ${r.free ? '#2E8B57' : '#E0A100'}`;
            // Symbol zusätzlich zur Farbe (Rot-Grün-Schwäche): hinter den Namen
            const cell = r.tr.querySelector('td');
            const k = !!r.kurs && p.missingKeys.includes(r.kurs) && !r.keys.includes(r.kurs);
            if (cell) cell.insertAdjacentHTML('beforeend', `<span class="lwp-asg-mark" style="margin-left:4px" title="${k ? 'im Lehrgang – passend, sobald er endet; ' : ''}${r.free ? 'frei' : 'an anderes Fahrzeug gebunden'}">${k ? '🎓' : ''}${r.free ? '✅' : '⚠️'}</span>`);
            if (tbody) tbody.prepend(r.tr);
        });

        const capName = p.need ? trainingCaption(asg.catalog, p.need.key, asg.cat) : '';
        const allCaps = p.status.filter((s) => s.n >= asg.req.target && !s.scene).map((s) => trainingCaption(asg.catalog, s.key, asg.cat)).join(' + ');
        const first = p.candidates[0];
        const nextLink = asg.next ? `<a class="btn btn-default btn-sm" href="/vehicles/${asg.next.v.id}/zuweisung">Weiter zum nächsten Fahrzeug (diese Wache): ${esc(asg.next.v.caption)}</a>` : '';
        // Rundgang: Fahrzeug fertig → aus der Liste nehmen; dann nächster 🛑-Halt über alle Wachen (Stand: letzte Übersicht)
        if (!p.open && !p.untrainedWrong.length && !p.trainedMissing && !p.surplus.length) {
            const t = GM_getValue(TOUR_KEY, null);
            if (t && (t.list || []).some((x) => String(x.id) === String(asg.vehicle.id))) {
                const i = t.list.findIndex((x) => String(x.id) === String(asg.vehicle.id));
                GM_setValue(TOUR_KEY, { ...t, list: t.list.filter((x) => String(x.id) !== String(asg.vehicle.id)), pos: i });
            }
        }
        const tn = tourNext(GM_getValue(TOUR_KEY, null), asg.vehicle.id);
        const tourLink = tn && (!asg.next || String(tn.b) !== String(asg.vehicle.building_id))
            ? `<a class="btn btn-default btn-sm" href="/vehicles/${tn.id}/zuweisung" title="${esc(tn.why)}">🧭 Rundgang alle Wachen (noch ${tn.left}): ${esc(tn.bc)} · ${esc(tn.c)}${tn.nr ? ` Nr. ${tn.nr}` : ''}</a>` : '';
        const sameList = (asg.siblings || []).filter((x) => String(x.caption).trim() === String(asg.vehicle.caption).trim()).sort((a, b) => a.id - b.id);
        const sameNr = sameList.length > 1 ? ` <span class="lwp-sub" title="Gleichnamige Fahrzeuge dieser Wache, nach Alter nummeriert – die ID steht auch in der Adresse">Nr. ${sameList.findIndex((x) => String(x.id) === String(asg.vehicle.id)) + 1} von ${sameList.length} · #${asg.vehicle.id}</span>` : '';
        root.innerHTML = `
            <div class="lwp-head" style="cursor:default"><span class="lwp-title">Personal zuweisen</span>
                <span class="lwp-head-chips"><span class="lwp-chip ${p.open ? 'lwp-bad' : p.surplus.length ? 'lwp-wip lwp-nomark' : 'lwp-ok'}">${p.surplus.length && !p.open ? '⚠ ' : ''}${p.assigned.length} von ${asg.req.target}</span></span></div>
            <div class="lwp-stripe"></div>
            <div class="lwp-body">
                <div><b>${esc(asg.vehicle.caption)}</b>${sameNr} <span class="lwp-sub">${esc(asg.cat.caption || '')}, ${asg.req.target} Plätze</span></div>
                ${canWishFull(asg.cat) ? `<label class="lwp-sub" style="display:block;margin-top:3px;cursor:pointer" title="Das Spiel verlangt weniger – der Planer behandelt dann alle ${esc(asg.cat.caption || '')} so, als müssten alle Plätze die Ausbildung haben (Zuweisen, Übersicht, Ausbildungsbedarf)"><input type="checkbox" data-lwp-crewwish ${asg.cat.staff._gameTraining ? 'checked' : ''}> Ganzes Fahrzeug nur mit Ausbildung besetzen (alle ${esc(asg.cat.caption || '')}${asg.cat.staff._gameTraining ? ', Spiel verlangt weniger' : ''})</label>` : ''}
                ${p.status.length ? p.status.map((s) => `<div class="lwp-sub" style="margin-top:3px">${s.missing ? '🛑' : '✅'} Ausbildung ${esc(trainingCaption(asg.catalog, s.key, asg.cat))}: ${s.trainedIn} von ${s.n} zugewiesen${s.kursIn ? ` + ${s.kursIn} im Lehrgang` : ''}${s.missing ? `, es fehlen ${s.missing}` : ''}${s.scene ? ` <span title="Keine Sitz-Pflicht des Spiels – die Ausgebildeten müssen aber zum Einsatz mitfahren">(${esc(s.why)})</span>` : ''}</div>`).join('') : '<div class="lwp-sub" style="margin-top:3px">Keine Ausbildung nötig – es werden zuerst Leute ohne Ausbildung vorgeschlagen.</div>'}
                ${p.untrainedWrong.length ? `<div class="lwp-warn" style="margin-top:6px">${p.untrainedWrong.length} zugewiesene Personen haben ${allCaps.includes(' + ') ? `nicht alle Ausbildungen (${esc(allCaps)})` : `keine Ausbildung ${esc(allCaps)}`}: ${esc(p.untrainedWrong.map((r) => r.name).join(', '))}. Bindung entfernen und ausgebildete Leute zuweisen.</div>` : ''}
                ${!p.open && p.trainedMissing && !p.untrainedWrong.length && p.removable.length ? `<div class="lwp-warn" style="margin-top:6px">Voll besetzt, aber Ausbildung fehlt. Entbehrlich: ${esc(p.removable.map((r) => r.name).join(', '))}. Eine Person entfernen und passend ausgebildete zuweisen.</div>` : ''}
                ${(asg.ruleDiff || []).length ? `<div class="lwp-warn" style="margin-top:6px">❔ Das Spiel verlangt hier andere Ausbildungen als der Planer weiß: ${esc(asg.ruleDiff.join('; '))}. Es gilt die rote Spiel-Meldung oben.</div>` : ''}
                ${p.surplus.length ? `<div class="lwp-warn" style="margin-top:6px"><b>Überbesetzt:</b> ${p.assigned.length} zugewiesen, aber nur ${asg.req.target} Plätze. Überzählig: ${esc(p.surplus.map((r) => r.name + (p.need && !r.keys.includes(p.need.key) ? ' (ohne passende Ausbildung)' : '')).join(', '))}.
                    ${p.surplus.some((r) => r.tr.offsetParent === null) ? '<br>Hinweis: Das Spiel blendet diese Person gerade aus („Personal ohne passende Ausbildung ausblenden“).' : ''}</div>` : ''}
                ${p.open && !first ? `<div class="lwp-warn" style="margin-top:6px">Niemand Passendes frei${p.need && p.trainedMissing ? ` mit ${esc(capName)}. Erst ausbilden (Schule)` : ''}.</div>` : ''}
                ${p.open && p.blocked.length ? `<div class="lwp-sub" style="margin-top:4px">🛑 Nicht vorgeschlagen, weil sie auf ihrem Fahrzeug selbst gebraucht werden (Umsetzen reißt dort die Lücke): ${esc(p.blocked.slice(0, 5).map((r) => `${r.name} (${(asg.siblings || []).find((x) => String(x.id) === r.boundId)?.caption || 'anderes Fahrzeug'})`).join(', '))}${p.blocked.length > 5 ? ' …' : ''}</div>` : ''}
                <div class="lwp-foot">
                    ${p.open && first
        ? `<button class="btn btn-danger btn-sm" data-lwp-asgnext ${asg.busy ? 'disabled' : ''}>Nächste passende Person zuweisen: ${esc(first.name)}${first.elsewhere ? ' (ist an anderes Fahrzeug gebunden)' : ''}</button>
                           <span class="lwp-sub">noch ${p.open} frei, ${p.candidates.length} passende markiert</span>`
        : p.removable.length
            ? `<button class="btn btn-default btn-sm" data-lwp-asgremove ${asg.busy ? 'disabled' : ''}>${p.surplus.length ? 'Überzählige' : p.removable[0].keys.some((k) => p.status.some((s) => s.key === k)) ? 'Entbehrliche Person' : 'Person ohne Ausbildung'} entfernen: ${esc(p.removable[0].name)}</button>`
            : (!p.open ? '<span class="lwp-chip lwp-ok">voll besetzt</span>' : '')}
                    ${nextLink}
                    ${tourLink}
                </div>
                <div class="lwp-sub" style="margin-top:6px">Jeder Klick weist genau eine Person zu – wie der Knopf in der Liste. ✅ = frei, ⚠️ = an ein anderes Fahrzeug gebunden, 🎓 = im passenden Lehrgang (schon jetzt zuweisbar).</div>
            </div>`;
    }

    async function initAssign() {
        const vehicleId = assignMatch[1];
        injectStyles();
        const root = document.createElement('div');
        root.className = 'lwp-card';
        applyTheme(root);
        const table = document.querySelector('table');
        (table && table.parentNode ? table.parentNode : document.body).insertBefore(root, table || document.body.firstChild);
        root.innerHTML = '<div class="lwp-head"><span class="lwp-title">Personal zuweisen</span></div><div class="lwp-stripe"></div><div class="lwp-body lwp-sub">lädt …</div>';
        try {
            const [catalog, apiVehicle] = await Promise.all([loadCatalog(), gameJson(`/api/vehicles/${vehicleId}`)]);
            // Diese Seite listet das ganze Personal der Wache mit Link aufs gebundene Fahrzeug → exakt je Fahrzeug-ID
            // zählen. Ersetzt assigned_personnel_count = null der API (Spiel meldet das teils trotz Besatzung).
            const boundById = {};
            for (const a of document.querySelectorAll('table tbody tr a[href^="/vehicles/"]')) {
                const m = a.getAttribute('href').match(/^\/vehicles\/(\d+)\/?$/);
                if (m) boundById[m[1]] = (boundById[m[1]] || 0) + 1;
            }
            const withBound = (v) => (v.assigned_personnel_count === null || v.assigned_personnel_count === undefined
                ? { ...v, assigned_personnel_count: boundById[v.id] || 0 } : v);
            const vehicle = withBound(apiVehicle);
            asg.catalog = catalog;
            asg.vehicle = vehicle;
            asg.cat = catalog.vehicles[vehicle.vehicle_type] || {};
            const pageMax = parseCrewMax(document.body.textContent);
            if (pageMax !== null) rememberCrewMax(vehicle, pageMax);
            asg.req = assignRequirement(vehicle, asg.cat);
            // Hier wird gleich umbesetzt → gemerkte „Gebunden an“ der Wache ist danach falsch.
            // Verwerfen: Übersicht zeigt ❔ statt falscher 🛑/✅, „Personal prüfen“ liest die Wache neu.
            const tc = loadTrainCache();
            if (tc[vehicle.building_id] && tc[vehicle.building_id].bound) tc[vehicle.building_id].bound = null;
            // Einzelstände: Hier kann auch jemand von einem ANDEREN Fahrzeug der Wache geholt werden (⚠️ gebunden) →
            // alle Einzelstände der Wache verwerfen und beim nächsten Öffnen der Übersicht neu lesen lassen
            const oldVeh = Object.keys((tc[vehicle.building_id] && tc[vehicle.building_id].veh) || {});
            if (tc[vehicle.building_id]) tc[vehicle.building_id].veh = {};
            if (tc[vehicle.building_id]) GM_setValue(TRAIN_KEY, tc);
            for (const id of oldVeh) if (id !== String(vehicle.id)) markCrewDirty(vehicle.building_id, id);
            markCrewDirty(vehicle.building_id, vehicle.id);
            // Jede Zuweisung hier (Spielknopf, auch selbst geklickt) erneut melden → offene Übersicht aktualisiert sich live.
            // Wer von einem anderen Fahrzeug geholt wird, ändert auch dessen Besatzung → das ebenfalls melden.
            document.addEventListener('click', (ev) => {
                const tr = ev.target.closest && ev.target.closest('tr[id^="personal_"]');
                if (!tr || !ev.target.closest('.btn')) return;
                const other = [...tr.querySelectorAll('a[href^="/vehicles/"]')].find((x) => !x.classList.contains('btn'));
                const otherId = other && (other.getAttribute('href').match(/\/vehicles\/(\d+)/) || [])[1];
                setTimeout(() => {
                    markCrewDirty(vehicle.building_id, vehicle.id);
                    if (otherId && otherId !== String(vehicle.id)) markCrewDirty(vehicle.building_id, otherId);
                }, 1500);
            }, true);
            const siblings = (await gameJson(`/api/buildings/${vehicle.building_id}/vehicles`).catch(() => [])).map(withBound);
            asg.siblings = siblings;
            addSceneNeeds(asg.req, vehicle, siblings, catalog);
            asg.next = underStaffed(siblings.filter((v) => String(v.id) !== vehicleId), catalog)
                .find((x) => x.v.id > vehicle.id) || underStaffed(siblings.filter((v) => String(v.id) !== vehicleId), catalog)[0] || null;
            const rowsNow = parseAssignRows();
            selfCheck('zuweisung', rowsNow.length > 0 && rowsNow.some((r) => r.assigned || r.free || r.elsewhere),
                rowsNow.length ? 'Zuweisen-Knöpfe nicht erkannt' : 'Personalliste nicht erkannt – Markierung funktioniert evtl. nicht');
            // Gegenprobe mit dem Spiel: Bei fehlender Ausbildung zeigt es selbst „Erforderliches Personal mit
            // Ausbildungen: (0/2) Verpflegungshelfer, (1/1) Betreuungshelfer“ (im Spiel geprüft). Weicht unsere
            // Zahl ab (veralteter LSSM-Katalog), wird das gemeldet.
            const gameAlert = [...document.querySelectorAll('.alert')].map((a) => a.textContent).find((t) => /Erforderliches Personal/.test(t));
            if (gameAlert) {
                // Abgleich mit der SPIELregel (nicht mit dem eigenen Wunsch „alle mit Ausbildung“)
                const gameCat = asg.cat.staff && asg.cat.staff._gameTraining ? { ...asg.cat, staff: { ...asg.cat.staff, training: asg.cat.staff._gameTraining } } : asg.cat;
                const ours = Object.fromEntries(assignRequirement(vehicle, gameCat).needs.map((n) => [trainingCaption(catalog, n.key), n.n]));
                const diff = [...gameAlert.matchAll(/\((\d+)\/(\d+)\)\s*([^,(]+)/g)]
                    .map((m) => ({ cap: m[3].trim(), n: Number(m[2]) }))
                    .filter((g) => ours[g.cap] !== g.n);
                asg.ruleDiff = diff.map((g) => `${g.cap}: Spiel ${g.n}, Planer ${ours[g.cap] ?? 0}`);
                if (diff.length) selfCheck('zuweisung', false, `Ausbildungsregel weicht vom Spiel ab (${asg.ruleDiff.join('; ')})`);
            }
            renderAssign(root);
        } catch (e) {
            root.innerHTML = `<div class="lwp-body"><div class="lwp-diag">Personalzuweisung: Daten nicht ladbar (${esc(e.message)}).</div></div>`;
            return;
        }
        root.addEventListener('change', (ev) => {
            const cb = ev.target.closest('[data-lwp-crewwish]');
            if (!cb) return;
            const w = crewWishes();
            w[asg.vehicle.vehicle_type] = cb.checked; // Ausnahme je Typ, sonst gilt '*'
            setSyncedSetting(CREWWISH_KEY, w);
            location.reload(); // nur diese Seite neu laden (keine Spielaktion), damit alle Regeln neu gelten
        });
        root.addEventListener('click', async (ev) => {
            const add = ev.target.closest('[data-lwp-asgnext]');
            const remove = ev.target.closest('[data-lwp-asgremove]');
            if ((!add && !remove) || asg.busy) return;
            const p = assignPlan(parseAssignRows());
            const row = add ? p.candidates[0] : p.removable[0];
            if (!row || !row.btn) return;
            asg.busy = true;
            renderAssign(root);
            const btn = row.btn;
            const wasAssigned = btn.classList.contains('btn-assigned');
            btn.click(); // genau ein Spielknopf
            // Auf die Antwort des Spiels warten (Knopf wechselt seinen Zustand)
            for (let i = 0; i < 30; i++) {
                await new Promise((r) => setTimeout(r, 200));
                if (btn.classList.contains('btn-assigned') !== wasAssigned || !document.contains(btn)) break;
            }
            asg.busy = false;
            renderAssign(root);
        });
    }

    // ---------------------------------------------------------------
    // Fahrzeug kaufen (/buildings/{id}/vehicles/new#lwp-buy=…). Im Spiel geprüft (v0.20): Jede Karte
    // div.vehicle_type hat Kauf-Links …/vehicle/{wache}/{typ}/credits bzw. /coins – ein Klick kauft
    // SOFORT. Das Script klickt daher nichts: Es öffnet nur den Reiter, scrollt hin und markiert.
    // ---------------------------------------------------------------
    function buyCardType(card) {
        const a = card.querySelector('a.buy-vehicle-btn');
        const m = a && (a.getAttribute('href') || '').match(/\/vehicle\/\d+\/(\d+)\//);
        return m ? m[1] : null;
    }

    function initBuy() {
        injectStyles();
        const wanted = BUY_HASH[1].split(',').filter(Boolean);
        const n = Number(BUY_HASH[2]) || 1;
        const cards = [...document.querySelectorAll('div.vehicle_type')];
        const found = wanted.map((t) => cards.find((c) => buyCardType(c) === t)).filter(Boolean);
        const top = document.querySelector('h1') || document.body.firstElementChild;
        const note = document.createElement('div');
        note.className = 'alert alert-info';
        if (!found.length) {
            note.textContent = '📋 Wachenplaner: Das geplante Fahrzeug ist auf dieser Kaufseite nicht zu finden (evtl. fehlt eine Erweiterung oder Ausbaustufe).';
            if (top && top.parentNode) top.parentNode.insertBefore(note, top.nextSibling); else document.body.prepend(note);
            if (cards.length) diag('Kaufseite: Fahrzeugtyp nicht gefunden.');
            return;
        }
        found.forEach((card, i) => {
            const cap = ((card.querySelector('h4') || {}).textContent || '').trim();
            card.style.outline = i === 0 ? '3px solid #C4161C' : '2px dashed #8A9096';
            card.style.outlineOffset = '2px';
            // Symbol + Text, nicht nur Farbe (Rot-Grün-Schwäche)
            card.insertAdjacentHTML('afterbegin', `<div class="lwp-buy-mark" style="font-weight:600;font-size:12px;margin-bottom:4px">${i === 0 ? `📋 ➜ Geplant${n > 1 ? ` (${n}× fehlen)` : ''}` : '📋 Alternative'}</div>`);
            if (i === 0) {
                note.innerHTML = `📋 <b>Wachenplaner:</b> ${esc(cap || 'Fahrzeug')} ist markiert${n > 1 ? ` – es fehlen ${n}` : ''}${found.length > 1 ? ` (gestrichelt: ${found.length - 1} Alternative${found.length > 2 ? 'n' : ''})` : ''}. Kaufen klickst du selbst.`;
            }
        });
        if (top && top.parentNode) top.parentNode.insertBefore(note, top.nextSibling); else document.body.prepend(note);
        // Reiter des Vorschlags öffnen, dann hinscrollen
        const pane = found[0].closest('.tab-pane');
        if (pane && pane.id) {
            const tab = document.querySelector(`a[href="#${pane.id}"]`);
            if (tab && !pane.classList.contains('active')) tab.click();
        }
        setTimeout(() => found[0].scrollIntoView({ block: 'center' }), 150);
    }

    // Ziel markieren: Rahmen + Symbol/Text (nicht nur Farbe), Reiter öffnen, hinscrollen. Klickt nichts.
    function markTarget(el, label) {
        el.style.outline = '3px solid #C4161C';
        el.style.outlineOffset = '2px';
        el.insertAdjacentHTML('afterbegin', `<div class="lwp-buy-mark" style="font-weight:600;font-size:12px;margin-bottom:4px">📋 ➜ ${esc(label)}</div>`);
        const pane = el.closest('.tab-pane');
        if (pane && pane.id && !pane.classList.contains('active')) {
            const tab = document.querySelector(`a[href="#${pane.id}"]`);
            if (tab) tab.click();
        }
        setTimeout(() => el.scrollIntoView({ block: 'center' }), 150);
    }

    function pageNote(html) {
        const note = document.createElement('div');
        note.className = 'alert alert-info';
        note.innerHTML = html;
        const top = document.querySelector('h1');
        if (top && top.parentNode) top.parentNode.insertBefore(note, top.nextSibling); else document.body.prepend(note);
    }

    // Ausbauseite (im Spiel geprüft, v0.21): je Zielstufe ein Block div.level_{Stufe-1}.price_level
    // mit „Ausbauen auf Stufe: X“ und Knöpfen expand_do/credits|coins?level=Stufe-1 (kaufen sofort).
    function initLevel() {
        injectStyles();
        const target = Number(LEVEL_HASH[1]);
        const block = document.querySelector(`div.level_${target - 1}.price_level`)
            || [...document.querySelectorAll('div.price_level')].find((d) => new RegExp(`Stufe:?\\s*${target}\\b`).test(d.textContent));
        if (!block) { pageNote(`📋 Wachenplaner: Stufe ${target} ist hier nicht zu finden – vermutlich schon ausgebaut.`); return; }
        if (block.offsetParent === null) block.style.display = 'block'; // falls das Spiel nur eine Stufe zeigt
        markTarget(block, `Geplant: Stufe ${target}`);
        pageNote(`📋 <b>Wachenplaner:</b> Ausbau auf Stufe ${target} ist markiert. Ausbauen klickst du selbst.`);
    }

    // Wachenseite (#lwp-ext=Typ): Zeile der Erweiterung im Reiter „Erweiterungen“ markieren
    function highlightExtensionFromHash() {
        const m = location.hash.match(/^#lwp-ext=(\d+)/);
        if (!m) return;
        const link = [...document.querySelectorAll('#ausbauten a[href*="/extension/"]')]
            .find((a) => new RegExp(`/extension/(credits|coins)/${m[1]}(\\D|$)`).test(a.getAttribute('href') || ''));
        const row = link && link.closest('tr');
        if (!row) { pageNote('📋 Wachenplaner: Die geplante Erweiterung ist hier nicht (mehr) baubar.'); return; }
        const cell = row.cells[0] || row;
        markTarget(cell, 'Geplant');
        cell.style.outline = '';
        row.style.outline = '3px solid #C4161C';
    }

    // ---------------------------------------------------------------
    // AAO-Vorschläge (v0.25): Passen deine AAO-Knöpfe zu den Einsätzen?
    //
    // Datenquellen (alle nur lesend, im Spiel geprüft):
    //  • /api/v1/aaos.json  – deine AAO: caption, color, column, vehicle_classes {klasse: n}, vehicle_types {typ: n}
    //  • /einsaetze.json    – alle Einsätze mit requirements {anforderung: n}, chances {anforderung: %}
    //  • Alarmierungsfenster /missions/{id}: jede Fahrzeug-Checkbox trägt ihre AAO-Klassen als Attribute
    //    (z. B. hlf_only="1" rw="1" fire="1") → daraus lernen wir Fahrzeugtyp → AAO-Klassen.
    // Das Script legt keine AAO an und klickt keine an – es zeigt nur Vorschläge.
    // ---------------------------------------------------------------

    // Einsatz-Anforderung → AAO-Klassen (Namen wie im AAO-Formular), die sie erfüllen, oder Fahrzeugtypen.
    // org = Spalte für Vorschläge neuer Knöpfe. HLF zählt im Spiel als LF UND als RW – deshalb steht
    // hlf_only bei beiden. ELW 2 erfüllt auch „ELW 1“.
    const AAO_REQ = {
        firetrucks: { label: 'Löschfahrzeug', org: 'fw', classes: ['fire', 'lf_only', 'tlf_only', 'hlf_only', 'hlf_or_rw_and_lf'] },
        battalion_chief_vehicles: { label: 'ELW 1', org: 'fw', classes: ['elw', 'elw1_or_elw2', 'elw1_or_elw_drone', 'elw2', 'elw2_or_ab_elw', 'elw2_or_elw2_drone', 'ab_einsatzleitung_only'] },
        platform_trucks: { label: 'Drehleiter', org: 'fw', classes: ['dlk', 'dlk_or_tm50'] },
        heavy_rescue_vehicles: { label: 'Rüstwagen', org: 'fw', classes: ['rw', 'rw_only', 'ab_ruest', 'ab_ruest_rw', 'hlf_only', 'hlf_or_rw_and_lf'] },
        mobile_command_vehicles: { label: 'ELW 2', org: 'fw', classes: ['elw2', 'elw2_or_ab_elw', 'elw2_or_elw2_drone', 'ab_einsatzleitung_only'] },
        water_tankers: { label: 'Schlauchwagen', org: 'fw', classes: ['gwl2wasser', 'gwl2wasser_only', 'abl2wasser_only', 'gwl2wasser_all'] },
        mobile_air_vehicles: { label: 'GW-Atemschutz', org: 'fw', classes: ['gwa', 'ab_atemschutz_only', 'gw_atemschutz_only'] },
        gwmess: { label: 'GW-Messtechnik', org: 'fw', classes: ['gwmesstechnik'] },
        hazmat_vehicles: { label: 'GW-Gefahrgut', org: 'fw', classes: ['gwgefahrgut', 'gw_gefahrgut_only', 'ab_gefahrgut_only'] },
        hazmat_dekon: { label: 'Dekon-P', org: 'fw', classes: ['dekon_p', 'only_dekon_p', 'only_ab_dekon_p'] },
        height_rescue_units: { label: 'GW-Höhenrettung', org: 'fw', classes: ['gwhoehenrettung'] },
        gwoil: { label: 'GW-Öl', org: 'fw', classes: ['gwoel', 'ab_oel_only', 'gw_oel_only'] },
        fwk: { label: 'Feuerwehrkran', org: 'fw', classes: ['fwk'] },
        ventilation: { label: 'Lüfter', org: 'fw', classes: ['ventilation'] },
        arff: { label: 'FLF', org: 'fw', classes: ['arff'] },
        rettungstreppe: { label: 'Rettungstreppe', org: 'fw', classes: ['rettungstreppe'] },
        turboloescher: { label: 'Turbolöscher', org: 'fw', classes: ['turboloescher'] },
        teleskopmast: { label: 'Teleskopmast', org: 'fw', classes: ['tm50'] },
        ulf: { label: 'ULF mit Löscharm', org: 'fw', classes: ['ulf'] },
        gw_werkfeuerwehr: { label: 'GW-Werkfeuerwehr', org: 'fw', classes: ['gw_werkfeuerwehr'] },
        railway_fire: { label: 'Bahnrettungsfahrzeug', org: 'fw', classes: ['railway_fire'] },
        drone: { label: 'Drohneneinheit', org: 'fw', classes: ['drone'] },
        energy_supply: { label: 'NEA50', org: 'thw', classes: ['energy_supply'] },
        energy_supply_2: { label: 'NEA200', org: 'thw', classes: ['energy_supply_2'] },
        water_damage_pump: { label: 'Feuerlöschpumpe', org: 'fw', classes: ['water_damage_pump', 'fire', 'lf_only', 'tlf_only', 'hlf_only', 'hlf_or_rw_and_lf'] }, // jedes LF/TLF/HLF hat eine (Katalog pumpType fire)
        pump: { label: 'Schmutzwasserpumpe', org: 'thw', classes: ['pump'] },
        wildfire_equipment: { label: 'GW-Waldbrand', org: 'fw', classes: ['wildfire_equipment'], types: [190] },
        brush_truck: { label: 'TLF-W', org: 'fw', classes: ['brush_truck', 'brush_vehicle'] },
        helicopter_bucket: { label: 'Außenlastbehälter', org: 'fw', classes: ['helicopter_bucket'] },
        // Spiel: Klasse animal_rescue = „Beliebiges Tierrettungsfahrzeug“ – GW-Tierrettung UND Anh Tierrettung (im Spiel geprüft)
        animal_rescue: { label: 'Tierrettung (GW oder Anh)', org: 'fw', classes: ['animal_rescue'], types: [185, 186] },
        oneof_fire_engine_or_rescue: { label: 'LF oder RW', org: 'fw', classes: ['fire', 'lf_only', 'tlf_only', 'hlf_only', 'hlf_or_rw_and_lf', 'rw', 'rw_only', 'ab_ruest', 'ab_ruest_rw'] },
        oneof_fire_engine_or_rescue_or_oil_equipment: { label: 'LF, RW oder GW-Öl', org: 'fw', classes: ['fire', 'lf_only', 'tlf_only', 'hlf_only', 'hlf_or_rw_and_lf', 'rw', 'rw_only', 'ab_ruest', 'ab_ruest_rw', 'gwoel', 'gw_oel_only', 'ab_oel_only'] },

        ambulances: { label: 'RTW', org: 'rd', classes: ['rtw', 'any_rtw', 'naw', 'naw_or_rtw_and_nef'] },
        gw_san: { label: 'GW-San', org: 'rd', classes: ['gw_san'] },
        seg_elw: { label: 'ELW 1 (SEG)', org: 'rd', classes: ['seg_elw'] },
        rescue_dog_units: { label: 'Rettungshundestaffel', org: 'rd', classes: ['rescue_dogs', 'rescue_dogs_seg', 'rescue_dogs_thw'] },
        boats: { label: 'Boot', org: 'rd', classes: ['boot', 'mzb', 'thw_anh_mzb', 'thw_anh_schlb', 'thw_anh_mzab'] },
        diver_units: { label: 'GW-Taucher/Tauchkraftwagen', org: 'rd', classes: ['gw_taucher', 'thw_tauchkraftwagen', 'thw_tauchkraftwagen_or_gw_taucher'] },
        lift: { label: 'Hubschrauber mit Winde', org: 'rd', classes: ['lift'] },
        mountain: { label: 'Bergrettungsfahrzeug', org: 'rd', types: [149] },
        mountain_equipment: { label: 'GW-Bergrettung', org: 'rd', types: [150] },
        mountain_command: { label: 'ELW Bergrettung', org: 'rd', types: [151] },
        mountain_atv: { label: 'ATV', org: 'rd', types: [152] },
        mountain_snow: { label: 'Schneefahrzeug', org: 'rd', types: [154] },
        mountain_height_rescue: { label: 'Höhenrettung (Bergrettung)', org: 'rd', classes: ['mountain_height_rescue'] },
        coastal_helicopter: { label: 'Hubschrauber (Seenotrettung)', org: 'rd', types: [161] },
        coastal_boat_large: { label: 'Seenotrettungskreuzer', org: 'rd', types: [159] },
        oneof_coastal_rescue_boat_or_boat_large: { label: 'Seenotrettungsboot/-kreuzer', org: 'rd', types: [159, 160] },

        police_cars: { label: 'Funkstreifenwagen', org: 'pol', classes: ['fustw', 'police_car_or_service_group_leader'] },
        oneof_police_patrol_or_motorcycle: { label: 'FuStW oder Motorrad', org: 'pol', classes: ['fustw', 'police_car_or_service_group_leader', 'police_motorcycle', 'fustw_or_police_motorcycle'] },
        oneof_police_patrol_or_civil_patrol: { label: 'FuStW oder Zivi', org: 'pol', classes: ['fustw', 'police_car_or_service_group_leader'], types: [98] },
        oneof_police_patrol_or_civil_patrol_or_motorcycle: { label: 'FuStW, Zivi oder Motorrad', org: 'pol', classes: ['fustw', 'police_car_or_service_group_leader', 'police_motorcycle', 'fustw_or_police_motorcycle'], types: [98] },
        police_service_group_leader: { label: 'FuStW (DGL)', org: 'pol', types: [103] },
        police_motorcycle: { label: 'Polizeimotorrad', org: 'pol', classes: ['police_motorcycle'] },
        civil_patrolcar: { label: 'Zivilstreifenwagen', org: 'pol', types: [98] },
        highway_police: { label: 'FuStW (AP)', org: 'pol', types: [184] },
        k9: { label: 'DHuFüKW', org: 'pol', classes: ['k9'] },
        grukw: { label: 'GruKw', org: 'pol', classes: ['grukw'] },
        lebefkw: { label: 'leBefKw', org: 'pol', classes: ['lebefkw'] },
        fukw: { label: 'FüKw (Polizei)', org: 'pol', classes: ['fukw'] },
        gefkw: { label: 'GefKw', org: 'pol', classes: ['gefkw'] },
        wasserwerfer: { label: 'WaWe 10', org: 'pol', classes: ['wasserwerfer'] },
        sek: { label: 'SEK-Fahrzeug', org: 'pol', classes: ['sek_zf', 'sek_mtf'] },
        mek: { label: 'MEK-Fahrzeug', org: 'pol', classes: ['mek_zf', 'mek_mtf'] },
        // PHeli mit Winde (156) trägt nur die Klasse „lift“, das Spiel zählt ihn aber als Polizeihubschrauber (geprüft 26.12.2026,
        // Straßenblockade: 156 vor Ort, kein PHeli als fehlend gemeldet). AAO-Feld [61, 156] = PHeli, nie Winde (61 hat keine)
        police_helicopters: { label: 'Polizeihubschrauber', org: 'pol', classes: ['polizeihubschrauber'], types: [61, 156] },
        // Einsatz fordert PFERDE, nicht Fahrzeuge: Pferdetransporter klein 2, groß 4, Anh Pferdetransport 2 (Katalog „Transportiert n Pferde“)
        // AAO-Feld police_horse_count („Beliebiger Pferdetransporter“) zählt laut Spiel direkt Pferde
        police_horse: { label: 'Pferde', org: 'pol', classes: ['police_horse_count'], types: [134, 135, 136], per: { 134: 2, 135: 4, 136: 2 } },
        police_speaker: { label: 'LauKw', org: 'pol', types: [165] },

        thw_gkw: { label: 'GKW', org: 'thw', classes: ['gkw'] },
        thw_mtwtz: { label: 'MTW-TZ', org: 'thw', classes: ['thw_mtw'] },
        thw_mzkw: { label: 'MzGW (FGr N)', org: 'thw', classes: ['thw_mzkw'] },
        thw_brmg_r: { label: 'BRmG R', org: 'thw', classes: ['thw_brmg_r'] },
        thw_lkw: { label: 'LKW K 9', org: 'thw', classes: ['thw_lkw'] },
        thw_dle: { label: 'Anh DLE', org: 'thw', classes: ['thw_dle'] },
        heavy_rescue: { label: 'MzGW SB', org: 'thw', types: [109] },
        thw_command: { label: 'FüKw (THW)', org: 'thw', types: [144] },
        thw_command_2: { label: 'FüKomKW', org: 'thw', types: [145] },
        thw_command_trailer: { label: 'Anh FüLa', org: 'thw', types: [146] },
        thw_command_3: { label: 'FmKW', org: 'thw', types: [147] },
        thw_command_4: { label: 'MTW FGr K', org: 'thw', types: [148] },
        disaster_response_technology_equipment: { label: 'GW-TeSi', org: 'thw', types: [171] },
        disaster_response_technology_trailer: { label: 'Anh TeSi', org: 'thw', types: [174] },
        disaster_response_technology_crew: { label: 'MTW-TeSi', org: 'thw', types: [173] },
        thw_bridge_construction_equipment: { label: 'MzGW (FGr BrB)', org: 'thw', types: [181] },
        thw_bridge_construction_crane: { label: 'Mobilkran', org: 'thw', types: [182] },
        thw_bridge_construction_trailer: { label: 'Anh Plattform (FGr BrB)', org: 'thw', types: [183] },
    };
    // Anforderungen ohne festes Fahrzeug (Wasser, Schaum, Pumpenleistung, Ausbildungen, Pferde) prüfen wir nicht
    const AAO_SKIP = new Set(['water_needed', 'foam_needed', 'min_pump_speed', 'personnel_educations']);
    // Deine Spalten: neue Knöpfe dort vorschlagen, wo du ähnliche schon hast

    // vehicle_types-Schlüssel: "121" oder "[61, 156]" (einer von mehreren Typen)
    const aaoTypeKeyIds = (k) => String(k).replace(/[[\]\s]/g, '').split(',').filter(Boolean).map(Number);

    // Was ein AAO-Knopf je Anforderung schickt. typeClasses = { typId: [klassen] } (gelernt im Alarmierungsfenster).
    // Klassen zählen je Klasse (zwei verschiedene Klassen = zwei Fahrzeuge). Ein fester Typ zählt je Anforderung
    // nur einmal, auch wenn er mehrere passende Klassen hat (HLF ist fire, lf_only, rw … – bleibt 1 Fahrzeug).
    // Feste Zugfahrzeuge des Spielers: Ein Anhänger mit festem Zugfahrzeug (tractive_vehicle_id, nicht zufällig) bringt
    // es beim Alarmieren mit (im Spiel geprüft: Anh TeSi → GW-TeSi, Anh Tierrettung → GW-Tierrettung). Gilt für einen
    // Anhänger-Typ, wenn mindestens die Hälfte der eigenen Anhänger fest an denselben Zugfahrzeug-Typ gebunden ist.
    const TRACTOR_KEY = 'lwp_fixtractors';
    function fixedTractorMap(vehicles) {
        const byId = new Map(vehicles.map((v) => [v.id, v]));
        const per = {};
        for (const v of vehicles) {
            if (!v.tractive_vehicle_id && !v.tractive_random) continue;
            const p = per[v.vehicle_type] = per[v.vehicle_type] || { n: 0, to: {} };
            p.n++;
            const t = !v.tractive_random && byId.get(v.tractive_vehicle_id);
            if (t) p.to[t.vehicle_type] = (p.to[t.vehicle_type] || 0) + 1;
        }
        const out = {};
        for (const [tt, p] of Object.entries(per)) {
            const best = Object.entries(p.to).sort((a, b) => b[1] - a[1])[0];
            if (best && best[1] * 2 >= p.n) out[tt] = Number(best[0]);
        }
        return out;
    }
    const tractorMapStored = () => GM_getValue(TRACTOR_KEY, {}) || {};
    // Kopie des Knopfs mit _tractors = {Zugfahrzeug-Typ: Anzahl} für fest gezogene Anhänger (zählt nur für „was kommt an“)
    function aaoWithTractors(aao, map) {
        const extra = {};
        for (const [key, raw] of Object.entries(aao.vehicle_types || {})) {
            const ids = aaoTypeKeyIds(key);
            const n = Number(raw) || 0;
            if (ids.length !== 1 || !n || !map[ids[0]]) continue;
            extra[map[ids[0]]] = (extra[map[ids[0]]] || 0) + n;
        }
        return Object.keys(extra).length ? { ...aao, _tractors: extra } : aao;
    }
    // _tractors unter eigenem Schlüssel „[typ]“ einmischen, damit nichts aus vehicle_types überschrieben wird
    const withTractorKeys = (a) => ({ ...(a.vehicle_types || {}), ...Object.fromEntries(Object.entries(a._tractors || {}).map(([k, n]) => [`[${k}]`, n])) });

    function aaoProvides(aao, typeClasses = {}) {
        const out = {};
        const add = (r, n) => { out[r] = (out[r] || 0) + n; };
        for (const [cls, raw] of Object.entries(aao.vehicle_classes || {})) {
            const n = Number(raw) || 0;
            if (!n) continue;
            for (const [r, def] of Object.entries(AAO_REQ)) if ((def.classes || []).includes(cls)) add(r, n);
        }
        for (const [key, raw] of Object.entries(withTractorKeys(aao))) {
            const n = Number(raw) || 0;
            if (!n) continue;
            const ids = aaoTypeKeyIds(key);
            for (const [r, def] of Object.entries(AAO_REQ)) {
                // „[61, 156]“ = einer von beiden, welcher entscheidet das Spiel → zählt nur, wenn JEDER der Typen passt
                // (v0.54: der Knopf PHeli galt sonst als „Hubschrauber mit Winde“, weil 156 eine hat)
                const fits = (t) => (def.types || []).includes(t) || (typeClasses[t] || []).some((c) => (def.classes || []).includes(c));
                if (ids.length && ids.every(fits)) add(r, n * (def.per ? Math.min(...ids.map((t) => def.per[t] || 1)) : 1));
            }
        }
        return out;
    }

    // Bedarf eines Einsatzes: { must: {anf: n}, maybe: {anf: n} } – maybe = kommt nur mit Wahrscheinlichkeit < 100 %
    function missionNeeds(mission) {
        const must = {};
        const maybe = {};
        const ch = mission.chances || {};
        for (const [r, raw] of Object.entries(mission.requirements || {})) {
            const n = Number(raw) || 0;
            if (!n || AAO_SKIP.has(r) || !AAO_REQ[r]) continue;
            if (ch[r] !== undefined && Number(ch[r]) < 100) maybe[r] = n;
            else must[r] = n;
        }
        return { must, maybe };
    }

    // Fehlende Anforderungen, wenn diese Knöpfe zusammen gedrückt werden
    function aaoMissing(needs, provided) {
        const miss = {};
        for (const [r, n] of Object.entries(needs)) {
            const left = n - (provided[r] || 0);
            if (left > 0) miss[r] = left;
        }
        return miss;
    }
    const sumVals = (o) => Object.values(o).reduce((s, n) => s + n, 0);
    const addProv = (a, b) => { const o = { ...a }; for (const [r, n] of Object.entries(b)) o[r] = (o[r] || 0) + n; return o; };
    // Fahrzeuge, die ein Knopf insgesamt schickt (jede Klasse/jeder Typ = eigene Fahrzeuge)
    // equipment_mode ist nur ein Schalter der AAO, kein Fahrzeug
    const aaoVehicleCount = (aao) => [...Object.entries(aao.vehicle_classes || {}).filter(([k]) => k !== 'equipment_mode').map(([, n]) => n), ...Object.values(aao.vehicle_types || {})]
        .reduce((s, n) => s + (Number(n) || 0), 0);
    const AAO_MAX_PRESS = 30;
    // Knöpfe zusammenfassen: [B5, Hundertschaft, Hundertschaft] → „1.5 B5 + 2× 1.4 Hundertschaft“
    // withKey: Tastenkürzel des Knopfs dazuschreiben („1.5 B5 [Taste 5]“), falls im Spiel eins hinterlegt ist
    function aaoPicksText(picks, withKey = false) {
        const n = new Map();
        for (const a of picks) n.set(a, (n.get(a) || 0) + 1);
        const key = (a) => (withKey && a.hotkey ? ` [Taste ${String(a.hotkey).toUpperCase()}]` : '');
        return [...n].map(([a, k]) => `${k > 1 ? `${k}× ` : ''}${a.caption}${key(a)}`).join(' + ');
    }
    // Organisation je Klasse/Typ (fw/rd/pol/thw), auch für die Personalrechnung
    const AAO_CLASS_ORG = (() => {
        const m = {};
        for (const d of Object.values(AAO_REQ)) for (const c of d.classes || []) if (!m[c]) m[c] = d.org;
        return m;
    })();
    const AAO_TYPE_ORG = (() => {
        const m = {};
        for (const d of Object.values(AAO_REQ)) for (const t of d.types || []) if (!m[t]) m[t] = d.org;
        return m;
    })();
    // Gruppe für die Knopf-Auswahl: wie die Organisation, aber mit eigenen Gruppen, die nur zählen, wenn der Einsatz sie verlangt:
    // „pat“ = Patiententransport (schickst du selbst je Patient → kein MANV 5 für einen GW-San), SEK, MEK, Wasserwerfer
    // (kein SEK beim Rockkonzert, nur weil Streifenwagen dabei sind).
    const AAO_GROUP_REQS = { pat: ['ambulances'], sek: ['sek'], mek: ['mek'], wawe: ['wasserwerfer'] };
    const AAO_CLASS_GROUP = (() => {
        const m = { ...AAO_CLASS_ORG, water_amount_tlf_water_carrier: 'fw', kdow_lna: 'rd', kdow_orgl: 'rd', gw_wasserrettung: 'rd', thw_mlw5: 'thw', thw_lkw_7_lkr_19_tm: 'thw', rescue_dogs_thw: 'thw',
            sek_zf: 'sek', sek_mtf: 'sek', mek_zf: 'mek', mek_mtf: 'mek', wasserwerfer: 'wawe' };
        for (const c of ['rtw', 'any_rtw', 'naw', 'naw_or_rtw_and_nef', 'naw_or_rtw_and_nef_or_rth', 'nef', 'nef_only', 'ktw', 'ktw_b', 'ktw_or_rtw', 'ktw_or_rtw_2', 'rth_only', 'grtw']) m[c] = 'pat';
        return m;
    })();
    const AAO_TYPE_GROUP = (() => {
        const m = { ...AAO_TYPE_ORG };
        for (const [o, ts] of Object.entries({ fw: [105, 120, 163, 167, 189], thw: [100, 101, 102, 122, 123, 124, 175, 176, 177, 178], rd: [130, 131, 153, 158], pol: [137], pat: [28, 29, 31, 73, 74, 97, 157] })) for (const t of ts) m[t] = o;
        return m;
    })();
    // Spezialfahrzeuge, die nebenbei auch eine allgemeine Anforderung erfüllen: Typ → Anforderungen, für die sie gedacht sind.
    // Verlangt der Einsatz keine davon, sind sie nur Notlösung (Autobahnpolizei beim Ladendiebstahl, Sonderlöschmittel beim
    // Mülleimerbrand, Bergrettung als Hundestaffel) – ein normaler Knopf geht vor.
    const AAO_SPECIAL = (() => {
        const berg = ['mountain', 'mountain_equipment', 'mountain_command', 'mountain_atv', 'mountain_snow', 'mountain_height_rescue'];
        const tesi = ['disaster_response_technology_equipment', 'disaster_response_technology_trailer', 'disaster_response_technology_crew'];
        return { 98: ['civil_patrolcar'], 103: ['police_service_group_leader'], 184: ['highway_police'], 156: ['police_helicopters'], 159: ['coastal_boat_large'],
            153: berg, 158: berg, 163: ['railway_fire'], 167: [], 175: tesi, 189: ['brush_truck', 'wildfire_equipment'] };
    })();
    // Knopf in Teile zerlegt (einmal je Knopf): [{ n Fahrzeuge, prov: {anf: Menge je Fahrzeug}, org, special }]
    const AAO_PARTS = new WeakMap();
    function aaoParts(aao, provOf) {
        let parts = AAO_PARTS.get(aao);
        if (parts) return parts;
        parts = [];
        const push = (raw, one, org, special) => {
            const n = Number(raw) || 0;
            if (n) parts.push({ n, prov: provOf(one), org, special });
        };
        for (const [c, raw] of Object.entries(aao.vehicle_classes || {})) {
            if (c !== 'equipment_mode') push(raw, { vehicle_classes: { [c]: 1 } }, AAO_CLASS_GROUP[c], null);
        }
        for (const [key, raw] of Object.entries(withTractorKeys(aao))) {
            const ids = aaoTypeKeyIds(key);
            push(raw, { vehicle_types: { [key]: 1 } }, ids.map((t) => AAO_TYPE_GROUP[t]).find(Boolean), ids.map((t) => AAO_SPECIAL[t]).find(Boolean) || null);
        }
        parts.mixed = new Set(parts.map((p) => p.org).filter((o) => o && !AAO_GROUP_REQS[o])).size > 1; // z. B. B4: Feuerwehr + Polizei
        AAO_PARTS.set(aao, parts);
        return parts;
    }
    // Was ein Druck kostet, gemessen in Knopfdrücken: Ein Druck mehr lohnt sich, wenn er mehr als 4 überzählige eigene
    // oder mehr als 2 fremde Fahrzeuge erspart.
    const AAO_COST_OWN = 0.25;
    const AAO_COST_FOREIGN = 0.45;
    const AAO_COST_SPECIAL = 1;
    // So viele Fahrzeuge mehr darf ein großer Knopf je gespartem Druck kosten (B3 statt B2 + B1) – einstellbar im Reiter AAO (v0.58)
    const AAO_SWAP_KEY = 'lwp_aaoswap';
    const AAO_SWAP_CHOICES = [[0, 'Wenig Fahrzeuge'], [4, 'Ausgewogen'], [8, 'Wenig Klicks']];
    let aaoSwapMax = 4;
    function aaoSwapLoad() {
        const v = GM_getValue(AAO_SWAP_KEY, 4);
        aaoSwapMax = AAO_SWAP_CHOICES.some(([n]) => n === v) ? v : 4;
        return aaoSwapMax;
    }
    // Lieber „fehlt“ melden als diesen Knopf nennen, wenn fremde/überzählige Fahrzeuge den Nutzen überwiegen: ganzer THW-Zug
    // für ein Räumgerät ist ok, der gemischte B4 (Feuerwehr + Polizei, 26 Fahrzeuge) für zwei Polizeimotorräder nicht.
    const AAO_LIMIT_OWN = 0.07;
    const AAO_LIMIT_MIXED = 0.2;
    const AAO_LIMIT_FOREIGN = 0.5;
    // Knopf auf die Anforderungen eines Einsatzes reduziert (Zahlenlisten statt Objekte – läuft für 3.800 Einsätze × alle Knöpfe)
    function aaoCandidate(a, keys, needs, orgs, provOf) {
        const all = aaoParts(a, provOf);
        const c = { a, parts: [], own: 0, foreign: 0, sent: 0, used: 0, v: null, limit: all.mixed ? AAO_LIMIT_MIXED : AAO_LIMIT_OWN };
        for (const p of all) {
            const foreign = !!p.org && !orgs.has(p.org);
            c.sent += p.n;
            if (foreign) c.foreign += p.n; else c.own += p.n;
            const idx = [];
            for (let i = 0; i < keys.length; i++) if (p.prov[keys[i]]) idx.push(i, p.prov[keys[i]]);
            if (idx.length) c.parts.push({ n: p.n, idx, foreign, special: !!p.special && !p.special.some((r) => needs[r]),
                // eigentliche Aufgabe, die dieses Fahrzeug selbst erfüllt: ist sie schon gedeckt, ist ein weiteres nur Notlösung (2. DGL als Streife)
                own: p.special ? p.special.filter((r) => needs[r] && p.prov[r]).map((r) => keys.indexOf(r)) : [] });
        }
        c.keys = [...new Set(c.parts.flatMap((p) => p.idx.filter((x, j) => j % 2 === 0)))];
        return c.parts.length ? c : null;
    }
    // Nutzen und Kosten eines Drucks beim jetzigen Rest: jedes Fahrzeug wird nur einmal verbraucht. left wird dabei verändert.
    function aaoPressValue(c, left) {
        let { own, foreign } = c;
        let gain = 0;
        let special = 0;
        for (const p of c.parts) {
            let used = 0;
            const makeshift = p.special || (p.own.length > 0 && !p.own.some((i) => left[i] > 0));
            for (let j = 0; j < p.idx.length; j += 2) {
                const i = p.idx[j];
                if (left[i] <= 0) continue;
                const k = Math.min(left[i], p.n * p.idx[j + 1]);
                left[i] -= k;
                gain += k;
                used = Math.max(used, Math.ceil(k / p.idx[j + 1]));
            }
            if (p.foreign) foreign -= used; else own -= used;
            if (makeshift) special += used;
        }
        return { gain, foreign, special, cost: 1 + AAO_COST_OWN * own + AAO_COST_FOREIGN * foreign + AAO_COST_SPECIAL * special,
            fits: gain > 0 && gain - c.limit * own - AAO_LIMIT_FOREIGN * foreign > 0 };
    }
    // Beste Knopf-Kombination: immer der Knopf mit den geringsten Kosten je gedeckter Anforderung, zum Schluss überflüssige
    // Drücke wieder streichen. Ein Knopf darf mehrfach gedrückt werden, höchstens AAO_MAX_PRESS Drücke.
    // Ergebnis: { picks: [aao], missing: {anf: n}, unfit: [anf], extra }
    function aaoBestCombo(needs, aaos, provOf) {
        const keys = Object.keys(needs);
        const want = keys.map((r) => needs[r]);
        const orgs = new Set(keys.map((r) => (AAO_REQ[r] || {}).org).filter(Boolean));
        for (const [g, rs] of Object.entries(AAO_GROUP_REQS)) if (rs.some((r) => needs[r])) orgs.add(g);
        const cands = aaos.map((a) => aaoCandidate(a, keys, needs, orgs, provOf)).filter(Boolean);
        const total = (m) => m.reduce((s, n) => s + n, 0);
        let miss = want.slice();
        let steps = [];
        while (steps.length < AAO_MAX_PRESS && total(miss) > 0) {
            let best = null;
            for (const c of cands) {
                if (c.a._press !== undefined && c.used >= c.a._press) continue; // Fahrzeuge in der Liste aufgebraucht
                const v = c.v || (c.v = aaoPressValue(c, miss.slice())); // gilt, bis sich eine seiner Anforderungen ändert
                if (!v.fits) continue;
                const score = v.cost / v.gain;
                if (!best || score < best.score || (score === best.score && (v.gain > best.gain || (v.gain === best.gain && c.sent < best.c.sent)))) best = { c, gain: v.gain, score };
            }
            if (!best) break;
            const before = miss.slice();
            aaoPressValue(best.c, miss);
            for (const c of cands) if (c.keys.some((i) => before[i] !== miss[i])) c.v = null;
            best.c.used++;
            steps.push(best.c);
        }
        const restOf = (list) => { const m = want.slice(); for (const c of list) aaoPressValue(c, m); return m; };
        const open = total(miss);
        if (steps.length > 1) {
            for (const c of [...new Set(steps)].sort((x, y) => y.sent - x.sent)) {
                for (let i = steps.lastIndexOf(c); i >= 0 && steps.length > 1; i = steps.lastIndexOf(c)) {
                    const rest = steps.filter((x, j) => j !== i);
                    if (total(restOf(rest)) > open) break;
                    steps = rest;
                }
            }
            // Größerer Knopf statt mehrerer kleiner (v0.57: B3 statt B2 + B1): spart Drücke, höchstens aaoSwapMax Fahrzeuge mehr
            // je gespartem Druck, danach fehlt nichts zusätzlich und es kommen keine fremden oder Notlösungs-Fahrzeuge dazu.
            // Ausnahme (v0.68.2, gemeldet 25.12.2026: B4 statt B3 + DLK + B1 beim Sporthallenbrand): Kommt schon ein gemischter
            // Knopf (mit Polizei), darf ein größerer an seiner Stelle auch etwas mehr Polizei mitbringen – die Fahrzeug-Grenze gilt weiter
            const rate = (list) => {
                const m = want.slice();
                const o = { n: list.length, sent: 0, foreign: 0, special: 0, mixed: 0 };
                for (const c of list) { const v = aaoPressValue(c, m); o.sent += c.sent; o.foreign += v.foreign; o.special += v.special; if (c.foreign && c.limit === AAO_LIMIT_MIXED) o.mixed++; }
                o.miss = m;
                return o;
            };
            for (let again = true; again && steps.length > 1;) {
                again = false;
                const now = rate(steps);
                let best = null;
                // zwei Reihenfolgen beim Streichen: große zuerst (bei gleicher Größe gemischte: B2 + B1 raus, Streifen bleiben) und kleine zuerst
                const up = steps.slice().sort((x, y) => x.sent - y.sent);
                const orders = [steps.slice().sort((x, y) => y.sent - x.sent || y.limit - x.limit), up];
                for (const g of cands) {
                    if (g.sent < 2 || (g.a._press !== undefined && steps.filter((x) => x === g).length >= g.a._press)) continue;
                    for (const order of orders) {
                        let list = [g, ...steps];
                        for (const c of order) {
                            const i = list.lastIndexOf(c);
                            if (i < 1) continue;
                            const rest = list.filter((x, j) => j !== i);
                            if (restOf(rest).every((x, j) => x <= now.miss[j])) list = rest;
                        }
                        const save = now.n - list.length;
                        if (save < 1) continue;
                        const to = rate(list);
                        const more = to.sent - now.sent;
                        if (more > aaoSwapMax * save || (to.foreign > now.foreign && !(now.mixed && to.mixed <= now.mixed)) || to.special > now.special) continue;
                        const score = more - aaoSwapMax * save;
                        if (!best || score < best.score || (score === best.score && list.length < best.list.length)) best = { list, score };
                    }
                }
                if (best) { steps = best.list; again = true; }
            }
            miss = restOf(steps);
        }
        const missing = {};
        keys.forEach((r, i) => { if (miss[i] > 0) missing[r] = miss[i]; });
        // unfit: offene Anforderungen, für die kein passender Knopf existiert (≠ nur Drücklimit erreicht)
        const unfit = keys.filter((r, i) => miss[i] > 0 && !cands.some((c) => aaoPressValue(c, miss.map((n, j) => (j === i ? n : 0))).fits));
        const sent = steps.reduce((s, c) => s + c.sent, 0);
        return { picks: steps.map((c) => c.a), missing, unfit, extra: Math.max(0, sent - (total(want) - total(miss))) };
    }

    // Kann der Spieler diese Anforderung überhaupt erfüllen? (besitzt einen passenden Fahrzeugtyp)
    function reqOwned(r, ownedTypes, typeClasses) {
        const def = AAO_REQ[r];
        if (!def) return false;
        for (const t of ownedTypes) {
            if ((def.types || []).includes(Number(t))) return true;
            if ((typeClasses[t] || []).some((c) => (def.classes || []).includes(c))) return true;
        }
        return false;
    }

    // Vorschlag für einen neuen Knopf im Stil deiner AAO: Spalte, in der deine Knöpfe dieser Organisation
    // stehen (häufigste Spalte), deren Farbe, nächste freie Nummer („2.4“), Name aus der Anforderung.
    function aaoStyleSuggestion(r, aaos, provOf) {
        const def = AAO_REQ[r];
        const sameOrg = aaos.filter((a) => Object.keys(provOf(a)).some((k) => AAO_REQ[k] && AAO_REQ[k].org === def.org));
        // Einzelfahrzeug-Spalte bevorzugen: Knöpfe, die genau EINE Anforderung bedienen
        const singles = sameOrg.filter((a) => Object.keys(provOf(a)).length === 1);
        const pool = singles.length ? singles : sameOrg;
        const colCount = {};
        for (const a of pool) colCount[a.column] = (colCount[a.column] || 0) + 1;
        const top = Object.entries(colCount).sort((x, y) => y[1] - x[1])[0];
        // Noch kein Knopf dieser Organisation → neue Spalte rechts neben deinen
        const column = top ? Number(top[0]) : Math.max(0, ...aaos.map((a) => Number(a.column) || 0)) + 1;
        const inCol = aaos.filter((a) => a.column === column);
        const color = (inCol[0] && inCol[0].color) || 'CCCCCC';
        const nums = inCol.map((a) => (String(a.caption).match(/^(\d+)\.(\d+)/) || null)).filter(Boolean)
            .map((m) => Number(m[1]) * 10 + Number(m[2]));
        const next = nums.length ? Math.max(...nums) + 1 : 11; // leere Spalte beginnt wie deine mit „1.1“
        const prefix = next !== null ? `${Math.floor(next / 10)}.${next % 10} ` : '';
        const cls = (def.classes || [])[0] || null;
        return { column, color, caption: `${prefix}${def.label}`, cls, types: def.types || [] };
    }

    // --- Fahrzeugtyp → AAO-Klassen lernen (Alarmierungsfenster) -------------------------------------
    // Jede Checkbox im Alarmierungsfenster trägt neben technischen Attributen die AAO-Klassen ihres Fahrzeugs.
    const AAOCLS_KEY = 'lwp_aaoclasses';
    const AAOCLS_MAX_AGE = 7 * 864e5;
    const AAO_CB_BASE = new Set(['type', 'value', 'class', 'id', 'name', 'data-direct', 'data-distance', 'fms', 'building_id', 'custom_',
        'tractive_random', 'ignore_aao', 'vehicle_type_ignore_default_aao', 'tractive_vehicle_id', 'tractive_building_random',
        'trailer_vehicle_id', 'at_staging_area', 'autocomplete', 'vehicle_type_id', 'possible_tractive', 'data-equipment-types',
        'checked', 'disabled', 'style', 'title']);
    const aaoClassStore = () => Object.assign({ ts: 0, types: {} }, GM_getValue(AAOCLS_KEY, {}) || {});
    function learnTypeClasses(doc) {
        const st = aaoClassStore();
        let n = 0;
        let changed = false;
        for (const cb of doc.querySelectorAll('input.vehicle_checkbox[vehicle_type_id]')) {
            const t = cb.getAttribute('vehicle_type_id');
            const cls = [...cb.attributes].map((a) => a.name).filter((k) => !AAO_CB_BASE.has(k) && !k.startsWith('data-'));
            // auch ohne Klassen merken (Zivi, LauKw …) – sonst gilt der Typ ewig als unbekannt
            const known = st.types[t];
            if (!known || cls.some((k) => !known.includes(k))) { st.types[t] = [...new Set([...(known || []), ...cls])]; changed = true; }
            n++;
        }
        // Nur speichern, wenn etwas neu ist (oder der Zeitstempel älter als ein Tag) – vorher bei jedem Einsatzfenster zweimal
        if (n && (changed || Date.now() - st.ts > 864e5)) { st.ts = Date.now(); GM_setValue(AAOCLS_KEY, st); }
        return n;
    }
    // Laufende Einsätze lesen (nur Ansicht, nichts wird alarmiert), bis die eigenen Typen bekannt sind –
    // höchstens 15; jedes Einsatzfenster zeigt nur Fahrzeuge in der Nähe, seltene Typen brauchen mehrere Einsätze
    async function ensureTypeClasses(ownedTypes, onStep) {
        const st = aaoClassStore();
        const unknown = () => ownedTypes.filter((t) => !aaoClassStore().types[t]);
        if (Date.now() - st.ts < AAOCLS_MAX_AGE && !unknown().length) return;
        const ids = [...new Set([...document.querySelectorAll('[id^="mission_"]')]
            .map((e) => (e.id.match(/^mission_(\d+)$/) || [])[1]).filter(Boolean))].slice(0, 15);
        for (const [i, id] of ids.entries()) {
            if (onStep) onStep(i + 1, ids.length);
            try {
                const res = await fetch(`/missions/${id}`, { credentials: 'same-origin' });
                if (!res.ok) continue;
                learnTypeClasses(new DOMParser().parseFromString(await res.text(), 'text/html'));
            } catch (e) { console.warn('[Wachenplaner] Einsatz nicht lesbar', id, e); }
            if (!unknown().length) break;
            await new Promise((r) => setTimeout(r, 400));
        }
    }

    // --- Auswertung ---------------------------------------------------------------------------------
    // seen = { "866/abc": anzahl } aus missionSeenStore() – gewichtet Vorschläge nach deinen echten Einsätzen
    // Zusammengesetzte AAO-Felder: Die Fahrzeuge tragen im Spiel nur die Einzelklassen (im Spiel geprüft:
    // NAW hat „naw“, nicht „naw_or_rtw_and_nef“). Für „hat dieser Fahrzeugtyp einen Knopf?“ aufschlüsseln.
    const AAO_CLASS_PARTS = {
        naw_or_rtw_and_nef: ['naw', 'rtw', 'nef'],
        naw_or_rtw_and_nef_or_rth: ['naw', 'rtw', 'nef', 'rth_only'],
        ktw_or_rtw: ['ktw', 'rtw'],
        ktw_or_rtw_2: ['ktw', 'rtw'],
        thw_tauchkraftwagen_or_gw_taucher: ['thw_tauchkraftwagen', 'gw_taucher'],
        fustw_or_police_motorcycle: ['fustw', 'police_motorcycle'],
    };
    // Fahrzeugtypen ohne Knopf, aufgeteilt: { missing: von Einsätzen verlangt, notNeeded: verlangt kein Einsatz direkt }.
    // Zugfahrzeuge gelten als abgedeckt, wenn ein Knopf ihren Anhänger/AB schickt – das Spiel holt sie dann automatisch.
    function typesWithoutAao(aaos, ownedTypes, typeClasses, catalog = null) {
        const usedClasses = new Set(aaos.flatMap((a) => Object.entries(a.vehicle_classes || {}).filter(([, n]) => Number(n)).map(([k]) => k)));
        for (const c of [...usedClasses]) for (const p of AAO_CLASS_PARTS[c] || []) usedClasses.add(p);
        const usedTypes = new Set(aaos.flatMap((a) => Object.keys(withTractorKeys(a)).flatMap(aaoTypeKeyIds)).map(String));
        const covered = new Set(ownedTypes.map(String).filter((t) => usedTypes.has(t) || (typeClasses[t] || []).some((c) => usedClasses.has(c))));
        const needed = (t) => Object.values(AAO_REQ).some((d) => (d.types || []).includes(Number(t))
            || (typeClasses[t] || []).some((c) => (d.classes || []).includes(c)));
        const vehCat = (catalog && catalog.vehicles) || {};
        for (const t of [...covered]) {
            const c = vehCat[t];
            if (!(c && c.isTrailer)) continue;
            const zs = (c.tractiveVehicles || []).map(String);
            // Nur ein mögliches Zugfahrzeug → kommt sicher mit. Mehrere (Anh TeSi: GW-TeSi ODER MTW-TeSi) → ein selbst
            // verlangter Typ wie GW-TeSi kommt nicht sicher mit und braucht weiter einen Knopf.
            for (const z of zs) if (zs.length === 1 || !needed(z)) covered.add(z);
        }
        const open = ownedTypes.map(String).filter((t) => typeClasses[t] && !covered.has(t));
        return { missing: open.filter(needed), notNeeded: open.filter((t) => !needed(t)) };
    }

    async function analyzeAao(aaosIn, missions, ownedTypes, typeClasses, onStep, seen = {}, catalog = null, tractors = {}) {
        aaoSwapLoad();
        const aaos = aaosIn.map((a) => aaoWithTractors(a, tractors));
        const usage = new Map(aaos.map((a) => [a, { a, missions: 0, seen: 0, need: 0 }])); // wie oft jeder Knopf vorgeschlagen wird
        const provCache = new Map();
        const provOf = (a) => { if (!provCache.has(a)) provCache.set(a, aaoProvides(a, typeClasses)); return provCache.get(a); };
        const ownedCache = {};
        const owned = (r) => (r in ownedCache ? ownedCache[r] : (ownedCache[r] = reqOwned(r, ownedTypes, typeClasses)));
        const rows = [];
        const needed = new Set(); // alles, was mögliche Einsätze verlangen
        // Viele Varianten verlangen exakt dasselbe → jede Kombination nur einmal rechnen
        const comboCache = new Map();
        const comboFor = (must) => {
            const sig = Object.keys(must).sort().map((r) => `${r}:${must[r]}`).join();
            if (!comboCache.has(sig)) comboCache.set(sig, aaoBestCombo(must, aaos, provOf));
            return comboCache.get(sig);
        };
        let pause = Date.now();
        const gapReqs = {}; // Anforderung ohne passenden Knopf (keiner, oder nur in Knöpfen mit zu vielen fremden Fahrzeugen)
        for (const [idx, m] of missions.entries()) {
            // Spiel nicht einfrieren: spätestens alle 40 ms kurz Luft holen (vorher alle 600 Einsätze = bis zu 1 s Stillstand)
            if (idx === 0 || Date.now() - pause > 40) { if (onStep) onStep(idx, missions.length); await new Promise((r) => setTimeout(r, 0)); pause = Date.now(); }
            const { maybe } = m; // kompakte Einsatzliste: { id, name, must, maybe, oi }
            // „nur angefordert, wenn vorhanden“ (Außenlastbehälter, Diensthundestaffel): ohne eigenes Fahrzeug fällt es weg
            const must = Object.fromEntries(Object.entries(m.must).filter(([r]) => !(m.oi || []).includes(r) || owned(r)));
            if (!Object.keys(must).length) continue;
            // Einsatz kommt nur, wenn du die Fahrzeuge hast (grob – Voraussetzungen kennt nur das Spiel)
            if (!Object.keys(must).every(owned)) continue;
            const combo = comboFor(must);
            // ✅ ein Knopf einmal · ⚠️ mehrere Drücke/Knöpfe · 🛑 für mindestens eine Anforderung gibt es keinen Knopf
            const noButton = combo.unfit.length > 0;
            const level = noButton ? 'bad' : !sumVals(combo.missing) && combo.picks.length === 1 ? 'ok' : 'warn';
            for (const r of combo.unfit) {
                const g = gapReqs[r] = gapReqs[r] || { missions: 0, seen: 0, names: [], inBig: aaos.filter((a) => provOf(a)[r]).map((a) => a.caption).slice(0, 3) };
                g.missions++;
                g.seen += seen[m.id] || 0;
                if (g.names.length < 3) g.names.push(m.name);
            }
            const prov = combo.picks.reduce((p, a) => addProv(p, provOf(a)), {});
            // Nutzen je Knopf: wie im Einsatzfenster mit „vielleicht“-Fahrzeugen, ohne RTW
            const all = { ...must };
            for (const [r, n] of Object.entries(maybe || {})) if (owned(r)) all[r] = n;
            for (const r of HINT_SKIP) delete all[r];
            for (const a of new Set(comboFor(all).picks)) { const u = usage.get(a); u.missions++; u.seen += seen[m.id] || 0; }
            for (const r of Object.keys(all)) needed.add(r);
            rows.push({ m, must, maybe, combo, level, seen: seen[m.id] || 0, maybeMissing: aaoMissing(maybe, prov) });
        }
        const wo = typesWithoutAao(aaos, ownedTypes, typeClasses, catalog);
        const noAao = wo.missing;
        const noAaoNotNeeded = wo.notNeeded;
        // Typen, die ein Knopf direkt als Fahrzeugtyp schickt (Bergrettung), brauchen keine gelernten Klassen
        const directTypes = new Set(aaos.flatMap((x) => Object.keys(x.vehicle_types || {}).flatMap(aaoTypeKeyIds)).map(String));
        const unknownTypes = ownedTypes.filter((t) => !typeClasses[t] && !directTypes.has(String(t)));
        // Häufige Kombinationen (≥ 2 verschiedene Knöpfe, alles abgedeckt) → Kandidaten für einen eigenen Knopf
        const comboCount = new Map();
        for (const x of rows) {
            if (x.level !== 'warn' || sumVals(x.combo.missing) || new Set(x.combo.picks).size < 2) continue;
            const key = aaoPicksText(x.combo.picks);
            const c = comboCount.get(key) || { key, picks: x.combo.picks, missions: 0, seen: 0, names: [] };
            c.missions++;
            c.seen += x.seen;
            if (c.names.length < 3 && !c.names.includes(x.m.name)) c.names.push(x.m.name);
            comboCount.set(key, c);
        }
        const combos = [...comboCount.values()].sort((a, b) => b.seen - a.seen || b.missions - a.missions).slice(0, 8).map((c) => {
            // Inhalt des neuen Knopfs: Summe der Klassen/Typen; Platz in der Spalte des größten Knopfs der Kombination
            const classes = {};
            const types = {};
            for (const a of c.picks) {
                for (const [k, n] of Object.entries(a.vehicle_classes || {})) if (k !== 'equipment_mode') classes[k] = (classes[k] || 0) + (Number(n) || 0);
                for (const [k, n] of Object.entries(a.vehicle_types || {})) types[k] = (types[k] || 0) + (Number(n) || 0);
            }
            const main = c.picks.slice().sort((x, y) => aaoVehicleCount(y) - aaoVehicleCount(x))[0];
            const inCol = aaos.filter((a) => a.column === main.column);
            const nums = inCol.map((a) => String(a.caption).match(/^(\d+)\.(\d+)/)).filter(Boolean).map((m) => Number(m[1]) * 10 + Number(m[2]));
            const next = nums.length ? Math.max(...nums) + 1 : 11;
            const base = String(main.caption).replace(/^\d+\.\d+\s*/, '');
            const extra = [...new Set(c.picks.filter((a) => a !== main).map((a) => String(a.caption).replace(/^\d+\.\d+\s*/, '')))];
            return { ...c, column: main.column, color: main.color, caption: `${Math.floor(next / 10)}.${next % 10} ${base} + ${extra.join(' + ')}`, classes, types };
        });
        const suggestions = Object.entries(gapReqs).sort((a, b) => b[1].seen - a[1].seen || b[1].missions - a[1].missions)
            .map(([r, g]) => ({ r, ...g, s: aaoStyleSuggestion(r, aaos, provOf) }));
        // Rettungsdienst- und Betreuungsknöpfe werden getrennt vorgeschlagen (🚑/🏕️) → hier nicht als „ungenutzt“ zählen
        const use = [...usage.values()].map((u) => ({ id: u.a.id, caption: u.a.caption, missions: u.missions, seen: u.seen,
            extra: !!(emsButton(u.a) || careButton(u.a)), asked: Object.keys(provOf(u.a)).some((r) => needed.has(r)) }))
            .sort((x, y) => y.seen - x.seen || y.missions - x.missions);
        return { rows, use, suggestions, combos, noAao, noAaoNotNeeded, unknownTypes };
    }

    // --- Reiter „AAO“ ---------------------------------------------------------------------------------
    async function loadAao(btn) {
        if (ov.aaoBusy) return;
        ov.aaoBusy = true;
        const say = (t) => { if (btn) btn.textContent = t; };
        try {
            say('AAO und Einsätze laden …');
            // Kompakte Einsatzliste (wöchentlich neu, ~4 MB nur dann) statt jedes Mal die ganze /einsaetze.json
            const [aaos, cache] = await Promise.all([gameJson('/api/v1/aaos.json'), missionCache()]);
            GM_setValue(AAOLIST_KEY, { ts: Date.now(), list: aaos });
            const missions = Object.entries(cache).map(([id, x]) => ({ id, name: x.n, must: x.must, maybe: x.maybe, oi: x.oi }));
            const ownedTypes = [...new Set(Object.values(ov.vehByBuilding).flat().map((v) => String(v.vehicle_type)))];
            const tractors = fixedTractorMap(Object.values(ov.vehByBuilding).flat());
            GM_setValue(TRACTOR_KEY, tractors); // fürs Einsatzfenster
            await ensureTypeClasses(ownedTypes, (i, n) => say(`Fahrzeugklassen lernen ${i}/${n} …`));
            const seenStore = missionSeenStore();
            const res = await analyzeAao(aaos, missions, ownedTypes, aaoClassStore().types,
                (i, n) => say(`Einsätze prüfen ${Math.round((i / n) * 100)} % …`), seenStore.c, ov.catalog, tractors);
            ov.aao = { ts: Date.now(), aaos, seenSince: seenStore.since, seenTotal: seenStore.ids.length, ...res };
        } catch (e) {
            console.error('[Wachenplaner]', e);
            ov.aao = { error: e.message };
        }
        ov.aaoBusy = false;
        renderOverview();
    }

    // Abschnitt „Nutzen deiner AAO“: oft / selten / nie vorgeschlagen
    function aaoUsageHtml(use, hasSeen) {
        const list = (use || []).filter((u) => !u.extra);
        if (!list.length) return statusLine('unk', 'Noch keine Auswertung.');
        const cnt = (u) => `${esc(u.caption)} <span class="lwp-sub">(${pl(u.missions, 'Einsatz', 'Einsätze')}${hasSeen ? `, ${u.seen}× bei dir` : ''})</span>`;
        const used = list.filter((u) => u.missions);
        const rare = used.filter((u) => u.missions <= 5);
        const none = list.filter((u) => !u.missions);
        const covered = none.filter((u) => u.asked);
        const never = none.filter((u) => !u.asked);
        const names = (l) => esc(l.map((u) => u.caption).join(', '));
        return statusLine('ok', `<b>Am meisten gebraucht:</b> ${used.slice(0, 10).map(cnt).join(' · ')}`)
            + (rare.length ? statusLine('warn', `<b>Selten (höchstens 5 Einsätze):</b> ${rare.map(cnt).join(' · ')}`) : '')
            + (covered.length ? statusLine('warn', `<b>Nie vorgeschlagen, andere Knöpfe passen besser:</b> ${names(covered)}`) : '')
            + (never.length ? statusLine('unk', `<b>Verlangt kein Einsatz, den du mit deinen Fahrzeugen bekommen kannst:</b> ${names(never)}`) : '')
            + `<p class="lwp-sub">Nur ein Hinweis: Knöpfe für Wasser, Nachforderungen oder Verbandseinsätze können trotzdem nützlich sein. Reine Rettungsdienst- und Betreuungsknöpfe sind nicht aufgeführt (${list.length} von ${use.length} bewertet).</p>`;
    }
    const aaoSwapSelect = () => `<label class="lwp-sub" style="font-weight:normal;margin:0" title="Wie viele Fahrzeuge mehr ein größerer Knopf kosten darf, um einen Klick zu sparen">Vorschlag:
        <select class="form-control input-sm" data-lwp-aaoswap style="display:inline-block;width:auto">${AAO_SWAP_CHOICES.map(([n, t]) => `<option value="${n}"${n === aaoSwapLoad() ? ' selected' : ''}>${t} (${n ? `bis ${n} mehr je Klick` : 'keine mehr'})</option>`).join('')}</select></label>`;

    function renderAaoTab() {
        const a = ov.aao;
        const loadBtn = `<button class="btn btn-default btn-sm" data-lwp-aaoload>🚨 AAO prüfen${a && a.ts ? ' (neu)' : ''}</button>`;
        if (!a) return `<div class="lwp-scroll" style="padding-top:10px"><p class="lwp-empty">Vergleicht deine AAO-Knöpfe mit den Anforderungen aller Einsätze, die du mit deinen Fahrzeugen bekommen kannst.
            Liest nur – legt keine AAO an und alarmiert nichts.</p>${loadBtn} ${aaoSwapSelect()}</div>`;
        if (a.error) return `<div class="lwp-scroll" style="padding-top:10px">${statusLine('unk', `AAO-Prüfung nicht möglich: ${esc(a.error)}`)}${loadBtn}</div>`;
        const reqName = (r) => (AAO_REQ[r] ? AAO_REQ[r].label : r);
        const missTxt = (miss) => Object.entries(miss).map(([r, n]) => `${n}× ${reqName(r)}`).join(', ');
        const cnt = (l) => a.rows.filter((x) => x.level === l).length;
        const q = (ov.aaoSearch || '').trim().toLowerCase();
        // Gesehene Einsätze: erst ab ein paar Dutzend aussagekräftig; dann standardmäßig nur diese zeigen
        const hasSeen = (a.seenTotal || 0) >= 30;
        const seenOnly = hasSeen && ov.aaoSeenOnly !== false;
        const list = a.rows.filter((x) => (q ? x.m.name.toLowerCase().includes(q) : x.level !== 'ok' && (!seenOnly || x.seen > 0)))
            .sort((x, y) => ['bad', 'warn', 'ok'].indexOf(x.level) - ['bad', 'warn', 'ok'].indexOf(y.level)
                || y.seen - x.seen || y.combo.picks.length - x.combo.picks.length || x.m.name.localeCompare(y.m.name, 'de'))
            .slice(0, 150);
        const seenTxt = (n) => (n ? ` <span class="lwp-sub">👁️ ${n}× gesehen</span>` : '');
        const rowHtml = (x) => statusLine(x.level, `<b>${esc(x.m.name)}</b>${seenTxt(x.seen)} · ${x.combo.picks.length ? esc(aaoPicksText(x.combo.picks)) : 'kein Knopf passt'}`
            + (x.combo.picks.length > 1 ? ` <span class="lwp-sub">(${x.combo.picks.length} Drücke)</span>` : '')
            + (sumVals(x.combo.missing) ? ` · fehlt: ${esc(missTxt(x.combo.missing))}` : '')
            + (sumVals(x.maybeMissing) ? ` <span class="lwp-sub">(evtl. zusätzlich: ${esc(missTxt(x.maybeMissing))})</span>` : ''));
        const sugg = a.suggestions.map((g) => statusLine('bad', `<b>${esc(reqName(g.r))}</b> – ${(g.inBig || []).length ? `nur in Knöpfen anderer Organisationen (${esc(g.inBig.join(', '))}) – eigener Knopf sinnvoll` : 'kein Knopf schickt das'} (${pl(g.missions, 'Einsatz', 'Einsätze')}${g.seen ? `, ${g.seen}× gesehen` : ''}, z. B. ${esc(g.names.join(', '))})<br>`
            + `Vorschlag: Spalte ${g.s.column} · <span style="display:inline-block;padding:0 6px;border-radius:3px;background:#${esc(g.s.color)};color:${aaoTextColor(g.s.color)}">${esc(g.s.caption)}</span>`
            + ` · ${g.s.cls ? `„${esc(aaoClassLabel(g.s.cls))}“ = 1` : `Fahrzeugtyp ${esc(g.s.types.map((t) => (ov.catalog.vehicles[t] || {}).caption || t).join(' / '))} = 1`}`)).join('');
        const typeName = (t) => (ov.catalog.vehicles[t] || {}).caption || `Typ ${t}`;
        const noAao = (a.noAao.length ? statusLine('warn', `Diese Fahrzeugtypen hast du, Einsätze verlangen sie, aber kein Knopf schickt sie: ${esc(a.noAao.map(typeName).join(', '))}`) : '')
            + ((a.noAaoNotNeeded || []).length ? statusLine('ok', `Ohne Knopf, aber von keinem Einsatz direkt verlangt (kein Knopf nötig): ${esc(a.noAaoNotNeeded.map(typeName).join(', '))}`) : '');
        const unk = a.unknownTypes.length ? statusLine('unk', `${pl(a.unknownTypes.length, 'Fahrzeugtyp', 'Fahrzeugtypen')} noch ohne gelernte AAO-Klassen (kamen in keinem offenen Einsatz vor): ${esc(a.unknownTypes.map(typeName).join(', '))} – Einsätze mit ihnen fehlen evtl. in der Liste.`) : '';
        return `<div class="lwp-scroll" style="padding-top:10px">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
                <span>${SYM.ok} ${cnt('ok')} mit einem Knopf · ${SYM.warn} ${cnt('warn')} mit mehreren Knöpfen/Drücken · ${SYM.bad} ${cnt('bad')} mit Fahrzeugart ohne passenden Knopf</span>
                <span style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">${aaoSwapSelect()}${loadBtn}</span>
            </div>
            ${section('aaonew', `${SYM.bad} Fehlende AAO-Einträge (${a.suggestions.length})`, sugg || statusLine('ok', 'Jede verlangte Fahrzeugart hat einen Knopf.'))}
            ${section('aaocombo', `💡 Häufige Kombinationen – eigener Knopf? (${(a.combos || []).length})`, (a.combos || []).map((c) => statusLine('warn',
                `<b>${esc(c.key)}</b> – passt für ${pl(c.missions, 'Einsatz', 'Einsätze')}${c.seen ? ` · ${c.seen}× gesehen` : ''} (z. B. ${esc(c.names.join(', '))})<br>`
                + `Vorschlag: Spalte ${c.column} · <span style="display:inline-block;padding:0 6px;border-radius:3px;background:#${esc(c.color)};color:${aaoTextColor(c.color)}">${esc(c.caption)}</span>`
                + ` · ${esc([...Object.entries(c.classes).map(([k, n]) => `${aaoClassLabel(k)} ${n}`), ...Object.entries(c.types).map(([k, n]) => `${aaoTypeKeyIds(k).map((t) => (ov.catalog.vehicles[t] || {}).caption || t).join('/')} ${n}`)].join(', '))}`)).join('')
                || statusLine('ok', 'Keine Kombination kommt oft vor.'), false)}
            ${section('aaouse', `📊 Nutzen deiner AAO (${(a.use || []).filter((u) => !u.extra && !u.missions).length} nie vorgeschlagen)`, aaoUsageHtml(a.use, hasSeen), false)}
            ${section('aaotypes', `🚒 Fahrzeuge ohne Knopf (${a.noAao.length})`, (noAao || statusLine('ok', 'Alle deine Fahrzeugtypen kommen in einer AAO vor (Zugfahrzeuge über ihre Anhänger).')) + unk, !!a.noAao.length)}
            <p class="lwp-sub">👁️ ${hasSeen ? `${a.seenTotal} Einsätze seit ${new Date(a.seenSince).toLocaleDateString('de-DE')} mitgezählt – Vorschläge danach sortiert.` : `Noch zu wenige Einsätze mitgezählt (${a.seenTotal || 0}/30) – der Wachenplaner zählt, solange die Hauptseite offen ist.`}</p>
            ${section('aaomis', `🚨 Einsätze (${a.rows.length} möglich)`, (hasSeen ? `<label style="font-weight:normal"><input type="checkbox" data-lwp-aaoseen${seenOnly ? ' checked' : ''}> nur Einsätze, die bei dir schon vorkamen</label>` : '') + `<input type="search" class="form-control input-sm" data-lwp-aaosearch placeholder="Einsatz suchen (leer = nur Einsätze, die mehr als einen Knopf brauchen)" value="${esc(ov.aaoSearch || '')}" style="margin:4px 0 8px">`
                + (list.map(rowHtml).join('') || statusLine('ok', q ? 'Kein Einsatz gefunden.' : seenOnly ? 'Alle bei dir vorgekommenen Einsätze passen mit einem Knopf.' : 'Alle Einsätze passen mit einem Knopf.'))
                + (list.length === 150 ? '<p class="lwp-sub">… nur die ersten 150 – Suche nutzen.</p>' : ''))}
        </div>`;
    }
    // Lesbare Schrift auf der Knopffarbe (wie das Spiel mit „automatischer Schriftfarbe“)
    // V1: vorgeschlagene Knöpfe als Chips in der Farbe des AAO-Knopfs („👉 2× 1.4 Hundertschaft“), Taste klein dahinter
    function aaoPickChips(picks) {
        const n = new Map();
        for (const a of picks) n.set(a, (n.get(a) || 0) + 1);
        return [...n].map(([a, k]) => {
            const bg = String(a.color || '1565c0').replace('#', '');
            return `<span class="lwp-aao-chip" style="background:#${esc(bg)};color:${aaoTextColor(bg)}">👉 ${k > 1 ? `${k}× ` : ''}${esc(a.caption)}</span>`
                + (a.hotkey ? `<span class="lwp-sub"> [Taste ${esc(String(a.hotkey).toUpperCase())}]</span>` : '');
        }).join(' + ');
    }
    function aaoTextColor(hex) {
        const n = parseInt(String(hex).replace('#', ''), 16) || 0;
        const l = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
        return l > 150 ? '#000' : '#fff';
    }
    // Bezeichnungen im AAO-Formular (für den Vorschlag, wo man die Zahl einträgt)
    const AAO_CLASS_LABELS = {
        gwgefahrgut: 'GW-Gefahrgut oder AB-Gefahrgut', gwmesstechnik: 'GW-Messtechnik', gwhoehenrettung: 'GW-Höhenrettung',
        dekon_p: 'Dekon-P oder AB-Dekon-P', gwa: 'GW-A oder AB-Atemschutz', gwoel: 'GW-Öl oder AB-Öl', fwk: 'FwK',
        elw: 'ELW 1', elw2: 'ELW 2', dlk: 'DLK 23', rw: 'Beliebiges HLF oder RW', fire: 'Beliebiges LF oder TLF',
        rtw: 'RTW', gw_san: 'GW-San', seg_elw: 'ELW 1 (SEG)', boot: 'Beliebiges Boot', fustw: 'FuStW',
        hlf_only: 'HLF 10 oder HLF 20', elw2_or_ab_elw: 'ELW 2 oder AB-Einsatzleitung', elw1_or_elw2: 'ELW 1, ELW 2 oder AB-Einsatzleitung',
        gwl2wasser: 'Schlauchwagen oder AB-Schlauch', police_motorcycle: 'Polizeimotorrad', ventilation: 'Lüfter',
        nef_only: 'NEF', kdow_lna: 'KdoW-LNA', kdow_orgl: 'KdoW-OrgL', naw_or_rtw_and_nef: 'NAW oder RTW+NEF',
        lebefkw: 'leBefKw', grukw: 'GruKw', fukw: 'FüKw', gkw: 'GKW', thw_mtw: 'MTW-TZ', thw_mzkw: 'MzGW (FGr N)',
        helicopter_bucket: 'Außenlastbehälter', wasserwerfer: 'WaWe 10', k9: 'DHuFüKW', gefkw: 'GefKw',
    };
    const aaoClassLabel = (c) => AAO_CLASS_LABELS[c] || c;

    // --- Kompakte Einsatzliste für das Einsatzfenster (einmal pro Woche, statt 4 MB bei jedem Fenster) ----
    const MISSIONS_KEY = 'lwp_missions9'; // 9: Wahrscheinlichkeit NEF/RTH bei den Patienten (p) · 8: gepackt (packMissions) · 2: Wahrscheinlichkeiten (ch) · 3: Patienten (p) · 4: Ersatz für FuStW (rp) · 5: Personal (pe), Betroffene (ca) · 6: Freischalt-Bedingungen (pre), Credits (cr) · 7: Gefangene (gp), Folgeeinsätze (fu)
    const MISSIONS_MAX_AGE = 7 * 864e5;
    function saveMissionCache(missions) {
        selfCheck('einsatzliste', Array.isArray(missions) && missions.length > 100 && missions.some((x) => x.requirements && x.additional),
            'Einsätze ohne Anforderungen/Zusatzdaten');
        const m = {};
        const nameById = new Map(missions.map((x) => [x.id, x.name]));
        for (const x of missions) {
            const { must, maybe } = missionNeeds(x);
            const ch = {};
            for (const r of Object.keys(maybe)) ch[r] = Number(x.chances[r]);
            const p = missionPatients(x);
            const rp = missionReplacements(x);
            const oi = missionOnlyIfOwned(x);
            const pe = missionPersonnel(x);
            const ca = missionCare(x);
            // v0.36: Freischalt-Bedingungen (ohne main_building – Bedeutung unbekannt) und Ø Credits für „Was kaufe ich als Nächstes?“
            const pre = Object.fromEntries(Object.entries(x.prerequisites || {}).filter(([k, v]) => k !== 'main_building' && Number(v) > 0).map(([k, v]) => [k, Number(v)]));
            const cr = Number(x.average_credits) || 0;
            const gp = missionPrisoners(x);
            const fu = missionFollowups(x, nameById);
            if (Object.keys(must).length || Object.keys(maybe).length || p || pe || ca || Object.keys(pre).length || cr || gp || fu) {
                m[x.id] = { n: x.name, must, maybe, ch, ...(p ? { p } : {}), ...(rp ? { rp } : {}), ...(oi.length ? { oi } : {}), ...(pe ? { pe } : {}), ...(ca ? { ca } : {}),
                    ...(Object.keys(pre).length ? { pre } : {}), ...(cr ? { cr } : {}), ...(gp ? { gp } : {}), ...(fu ? { fu } : {}) };
            }
        }
        storeMissions(m, Date.now());
        return m;
    }
    // Tampermonkey hält den ganzen Script-Speicher für jede Seite und jedes Einsatzfenster bereit → die Einsatzliste (3.800 Einsätze)
    // liegt gepackt: Namen der Anforderungen in einer Liste (k), gleiche Anforderungssätze nur einmal (p). 1,9 → 0,7 MB, verlustfrei.
    const PACK_FIELDS = ['must', 'maybe', 'ch', 'pre'];
    function packMissions(m) {
        const k = [];
        const kIx = new Map();
        const p = [];
        const pIx = new Map();
        const key = (name) => { if (!kIx.has(name)) { kIx.set(name, k.length); k.push(name); } return kIx.get(name); };
        const ref = (o) => {
            const flat = Object.entries(o).flatMap(([name, n]) => [key(name), n]);
            const s = JSON.stringify(flat);
            if (!pIx.has(s)) { pIx.set(s, p.length); p.push(flat); }
            return pIx.get(s);
        };
        const o = {};
        for (const [id, x] of Object.entries(m)) {
            o[id] = { ...x };
            for (const f of PACK_FIELDS) if (x[f]) o[id][f] = ref(x[f]);
        }
        return { k, p, o };
    }
    function unpackMission(z, id) {
        const x = z.o[id];
        if (!x) return undefined;
        const out = { ...x };
        for (const f of PACK_FIELDS) {
            if (x[f] === undefined) continue;
            const flat = z.p[x[f]];
            const v = {};
            for (let i = 0; i < flat.length; i += 2) v[z.k[flat[i]]] = flat[i + 1];
            out[f] = v;
        }
        return out;
    }
    function storeMissions(m, ts) {
        const z = packMissions(m);
        GM_setValue(MISSIONS_KEY, { ts, z });
        for (const old of ['lwp_missions', 'lwp_missions2', 'lwp_missions3', 'lwp_missions4', 'lwp_missions5', 'lwp_missions6', 'lwp_missions7', 'lwp_missions8']) if (GM_getValue(old, null)) GM_setValue(old, null); // alte Listen freigeben
        return z;
    }
    // v0.49: Gefangene [min, max] aus additional (im Spiel geprüft 22.12.2026: min/max_possible_prisoners)
    function missionPrisoners(x) {
        const a = x.additional || {};
        const max = Number(a.max_possible_prisoners) || 0;
        return max > 0 ? [Number(a.min_possible_prisoners) || 0, max] : null;
    }
    // v0.49: mögliche Folgeeinsätze/Ausbreitungen als Namen (followup_missions_ids ∪ expansion_missions_ids), höchstens 4
    function missionFollowups(x, nameById) {
        const a = x.additional || {};
        const ids = [...new Set([...(a.followup_missions_ids || []), ...(a.expansion_missions_ids || [])])];
        const names = [...new Set(ids.map((i) => nameById.get(Number(i))).filter(Boolean))];
        return names.length ? { n: names.slice(0, 4), more: Math.max(0, names.length - 4) } : null;
    }
    // Zusatzinfos fürs Einsatzfenster (Ersatz LSSM-Einsatzhelfer): Ø Credits, Gefangene, Folgeeinsätze
    function missionInfoChips(m) {
        return [
            m.cr && infoChip('ok', `💰 Ø ${Number(m.cr).toLocaleString('de-DE')} Credits`, 'Durchschnittliche Credits dieses Einsatztyps (Spieldaten)'),
            m.gp && infoChip('ok', `⛓️ Gefangene ${m.gp[0] === m.gp[1] ? m.gp[1] : `${m.gp[0]}–${m.gp[1]}`}`, 'Mögliche Gefangene (Spieldaten)'),
            m.fu && infoChip('unk', `🔁 Folgeeinsatz möglich: ${m.fu.n.map(esc).join(', ')}${m.fu.more ? ` +${m.fu.more}` : ''}`, 'Kann sich zu diesen Einsätzen entwickeln (Spieldaten)'),
        ];
    }
    // Anforderungen, die das Spiel „nur anfordert, wenn vorhanden“ (Hilfeseite /einsaetze/134 bzw. /82, im Spiel geprüft)
    function missionOnlyIfOwned(x) {
        const a = x.additional || {};
        return [a.need_helicopter_bucket_only_if_present && 'helicopter_bucket', a.need_k9_only_if_guard_dogs_present && 'k9'].filter(Boolean);
    }
    // Wie viele FuStW dürfen durch Motorrad (m) / Zivilstreife (z) ersetzt werden (Einsatzdaten „additional“)?
    // allow_police_motorcycle_instead_of_fustw = beliebig viele Motorräder. null = kein Ersatz erlaubt.
    function missionReplacements(x) {
        const a = x.additional || {};
        const m = a.allow_police_motorcycle_instead_of_fustw ? 99 : Number(a.max_police_motorcycle_replacing_police_cars) || 0;
        const z = Number(a.max_civil_patrol_replacing_police_cars) || 0;
        return m || z ? { m, z } : null;
    }
    // Rest nach den Fahrzeugen vor Ort, mit erlaubtem Ersatz: überzählige Motorräder/Zivis zählen als FuStW
    function restWithReplacements(rest, base, prov, rp) {
        if (!rp || !rest.police_cars) return rest;
        const spare = (r, max) => Math.min(max, Math.max(0, (prov[r] || 0) - (base[r] || 0)));
        const credit = spare('police_motorcycle', rp.m) + spare('civil_patrolcar', rp.z);
        const out = { ...rest };
        out.police_cars = Math.max(0, out.police_cars - credit);
        if (!out.police_cars) delete out.police_cars;
        return out;
    }
    // --- Mindestpersonal (Hilfeseite: „Benötigte Minimum Feuerwehrleute: Zwischen 4 und 13“ bei Ø 9 → Ø/2 … Ø×1,5) ----------
    const PERS_ORGS = [['fw', 'average_min_fire_personnel', 'Feuerwehr', 'fire'], ['pol', 'average_min_police_personnel', 'Polizei', 'police'],
        ['thw', 'average_min_thw_personnel', 'THW', 'thw'], ['rd', 'average_min_ambulance_personnel', 'Rettungsdienst', 'ambulance']];
    // { fw: Ø, …, inc: { thw: ['fw'] } } – inc: personnel_inclusions („THW zählt als Feuerwehr“); null ohne Vorgabe
    function missionPersonnel(x) {
        const a = x.additional || {};
        const out = {};
        for (const [o, k] of PERS_ORGS) if (Number(a[k])) out[o] = Number(a[k]);
        if (!Object.keys(out).length) return null;
        const map = Object.fromEntries(PERS_ORGS.map(([o, , , g]) => [g, o]));
        const inc = {};
        for (const [from, to] of Object.entries(a.personnel_inclusions || {})) {
            if (map[from]) inc[map[from]] = (Array.isArray(to) ? to : [to]).map((g) => map[g]).filter(Boolean);
        }
        if (Object.keys(inc).length) out.inc = inc;
        return out;
    }
    // Fahrzeug-Nummer eines Links im Einsatz. „Vor Ort“ hat im Spiel nur href=/vehicles/123, unterwegs evtl. zusätzlich
    // vehicle_id (geprüft 25.12.2026) → immer die reine Nummer, sonst zählt ein ankommendes Fahrzeug doppelt.
    const missionVehicleId = (a) => a.getAttribute('vehicle_id') || (String(a.getAttribute('href')).match(/\/vehicles\/(\d+)/) || [])[1] || a.getAttribute('href');
    const persRange = (avg) => [Math.floor(avg / 2), Math.floor(avg * 1.5)];
    // Besatzung der alarmierten Fahrzeuge (unterwegs + vor Ort) je Organisation. Im Spiel geprüft: Spalte 4 der
    // Fahrzeugtabelle (#mission_vehicle_at_mission / #mission_vehicle_driving) ist die Besatzung, z. B. „2“ beim RTW.
    const EMS_TYPES = new Set(['28', '29', '31', '38', '58', '73', '74', '97', '157']); // RTW, NEF, RTH, KTW, KTW-B, GRTW, NAW, ITW, RTH Winde
    function crewOnScene(doc, typeClasses, tables = ['driving', 'at_mission']) {
        const out = { all: 0 };
        const seen = new Set();
        for (const tr of doc.querySelectorAll(tables.map((t) => `#mission_vehicle_${t} tbody tr`).join(', '))) {
            const a = tr.querySelector('a[vehicle_type_id]');
            if (!a) continue;
            const id = missionVehicleId(a);
            if (seen.has(id)) continue;
            seen.add(id);
            const td = tr.querySelectorAll('td')[3];
            const n = Number(((td || {}).textContent || '').trim()) || 0;
            const t = a.getAttribute('vehicle_type_id');
            const o = (typeClasses[t] || []).map((c) => AAO_CLASS_ORG[c]).find(Boolean) || AAO_TYPE_ORG[t] || '?';
            out[o] = (out[o] || 0) + n;
            out.all += n;
            if (EMS_TYPES.has(t)) out.ems = (out.ems || 0) + n;
        }
        return out;
    }
    // Nur Feuerwehr und nur bei Mangel (Spieler-Wunsch: andere Organisationen kommen praktisch nie zu kurz) → sonst ''
    const PERS_SHOW = ['fw'];
    function personnelLine(pe, crew) {
        const parts = [];
        let worst = 'ok';
        const rank = { ok: 0, wip: 1, warn: 2, bad: 3 };
        for (const [o, , label] of PERS_ORGS) {
            if (!pe[o] || !PERS_SHOW.includes(o)) continue;
            const [min, max] = persRange(pe[o]);
            const extra = Object.entries(pe.inc || {}).filter(([, to]) => to.includes(o)).map(([from]) => from);
            const have = (crew[o] || 0) + extra.reduce((x, f) => x + (crew[f] || 0), 0);
            const lvl = have >= max ? 'ok' : have >= min ? 'warn' : crew.all ? 'bad' : 'wip';
            if (lvl === 'ok' || lvl === 'wip') continue; // genug oder noch nichts alarmiert → keine Zeile
            if (rank[lvl] > rank[worst]) worst = lvl;
            parts.push(`${label}${extra.length ? ` (+${extra.map((f) => PERS_ORGS.find((x) => x[0] === f)[2]).join('/')})` : ''} <b>${have}</b> von ${min}–${max}`);
        }
        if (!parts.length) return '';
        return infoChip(worst, `👥 ${parts.join(' · ')} Leute alarmiert`, worst === 'warn' ? 'Im Bereich – die genaue Zahl kennt nur das Spiel (meldet sonst „fehlt … Leute“)' : 'Zu wenig Leute alarmiert');
    }
    // --- Fehlende Feuerwehrleute mit HLF auffüllen (v0.59, Wunsch 25.12.2026: „einfach nur HLFs, da die 9 Leute bringen“) ---
    // Das Spiel meldet die genaue Zahl erst, wenn jemand vor Ort ist: #missing_text [data-requirement-type=personnel]
    // „Fehlendes Personal: 64 Feuerwehrleute“ (geprüft: 34 da + 64 = 98, Vorgabe 40–120). null = keine Meldung.
    const HLF_CREW = 9;
    function fwMissingFromGame(text) {
        const m = String(text || '').replace(/\s+/g, ' ').match(/([\d.]+)\s*Feuerwehr(?:leute|mann|frau|kräfte|kraft)/i);
        return m ? Number(m[1].replace(/\./g, '')) || null : null;
    }
    // Feuerwehrleute, die der Fahrzeug-Vorschlag schon mitbringt (nur Feuerwehr bzw. angerechnete Organisationen)
    function picksCrewOf(picks, orgs, typeClasses, vehicles) {
        let sum = 0;
        for (const a of picks) {
            const vc = Object.fromEntries(Object.entries(a.vehicle_classes || {}).filter(([c]) => orgs.includes(AAO_CLASS_ORG[c])));
            const vt = Object.fromEntries(Object.entries(a.vehicle_types || {}).filter(([k]) => aaoTypeKeyIds(k).some((t) => orgs.includes(AAO_TYPE_ORG[t]))));
            sum += aaoCrew([{ vehicle_classes: vc, vehicle_types: vt }], typeClasses, vehicles);
        }
        return sum;
    }
    // Knopf, der nur HLF schickt → Anzahl, sonst 0
    function hlfButton(a) {
        if (Object.values(a.vehicle_types || {}).some((n) => Number(n))) return 0;
        const cls = Object.entries(a.vehicle_classes || {}).filter(([c, n]) => c !== 'equipment_mode' && Number(n));
        return cls.length === 1 && cls[0][0] === 'hlf_only' ? Number(cls[0][1]) : 0;
    }
    // → { need: Leute, exact, hlf: Anzahl, picks, free, short } oder null (genug bzw. keine Vorgabe)
    // Mit Meldung des Spiels: genaue Zahl, minus Leute auf der Anfahrt. Ohne Meldung: nur das sichere Minimum der Vorgabe.
    function hlfPlan({ pe, game, crew, driving, planned, aaos, free, usedHlf = 0 }) {
        const orgs = ['fw', ...Object.entries((pe && pe.inc) || {}).filter(([, to]) => to.includes('fw')).map(([f]) => f)];
        const sum = (c) => orgs.reduce((s, o) => s + ((c || {})[o] || 0), 0);
        const exact = game !== null && game !== undefined;
        if (!exact && !(pe && pe.fw)) return null;
        const need = (exact ? game - sum(driving) : persRange(pe.fw)[0] - sum(crew)) - planned;
        if (need <= 0) return null;
        const hlf = Math.ceil(need / HLF_CREW);
        const left = free === null ? Infinity : Math.max(0, free - usedHlf);
        const buttons = aaos.map((a) => ({ a, n: hlfButton(a) })).filter((x) => x.n).sort((x, y) => y.n - x.n);
        const picks = [];
        let open = Math.min(hlf, left);
        while (open > 0 && buttons.length && picks.length < AAO_MAX_PRESS) {
            const b = buttons.find((x) => x.n <= open) || buttons[buttons.length - 1]; // Rest: kleinster Knopf
            picks.push(b.a);
            open -= b.n;
        }
        return { need, exact, hlf, picks, free: left, short: left < hlf };
    }
    function hlfLine(p) {
        const n = `${p.hlf} HLF`;
        return infoChip('warn', `👥 ${p.exact ? 'noch' : 'mindestens noch'} <b>${p.need}</b> Feuerwehrleute = <b>${n}</b>${p.picks.length ? ` → ${aaoPickChips(p.picks)}` : ''}`
            + (p.short ? ` · nur ${p.free} HLF frei in der Liste – mehr Fahrzeuge laden` : '')
            + (!p.picks.length && p.free ? ' · kein Knopf nur mit HLF' : ''),
            `${HLF_CREW} Leute je HLF. ${p.exact ? 'Zahl vom Spiel gemeldet, Anfahrende abgezogen' : 'Sicheres Minimum – die genaue Zahl meldet das Spiel, sobald jemand vor Ort ist'}`);
    }
    // --- Betroffene (Hilfeseiten /einsaetze/35?b, 352?cd, 505?c, 520?c geprüft) ----------------------------------------
    // [min, max, Betreuungspersonal 1/10 Betroffene?, Verpflegungspersonal 1/25 Einsatzkräfte?]; Ausstattung immer 1/250 (Betroffene + Einsatzkräfte)
    function missionCare(x) {
        const a = x.additional || {};
        const max = Number(a.care_affected_people_max) || 0;
        // 554 Einsätze haben keine Betroffenen, verlangen aber Verpflegung für die Einsatzkräfte (z. B. Bundesliga-Spiel, v0.54)
        if (!max && !a.care_includes_staff_members) return null;
        return [Number(a.care_affected_people_min) || 0, max, a.care_education_per_affected_people ? 1 : 0, a.care_includes_staff_members ? 1 : 0];
    }
    // Was ein Fahrzeug sicher mitbringt (Pflichtausbildung im Katalog): c = Betreuer der SEG, o = Betreuer von Feuerwehr/THW, h = Verpflegungshelfer, e = Ausstattung.
    // Bt LKW (133) nur mit FKH, LKW 7 Lbw (176) nur mit Anh 12 Lbw → Ausstattung zählt beim Anhänger.
    const CARE_TYPES = {
        130: { c: 1, h: 2, e: 1 }, 131: { c: 9 }, 132: { e: 1 }, 133: { c: 1, h: 2 },
        138: { o: 1, h: 2, e: 1 }, 139: { o: 1, h: 2, e: 1 }, 140: { o: 6 }, 141: { e: 1 }, 142: { e: 1 },
        176: { o: 1, h: 2 }, 177: { o: 5 }, 178: { e: 1 },
    };
    const CARE_KEYS = ['c', 'o', 'h', 'e'];
    const CARE_CREW_MAX = 10000; // mehr Einsatzkräfte muss man laut Spielteam nie versorgen
    // Bedarf wie die Infobox des Spiels (Spieler-Anleitung im Forum, live geprüft 24.12.2026: 133 Betroffene → 13 + 2 + 1):
    // Personal abgerundet, Ausstattung aufgerundet, 2 Verpflegungshelfer je Ausstattung. Einsatzkräfte nur, wenn der Einsatz es verlangt.
    // Betroffene brauchen IMMER Betreuer – care_education_per_affected_people und die Hilfeseite fehlen bei 456 Einsätzen zu Unrecht.
    function careNeed(ca, crew) {
        const [, max, , staff] = ca;
        const fed = staff ? Math.min(crew, CARE_CREW_MAX) : 0;
        const e = Math.ceil((max + fed) / 250);
        return { c: Math.floor(max / 10), o: Math.floor(fed / 25), h: 2 * e, e };
    }
    function careSupply(types) {
        const out = { c: 0, o: 0, h: 0, e: 0 };
        for (const [t, n] of Object.entries(types)) for (const k of CARE_KEYS) out[k] += ((CARE_TYPES[t] || {})[k] || 0) * n;
        return out;
    }
    // Fahrzeuge eines reinen Betreuungsknopfs als { Typ: Anzahl }, sonst null (kein Löschzug, nur weil eine GW-Küche dabei ist)
    function careButton(aao) {
        if (Object.entries(aao.vehicle_classes || {}).some(([c, n]) => c !== 'equipment_mode' && Number(n) > 0)) return null;
        const out = {};
        for (const [key, raw] of Object.entries(aao.vehicle_types || {})) {
            const n = Number(raw) || 0;
            if (!n) continue;
            const ids = aaoTypeKeyIds(key);
            if (ids.length !== 1 || !CARE_TYPES[ids[0]]) return null;
            out[ids[0]] = (out[ids[0]] || 0) + n;
        }
        return Object.keys(out).length ? out : null;
    }
    // Was nach diesem Angebot noch fehlt. Regeln vom Spielteam (Forum, Themen 24533 und 25430):
    // SEG-Betreuer versorgen Betroffene (1:10) UND Einsatzkräfte (1:25), Feuerwehr/THW nur Einsatzkräfte; jede Person zählt nur einmal.
    function careRest(need, sup) {
        const spare = Math.max(0, sup.c - need.c); // Betreuer, die für die Einsatzkräfte übrig sind
        return { c: Math.max(0, need.c - sup.c), o: Math.max(0, need.o - sup.o - spare), h: Math.max(0, need.h - sup.h), e: Math.max(0, need.e - sup.e) };
    }
    const careAdd = (a, b, f = 1) => Object.fromEntries(CARE_KEYS.map((k) => [k, a[k] + f * b[k]]));
    // Knöpfe für den fehlenden Rest. free = freie Fahrzeuge der Alarmliste je Typ (null = unbekannt → unbegrenzt).
    function carePicks(need, have, aaos, free) {
        const stock = free ? { ...free } : null;
        const btns = aaos.map((a) => ({ a, types: careButton(a) })).filter((b) => b.types);
        const load = (b) => Object.fromEntries(Object.entries(b.types).map(([t, n]) => [t, stock ? Math.min(n, stock[t] || 0) : n]).filter(([, n]) => n));
        const start = careRest(need, have);
        const share = (left) => CARE_KEYS.reduce((s, k) => s + (start[k] ? left[k] / start[k] : 0), 0);
        const picks = [];
        let sum = have;
        let left = start;
        while (sumVals(left) && picks.length < 60) {
            let best = null;
            for (const b of btns) {
                const types = load(b);
                const sup = careSupply(types);
                const gain = share(left) - share(careRest(need, careAdd(sum, sup)));
                const score = gain / (sumVals(types) || 1);
                if (gain > 1e-9 && (!best || score > best.score)) best = { a: b.a, types, sup, score };
            }
            if (!best) break;
            sum = careAdd(sum, best.sup);
            left = careRest(need, sum);
            if (stock) for (const [t, n] of Object.entries(best.types)) stock[t] -= n;
            picks.push(best);
        }
        // Drücke, die durch spätere überflüssig wurden, wieder streichen
        for (let i = picks.length - 1; i >= 0; i--) {
            const without = careAdd(sum, picks[i].sup, -1);
            if (sumVals(careRest(need, without)) > sumVals(left)) continue;
            sum = without;
            picks.splice(i, 1);
        }
        // button: Knöpfe dafür gäbe es, nur stehen die Fahrzeuge nicht (frei) in der Alarmliste, evtl. erst nach „Mehr Fahrzeuge laden“
        const button = !!stock && CARE_KEYS.every((k) => !left[k] || btns.some((b) => careSupply(b.types)[k] || (k === 'o' && careSupply(b.types).c)));
        return { picks: picks.map((x) => x.a), missing: left, button };
    }
    // Einsatzkräfte, die ein AAO-Vorschlag bringt (Höchstbesatzung laut Katalog; Klasse → größtes bekanntes Fahrzeug)
    function aaoCrew(picks, typeClasses, vehicles) {
        const seats = (t) => Number((vehicles[t] || {}).maxPersonnel) || 0;
        let sum = 0;
        for (const a of picks) {
            for (const [c, n] of Object.entries(a.vehicle_classes || {})) {
                if (c === 'equipment_mode' || !Number(n)) continue;
                sum += Number(n) * Math.max(0, ...Object.keys(typeClasses).filter((t) => (typeClasses[t] || []).includes(c)).map(seats));
            }
            for (const [key, n] of Object.entries(a.vehicle_types || {})) sum += (Number(n) || 0) * Math.max(0, ...aaoTypeKeyIds(key).map(seats));
        }
        return sum;
    }
    // Alles zusammen: Bedarf, schon alarmiert, fehlender Rest und Knöpfe dafür. Es zählen alle Kräfte vor Ort, auch die
    // Betreuer selbst → mit deren Besatzung nachrechnen, bis sich nichts mehr ändert.
    function carePlan(ca, crew, onScene, aaos, free, vehicles = {}) {
        const have = careSupply(onScene);
        let all = crew;
        for (let i = 0; ; i++) {
            const need = careNeed(ca, all);
            const res = carePicks(need, have, aaos, free);
            const next = crew + aaoCrew(res.picks, {}, vehicles);
            if (next <= all || i >= 5) return { need, have, crew: all, rest: careRest(need, have), ...res };
            all = next;
        }
    }
    function careLine(ca, crewAll, plan, ems = 0) {
        const [min, max, , staff] = ca;
        const lo = careNeed([min, min, 0, staff], crewAll);
        const hi = careNeed(ca, crewAll);
        const span = (f) => (f(lo) === f(hi) ? `${f(hi)}` : `${f(lo)}–${f(hi)}`);
        const who = [max && `<b>${min === max ? max : `${min}–${max}`}</b> Betroffene`, staff && `<b>${crewAll || '–'}</b> Einsatzkräfte${ems ? ` (davon ca. ${ems} RTW/NEF/RTH)` : ''}`].filter(Boolean).join(' + ');
        const parts = [who, `Betreuer ${span((n) => n.c + n.o)}`, `Verpflegungshelfer ${span((n) => n.h)}`, `Ausstattung ${span((n) => n.e)}`];
        const tip = ['Betreuer: 1 je 10 Betroffene, 1 je 25 Einsatzkräfte (abgerundet)', 'Ausstattung: 1 je 250 Personen (aufgerundet), dazu je 2 Verpflegungshelfer'];
        if (!plan) return infoChip('unk', `🏕️ ${parts.join(' · ')}`, tip.join(' · '));
        if (min !== max) tip.push('Knöpfe mit der Höchstzahl der Betroffenen gerechnet');
        if (staff) tip.push('Betroffene betreut nur die SEG, Einsatzkräfte auch Feuerwehr und THW; jede Person zählt einmal');
        if (staff && ems) tip.push('RTW/NEF/RTH geschätzt nach den möglichen Patienten: je 2 Leute, noch nicht alarmiert');
        const names = { c: 'Betreuer (SEG)', o: 'Betreuer', h: 'Verpflegungshelfer', e: 'Ausstattung' };
        const miss = CARE_KEYS.filter((k) => plan.missing[k]).map((k) => `${plan.missing[k]}× ${names[k]}`).join(', ');
        const lvl = miss ? 'bad' : plan.picks.length ? 'warn' : sumVals(plan.need) ? 'ok' : 'unk';
        const end = (plan.picks.length ? ` → ${aaoPickChips(plan.picks)}` : '') + (miss ? ` · ${plan.button ? 'nicht frei in der Fahrzeugliste' : 'kein Knopf für'}: ${miss}` : '')
            + (lvl === 'ok' ? ' · schon alarmiert' : '');
        return infoChip(lvl, `🏕️ ${parts.join(' · ')}${end}`, tip.join(' · '));
    }
    // Infobox des Spiels: „132 Betroffene und 133 Einsatzkräfte müssen versorgt werden.“ → genaue Zahlen (Kräfte: nur die vor Ort)
    function careFromGame(text) {
        const t = String(text || '');
        if (!/müssen versorgt werden/.test(t)) return null;
        const num = (re) => { const x = t.match(re); return x ? Number(x[1].replace(/\D/g, '')) : 0; };
        return { people: num(/([\d.]+)\s+Betroffene/), crew: num(/([\d.]+)\s+Einsatzkr(?:äfte|aft)/) };
    }
    function careBox(doc) {
        for (const el of doc.querySelectorAll('.alert')) {
            const r = careFromGame(el.textContent);
            if (r) return r;
        }
        return null;
    }
    // Patienten laut Einsatzdaten: [min, max, 1 = kommen erst am Einsatzende]; null ohne Patienten
    function missionPatients(x) {
        const a = x.additional || {};
        const max = Number(a.possible_patient) || 0;
        if (!max) return null;
        const min = Math.min(max, Number(a.possible_patient_min) || 0);
        const c = x.chances || {};
        const nef = Math.min(100, Number(c.nef) || 0);
        const rth = Math.min(100, Number(c.helicopter) || 0);
        return [min, max, a.patient_at_end_of_mission ? 1 : 0, ...(nef || rth ? [nef, rth] : [])];
    }
    // Besatzung von RTW/NEF/NAW/RTH, die noch kommt (nur für die Betreuung – vorgeschlagen werden sie nicht, die schickt der Spieler je Patient):
    // je Patient 1 RTW, dazu NEF und RTH nach Wahrscheinlichkeit, je 2 Leute (NAW mit 3 ersetzt RTW + NEF und liegt darunter).
    // Vor dem Eintreffen mit der Höchstzahl, danach mit den Patienten, die wirklich da sind. already = Rettungsdienst, der schon anfährt/da ist.
    function emsCrew(p, now, arrived, already) {
        if (!p) return 0;
        const n = arrived ? now : Math.max(p[1], now);
        const share = (pct) => Math.ceil((n * (pct || 0)) / 100);
        return Math.max(0, 2 * (n + share(p[3]) + Math.round((n * (p[4] || 0)) / 100)) - (already || 0));
    }
    // Patienten im Einsatzfenster jetzt: „5 Patienten - 2 unbehandelte Patienten“ (#patient_button_text, im Spiel
    // geprüft), sonst die Patienten-Kacheln. Rückgabe { n, open } (open = unbehandelt, null wenn unbekannt)
    function patientsNow(doc) {
        const txt = (doc.querySelector('#patient_button_text') || {}).textContent || '';
        const t = txt.match(/(\d+)\s*Patient/);
        const u = txt.match(/(\d+)\s*unbehandelt/);
        // Wenige Patienten: keine Zählzeile, dafür je Patient ein Balken – rot (progress-bar-danger) = noch unbehandelt (im Spiel geprüft)
        const list = [...doc.querySelectorAll('.mission_patient')];
        const bars = list.filter((x) => x.querySelector('.progress-bar')).length;
        const red = list.filter((x) => x.querySelector('.progress-bar-danger')).length;
        // was einzelne Patienten ausdrücklich verlangen (Hinweis im Patienten-Kasten)
        const asks = list.map((x) => [...x.querySelectorAll('.alert')].map((e) => e.textContent).join(' '));
        return { n: t ? Number(t[1]) : list.length, open: u ? Number(u[1]) : t ? 0 : bars ? red : null,
            nef: asks.filter((x) => /\bNEF\b|Notarzt/.test(x)).length, rth: asks.filter((x) => /\bRTH\b|Rettungshubschrauber/.test(x)).length };
    }
    // --- Rettungsdienst als Empfehlung (v0.55, Wunsch des Spielers) ---
    // Was ein Fahrzeugtyp für Patienten leistet: r = Transport (RTW), n = Notarzt, h = Hubschrauber
    // GRTW (73): Standardmodus im Spiel = 7 Leichtverletzte ohne Notarzt (geprüft 25.12.2026: vehicle_mode 0 vorgewählt; Modus 1 = 3 mit Notarzt)
    const GRTW_SEATS = 7;
    const EMS_GIVES = { 28: { r: 1 }, 38: { r: 1 }, 58: { r: 1 }, 73: { r: GRTW_SEATS }, 74: { r: 1, n: 1 }, 97: { r: 1, n: 1 }, 29: { n: 1 }, 31: { h: 1 }, 157: { h: 1 } };
    const EMS_CLASS = { rtw: 28, any_rtw: 28, nef: 29, nef_only: 29, naw: 74, rth_only: 31, grtw: 73, grtw0: 73 };
    const EMS_EXTRA = new Set(['kdow_lna', 'kdow_orgl', 'gw_san', 'seg_elw', 'elw_seg', 'mtw']); // dürfen in einem MANV-Knopf mitfahren
    const EMS_KEYS = ['r', 'n', 'h'];
    // Knopf nur für den Rettungsdienst? → { types: {typ: n}, extra } sonst null. Der ITW bleibt draußen (den wählt der Spieler gezielt).
    function emsButton(a) {
        const types = {};
        let extra = 0;
        for (const [c, n] of Object.entries(a.vehicle_classes || {})) {
            if (c === 'equipment_mode' || !Number(n)) continue;
            if (EMS_CLASS[c]) types[EMS_CLASS[c]] = (types[EMS_CLASS[c]] || 0) + Number(n);
            else if (EMS_EXTRA.has(c)) extra += Number(n);
            else return null;
        }
        for (const [key, n] of Object.entries(a.vehicle_types || {})) {
            if (!Number(n)) continue;
            const t = aaoTypeKeyIds(key).find((x) => [28, 29, 31, 73, 74].includes(x));
            if (!t) return null;
            types[t] = (types[t] || 0) + Number(n);
        }
        return Object.keys(types).length ? { types, extra } : null;
    }
    function emsSupply(types) {
        const out = { r: 0, n: 0, h: 0 };
        for (const [t, k] of Object.entries(types)) for (const [x, m] of Object.entries(EMS_GIVES[t] || {})) out[x] += m * k;
        return out;
    }
    // Bedarf jetzt: jeder unbehandelte Patient 1 RTW; NEF/RTH nach Wahrscheinlichkeit des Einsatzes plus das, was Patienten ausdrücklich verlangen.
    // Noch keine Patienten zu sehen und niemand da → sichere Mindestzahl. coming = Rettungsmittel, die noch anfahren (die am Einsatz behandeln schon).
    function emsNeed(p, cur, arrived, coming) {
        const open = cur.n ? (cur.open === null || cur.open === undefined ? cur.n : cur.open) : arrived ? 0 : p[0];
        const have = emsSupply(coming || {});
        const all = { r: open, n: Math.ceil((open * (p[3] || 0)) / 100) + (cur.nef || 0), h: Math.round((open * (p[4] || 0)) / 100) + (cur.rth || 0) };
        return { open, rest: Object.fromEntries(EMS_KEYS.map((k) => [k, Math.max(0, all[k] - have[k])])) };
    }
    // Knöpfe wählen: möglichst viel Bedarf je Druck, überzählige Fahrzeuge kosten. free = freie Fahrzeuge der Alarmliste (null = unbekannt).
    // lead = LNA/OrgL, die schon da sind oder anfahren: von beiden reicht je Einsatz einer (v0.60, Meldung des Spielers: 6× MANV 10 = 6 LNA).
    // Ein Knopf, der einen zweiten schicken würde, kommt nur dran, wenn es gar keinen anderen gibt.
    const EMS_LEAD = { kdow_lna: 55, kdow_orgl: 56 };
    const emsLeadOf = (a) => [...Object.keys(EMS_LEAD).filter((c) => Number((a.vehicle_classes || {})[c])),
        ...Object.keys(EMS_LEAD).filter((c) => Object.entries(a.vehicle_types || {}).some(([k, n]) => Number(n) && aaoTypeKeyIds(k).includes(EMS_LEAD[c])))];
    // times = Anfahrtszeiten der freien Fahrzeuge { typ: [Sekunden] }: Leisten zwei Knöpfe gleich viel (RTW/NEF oder NAW), gewinnt der,
    // dessen Fahrzeuge eher vollständig da sind (v0.70.0, Wunsch vom 26.12.2026). Ohne Zeiten gilt die Reihenfolge der Knöpfe.
    function emsPicks(need, open, aaos, free, lead = [], times = null) {
        const led = new Set(lead);
        const clock = Object.fromEntries(Object.entries(times || {}).map(([t, l]) => [t, [...l].sort((x, y) => x - y)]));
        const secOf = (types) => Math.max(...Object.entries(types).filter(([, n]) => n).map(([t, n]) => (clock[t] || [])[n - 1] ?? Infinity));
        const stock = free ? { ...free } : null;
        let grtwFree = 1; // Fahrzeugliste unbekannt → höchstens einer (das Spiel erlaubt nur 1 je 15–20 Rettungswachen)
        const btns = aaos.map((a) => ({ a, b: emsButton(a) })).filter((x) => x.b).sort((x, y) => String(x.a.caption).localeCompare(String(y.a.caption), 'de', { numeric: true }));
        const left = { ...need };
        const picks = [];
        let manv = 0;
        let light = Math.max(0, need.r - need.n); // Leichtverletzte: nur die dürfen in den GRTW
        while (sumVals(left) && picks.length < 200) {
            let best = null;
            let twice = null;
            for (const { a, b } of btns) {
                const types = Object.fromEntries(Object.entries(b.types).map(([t, n]) => [t, stock ? Math.min(n, stock[t] || 0) : t === '73' ? Math.min(n, grtwFree) : n]));
                const sup = emsSupply(types);
                const grtw = Math.min(sup.r, GRTW_SEATS * (types[73] || 0));
                if (grtw && Math.min(light, left.r) < 5) continue; // lohnt erst ab 5 Leichtverletzten
                sup.r -= Math.max(0, grtw - light);
                let gain = 0;
                let over = 0.2 * (open >= 5 && !manv ? 0 : b.extra); // LNA, OrgL … im ersten MANV-Knopf erwünscht, danach leicht überzählig
                for (const k of EMS_KEYS) { const g = Math.min(left[k], sup[k]); gain += g; over += 0.5 * (sup[k] - g); }
                // Voller GRTW: 1 Fahrzeug statt 7 RTW → bevorzugt
                let score = (gain / (1 + over)) * (grtw && light >= grtw && left.r >= grtw ? 1.5 : 1);
                if (open >= 5 && left.r >= 5 && !led.has('kdow_lna') && emsLeadOf(a).includes('kdow_lna')) score += 1000; // ab 5 Patienten zuerst der LNA
                if (!gain) continue;
                const x = { a, types, sup, score, grtw: Math.min(grtw, light), extra: b.extra, sec: secOf(types), alt: Infinity };
                // gleich gut wie der bisher beste Knopf → der schnellere gewinnt
                if (best && Math.abs(score - best.score) <= 1e-9 && EMS_KEYS.every((k) => sup[k] === best.sup[k]) && !emsLeadOf(a).length) {
                    if (x.sec < best.sec) { x.alt = Math.min(best.sec, best.alt); best = x; } else best.alt = Math.min(best.alt, x.sec);
                    continue;
                }
                if (emsLeadOf(a).some((c) => led.has(c))) { if (!twice || score > twice.score + 1e-9) twice = x; } else if (!best || score > best.score + 1e-9) best = x;
            }
            best = best || twice;
            if (!best) break;
            for (const k of EMS_KEYS) left[k] = Math.max(0, left[k] - best.sup[k]);
            if (stock) for (const [t, n] of Object.entries(best.types)) stock[t] = (stock[t] || 0) - n;
            for (const [t, n] of Object.entries(best.types)) if (clock[t]) clock[t].splice(0, n);
            light -= best.grtw;
            grtwFree -= best.types[73] || 0;
            if (best.extra) manv++;
            for (const c of emsLeadOf(best.a)) led.add(c);
            picks.push(best);
        }
        for (let i = picks.length - 1; i >= 0; i--) { // durch spätere Drücke überflüssig geworden → streichen
            const sum = (without) => EMS_KEYS.map((k) => picks.reduce((s, x, j) => s + (j === without ? 0 : x.sup[k]), 0));
            if (sum(i).every((v, x) => v >= need[EMS_KEYS[x]] - left[EMS_KEYS[x]])) picks.splice(i, 1);
        }
        // Viele Drücke, weil ein Knopf nur mit RTW fehlt → Tipp
        const onlyRtw = btns.some(({ b }) => !b.extra && Object.keys(b.types).join() === '28' && b.types[28] >= 5);
        const quick = picks.find((x) => isFinite(x.sec) && isFinite(x.alt) && x.alt - x.sec >= 1);
        return { picks: picks.map((x) => x.a), missing: left, near: quick ? { a: quick.a, sec: Math.floor(quick.sec), alt: Math.floor(quick.alt) } : null, tip: picks.length >= 6 && !onlyRtw && need.r >= 15 };
    }
    function emsLine(need, plan, listed) {
        const names = { r: 'RTW', n: 'NEF', h: 'RTH' };
        const txt = (o) => EMS_KEYS.filter((k) => o[k]).map((k) => `${o[k]}× ${names[k]}`).join(' · ');
        if (!need.open && !sumVals(need.rest)) return '';
        const tip = 'Je unbehandeltem Patienten 1 RTW, NEF und RTH nach Wahrscheinlichkeit des Einsatzes geschätzt. Anfahrende Rettungsmittel sind abgezogen, ein NAW zählt als RTW + NEF, ein GRTW als 7 RTW für Leichtverletzte.';
        if (!sumVals(need.rest)) return infoChip('ok', '🚑 Rettungsdienst reicht (fährt schon an)', tip);
        const miss = txt(plan.missing);
        return infoChip(miss ? 'bad' : 'warn', `🚑 noch <b>${txt(need.rest)}</b>${plan.picks.length ? ` → ${aaoPickChips(plan.picks)}` : ''}${plan.near ? ` · ⏱️ ${plan.picks.length > 1 ? `${esc(plan.near.a.caption)} ` : ''}${fmtDrive(plan.near.sec)} statt ${fmtDrive(plan.near.alt)}` : ''}${miss ? ` · ${listed ? 'nicht frei in der Fahrzeugliste' : 'kein Knopf für'}: ${miss}` : ''}${plan.tip ? ' · 💡 ein AAO-Knopf nur mit 10 RTW spart Klicks' : ''}`, tip);
    }
    function patientLine(p, cur) {
        const now = typeof cur === 'number' ? cur : cur.n;
        const open = typeof cur === 'number' ? null : cur.open;
        const [min, max, atEnd] = p;
        const lvl = now >= max ? 'ok' : 'wip';
        const rest = now >= max ? 'Maximum erreicht' : `bis zu ${max - now} weitere${atEnd ? ' (teils am Ende)' : ''}`;
        return infoChip(lvl, `🩺 <b>${now}</b> von max ${max} Patienten${open ? ` · ${open} unbehandelt` : ''}${min ? ` · min ${min}` : ''} · ${rest}`,
            `Patienten jetzt ${now}, möglich ${min || 0}–${max}`);
    }
    // V2: kompakte Chips (Symbol immer dabei); die Zeile bekommt den schlechtesten Stand als Rand
    const infoChip = (level, html, title = '') => `<span class="lwp-chip is-${level}" data-lvl="${level}"${title ? ` title="${esc(title)}"` : ''}><span class="lwp-sym" aria-hidden="true">${SYM[level]}</span> ${html}</span>`;
    function chipLine(chips) {
        const html = chips.filter(Boolean).join('');
        if (!html) return '';
        const rank = { ok: 0, unk: 1, wip: 2, warn: 3, bad: 4 };
        const worst = [...html.matchAll(/data-lvl="(\w+)"/g)].map((x) => x[1]).sort((a, b) => rank[b] - rank[a])[0] || 'unk';
        return `<div class="lwp-line lwp-chipline is-${worst}">${html}</div>`;
    }
    async function missionCache() {
        const z = await missionPack();
        return Object.fromEntries(Object.keys(z.o).map((id) => [id, unpackMission(z, id)]));
    }
    async function missionPack() {
        const c = GM_getValue(MISSIONS_KEY, null);
        if (c && c.z && c.z.o && Date.now() - c.ts < MISSIONS_MAX_AGE) return c.z;
        return packMissions(saveMissionCache(await gameJson('/einsaetze.json')));
    }
    // Ein einzelner Einsatz fürs Einsatzfenster (nicht die ganze Liste auspacken): erster vorhandener Schlüssel
    async function missionOne(...ids) {
        const z = await missionPack();
        const id = ids.find((x) => z.o[x]);
        return id === undefined ? null : unpackMission(z, id);
    }
    // --- Einsatz-Protokoll (v0.36): beim ersten Öffnen eines Einsatzfensters, bevor etwas alarmiert ist (nur lesen) --------
    // Je Einsatz einmal: Ort, Bedarf, wie viele passende FREIE Fahrzeuge die Liste zeigt und wie weit das nächste ist (km,
    // data-distance der Fahrzeugzeile, im Spiel geprüft), dazu die vorgeschlagenen AAO-Knöpfe. Für „Was fehlt oft?“,
    // „Wo dauert es lange?“ und „Welche AAO schickt zu viel?“ im Reiter Einsätze. Höchstens 1500 Einsätze.
    const MISSIONLOG_KEY = 'lwp_missionlog';
    const MISSIONLOG_MAX = 1500;
    function missionLogStore() {
        const s = GM_getValue(MISSIONLOG_KEY, null);
        return s && Array.isArray(s.list) ? s : { since: Date.now(), list: [] };
    }
    // Freie Fahrzeuge der Liste je Anforderung: { cnt: {r: n}, near: {r: km} } (nur Anforderungen aus need)
    function missionAvailability(doc, need, typeClasses) {
        const cnt = {};
        const near = {};
        const provType = new Map();
        for (const cb of doc.querySelectorAll('input.vehicle_checkbox[vehicle_type_id]')) {
            const t = cb.getAttribute('vehicle_type_id');
            if (!provType.has(t)) provType.set(t, aaoProvides({ vehicle_types: { [t]: 1 } }, typeClasses));
            const km = Number(cb.getAttribute('data-distance'));
            for (const r of Object.keys(need)) {
                if (!provType.get(t)[r]) continue;
                cnt[r] = (cnt[r] || 0) + 1;
                if (Number.isFinite(km) && (near[r] === undefined || km < near[r])) near[r] = km;
            }
        }
        return { cnt, near };
    }
    function logMissionOpen(doc, key, need, aaos, typeClasses, provOf) {
        try {
            const id = (location.pathname.match(/\/missions\/(\d+)/) || [])[1];
            const info = doc.querySelector('#mission_general_info');
            if (!id || !info || !sumVals(need)) return;
            const s = missionLogStore();
            if (s.list.some((e) => e.i === id)) return;
            const { cnt, near } = missionAvailability(doc, need, typeClasses);
            const combo = aaoBestCombo(need, aaos, provOf);
            s.list.push({ i: id, k: key, t: Date.now(), la: Number(info.getAttribute('data-latitude')) || null, lo: Number(info.getAttribute('data-longitude')) || null,
                need, cnt, near, pk: combo.picks.map((a) => a.id) });
            if (s.list.length > MISSIONLOG_MAX) s.list = s.list.slice(-MISSIONLOG_MAX);
            GM_setValue(MISSIONLOG_KEY, s);
        } catch (e) { console.warn('[Wachenplaner] Einsatz-Protokoll', e); }
    }

    // --- Gesehene Einsätze merken (Hauptseite, nur lesen) -------------------------------------------
    // { since, ids: [letzte Einsatz-IDs], c: { "866/abc": anzahl } } – Schlüssel wie in /einsaetze.json
    const SEEN_KEY = 'lwp_missionseen';
    const SEEN_MAX_IDS = 3000;
    const SEEN_PEERS_KEY = 'lwp_missionseen_peers'; // { geräteId: { since, c, m } } – per Abgleich von anderen Geräten (v0.39)
    // Zählung DIESES Geräts; m = { einsatzId: schlüssel }, damit andere Geräte denselben Einsatz nicht doppelt zählen
    function missionSeenOwn() {
        const s = GM_getValue(SEEN_KEY, null);
        return s && s.c && Array.isArray(s.ids) ? { m: {}, ...s } : { since: Date.now(), ids: [], c: {}, m: {} };
    }
    // Eigene + andere Geräte zusammen, jede Einsatz-ID nur einmal (soweit die ID noch bekannt ist)
    function combineSeen(own, peers) {
        const c = { ...own.c };
        const ids = new Set(own.ids);
        let since = own.since;
        for (const p of Object.values(peers || {})) {
            if (!p || !p.c) continue;
            if (p.since && p.since < since) since = p.since;
            for (const [k, n] of Object.entries(p.c)) c[k] = (c[k] || 0) + n;
            for (const [id, k] of Object.entries(p.m || {})) {
                if (!ids.has(id)) ids.add(id);
                else if (c[k] > 0) c[k]--;
            }
        }
        return { since, ids: [...ids], c };
    }
    // Zum Lesen (Auswertungen): alle Geräte zusammen
    function missionSeenStore() {
        return combineSeen(missionSeenOwn(), GM_getValue(SEEN_PEERS_KEY, null) || {});
    }
    // entries: [{ id, type, overlay }] → zählt jeden Einsatz (ID) nur einmal; gibt true zurück, wenn sich etwas änderte
    function recordSeen(store, entries) {
        const known = new Set(store.ids);
        let changed = false;
        for (const { id, type, overlay } of entries) {
            if (!id || !type || type === 'null' || known.has(id)) continue;
            const key = overlay ? `${type}/${overlay}` : String(type);
            store.c[key] = (store.c[key] || 0) + 1;
            store.ids.push(id);
            if (store.m) store.m[id] = key;
            known.add(id);
            changed = true;
        }
        if (store.ids.length > SEEN_MAX_IDS) {
            store.ids = store.ids.slice(-SEEN_MAX_IDS);
            if (store.m) { const keep = new Set(store.ids); for (const id of Object.keys(store.m)) if (!keep.has(id)) delete store.m[id]; }
        }
        return changed;
    }
    // Im Spiel geprüft: .missionSideBarEntry[mission_id][mission_type_id][data-additive-overlays="abc"] in #missions
    function initMissionSeen() {
        let timer = null;
        const scan = () => {
            timer = null;
            const s = missionSeenOwn();
            const entries = [...document.querySelectorAll('.missionSideBarEntry[mission_id]')].map((e) => ({
                id: e.getAttribute('mission_id'), type: e.getAttribute('mission_type_id'), overlay: e.getAttribute('data-additive-overlays') || '',
            }));
            if (recordSeen(s, entries)) GM_setValue(SEEN_KEY, s);
        };
        scan();
        const root = document.querySelector('#missions');
        if (root) new MutationObserver(() => { if (!timer) timer = setTimeout(scan, 5000); }).observe(root, { childList: true, subtree: true });
    }

    const AAOLIST_KEY = 'lwp_aaolist';
    async function aaoListCached() {
        const c = GM_getValue(AAOLIST_KEY, null);
        if (c && Date.now() - c.ts < 60 * 60 * 1000) return c.list; // 1 h – geänderte AAO kommen spätestens dann an
        const list = await gameJson('/api/v1/aaos.json');
        GM_setValue(AAOLIST_KEY, { ts: Date.now(), list });
        return list;
    }

    // --- Einsatzfenster: passende Knöpfe nennen und markieren (klickt nichts) --------------------------
    // Fahrzeuge, die schon anfahren oder vor Ort sind (auch vom Verband): { typId: anzahl }
    // (im Spiel geprüft: Zeilen mit a[vehicle_type_id][vehicle_id] in #mission_vehicle_driving / #mission_vehicle_at_mission)
    function missionVehicleTypes(doc) {
        const seen = new Set();
        const out = {};
        for (const a of doc.querySelectorAll('#mission_vehicle_driving a[vehicle_type_id], #mission_vehicle_at_mission a[vehicle_type_id]')) {
            const id = missionVehicleId(a);
            if (seen.has(id)) continue;
            seen.add(id);
            const t = a.getAttribute('vehicle_type_id');
            out[t] = (out[t] || 0) + 1;
        }
        return out;
    }
    // Freie Fahrzeuge der Alarmliste: { types: {typ: n}, classes: {klasse: n}, n } – Klassen = Attribute der Checkbox (im Spiel geprüft)
    // Freie Fahrzeuge der Liste, jedes nur einmal: Öffnest du einen Reiter der Fahrzeugliste, steht dasselbe Fahrzeug dort noch einmal
    function freeBoxes(doc) {
        const seen = new Set();
        return [...doc.querySelectorAll('input.vehicle_checkbox[vehicle_type_id]')].filter((cb) => !cb.value || (!seen.has(cb.value) && seen.add(cb.value)));
    }
    function listAvailability(doc) {
        const types = {};
        const classes = {};
        let n = 0;
        for (const cb of freeBoxes(doc)) {
            const t = cb.getAttribute('vehicle_type_id');
            types[t] = (types[t] || 0) + 1;
            for (const { name } of cb.attributes) if (!AAO_CB_BASE.has(name) && !name.startsWith('data-')) classes[name] = (classes[name] || 0) + 1;
            n++;
        }
        return { types, classes, n };
    }
    // Kopie des Knopfs, die nur schickt, was die Liste hergibt (1.8 Bergrettung ohne Bergrettungsfahrzeuge in der Nähe = nichts).
    // _press = Drücke, bis seine Fahrzeuge aufgebraucht sind (aaoBestCombo drückt nicht öfter).
    function aaoCapped(aao, av) {
        const vc = {};
        const vt = {};
        let press = 0;
        const take = (n, have, set) => {
            const k = Math.min(n, have);
            if (!k) return;
            set(k);
            press = Math.max(press, Math.ceil(have / n));
        };
        for (const [c, raw] of Object.entries(aao.vehicle_classes || {})) {
            const n = Number(raw) || 0;
            if (!n || c === 'equipment_mode') continue;
            const have = (av.classes[c] || 0) || (AAO_CLASS_PARTS[c] || []).reduce((s, p) => s + (av.classes[p] || 0), 0);
            take(n, have, (k) => { vc[c] = k; });
        }
        for (const [key, raw] of Object.entries(aao.vehicle_types || {})) {
            const n = Number(raw) || 0;
            if (!n) continue;
            take(n, aaoTypeKeyIds(key).reduce((s, t) => s + (av.types[t] || 0), 0), (k) => { vt[key] = k; });
        }
        return { ...aao, vehicle_classes: vc, vehicle_types: vt, _press: press };
    }
    // Was vom Bedarf noch fehlt, wenn diese Fahrzeugtypen schon unterwegs/da sind
    const missionRest = (needs, typeCounts, typeClasses) => aaoMissing(needs, aaoProvides({ vehicle_types: typeCounts }, typeClasses));

    // RTW schickst du selbst je nach Patient – die Einsatzhilfe lässt sie weg
    const HINT_SKIP = new Set(['ambulances']);
    // Was jetzt noch alarmiert werden sollte:
    // sichere + „vielleicht“-Fahrzeuge (der Spieler schickt die gleich mit, ohne abzuwarten), minus schon alarmierte
    // Entscheidung des Spielers (25.12.2026 bekräftigt): kein „evtl.“ und keine Prozente anzeigen – es wird immer alles geschickt
    function missionNeedNow(m, onScene, typeClasses) {
        const base = { ...m.must, ...(m.maybe || {}) };
        for (const r of HINT_SKIP) delete base[r];
        if (!sumVals(onScene)) return base;
        const prov = aaoProvides({ vehicle_types: onScene }, typeClasses);
        return restWithReplacements(aaoMissing(base, prov), base, prov, m.rp);
    }

    // Betreuungs-Knöpfe markieren (nur sichtbar, kein Klick); eigene Klassen, weil der AAO-Vorschlag seine Marken selbst aufräumt
    // Knöpfe markieren (nur sichtbar, kein Klick): kind 'care' = 🏕️ Betreuung, 'ems' = 🚑 Rettungsdienst
    function markPicks(picks, kind, icon) {
        for (const b of document.querySelectorAll(`a.lwp-${kind}-pick`)) {
            b.classList.remove(`lwp-${kind}-pick`);
            for (const mk of b.querySelectorAll(`.lwp-${kind}-mark`)) mk.remove();
        }
        const n = new Map();
        for (const a of picks) n.set(String(a.id), (n.get(String(a.id)) || 0) + 1);
        for (const b of document.querySelectorAll('a[aao_id]')) {
            const k = n.get(String(b.getAttribute('aao_id')));
            if (!k) continue;
            b.classList.add(`lwp-${kind}-pick`);
            const mark = document.createElement('span');
            mark.className = `lwp-${kind}-mark`;
            mark.textContent = k > 1 ? `${icon} ${k}×` : icon;
            b.prepend(mark);
        }
    }

    async function initMission() {
        const help = document.querySelector('#mission_help');
        const href = help ? help.getAttribute('href') || '' : '';
        const typeId = (href.match(/einsaetze\/(\d+)/) || [])[1];
        // Nur echte Einsatzfenster prüfen (Einsatz-Überschrift da) – sonst wäre jede andere Seite ein Fehlalarm
        if (document.querySelector('#missionH1')) {
            selfCheck('einsatzfenster', !!typeId && !!document.querySelector('#mission-aao-group'),
                !typeId ? 'Hilfe-Link mit Einsatztyp fehlt' : 'AAO-Knöpfe (#mission-aao-group) fehlen');
        }
        if (!typeId) return;
        aaoSwapLoad();
        const overlay = decodeURIComponent((href.match(/additive_overlays=([^&#]*)/) || [])[1] || '');
        learnTypeClasses(document); // nebenbei: Fahrzeugtyp → AAO-Klassen aktuell halten
        let m;
        let aaoRaw;
        try {
            [m, aaoRaw] = await Promise.all([missionOne(...(overlay ? [`${typeId}/${overlay}`] : []), typeId), aaoListCached()]);
        } catch (e) { console.warn('[Wachenplaner] AAO-Hinweis: Daten nicht ladbar', e); return; }
        const tractors = tractorMapStored();
        const aaos = aaoRaw.map((a) => aaoWithTractors(a, tractors));
        if (!m) return;
        if (!featOn('care')) m = { ...m, ca: null };
        // Patienten, Mindestpersonal, Betroffene direkt unter dem AAO-Vorschlag (bzw. über den AAO-Knöpfen, wenn kein Vorschlag nötig)
        let draw = () => {};
        let plannedPicks = [];
        let planned = 0; // Einsatzkräfte aus dem AAO-Vorschlag, die noch nicht alarmiert sind (für die Betreuung)
        // Besatzung aus dem eigenen Katalog (liegt im Script, kein Warten auf Server)
        const persMissing = () => { const e = document.querySelector('#missing_text'); return e ? fwMissingFromGame(((e.querySelector('[data-requirement-type="personnel"]') || e).textContent || '')) : null; };
        const seatsOf = m.ca || m.pe || persMissing() !== null ? gameCatalog().vehicles : {};
        if (m.p || m.pe || m.ca || m.cr || m.gp || m.fu || persMissing() !== null) {
            injectStyles();
            const pbox = document.createElement('div');
            pbox.className = 'lwp-aao-hint lwp-patients';
            // Patienten lädt das Spiel teils erst nach dem Fenster und es kommen später welche dazu → alle 2 s neu zählen (nur lesen)
            const tcP = aaoClassStore().types;
            let last = '';
            draw = () => {
                const cur = m.p ? patientsNow(document) : null;
                const crew = m.pe || m.ca ? crewOnScene(document, tcP) : { all: 0 };
                let plan = null;
                // Feuerwehrleute mit HLF auffüllen
                const pGame = persMissing();
                let hlf = null;
                if (featOn('hlf') && (m.pe || pGame !== null)) {
                    const boxes = freeBoxes(document);
                    const free = boxes.length ? boxes.filter((b) => b.hasAttribute('hlf_only')).length : null;
                    const orgs = ['fw', ...Object.entries((m.pe && m.pe.inc) || {}).filter(([, to]) => to.includes('fw')).map(([f]) => f)];
                    hlf = hlfPlan({ pe: m.pe, game: pGame, crew, driving: crewOnScene(document, tcP, ['driving']), planned: picksCrewOf(plannedPicks, orgs, tcP, seatsOf), aaos, free,
                        usedHlf: plannedPicks.reduce((s, a) => s + (Number((a.vehicle_classes || {}).hlf_only) || 0), 0) });
                }
                // genaue Betroffene und Kräfte vor Ort (auch von Mitspielern) aus der Infobox des Spiels, sonst aus den Einsatzdaten
                const game = m.ca ? careBox(document) : null;
                const ca = game ? [game.people, game.people, 1, m.ca[3] || game.crew ? 1 : 0] : m.ca;
                const arrived = !!document.querySelector('#mission_vehicle_at_mission a[vehicle_type_id]');
                const ems = ca && ca[3] && m.p ? emsCrew(m.p, cur.n, arrived, crew.ems) : 0;
                const crewCare = Math.max(crew.all, game ? game.crew : 0) + planned + ems + (hlf ? hlf.hlf * HLF_CREW : 0);
                if (m.ca) {
                    const boxes = freeBoxes(document);
                    const free = boxes.length ? {} : null;
                    for (const cb of boxes) { const t = cb.getAttribute('vehicle_type_id'); if (CARE_TYPES[t]) free[t] = (free[t] || 0) + 1; }
                    plan = carePlan(ca, crewCare, missionVehicleTypes(document), aaos, free, seatsOf);
                }
                let need = null;
                let rd = null;
                let listed = 0;
                if (m.p) {
                    // anfahrende Rettungsmittel und solche, die der Fahrzeug-Vorschlag oben schon mitschickt (MANV)
                    const coming = {};
                    const seenV = new Set();
                    for (const a of document.querySelectorAll('#mission_vehicle_driving a[vehicle_type_id]')) {
                        const id = missionVehicleId(a);
                        const t = a.getAttribute('vehicle_type_id');
                        if (!EMS_GIVES[t] || seenV.has(id)) continue;
                        seenV.add(id);
                        coming[t] = (coming[t] || 0) + 1;
                    }
                    for (const a of plannedPicks) for (const [t, n] of Object.entries((emsButton(a) || { types: {} }).types)) coming[t] = (coming[t] || 0) + n;
                    need = emsNeed(m.p, cur, !!document.querySelector('#mission_vehicle_at_mission a[vehicle_type_id]'), coming);
                    const free = {};
                    const times = {};
                    for (const cb of freeBoxes(document)) {
                        listed++;
                        const t = cb.getAttribute('vehicle_type_id');
                        if (!EMS_GIVES[t]) continue;
                        free[t] = (free[t] || 0) + 1;
                        // Zelle #vehicle_sort_<id>, sortvalue = Sekunden; noch nicht berechnet = sehr große Zahl (wie in 54-anfahrt.js)
                        const cell = document.getElementById(`vehicle_sort_${cb.value}`);
                        const sec = cell ? parseFloat(cell.getAttribute('sortvalue')) : NaN;
                        if (sec >= 0 && sec < 1e6) (times[t] = times[t] || []).push(sec);
                    }
                    free[31] = (free[31] || 0) + (free[157] || 0); // RTH mit Winde fliegt auch als RTH
                    const there = missionVehicleTypes(document);
                    const lead = [...Object.keys(EMS_LEAD).filter((c) => there[EMS_LEAD[c]]), ...plannedPicks.flatMap(emsLeadOf)];
                    rd = featOn('ems') ? emsPicks(need.rest, need.open, aaos, listed ? free : null, lead, times) : null;
                }
                const key = JSON.stringify([hlf && [hlf.need, hlf.exact, hlf.free, hlf.picks.map((a) => a.id)], need, rd && [rd.missing, rd.near, rd.picks.map((a) => a.id)], cur, crew, ca, crewCare, ems, plan && [plan.rest, plan.missing, plan.picks.map((a) => a.id)]]);
                if (key === last) return;
                last = key;
                pbox.innerHTML = chipLine([m.p && patientLine(m.p, cur), rd && emsLine(need, rd, listed), hlf ? hlfLine(hlf) : m.pe && personnelLine(m.pe, crew), m.ca && careLine(ca, plan ? plan.crew : crewCare, plan, ems)]) + chipLine(missionInfoChips(m));
                if (plan) markPicks(plan.picks, 'care', '🏕️');
                if (rd) markPicks(rd.picks, 'ems', '🚑');
                markPicks(hlf ? hlf.picks : [], 'pers', '👥');
                pbox.style.display = pbox.innerHTML ? '' : 'none'; // z. B. nur Personal-Vorgabe und genug Leute → kein leerer Kasten
            };
            draw();
            // Nur neu rechnen, wenn sich im Fenster etwas geändert hat (v0.58), zur Sicherheit spätestens alle 20 s
            let dirty = false;
            let idle = 0;
            // Countdown der anfahrenden Fahrzeuge zählt nicht (sonst jede Sekunde „geändert“), Zeilen dazu/weg schon
            const inDriving = (m) => !!(m.target.nodeType === 1 ? m.target : m.target.parentElement || document.body).closest('#mission_vehicle_driving');
            const mo = new MutationObserver((muts) => { if (!dirty) dirty = muts.some((m) => !(onlyTextChanged([m]) && inDriving(m))); });
            mo.observe(document.body, { childList: true, characterData: true, subtree: true });
            const timer = setInterval(() => {
                if (!pbox.isConnected) { clearInterval(timer); mo.disconnect(); return; }
                if (document.hidden || (!dirty && ++idle < 10)) return;
                dirty = false;
                idle = 0;
                draw();
                mo.takeRecords(); // eigene Änderungen zählen nicht
            }, 2000);
            const ph = document.querySelector('#mission-aao-group');
            if (ph && ph.parentNode) ph.parentNode.insertBefore(pbox, ph);
            else (document.querySelector('#missing_text') || document.body).insertAdjacentElement('beforebegin', pbox);
        }
        const tc0 = aaoClassStore().types;
        const provCache0 = new Map();
        const provOf0 = (a) => { if (!provCache0.has(a)) provCache0.set(a, aaoProvides(a, tc0)); return provCache0.get(a); };
        const onScene = missionVehicleTypes(document);
        const sent = sumVals(onScene) > 0;
        const need = missionNeedNow(m, onScene, tc0);
        // Protokoll (bis 400 KB lesen/schreiben) erst, wenn der Vorschlag schon sichtbar ist
        if (!sent) setTimeout(() => logMissionOpen(document, overlay ? `${typeId}/${overlay}` : typeId, need, aaos, tc0, provOf0), 300);
        if (!featOn('aao')) return; // Protokoll läuft weiter, nur der Vorschlag ist aus
        const game = ((document.querySelector('#missing_text') || {}).textContent || '').replace(/\s+/g, ' ').trim();
        const reqName = (r) => (AAO_REQ[r] ? AAO_REQ[r].label : r);
        const missTxt = (o) => Object.entries(o).map(([r, n]) => `${n}× ${reqName(r)}`).join(', ');
        const gameTxt = game ? ` · Spiel meldet: ${esc(game)}` : '';
        if (!sumVals(need) && !game && !Object.keys(m.must).length && !Object.keys(m.maybe || {}).length) return;
        injectStyles();
        const box = document.createElement('div');
        box.className = 'lwp-aao-hint';
        // Über die AAO-Knöpfe (im Spiel geprüft: div#mission-aao-group > #mission_aao_no_category / .aao-tab)
        const host = document.querySelector('#mission-aao-group');
        const show = () => {
            const pbox = document.querySelector('.lwp-patients');
            if (pbox && pbox.parentNode) pbox.parentNode.insertBefore(box, pbox);
            else if (host && host.parentNode) host.parentNode.insertBefore(box, host);
            else (document.querySelector('#missing_text') || document.body).insertAdjacentElement('beforebegin', box);
        };
        if (!sumVals(need)) {
            // Fahrzeuge laut Rechnung komplett; das Spiel kann trotzdem noch Personal/Wasser o. Ä. melden
            box.innerHTML = statusLine(game ? 'warn' : 'ok', `<b>Alle verlangten Fahrzeuge alarmiert</b><span class="lwp-aao-detail">${gameTxt}</span>`);
            show();
            return;
        }
        // Vorschlag aus den freien Fahrzeugen der Alarmliste. Die Liste wächst, wenn du „Mehr Fahrzeuge laden“ drückst
        // (Fahrzeuganzeige begrenzt, weiter entfernte Fahrzeuge erst nach 1–2× Nachladen) → dann neu rechnen (v0.43.3).
        // Leere Liste (alles unterwegs/anderer Aufbau) → wie bisher aus allen Knöpfen.
        const render = () => {
            learnTypeClasses(document);
            const tc = aaoClassStore().types;
            const provCache = new Map();
            const provOf = (a) => { if (!provCache.has(a)) provCache.set(a, aaoProvides(a, tc)); return provCache.get(a); };
            const av = listAvailability(document);
            const aaosHere = av.n ? aaoRaw.map((a) => aaoWithTractors(aaoCapped(a, av), tractors)) : null;
            // alte Markierungen weg (nur unsere: Rahmen + 👉)
            for (const b of document.querySelectorAll('a.lwp-aao-pick')) {
                b.classList.remove('lwp-aao-pick');
                for (const mk of b.querySelectorAll('.lwp-aao-mark')) mk.remove();
            }
            const combo = aaoBestCombo(need, aaosHere || aaos, provOf);
            const noButton = combo.unfit.filter((r) => !aaos.some((a) => provOf(a)[r]));
            // Knopf vorhanden, aber seine Fahrzeuge stehen nicht frei in der Liste (zu weit weg, unterwegs)
            const notListed = aaosHere ? combo.unfit.filter((r) => !noButton.includes(r) && !aaosHere.some((a) => provOf(a)[r])) : [];
            const bigOnly = combo.unfit.filter((r) => !noButton.includes(r) && !notListed.includes(r));
            const level = noButton.length ? 'bad' : sumVals(combo.missing) ? 'warn' : combo.picks.length === 1 ? 'ok' : 'warn';
            // V1: Knöpfe vorne groß, Einzelheiten klein dahinter
            box.innerHTML = statusLine(level, `<span class="lwp-aao-chips">${combo.picks.length ? aaoPickChips(combo.picks) : '<b>kein Knopf passt</b>'}</span>`
                + `<span class="lwp-aao-detail"> 🚨 ${sent ? 'noch fehlt' : 'ganzer Einsatz'}: ${esc(missTxt(need))}`
                + (sumVals(combo.missing) ? ` · fehlt danach: ${esc(missTxt(combo.missing))}` : '')
                + (bigOnly.length ? ` · nur in ${esc([...new Set(bigOnly.flatMap((r) => aaos.filter((a) => provOf(a)[r]).map((a) => a.caption)))].slice(0, 3).join(', '))} (bringt fremde Fahrzeuge mit) – bei Bedarf einzeln schicken` : '')
                + (notListed.length ? ` · nicht frei in der Fahrzeugliste: ${esc(notListed.map(reqName).join(', '))}` : '')
                + (noButton.length ? ` · kein Knopf für ${esc(noButton.map(reqName).join(', '))}` : '')
                + gameTxt + '</span>');
            show();
            // Vorgeschlagene Knöpfe nur sichtbar markieren (kein Klick – alarmieren bleibt deine Entscheidung):
            // dicker blauer Rahmen mit weißem Innenring (auf roten/grünen Knöpfen gut sichtbar) + Marke „👉“ bzw. „👉 3×“ (✅/✖ in den Knöpfen sind von LSSM)
            const presses = new Map();
            for (const a of combo.picks) presses.set(String(a.id), (presses.get(String(a.id)) || 0) + 1);
            for (const b of document.querySelectorAll('a[aao_id]')) {
                const n = presses.get(String(b.getAttribute('aao_id')));
                if (!n) continue;
                b.classList.add('lwp-aao-pick');
                const mark = document.createElement('span');
                mark.className = 'lwp-aao-mark';
                mark.textContent = n > 1 ? `👉 ${n}×` : '👉';
                b.prepend(mark);
            }
            planned = aaoCrew(combo.picks, tc, seatsOf);
            plannedPicks = combo.picks;
            draw();
            return av.n;
        };
        let listed = render();
        // Nachgeladene Fahrzeuge erkennen: Anzahl der Fahrzeug-Häkchen ändert sich (eigene Änderungen am Kasten zählen nicht)
        let timer = null;
        new MutationObserver(() => {
            if (timer) return;
            timer = setTimeout(() => {
                timer = null;
                if (!box.isConnected) return;
                const n = freeBoxes(document).length;
                if (n !== listed) listed = render();
            }, 500);
        }).observe(document.body, { childList: true, subtree: true });
    }
    // ---------------------------------------------------------------
    // Reiter „Umrüsten“: Fahrzeuge, die noch nicht auf deine übliche Umrüstung gebracht sind.
    // Ziel je Typ: „auto“ = häufigste Umrüstung deiner Fahrzeuge dieses Typs, „max“ = Grenzen des Spiels, „off“ = nicht zeigen.
    // Der Knopf öffnet die Umrüsten-Seite mit vorausgefüllten Werten – umrüsten (Credits) klickt der Spieler selbst.
    // Fahrzeuge in Wachen mit eigener geplanter Ausstattung für den Typ stehen unter „Nächste Schritte“, nicht hier.
    // ---------------------------------------------------------------
    const REFIT_TARGET_KEY = 'lwp_refittargets';
    const loadRefitTargets = () => GM_getValue(REFIT_TARGET_KEY, {}) || {};
    const REFIT_HOURS = 48; // laut Umrüsten-Seite des Spiels
    // Laufende Umrüstungen (beim Abschicken gemerkt, 49 Std. gültig – mit Puffer)
    function refitting() {
        const all = GM_getValue(REFITTING_KEY, {}) || {};
        const now = Date.now();
        const live = Object.fromEntries(Object.entries(all).filter(([, ts]) => now - ts < (REFIT_HOURS + 1) * 36e5));
        if (Object.keys(live).length !== Object.keys(all).length) GM_setValue(REFITTING_KEY, live);
        return live;
    }

    // „kein Wert“ zählt wie 0 (sonst „Pumpe 0 → 0“)
    const specNum = (f, v, cat) => Number(actualSpec(f, v, cat) ?? 0);

    function refitList() {
        const settings = loadRefitTargets();
        const byType = {};
        for (const b of ov.buildings) for (const v of ov.vehByBuilding[b.id] || []) (byType[v.vehicle_type] = byType[v.vehicle_type] || []).push({ v, b });
        const out = [];
        for (const [t, list] of Object.entries(byType)) {
            const cat = ov.catalog.vehicles[t];
            if (!cat || !cat.canBeRefit) continue;
            const fields = specFieldsFor(cat, t).filter((f) => f.refit);
            if (!fields.length) continue;
            const sig = (v) => fields.map((f) => specNum(f, v, cat)).join('/');
            const def = fields.map((f) => Number((f.def ? f.def(cat) : 0) ?? 0)).join('/');
            const counts = {};
            for (const { v } of list) { const s = sig(v); if (s !== def) counts[s] = (counts[s] || 0) + 1; }
            const common = Object.entries(counts).sort((a, c) => c[1] - a[1])[0];
            const lim = (LIMITS[t] && LIMITS[t].fields) || {};
            const maxTarget = fields.every((f) => lim[f.key]) ? Object.fromEntries(fields.map((f) => [f.key, lim[f.key].max])) : null;
            const autoTarget = common ? Object.fromEntries(fields.map((f, i) => [f.key, Number(common[0].split('/')[i])])) : null;
            const mode = (settings[t] && settings[t].mode) || 'auto';
            const target = mode === 'off' ? null : mode === 'max' ? maxTarget : autoTarget;
            const planned = (b) => {
                const saved = ov.store.buildings[b.id];
                return !!saved && !!effectivePlan(Object.assign(emptyPlan(), saved), ov.store).vehicleSpecs[t];
            };
            const running = refitting();
            // „wie meine meisten“ rüstet nie ab: je Feld gilt der höhere Wert aus Ist und Ziel
            // (sonst würde ein voll ausgebautes Fahrzeug auf den häufigeren, kleineren Stand zurückgebaut).
            const goalFor = (v) => (mode === 'auto' ? Object.fromEntries(fields.map((f) => [f.key, Math.max(specNum(f, v, cat), Number(target[f.key]) || 0)])) : target);
            const todo = !target ? [] : list.map((x) => ({ ...x, goal: goalFor(x.v) }))
                .filter(({ v, b, goal }) => !planned(b) && fields.some((f) => specNum(f, v, cat) !== goal[f.key]))
                .sort((a, c) => String(a.b.caption).localeCompare(String(c.b.caption), 'de', { numeric: true }) || a.v.id - c.v.id);
            const busy = todo.filter(({ v }) => running[v.id]);
            // N2: Je Wache höchstens ein Drittel der Fahrzeuge dieses Typs gleichzeitig umrüsten (mind. 1),
            // laufende zählen mit – der Rest kommt „danach“ (48 Std. Ausfall je Fahrzeug).
            const perStation = {};
            for (const { v, b } of list) {
                const p = perStation[b.id] = perStation[b.id] || { total: 0, busy: 0, used: 0 };
                p.total++;
                if (running[v.id]) p.busy++;
            }
            const ready = [];
            const later = [];
            for (const x of todo.filter(({ v }) => !running[v.id])) {
                const p = perStation[x.b.id];
                const allowed = Math.max(1, Math.floor(p.total / 3));
                if (p.busy + p.used < allowed) { p.used++; ready.push(x); } else later.push({ ...x, allowed, total: p.total });
            }
            const open = ready.length + later.length;
            out.push({ t, cat, fields, n: list.length, mode, target, autoTarget, maxTarget, todo: ready, later, busy, running, open, cost: open * (Number(cat.credits) || 0) });
        }
        return out.sort((a, c) => c.open - a.open || String(a.cat.caption).localeCompare(String(c.cat.caption), 'de'));
    }

    const FIELD_UNIT = { cabin: ' Pers.', water: ' l', pump: ' l/min', foam: ' Schaum' };
    const targetText = (fields, tg) => fields.map((f) => `${(Number(tg[f.key]) || 0).toLocaleString('de-DE')}${FIELD_UNIT[f.key] || ''}`).join(' · ');
    const refitHref = (v, tg) => `/vehicles/${v.id}/refit#lwp-refit=${Object.entries(tg).map(([k, x]) => `${k}:${x}`).join(',')}`;

    function renderUmruestenTab() {
        const list = refitList();
        const open = list.reduce((s, r) => s + r.open, 0);
        const now = list.reduce((s, r) => s + r.todo.length, 0);
        const cost = list.reduce((s, r) => s + r.cost, 0);
        const modeSel = (r) => `<select class="form-control input-sm" style="width:auto;display:inline-block;height:24px;padding:0 4px" data-lwp-refitmode="${r.t}">
            <option value="auto" ${r.mode === 'auto' ? 'selected' : ''} ${r.autoTarget ? '' : 'disabled'}>Ziel: wie meine meisten${r.autoTarget ? '' : ' (noch keins umgerüstet)'}</option>
            <option value="max" ${r.mode === 'max' ? 'selected' : ''} ${r.maxTarget ? '' : 'disabled'}>Ziel: Maximum</option>
            <option value="off" ${r.mode === 'off' ? 'selected' : ''}>nicht umrüsten</option></select>`;
        const typeBlock = (r) => {
            const rows = r.todo.map(({ v, b, goal }) => {
                const cur = r.fields.filter((f) => specNum(f, v, r.cat) !== goal[f.key])
                    .map((f) => `${f.label} ${specNum(f, v, r.cat).toLocaleString('de-DE')} → <b>${Number(goal[f.key]).toLocaleString('de-DE')}</b>`).join(' · ');
                return statusLine('warn', `${stationLink(b)} · ${vehLink(v)} <span class="lwp-sub">${cur}</span>`, hrefBtn(refitHref(v, goal), '🔧 Umrüsten'));
            }).join('') + r.later.map(({ v, b, allowed, total }) => statusLine('off',
                `${stationLink(b)} · ${vehLink(v)} <span class="lwp-sub">danach – hier ${total} ${esc(r.cat.caption)}, höchstens ${allowed} gleichzeitig umrüsten</span>`)).join('')
                + r.busy.map(({ v, b }) => statusLine('wip', `${stationLink(b)} · ${vehLink(v)} <span class="lwp-sub">wird umgerüstet – fertig ca. ${esc(fmtDate(r.running[v.id] + REFIT_HOURS * 36e5))}</span>`)).join('');
            const head = `${r.open ? SYM.warn : SYM.ok} ${esc(r.cat.caption)} – ${r.open ? `${r.open} von ${r.n} noch umrüsten${r.later.length ? ` (${r.todo.length} jetzt, ${SYM.off} ${r.later.length} danach)` : ''}` : r.busy.length ? 'Rest wird gerade umgerüstet' : `alle ${r.n} fertig`}${r.busy.length ? ` · ${SYM.wip} ${r.busy.length} läuft` : ''}${r.target ? ` <span class="lwp-sub">· Ziel ${targetText(r.fields, r.target)}${r.open ? ` · zusammen ca. ${fmtCredits(r.cost)} Credits` : ''}</span>` : ' <span class="lwp-sub">· kein Ziel</span>'}`;
            return section(`refit-${r.t}`, head, `<div style="margin:4px 0 6px">${modeSel(r)}</div>${rows}`, false);
        };
        return `
            <div class="lwp-toolbar"><span>${open ? `${SYM.warn} ${pl(open, 'Fahrzeug', 'Fahrzeuge')} noch umrüsten · ca. ${fmtCredits(cost)} Credits · <b>jetzt sinnvoll: ${now}</b>${open > now ? ` · ${SYM.off} ${open - now} danach` : ''}` : `${SYM.ok} Alles auf deinem Umrüst-Stand`}</span></div>
            <div class="lwp-scroll">
                ${list.filter((r) => r.target || r.mode === 'off').map(typeBlock).join('')}
                ${list.some((r) => !r.target && r.mode !== 'off') ? section('refit-none', `Noch nie umgerüstet (${list.filter((r) => !r.target && r.mode !== 'off').length} Typen)`, list.filter((r) => !r.target && r.mode !== 'off').map((r) => `<div style="margin:3px 0">${esc(r.cat.caption)} (${r.n}) ${modeSel(r)}</div>`).join(''), false) : ''}
                <p class="lwp-sub" style="margin-top:8px">„Wie meine meisten“ = die Umrüstung, die die meisten deiner Fahrzeuge dieses Typs schon haben – höhere Werte eines Fahrzeugs bleiben, es wird nie abgerüstet. „🔧 Umrüsten“ öffnet die Umrüsten-Seite mit diesen Werten –
                prüfen und mit Credits umrüsten klickst du selbst (Coins-Knopf nie nötig). Kosten = Kaufpreis laut Katalog. Wachen mit eigener geplanter Ausstattung stehen unter „Nächste Schritte“.<br>
                ⚠️ Umrüsten dauert laut Spiel ${REFIT_HOURS} Std. – so lange fehlt das Fahrzeug. Deshalb zeigt der Planer je Wache höchstens ein Drittel der Fahrzeuge eines Typs zum Umrüsten (mindestens 1), der Rest steht als ${SYM.off} „danach“
                und rückt nach, sobald die ersten fertig sind. Nach dem Abschicken zeigt der Planer das Fahrzeug als ${SYM.wip} „wird umgerüstet“.</p>
            </div>`;
    }
    // ---------------------------------------------------------------
    // S2: Speicher aufräumen. Gemerkte Daten zu abgerissenen Wachen und verkauften Fahrzeugen entfernen,
    // höchstens einmal am Tag beim Laden der Übersicht. Pläne (lwp_data) räumt nur der Spieler selbst weg.
    // Schutz: nur mit vollständig geladenen Listen (sonst würde ein Ladefehler alles löschen).
    // ---------------------------------------------------------------
    const CLEANUP_KEY = 'lwp_cleanup';
    const STORAGE_KEYS = {
        lwp_data: 'Pläne und Vorlagen', lwp_backups: 'Schnappschüsse', lwp_missions9: 'Einsatzliste (gepackt)', lwp_catalog: 'Katalog (aufgefrischt)',
        lwp_train: 'Personal & Ausbildung je Wache', lwp_cal: 'Kalender', lwp_limits: 'Umrüst-Grenzen', lwp_crewmax: 'Besatzungsgrößen',
        lwp_aaolist: 'AAO-Knöpfe', lwp_aaoclasses: 'AAO-Klassen', lwp_missionseen: 'Gesehene Einsätze', lwp_fms6: 'Status 6',
        lwp_known_buildings: 'Bekannte Wachen', lwp_kpihist: 'Kachel-Verlauf', lwp_selftest: 'Selbsttest', lwp_refitting: 'Laufende Umrüstungen', lwp_crewdirty: 'Neu lesen nach Zuweisung',
        lwp_refittargets: 'Umrüst-Ziele', lwp_fixtractors: 'Feste Zugfahrzeuge', lwp_mlog: 'Gezählte Einsätze (8 Tage)',
    };

    function cleanupStorage(buildings, vehicles, force = false) {
        if (!buildings.length || !vehicles.length) return null;
        const last = GM_getValue(CLEANUP_KEY, null);
        if (!force && last && Date.now() - last.ts < 24 * 36e5) return last;
        const bIds = new Set(buildings.map((b) => String(b.id)));
        const vIds = new Set(vehicles.map((v) => String(v.id)));
        const removed = {};
        const count = (k, n) => { if (n) removed[k] = (removed[k] || 0) + n; };

        const train = loadTrainCache();
        let n = 0;
        for (const id of Object.keys(train)) {
            if (!bIds.has(id)) { delete train[id]; n++; continue; }
            const veh = train[id].veh || {};
            for (const vid of Object.keys(veh)) if (!vIds.has(vid) || Date.now() - veh[vid].ts > 14 * 864e5) { delete veh[vid]; n++; }
        }
        if (n) GM_setValue(TRAIN_KEY, train);
        count('Personal & Ausbildung', n);

        const cm = crewMaxStore();
        n = 0;
        for (const vid of Object.keys(cm.veh || {})) if (!vIds.has(vid)) { delete cm.veh[vid]; n++; }
        if (n) GM_setValue(CREWMAX_KEY, cm);
        count('Besatzungsgrößen', n);

        const known = GM_getValue(KNOWN_KEY, null);
        if (known) {
            const keep = known.filter((id) => bIds.has(String(id)));
            if (keep.length !== known.length) { GM_setValue(KNOWN_KEY, keep); count('Bekannte Wachen', known.length - keep.length); }
        }
        const rf = GM_getValue(REFITTING_KEY, {}) || {};
        const rfKeep = Object.fromEntries(Object.entries(rf).filter(([id]) => vIds.has(id)));
        if (Object.keys(rfKeep).length !== Object.keys(rf).length) { GM_setValue(REFITTING_KEY, rfKeep); count('Laufende Umrüstungen', Object.keys(rf).length - Object.keys(rfKeep).length); }
        for (const old of ['lwp_missions', 'lwp_missions2', 'lwp_missions3', 'lwp_missions4']) if (GM_getValue(old, null)) GM_setValue(old, null);

        const res = { ts: Date.now(), removed };
        GM_setValue(CLEANUP_KEY, res);
        return res;
    }

    // Pläne für Wachen, die es nicht mehr gibt (nur anzeigen; Entfernen per Knopf mit Rückfrage + Schnappschuss)
    const orphanPlans = () => Object.keys(ov.store.buildings || {}).filter((id) => !ov.buildings.some((b) => String(b.id) === id));

    function removeOrphanPlans() {
        const ids = orphanPlans();
        if (!ids.length || !confirm(`${pl(ids.length, 'Plan', 'Pläne')} für nicht mehr vorhandene Wachen entfernen?\nDer jetzige Stand wird vorher als Schnappschuss gesichert.`)) return;
        snapshot('vor Aufräumen');
        const store = loadStore();
        const before = loadStore();
        ids.forEach((id) => delete store.buildings[id]);
        GM_setValue(STORE_KEY, store);
        markStoreChanges(before, store);
        ov.store = store;
        computeEntries();
    }

    function storageHtml() {
        const size = (k) => { try { return JSON.stringify(GM_getValue(k, null) || '').length; } catch (e) { return 0; } };
        const rows = Object.entries(STORAGE_KEYS).map(([k, label]) => [label, size(k)]).filter(([, s]) => s > 2).sort((a, c) => c[1] - a[1]);
        const total = rows.reduce((s, [, x]) => s + x, 0);
        const kb = (x) => `${(x / 1024).toLocaleString('de-DE', { maximumFractionDigits: 0 })} KB`;
        const last = GM_getValue(CLEANUP_KEY, null);
        const rem = last ? Object.entries(last.removed || {}).map(([k, n]) => `${n}× ${k}`).join(', ') : '';
        const orphans = orphanPlans();
        return `
            <p style="margin:4px 0">Belegt zusammen ca. <b>${kb(total)}</b>: ${rows.slice(0, 6).map(([l, s]) => `${esc(l)} ${kb(s)}`).join(' · ')}</p>
            <p class="lwp-sub" style="margin:4px 0">Automatisch aufgeräumt (täglich): Daten zu abgerissenen Wachen und verkauften Fahrzeugen.
            ${last ? `Zuletzt ${esc(fmtDate(last.ts))}${rem ? ` – entfernt: ${esc(rem)}` : ' – nichts zu entfernen'}.` : ''}
            <button class="btn btn-default btn-xs" data-lwp-cleanup>Jetzt aufräumen</button></p>
            ${orphans.length ? statusLine('warn', `${pl(orphans.length, 'Plan', 'Pläne')} für Wachen, die es nicht mehr gibt`, '<button class="btn btn-default btn-xs" data-lwp-orphans>Entfernen …</button>') : ''}`;
    }
    // ---------------------------------------------------------------
    // Reiter „Einsätze“ (v0.36): Was schaltet der nächste Kauf frei? Was fehlt oft? Wo dauert es lange?
    // Welche AAO schickt zu viel? Liest nur (Einsatzliste, eigene Gebäude, Einsatz-Protokoll) – kauft und alarmiert nichts.
    // ---------------------------------------------------------------

    // Freischalt-Bedingungen aus /einsaetze.json (prerequisites) → eigener Stand. Bezeichnungen wie LSSM
    // (missionHelper/i18n/de_DE.json, 16.12.2026). types = Gebäudetypen, ext = Erweiterungen (nur fertige, available).
    // max: true = „höchstens so viele“ (Einsätze für kleine Spieler). Unsichere Zuordnung meldet prereqDoubts().
    const PREREQ_MAP = {
        fire_stations: { label: 'Feuerwache', types: [0, 18] },
        rescue_stations: { label: 'Rettungswache', types: [2, 20] },
        police_stations: { label: 'Polizeiwache', types: [6, 19] },
        max_police_stations: { label: 'Polizeiwachen höchstens', types: [6, 19], max: true },
        max_rescue_stations: { label: 'Rettungswachen höchstens', types: [2, 20], max: true },
        thw: { label: 'THW-Ortsverband', types: [9] },
        bereitschaftspolizei: { label: 'Bereitschaftspolizei-Standort', types: [11] },
        seg: { label: 'SEG-Wache', types: [12] },
        mountain_rescue: { label: 'Bergrettungswache', types: [25] },
        coastal_rescue_count: { label: 'Seenotrettungswache', types: [26] },
        water_rescue_heliport_count: { label: 'Hubschrauberstation (Seenotrettung)', types: [28] },
        police_helicopter_stations: { label: 'Polizeihubschrauber-Landeplatz', types: [13] },
        highway_police: { label: 'Autobahnpolizeiwache', types: [29] },
        wasserrettung: { label: 'Wasserrettung', types: [15], ext: /^Wasserrettung$/ },
        werkfeuerwehr: { label: 'Werkfeuerwehr', ext: /^Werkfeuerwehr$/ },
        airport_count: { label: 'Flughafen-Erweiterung', ext: /Flughafen/ },
        animal_rescue: { label: 'Tierrettungs-Erweiterung', ext: /^Tierrettung/ },
        care_service: { label: 'Betreuungs- und Verpflegungsdienst-Erweiterung', ext: /^Betreuungs- und Verpflegungsdienst/ },
        fire_care_service: { label: 'Verpflegungsdienst-Erweiterung', ext: /^Verpflegungsdienst$/ },
        disaster_response_technology: { label: 'Technik und Sicherheit Erweiterung', ext: /^Technik und Sicherheit/ },
        drone: { label: 'Drohnen-Erweiterung', ext: /Drohne|Unbemannte Luftfahrtsysteme/ },
        energy_supply: { label: 'NEA50-Erweiterung', ext: /Netzersatzanlage 50\b|Elektroversorgung/ },
        energy_supply_2: { label: 'NEA200-Erweiterung', ext: /Netzersatzanlage 200/ },
        ventilation: { label: 'Lüfter-Erweiterung', ext: /lüfter/i },
        wildfire: { label: 'Waldbrand-Erweiterung', ext: /Wald- und Vegetationsbrand/ },
        railway_fire: { label: 'Bahnrettungs-Erweiterung', ext: /Bahnrettung/ },
        rescue_dog_units: { label: 'Rettungshundestaffel', types: [21], ext: /Rettungshundestaffel/ },
        lift: { label: 'Windenrettungs-Erweiterung', ext: /Windenrettung/ },
        mountain_height_rescue: { label: 'Höhenrettungs-Erweiterung', ext: /Höhenrettung/ },
        police_service_group_leader: { label: 'Dienstgruppenleitung-Erweiterung', ext: /Dienstgruppenleitung/ },
        guard_dog_count: { label: 'Diensthundestaffel', ext: /Diensthundestaffel/ },
        police_motorcycle: { label: 'Motorradstaffel', ext: /Motorradstaffel/ },
        criminal_investigation_count: { label: 'Kriminalpolizei-Ausbau', ext: /Kriminalpolizei/ },
        police_horse: { label: 'Reiterstaffel', types: [24], ext: /Reiterstaffel/ },
        water_cannon: { label: 'Technischer Zug: Wasserwerfer', ext: /Wasserwerfer/ },
        detention_unit_count: { label: 'Gefangenenkraftwagen', ext: /Gefangenenkraftwagen/ },
        police_speaker: { label: 'Lautsprecherkraftwagen', ext: /Lautsprecherkraftwagen/ },
        riot_unit_count: { label: 'Zug der 1. Hundertschaft', types: [11], ext: /Zug der 1\. Hundertschaft/ },
        mek: { label: 'MEK-Zug', ext: /^MEK/ },
        sek: { label: 'SEK-Zug', ext: /^SEK/ },
        thw_zugtrupp_count: { label: 'THW: Zugtrupp', ext: /Zugtrupp/ },
        thw_bergung_count: { label: 'THW: Fachgruppe N', ext: /Notversorgung\/Notinstandsetzung/ },
        heavy_rescue: { label: 'THW: Fachgruppe SB', ext: /Schwere Bergung/ },
        thw_gkw_count: { label: 'THW: Technischer Zug', types: [9], ext: /2\. Technischer Zug - Bergungsgruppe/ },
        thw_fg_raeumen_count: { label: 'THW: Fachgruppe Räumen', ext: /Fachgruppe Räumen/ },
        water_damage_pump_count: { label: 'THW: Fachgruppe Wasserschaden/Pumpen', ext: /Wasserschaden\/Pumpen/ },
        thw_command: { label: 'THW: Fachzug Führung und Kommunikation', ext: /Führung und Kommunikation/ },
        thw_bridge_construction: { label: 'THW: Fachgruppe Brückenbau', ext: /Brückenbau/ },
    };

    // Eigener Stand je Bedingung aus /api/buildings: { key: anzahl }
    function prereqCounts(buildings) {
        const out = {};
        for (const [key, def] of Object.entries(PREREQ_MAP)) {
            let n = 0;
            for (const b of buildings || []) {
                if ((def.types || []).includes(Number(b.building_type))) n++;
                if (def.ext) n += (b.extensions || []).filter((e) => e.available && def.ext.test(String(e.caption || '').trim())).length;
            }
            out[key] = n;
        }
        return out;
    }

    // Erfüllt? gaps: {key: fehlt noch}, never: eine „höchstens“-Bedingung ist überschritten (kommt nie wieder),
    // unknown: Bedingungen ohne Zuordnung. doubts: Zuordnung unsicher → als erfüllt behandeln.
    function prereqCheck(pre, counts, doubts = new Set()) {
        const gaps = {};
        const unknown = [];
        let never = false;
        for (const [k, need] of Object.entries(pre || {})) {
            if (!(k in PREREQ_MAP)) { unknown.push(k); continue; }
            if (doubts.has(k)) continue;
            const have = counts[k] || 0;
            if (PREREQ_MAP[k].max) { if (have > need) never = true; continue; }
            if (have < need) gaps[k] = need - have;
        }
        return { ok: !never && !Object.keys(gaps).length, gaps, never, unknown };
    }

    // Gegenprobe: Einsätze, die du schon bekommen hast, MÜSSEN freigeschaltet sein. Verlangt so einer mehr, als wir zählen,
    // stimmt die Zuordnung dieses Begriffs nicht → { key: {need, have} } (wird dann als ❔ gezeigt und nicht gewertet)
    function prereqDoubts(missions, seenCounts, counts) {
        const out = {};
        for (const key of Object.keys(seenCounts || {})) {
            const m = missions[key] || missions[String(key).split('/')[0]];
            if (!m || !m.pre) continue;
            for (const [k, need] of Object.entries(m.pre)) {
                const def = PREREQ_MAP[k];
                if (!def || def.max) continue;
                const have = counts[k] || 0;
                if (have < need && (!out[k] || out[k].need < need)) out[k] = { need, have };
            }
        }
        return out;
    }

    // Rangliste: Einsätze, denen nur EINE Bedingung fehlt, je Bedingung und Stufe (+1, +2 …) kumuliert.
    // [{ key, add, n, credits, sample: [Namen] }], sortiert nach Ø-Credits-Summe je Schritt
    function unlockRanking(missions, counts, doubts = new Set()) {
        const by = {};
        let locked = 0;
        let multi = 0;
        for (const m of Object.values(missions)) {
            if (!m.pre) continue;
            const c = prereqCheck(m.pre, counts, doubts);
            if (c.ok || c.never) continue;
            locked++;
            const ks = Object.keys(c.gaps);
            if (ks.length !== 1) { multi++; continue; }
            const k = ks[0];
            ((by[k] = by[k] || {})[c.gaps[k]] = by[k][c.gaps[k]] || []).push(m);
        }
        const rows = [];
        for (const [key, steps] of Object.entries(by)) {
            let acc = [];
            for (const add of Object.keys(steps).map(Number).sort((a, b) => a - b)) {
                acc = acc.concat(steps[add]);
                const names = [...new Set(acc.map((m) => m.n))];
                rows.push({ key, add, n: names.length, credits: acc.reduce((s, m) => s + (m.cr || 0), 0) / Math.max(1, acc.length),
                    sum: [...new Map(acc.map((m) => [m.n, m.cr || 0])).values()].reduce((s, x) => s + x, 0), sample: names.slice(0, 4) });
            }
        }
        // je Bedingung nur die kleinste Stufe, die schon etwas bringt, plus die nächste größere (Übersicht statt 40 Zeilen)
        const best = [];
        for (const key of Object.keys(by)) {
            const r = rows.filter((x) => x.key === key);
            best.push(r[0]);
            if (r.length > 1) best.push(r[r.length - 1]);
        }
        return { rows: best.sort((a, b) => b.sum / b.add - a.sum / a.add), locked, multi };
    }

    // Was kosten `add` weitere? Gebäude: Neubaupreis laut Spiel (steigt bei manchen Typen mit der Anzahl);
    // Erweiterung: Katalogpreis der ersten passenden × add (sonst null)
    function prereqCost(key, catalog, buildings = [], add = 1) {
        const def = PREREQ_MAP[key];
        if (!def || !catalog || !catalog.buildings) return null;
        if (def.types && def.types.length && !def.ext) {
            const t = def.types[0];
            const b = catalog.buildings[t];
            if (!b || !(b.credits > 0)) return null;
            const have = buildings.filter((x) => String(x.building_type) === String(t)).length;
            let sum = 0;
            for (let i = 0; i < add; i++) sum += buildingNewCost(t, have + i, b.credits);
            return sum;
        }
        for (const b of Object.values(catalog.buildings)) {
            const e = (b.extensions || []).find((x) => def.ext && def.ext.test(String(x.caption || '')));
            if (e && e.credits > 0) return e.credits * add;
        }
        return null;
    }

    // Mehr Einsätze gleichzeitig: im Spiel +1 je Feuerwache (geprüft 20.12.2026: 32 Feuerwachen → mission_count_max 33).
    // Neue Einsatzarten ändern nur die Auswahl, nicht die Anzahl. Preis laut Katalog: ab der 24. Feuerwache
    // 100.000 + 200.000 × log2(vorhandene Feuerwachen − 22), davor der normale Preis.
    function fireStationCost(have, basePrice) {
        return have >= 23 ? 100000 + 200000 * Math.log2(have - 22) : basePrice;
    }
    // Neubaupreis eines Gebäudes, wenn du schon `have` davon hast (Formeln aus dem Katalog-Text des Spiels):
    // Feuer-/Polizeiwache ab der 24. steigend, Berg-/Seenotrettung ab der 11. steigend, sonst Katalogpreis
    function buildingNewCost(type, have, basePrice) {
        const t = Number(type);
        if (t === 0 || t === 6) return fireStationCost(have, basePrice);
        if (t === 25 || t === 26) return have < 10 ? basePrice : Math.round(100000 + 100000 * Math.log(have - 9) / Math.log(5));
        return basePrice;
    }
    // Je Anforderung die Gebäudetypen, auf denen ein passendes Fahrzeug stehen darf: { anf: Set(typ) }
    function reqHostTypes(catalog, typeClasses) {
        const out = {};
        for (const [t, v] of Object.entries((catalog && catalog.vehicles) || {})) {
            const pb = (v && v.possibleBuildings) || [];
            if (!pb.length) continue;
            for (const r of Object.keys(aaoProvides({ vehicle_types: { [t]: 1 } }, typeClasses))) {
                const s = out[r] = out[r] || new Set();
                pb.forEach((x) => s.add(Number(x)));
            }
        }
        return out;
    }
    // Ø Credits der Einsätze, die du wirklich bekommst (aus dem Protokoll), sonst null
    function logAvgCredits(log, missions) {
        const cr = (log || []).map((e) => (missions[e.k] || missions[String(e.k).split('/')[0]] || {}).cr).filter((x) => x > 0);
        return cr.length ? cr.reduce((s, x) => s + x, 0) / cr.length : null;
    }

    // --- Auswertung Einsatz-Protokoll -----------------------------------------------------------------
    const SLOW_KM = 8; // nächstes freies Fahrzeug weiter weg als das → „dauert lange“
    // Was fehlt oft? { r: { missions, short, slow, km: [..] } } – short: weniger freie Fahrzeuge in der Liste als verlangt
    function logShortages(list) {
        const out = {};
        for (const e of list) {
            for (const [r, n] of Object.entries(e.need || {})) {
                const o = out[r] = out[r] || { missions: 0, short: 0, slow: 0, km: [] };
                o.missions++;
                if ((e.cnt && e.cnt[r] || 0) < n) o.short++;
                const km = e.near ? e.near[r] : undefined;
                if (km === undefined || km === null) continue;
                o.km.push(km);
                if (km > SLOW_KM) o.slow++;
            }
        }
        return out;
    }
    // Wie oft wird welche Anforderung gebraucht? (v0.43) – Kauf-Rangliste aus den echten Einsätzen
    // → [{ r, missions, share (0..1), max (höchste Anzahl in einem Einsatz), short (Einsätze mit zu wenig frei) }]
    function logVehicleUse(list) {
        const by = {};
        for (const e of list) {
            for (const [r, n] of Object.entries(e.need || {})) {
                if (!(n > 0)) continue;
                const o = by[r] = by[r] || { r, missions: 0, max: 0, short: 0 };
                o.missions++;
                if (n > o.max) o.max = n;
                if ((e.cnt && e.cnt[r] || 0) < n) o.short++;
            }
        }
        const total = list.length || 1;
        return Object.values(by).map((o) => ({ ...o, share: o.missions / total }))
            .sort((a, b) => b.missions - a.missions || b.short - a.short);
    }
    // Häufigste Einsatzarten, bei denen etwas fehlte: [{ k, n, short: {r: anzahl} }]
    function logShortMissions(list) {
        const by = {};
        for (const e of list) {
            const o = by[e.k] = by[e.k] || { k: e.k, n: 0, short: {} };
            o.n++;
            for (const [r, n] of Object.entries(e.need || {})) if ((e.cnt && e.cnt[r] || 0) < n) o.short[r] = (o.short[r] || 0) + 1;
        }
        return Object.values(by).filter((x) => Object.keys(x.short).length).sort((a, b) => sumVals(b.short) - sumVals(a.short));
    }
    // Lücken auf der Karte: Raster ~5 km, je Feld Einsätze mit weitem/keinem freien Fahrzeug einer Anforderung
    function logGapCells(list, cell = 0.05) {
        const by = {};
        for (const e of list) {
            if (!e.la || !e.lo) continue;
            const slow = Object.keys(e.need || {}).filter((r) => !e.near || e.near[r] === undefined || e.near[r] > SLOW_KM);
            if (!slow.length) continue;
            const key = `${Math.round(e.la / cell)}:${Math.round(e.lo / cell)}`;
            const o = by[key] = by[key] || { la: 0, lo: 0, n: 0, r: {} };
            o.la += e.la; o.lo += e.lo; o.n++;
            for (const r of slow) o.r[r] = (o.r[r] || 0) + 1;
        }
        return Object.values(by).map((o) => ({ ...o, la: o.la / o.n, lo: o.lo / o.n })).sort((a, b) => b.n - a.n);
    }
    const kmBetween = (a, b) => {
        const rad = Math.PI / 180;
        const x = (b.lo - a.lo) * rad * Math.cos(((a.la + b.la) / 2) * rad);
        const y = (b.la - a.la) * rad;
        return Math.sqrt(x * x + y * y) * 6371;
    };
    const DIRS = ['nördlich', 'nordöstlich', 'östlich', 'südöstlich', 'südlich', 'südwestlich', 'westlich', 'nordwestlich'];
    function nearestStation(pt, buildings) {
        let best = null;
        for (const b of buildings || []) {
            if (!b.latitude || !b.longitude) continue;
            const d = kmBetween(pt, { la: Number(b.latitude), lo: Number(b.longitude) });
            if (!best || d < best.d) best = { b, d };
        }
        if (!best) return null;
        const dy = pt.la - Number(best.b.latitude);
        const dx = (pt.lo - Number(best.b.longitude)) * Math.cos(pt.la * Math.PI / 180);
        const deg = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
        return { ...best, dir: DIRS[Math.round(deg / 45) % 8] };
    }
    // Einzelne Fahrzeuge einer AAO: [{ k: "c:klasse" | "t:typ", a: AAO mit genau diesem einen Fahrzeug }]
    function aaoUnits(a) {
        const out = [];
        for (const [c, raw] of Object.entries(a.vehicle_classes || {})) {
            if (c === 'equipment_mode') continue;
            for (let i = 0; i < (Number(raw) || 0); i++) out.push({ k: `c:${c}`, a: { vehicle_classes: { [c]: 1 } } });
        }
        for (const [t, raw] of Object.entries(a.vehicle_types || {})) {
            for (let i = 0; i < (Number(raw) || 0); i++) out.push({ k: `t:${t}`, a: { vehicle_types: { [t]: 1 } } });
        }
        // feste Zugfahrzeuge (kommen mit dem Anhänger) – eigene Fahrzeuge, die genauso überflüssig sein können
        for (const [t, raw] of Object.entries(a._tractors || {})) {
            for (let i = 0; i < (Number(raw) || 0); i++) out.push({ k: `t:${t}`, a: { _tractors: { [t]: 1 } } });
        }
        return out;
    }
    // Name eines Fahrzeugs aus aaoUnits (Klasse → Anforderungsname, Typ → Fahrzeugname aus dem Katalog)
    function aaoUnitName(k, fallback = (x) => x) {
        const id = k.slice(2);
        if (k.startsWith('t:')) {
            const cat = typeof ov !== 'undefined' && ov.catalog ? ov.catalog.vehicles || {} : {};
            // Schlüssel kann eine Auswahl sein („[30,31]“ = HLF 20 oder LF 20)
            return aaoTypeKeyIds(id).map((t) => (cat[t] || {}).caption || `Fahrzeugtyp ${t}`).join(' oder ');
        }
        const req = typeof AAO_REQ !== 'undefined' ? AAO_REQ : {};
        if (req[id]) return req[id].label;
        const hit = Object.values(req).find((d) => (d.classes || []).length === 1 && d.classes[0] === id)
            || Object.values(req).find((d) => (d.classes || []).includes(id));
        return hit ? hit.label : fallback(id);
    }
    // Welche AAO schickt (laut Vorschlag) Fahrzeuge, die der Einsatz nicht braucht?
    // Je Einsatz: alle Fahrzeuge der vorgeschlagenen Knöpfe zusammen; eins nach dem anderen (zuletzt gedrückte zuerst)
    // weglassen, solange der Bedarf trotzdem gedeckt bleibt – was so wegfallen kann, war überflüssig. Ein Fahrzeug, das
    // mehrere Anforderungen zugleich erfüllt (FuStW zählt auch als „FuStW oder Zivi“), wird dabei nur einmal gezählt.
    // → [{ id, caption, n (Einsätze mit diesem Knopf), over: { "c:klasse"/"t:typ": Einsätze mit überflüssigem Fahrzeug } }]
    const SURPLUS_SKIP = typeof HINT_SKIP !== 'undefined' ? HINT_SKIP : new Set(['ambulances']);
    function logAaoSurplus(list, aaos, typeClasses) {
        const byId = new Map(aaos.map((a) => [String(a.id), a]));
        const out = {};
        for (const e of list) {
            const picks = (e.pk || []).map(String).filter((id) => byId.has(id));
            if (!picks.length) continue;
            for (const id of new Set(picks)) {
                const a = byId.get(id);
                (out[id] = out[id] || { id, caption: a.caption, n: 0, over: {}, overCnt: {}, units: {} }).n++;
                for (const u of aaoUnits(a)) out[id].units[u.k] = (out[id].units[u.k] || 0) + (out[id].n === 1 ? 1 : 0);
            }
            const need = e.need || {};
            const units = picks.flatMap((id) => aaoUnits(byId.get(id)).map((u) => ({ ...u, id, prov: aaoProvides(u.a, typeClasses) })));
            const tot = {};
            for (const u of units) for (const [r, n] of Object.entries(u.prov)) tot[r] = (tot[r] || 0) + n;
            // was der Vorschlag deckt, muss gedeckt bleiben (mehr als verlangt zählt nicht)
            const keep = Object.fromEntries(Object.entries(need).map(([r, n]) => [r, Math.min(n, tot[r] || 0)]));
            const cnt = {};
            for (const u of units.slice().reverse()) {
                // Fahrzeuge, die der Planer gar nicht bewertet (keine bekannte Anforderung, oder nur RTW – den entscheidest
                // du selbst), sind nie „überflüssig“
                const rel = Object.keys(u.prov).filter((r) => !SURPLUS_SKIP.has(r));
                if (!rel.length) continue;
                if (Object.entries(u.prov).some(([r, n]) => keep[r] && (tot[r] - n) < keep[r])) continue;
                for (const [r, n] of Object.entries(u.prov)) tot[r] -= n;
                const key = `${u.id}|${u.k}`;
                cnt[key] = (cnt[key] || 0) + 1;
                if (cnt[key] > 1) continue;
                out[u.id].over[u.k] = (out[u.id].over[u.k] || 0) + 1;
            }
            // wie viele dieser Fahrzeuge je Einsatz zu viel waren (für „1 weniger“ statt „herausnehmen“)
            for (const [key, n] of Object.entries(cnt)) {
                const [id, k] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
                (out[id].overCnt[k] = out[id].overCnt[k] || []).push(n);
            }
        }
        return Object.values(out).filter((o) => Object.keys(o.over).length).sort((a, b) => b.n - a.n);
    }

    // ---------------------------------------------------------------
    // Empfehlungen (v0.38): aus Protokoll + Rangliste konkrete Vorschläge ableiten. Nur Text, nie eine Spielaktion.
    // Jede Empfehlung: { kind: 'kauf'|'fahrzeug'|'standort'|'aao', text, why, n, sure }
    //   sure = genug Fälle (REC_SURE), sonst nur Hinweis (ab REC_MIN). Unter REC_LOG Einsätzen nur die Kauf-Empfehlung.
    // ---------------------------------------------------------------
    const REC_LOG = 30;   // ab so vielen gesammelten Einsätzen Empfehlungen aus dem Protokoll
    const REC_MIN = 5;    // mindestens so viele Fälle für einen Hinweis
    const REC_SURE = 15;  // ab so vielen Fällen „sicher“
    const median = (arr) => { const s = arr.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
    // Häufigste nächste Wache zu einer Menge Einsätze
    function commonStation(entries, buildings) {
        const by = new Map();
        for (const e of entries) {
            if (!e.la || !e.lo) continue;
            const st = nearestStation({ la: e.la, lo: e.lo }, buildings);
            if (!st) continue;
            const o = by.get(st.b.id) || { b: st.b, n: 0 };
            o.n++;
            by.set(st.b.id, o);
        }
        return [...by.values()].sort((a, b) => b.n - a.n)[0] || null;
    }
    // AAO schickt zu wenig: nur Einsätze mit genau einer vorgeschlagenen AAO. [{ id, caption, n, under: {r: anzahl} }]
    function logAaoShort(list, aaos, typeClasses) {
        const byId = new Map(aaos.map((a) => [String(a.id), a]));
        const out = {};
        for (const e of list) {
            const ids = [...new Set((e.pk || []).map(String))];
            if (ids.length !== 1 || !byId.has(ids[0])) continue;
            const a = byId.get(ids[0]);
            const o = out[ids[0]] = out[ids[0]] || { id: ids[0], caption: a.caption, n: 0, under: {} };
            o.n++;
            const prov = aaoProvides(a, typeClasses);
            for (const [r, n] of Object.entries(e.need || {})) if ((prov[r] || 0) < n) o.under[r] = (o.under[r] || 0) + 1;
        }
        return Object.values(out);
    }
    function buildRecommendations(log, ctx) {
        const { rank, aaos = [], typeClasses = {}, buildings = [], reqName = (r) => r, label = (k) => k, slots = null, hostTypes = null } = ctx;
        // nur Gebäude, auf denen ein Fahrzeug für diese Anforderung stehen darf (z. B. Polizeihubschrauber nie auf einer SEG)
        const hostsFor = (r) => (hostTypes && hostTypes[r] ? buildings.filter((b) => hostTypes[r].has(Number(b.building_type))) : buildings);
        const recs = [];
        const sure = (n) => n >= REC_SURE;
        const fmtCr = (n) => Math.round(n).toLocaleString('de-DE');
        // Mehr Einsätze gleichzeitig: nur mit echtem Spielwert (mission_count_max)
        if (slots && slots.max > 0) recs.push({ kind: 'kauf', n: 1, sure: true,
            text: `+1 Feuerwache = +1 Einsatz gleichzeitig (jetzt ${slots.max}).`,
            why: `Du hast ${slots.fire} Feuerwachen; jede weitere erlaubt einen Einsatz mehr auf einmal.${slots.cost ? ` Nächste kostet ca. ${fmtCr(slots.cost)} Credits (plus Ausbau und Fahrzeuge).` : ''}${slots.avg ? ` Ein Einsatz bringt dir im Schnitt ${fmtCr(slots.avg)} Credits.` : ''}` });
        // Kauf: braucht kein Protokoll
        // je gekaufter Wache/Erweiterung die meisten neuen Einsatzarten (bei Gleichstand mehr Ø Credits)
        const top = rank && rank.rows && rank.rows.slice().sort((a, b) => (b.n / b.add - a.n / a.add) || (b.credits - a.credits))[0];
        if (top) recs.push({ kind: 'kauf', n: top.n, sure: true,
            text: `+${top.add} ${label(top.key)} schaltet ${top.n} neue Einsatzarten frei (Ø ${Math.round(top.credits).toLocaleString('de-DE')} Credits).`,
            why: `Meiste neue Einsatzarten je Kauf; z. B. ${top.sample.slice(0, 3).join(', ')}. Bringt mehr Auswahl, aber nicht mehr Einsätze gleichzeitig.` });
        if (log.length < REC_LOG) return recs;
        // Fahrzeuge: oft zu wenig frei
        const sh = logShortages(log);
        for (const [r, o] of Object.entries(sh)) {
            if (o.short < REC_MIN || o.short / o.missions < 0.2) continue;
            const shortE = log.filter((e) => e.need && e.need[r] && ((e.cnt && e.cnt[r]) || 0) < e.need[r]);
            const gap = Math.max(1, median(shortE.map((e) => e.need[r] - ((e.cnt && e.cnt[r]) || 0))));
            const st = commonStation(shortE, hostsFor(r));
            recs.push({ kind: 'fahrzeug', n: o.short, sure: sure(o.short),
                text: `${gap} × ${reqName(r)} mehr${st ? `, am besten auf ${st.b.caption}` : ''}.`,
                why: `Bei ${o.short} von ${o.missions} Einsätzen war zu wenig frei (${Math.round(o.short / o.missions * 100)} %)${st ? `; ${st.n} davon lagen am nächsten an ${st.b.caption}` : ''}.` });
        }
        // Standorte: Gegenden mit weiten Wegen
        for (const c of logGapCells(log)) {
            if (c.n < REC_MIN) continue;
            const topR = Object.entries(c.r).sort((a, b) => b[1] - a[1]).slice(0, 3);
            const st = nearestStation(c, hostsFor(topR[0][0]));
            const where = st ? `ca. ${st.d.toFixed(0)} km ${st.dir} von ${st.b.caption}` : `${c.la.toFixed(3)}, ${c.lo.toFixed(3)}`;
            const far = !st || st.d > 5;
            // schon als Fahrzeug-Empfehlung für dieselbe Wache drin → nicht doppelt
            if (!far && recs.some((x) => x.kind === 'fahrzeug' && x.text.includes(reqName(topR[0][0])) && x.text.includes(st.b.caption))) continue;
            recs.push({ kind: 'standort', n: c.n, sure: sure(c.n),
                text: far ? `Neue Wache prüfen: ${where}.` : `${reqName(topR[0][0])} auf ${st.b.caption} stationieren.`,
                why: `${c.n} Einsätze dort mit weitem oder keinem freien Fahrzeug: ${topR.map(([r, n]) => `${reqName(r)} ${n}×`).join(', ')}.` });
        }
        // AAO: schickt meist zu viel / zu wenig
        for (const o of logAaoSurplus(log, aaos, typeClasses)) {
            for (const [k, n] of Object.entries(o.over)) {
                if (o.n < REC_MIN || n / o.n < 0.6) continue;
                const has = (o.units || {})[k] || 1;
                const less = Math.min(has, median((o.overCnt || {})[k] || [1]) || 1);
                recs.push({ kind: 'aao', n, sure: sure(o.n),
                    text: less >= has ? `AAO „${o.caption}“: ${aaoUnitName(k, reqName)} herausnehmen.` : `AAO „${o.caption}“: ${less} × ${aaoUnitName(k, reqName)} weniger (statt ${has}).`,
                    why: `Bei ${n} von ${o.n} Einsätzen wurde dieses Fahrzeug nicht gebraucht.` });
            }
        }
        for (const o of logAaoShort(log, aaos, typeClasses)) {
            for (const [r, n] of Object.entries(o.under)) {
                if (n < REC_MIN || n / o.n < 0.4) continue;
                recs.push({ kind: 'aao', n, sure: sure(o.n),
                    text: `AAO „${o.caption}“: ${reqName(r)} ergänzen.`,
                    why: `Bei ${n} von ${o.n} Einsätzen fehlte ${reqName(r)} in dieser AAO.` });
            }
        }
        // sichere zuerst, dann nach Anzahl Fälle
        return recs.sort((a, b) => (a.kind === 'kauf' ? -1 : b.kind === 'kauf' ? 1 : 0) || (b.sure - a.sure) || (b.n - a.n));
    }

    async function loadEinsatzwert(btn) {
        if (ov.ewBusy) return;
        ov.ewBusy = true;
        if (btn) btn.textContent = 'Einsatzliste laden …';
        try {
            const [missions, aaos] = await Promise.all([missionCache(), aaoListCached()]);
            const counts = prereqCounts(ov.buildings);
            const seen = missionSeenStore();
            const doubts = prereqDoubts(missions, seen.c, counts);
            const rank = unlockRanking(missions, counts, new Set(Object.keys(doubts)));
            // Höchstzahl gleichzeitiger Einsätze steht auf der Hauptseite als globale Variable
            const win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : null;
            const maxMissions = win && Number(win.mission_count_max) > 0 ? Number(win.mission_count_max) : null;
            ov.ew = { ts: Date.now(), missions, aaos, counts, doubts, rank, seenSince: seen.since, maxMissions };
        } catch (e) {
            console.error('[Wachenplaner]', e);
            ov.ew = { error: e.message };
        }
        ov.ewBusy = false;
        renderOverview();
    }

    function renderEinsaetzeTab() {
        const w = ov.ew;
        const loadBtn = `<button class="btn btn-default btn-sm" data-lwp-ewload>📊 Auswerten${w && w.ts ? ' (neu)' : ''}</button>`;
        if (!w) return `<div class="lwp-scroll" style="padding-top:10px"><p class="lwp-empty">Zeigt, welche Käufe neue Einsatzarten freischalten, was bei deinen Einsätzen oft fehlt,
            wo Fahrzeuge lange brauchen und welche AAO mehr schickt als nötig. Liest nur – kauft und alarmiert nichts.</p>${loadBtn}</div>`;
        if (w.error) return `<div class="lwp-scroll" style="padding-top:10px">${statusLine('unk', `Auswertung nicht möglich: ${esc(w.error)}`)}${loadBtn}</div>`;
        const reqName = (r) => (AAO_REQ[r] ? AAO_REQ[r].label : r);
        const lbl = (k) => (PREREQ_MAP[k] ? PREREQ_MAP[k].label : k);
        const fmt = (n) => Math.round(n).toLocaleString('de-DE');
        // 1) Freischalten
        const rows = w.rank.rows.slice(0, 15).map((x) => {
            const cost = prereqCost(x.key, ov.catalog, ov.buildings, x.add);
            return `<tr><td>+${x.add} ${esc(lbl(x.key))}<div class="lwp-sub">du hast ${w.counts[x.key] || 0}${cost ? ` · ${x.add > 1 ? 'zusammen ' : ''}ca. ${fmt(cost)} Credits` : ''}</div></td>
                <td class="lwp-right">${x.n}</td><td class="lwp-right">${fmt(x.credits)}</td>
                <td class="lwp-sub">${esc(x.sample.join(', '))}${x.n > x.sample.length ? ' …' : ''}</td></tr>`;
        }).join('');
        const doubtTxt = Object.entries(w.doubts).map(([k, d]) => `${lbl(k)} (Einsatz verlangt ${d.need}, gezählt ${d.have})`);
        const s1 = section('ew-kauf', '🛒 Was schaltet der nächste Kauf frei?', `
            ${rows ? `<table class="lwp-table"><thead><tr><th>Kauf</th><th class="lwp-right">neue Einsatzarten</th><th class="lwp-right">Ø Credits</th><th>z. B.</th></tr></thead><tbody>${rows}</tbody></table>`
        : statusLine('ok', 'Keine Einsatzart wartet nur auf einen einzelnen Kauf.')}
            <div class="lwp-sub" style="margin-top:4px">${w.rank.locked} Einsatzarten (mit Varianten) sind noch gesperrt, ${w.rank.multi} davon brauchen mehrere verschiedene Käufe. Sortiert nach Ø Credits je Kauf.
            Ø Credits = Durchschnitt laut Spiel, nicht wie oft der Einsatz kommt.</div>
            ${doubtTxt.length ? statusLine('unk', `Zuordnung unsicher, daher nicht gewertet: ${esc(doubtTxt.join('; '))}`) : ''}`);
        // Protokoll
        const log = missionLogStore().list;
        const since = log.length ? fmtDate(log[0].t) : null;
        const few = log.length < 30;
        // Abgleich-Stand: Protokoll kommt von allen Geräten (v0.39) – sichtbar machen, ob das hier klappt
        const sc = syncCfg();
        const syncTxt = !sc.token ? statusLine('unk', 'Abgleich auf diesem Gerät aus: Einsätze deiner anderen Geräte fehlen hier. Schlüssel unter Einstellungen → Sicherung eintragen.')
            : sc.lastError ? statusLine('bad', `Abgleich fehlgeschlagen (${esc(sc.lastError)}): Einsätze anderer Geräte fehlen evtl.`)
                : `<span class="lwp-sub">· ${log.length} Einsätze im Protokoll, mit deinen Geräten abgeglichen${sc.lastSync ? ` ${esc(fmtDate(sc.lastSync))}` : ''}</span>`;
        const fewTxt = statusLine('wip', `Erst ${log.length} Einsätze gesammelt${since ? ` (seit ${esc(since)})` : ''} – gezählt wird jedes Einsatzfenster, das du vor dem Alarmieren öffnest. Aussagekräftig ab etwa 30.`);
        const sh = logShortages(log);
        const shRows = Object.entries(sh).filter(([, o]) => o.short || o.slow).sort((a, b) => (b[1].short + b[1].slow) - (a[1].short + a[1].slow)).slice(0, 12)
            .map(([r, o]) => {
                const km = o.km.length ? o.km.slice().sort((a, b) => a - b)[Math.floor(o.km.length / 2)] : null;
                return `<tr><td>${esc(reqName(r))}</td><td class="lwp-right">${o.missions}</td><td class="lwp-right">${o.short ? `🛑 ${o.short}` : '–'}</td>
                    <td class="lwp-right">${o.slow ? `⚠️ ${o.slow}` : '–'}</td><td class="lwp-right">${km !== null ? `${km.toFixed(1)} km` : '–'}</td></tr>`;
            }).join('');
        const sm = logShortMissions(log).slice(0, 8).map((x) => {
            const m = w.missions[x.k] || w.missions[String(x.k).split('/')[0]] || {};
            return `<li>${esc(m.n || x.k)} (${x.n}×): ${esc(Object.entries(x.short).map(([r, n]) => `${reqName(r)} ${n}×`).join(', '))}</li>`;
        }).join('');
        const s2 = section('ew-fehlt', '🛑 Was fehlt bei deinen Einsätzen oft?', `${few ? fewTxt : ''}
            ${shRows ? `<table class="lwp-table"><thead><tr><th>Anforderung</th><th class="lwp-right">Einsätze</th><th class="lwp-right">zu wenig frei</th><th class="lwp-right">weiter als ${SLOW_KM} km</th><th class="lwp-right">Median nächstes</th></tr></thead><tbody>${shRows}</tbody></table>
                <div class="lwp-sub">„zu wenig frei“ = beim Öffnen weniger freie passende Fahrzeuge in der Liste als verlangt.</div>` : (few ? '' : statusLine('ok', 'Bisher war immer genug frei und nah.'))}
            ${sm ? `<div style="margin-top:6px"><b>Einsatzarten mit Engpass</b><ul>${sm}</ul></div>` : ''}`);
        const cells = logGapCells(log).slice(0, 8).map((c) => {
            const st = nearestStation(c, ov.buildings);
            const where = st ? `ca. ${st.d.toFixed(0)} km ${st.dir} von ${esc(st.b.caption)}` : `${c.la.toFixed(3)}, ${c.lo.toFixed(3)}`;
            return `<li>${where}: ${c.n} Einsätze – ${esc(Object.entries(c.r).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `${reqName(r)} ${n}×`).join(', '))}</li>`;
        }).join('');
        const s3 = section('ew-karte', '🗺️ Wo dauert es lange?', `${few ? fewTxt : ''}
            ${cells ? `<ul>${cells}</ul><div class="lwp-sub">Einsätze, bei denen das nächste freie Fahrzeug weiter als ${SLOW_KM} km weg war (oder keins in der Liste), gruppiert in ~5-km-Feldern.</div>` : (few ? '' : statusLine('ok', 'Keine Gegend mit auffällig weiten Wegen.'))}`, false);
        const tc = aaoClassStore().types;
        // Fahrzeug-Wichtigkeit: wie oft gebraucht, wie viele hast du, wie oft war zu wenig frei
        const owned = {};
        const provT = new Map();
        for (const list of Object.values(ov.vehByBuilding || {})) {
            for (const v of list || []) {
                const t = v.vehicle_type;
                if (!provT.has(t)) provT.set(t, aaoProvides({ vehicle_types: { [t]: 1 } }, tc));
                for (const r of Object.keys(provT.get(t))) owned[r] = (owned[r] || 0) + 1;
            }
        }
        const use = logVehicleUse(log).slice(0, 25).map((o) => {
            const pct = Math.round(o.share * 100);
            const shortPct = Math.round(o.short / o.missions * 100);
            const flag = o.short >= REC_MIN && shortPct >= 20 ? `🛑 ${o.short}× (${shortPct} %)` : o.short ? `${o.short}×` : '–';
            return `<tr><td>${esc(reqName(o.r))}</td><td class="lwp-right"><span class="lwp-usebar" style="--p:${Math.max(2, pct)}%"></span> ${pct} %</td>
                <td class="lwp-right">${o.missions}</td><td class="lwp-right">${o.max}</td><td class="lwp-right">${owned[o.r] || 0}</td><td class="lwp-right">${flag}</td></tr>`;
        }).join('');
        const s4 = section('ew-use', '🚒 Wie oft wird welches Fahrzeug gebraucht?', `${few ? fewTxt : ''}
            ${use ? `<table class="lwp-table"><thead><tr><th>Anforderung</th><th class="lwp-right">Anteil Einsätze</th><th class="lwp-right">Einsätze</th><th class="lwp-right">max. auf einmal</th><th class="lwp-right">du hast</th><th class="lwp-right">zu wenig frei</th></tr></thead><tbody>${use}</tbody></table>
                <div class="lwp-sub">Aus deinen gesammelten Einsätzen (alle Geräte), sichere und „vielleicht“-Anforderungen zusammen. 🛑 = in mindestens ${REC_MIN} Einsätzen und jedem fünften Fall zu wenig frei – ein Kauf lohnt sich dort am ehesten.</div>` : ''}`, false);
        const ao = logAaoSurplus(log, w.aaos, tc).slice(0, 10).map((o) => `<li><b>${esc(o.caption)}</b> (${o.n}× vorgeschlagen): ${esc(Object.entries(o.over).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${(o.units[k] || 1) > 1 ? `${Math.min(o.units[k], median(o.overCnt[k] || [1]))} von ${o.units[k]} × ` : ''}${aaoUnitName(k)} ${n === o.n ? 'jedes Mal' : `bei ${n} von ${o.n}`} nicht gebraucht`).join('; '))}</li>`).join('');
        const s5 = section('ew-aao', '🚨 Welche AAO schickt mehr als nötig?', `${few ? fewTxt : ''}
            ${ao ? `<ul>${ao}</ul><div class="lwp-sub">Grundlage: der AAO-Vorschlag des Planers im Einsatzfenster. „Nicht gebraucht“ = der Einsatz wäre auch ohne dieses Fahrzeug gedeckt gewesen. Einsätze ohne passende AAO zeigt der Reiter AAO.</div>` : (few ? '' : statusLine('ok', 'Die vorgeschlagenen AAO passen genau.'))}`, false);
        // 0) Empfehlungen
        const fire = w.counts.fire_stations || 0;
        const slots = w.maxMissions ? { max: w.maxMissions, fire, cost: fireStationCost(fire, (ov.catalog.buildings[0] || {}).credits || 0), avg: logAvgCredits(log, w.missions) } : null;
        const recs = buildRecommendations(log, { rank: w.rank, aaos: w.aaos, typeClasses: tc, buildings: ov.buildings, reqName, label: lbl, slots, hostTypes: reqHostTypes(ov.catalog, tc) });
        const kindIcon = { kauf: '🛒', fahrzeug: '🚒', standort: '🗺️', aao: '🚨' };
        const recRows = recs.slice(0, 15).map((r) => `<li>${kindIcon[r.kind] || '💡'} <b>${esc(r.text)}</b> ${r.kind === 'kauf' ? '' : r.sure ? `<span title="genug Fälle">✅ sicher (${r.n})</span>` : `<span title="noch wenige Fälle">❔ Hinweis (${r.n})</span>`}
            <div class="lwp-sub">${esc(r.why)}</div></li>`).join('');
        const s0 = section('ew-tipps', '💡 Empfehlungen', `
            ${few ? statusLine('wip', `Sammelt noch: ${log.length} von ${REC_LOG} Einsätzen – bis dahin nur die Kauf-Empfehlung. Gezählt wird jedes Einsatzfenster, das du vor dem Alarmieren öffnest.`) : ''}
            ${recRows ? `<ul class="lwp-rec">${recRows}</ul>` : statusLine('ok', 'Keine Empfehlung – es läuft rund.')}
            <div class="lwp-sub">Nur Vorschläge – kaufen, stationieren und AAO ändern machst du selbst. ✅ ab ${REC_SURE} Fällen, ❔ ab ${REC_MIN}.</div>`);
        return `<div class="lwp-scroll" style="padding-top:10px">${loadBtn} <span class="lwp-sub">Stand ${esc(fmtDate(w.ts))}</span> ${syncTxt}${s0}${renderMissionStats(log, w.missions, w.aaos)}${s1}${s4}${s2}${s3}${s5}</div>`;
    }
    // ---------------------------------------------------------------
    // Abgleich zwischen Geräten (v0.37) über einen GEHEIMEN GitHub-Gist (Datei lwp-sync.json).
    // Abgeglichen: Pläne je Wache, Vorlagen, einige Einstellungen; seit v0.39 auch Einsatz-Protokoll und gesehene Einsätze
    // (eigene Datei lwp-einsaetze.json), seit v0.53 Verbands-Aktivität (lwp-aktivitaet.json). Nicht: Ausbildungsstand, Zwischenspeicher.
    // Je Eintrag ein Änderungszeitpunkt (lwp_syncmeta); beim Zusammenführen gewinnt je Eintrag der neuere, gelöschte
    // Einträge bleiben als „gelöscht“ markiert. Vor jedem Übernehmen fremder Änderungen: Schnappschuss (Reiter Sicherung).
    // Der Zugangsschlüssel (nur Recht „gist“) liegt nur auf diesem Gerät (lwp_synccfg), nie im Export/Gist.
    // Anfragen über GM_xmlhttpRequest (nicht fetch), damit Seiten-Scripts den Schlüssel nicht mitlesen können.
    // ---------------------------------------------------------------
    const SYNCCFG_KEY = 'lwp_synccfg';   // { token, gistId, lastSync, lastError }
    const SYNCMETA_KEY = 'lwp_syncmeta'; // { items: { "b:123": ts, "t:abc": ts, "s:lwp_crewwish": ts } }
    const SYNC_FILE = 'lwp-sync.json';
    const SYNC_DESC = 'LSS Wachenplaner Abgleich (nicht löschen)';
    const SYNC_SETTINGS = ['lwp_crewwish', 'lwp_suggest_ignore', 'lwp_aaoswap', 'lwp_texts'];
    const SYNC_MIN_GAP = 60 * 1000; // Holen höchstens jede Minute (außer nach eigener Änderung / Knopf)

    const syncCfg = () => GM_getValue(SYNCCFG_KEY, {}) || {};
    const setSyncCfg = (patch) => GM_setValue(SYNCCFG_KEY, { ...syncCfg(), ...patch });
    const syncMeta = () => { const m = GM_getValue(SYNCMETA_KEY, null); return m && m.items ? m : { items: {} }; };

    // Alle abzugleichenden Einträge als { key: wert } (wert null = gibt es nicht)
    function syncItemsOf(store, settings) {
        const out = {};
        for (const [id, v] of Object.entries((store && store.buildings) || {})) out[`b:${id}`] = v;
        for (const [id, v] of Object.entries((store && store.templates) || {})) out[`t:${id}`] = v;
        for (const [k, v] of Object.entries(settings || {})) out[`s:${k}`] = v === undefined ? null : v;
        return out;
    }
    const sameJson = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
    // Geänderte/neue/gelöschte Einträge mit „jetzt“ stempeln
    function syncStampChanges(meta, before, after, now = Date.now()) {
        for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (!sameJson(before[k], after[k])) meta.items[k] = now;
        }
        return meta;
    }
    function markStoreChanges(oldStore, newStore) {
        const meta = syncMeta();
        syncStampChanges(meta, syncItemsOf(oldStore || {}, {}), syncItemsOf(newStore || {}, {}));
        GM_setValue(SYNCMETA_KEY, meta);
        scheduleSync();
    }
    // Einstellung speichern und für den Abgleich stempeln
    function setSyncedSetting(key, value) {
        const before = GM_getValue(key, null);
        GM_setValue(key, value);
        if (!sameJson(before, value)) { const m = syncMeta(); m.items[`s:${key}`] = Date.now(); GM_setValue(SYNCMETA_KEY, m); scheduleSync(); }
    }

    // Dokument: { version: 1, items: { key: { ts, v } } } (v null = gelöscht)
    function syncDocLocal() {
        const meta = syncMeta();
        const settings = Object.fromEntries(SYNC_SETTINGS.map((k) => [k, GM_getValue(k, null)]));
        const items = {};
        const cur = syncItemsOf(loadStore(), settings);
        for (const k of new Set([...Object.keys(cur), ...Object.keys(meta.items)])) {
            const v = cur[k] === undefined ? null : cur[k];
            if (v === null && !meta.items[k]) continue;
            items[k] = { ts: meta.items[k] || 0, v };
        }
        return { version: 1, items };
    }
    // Zusammenführen: je Eintrag der neuere; gleich alt → der vom Gist (andere Geräte waren schon da)
    function mergeSync(local, remote) {
        const items = {};
        const L = (local && local.items) || {};
        const R = (remote && remote.items) || {};
        for (const k of new Set([...Object.keys(L), ...Object.keys(R)])) {
            const l = L[k];
            const r = R[k];
            items[k] = !r ? l : !l ? r : (l.ts > r.ts ? l : r);
        }
        return { version: 1, items };
    }
    // Was ändert sich hier bzw. im Gist? { here: [keys], there: [keys] }
    function syncDiff(local, merged, remote) {
        const d = (a, b) => Object.keys(b.items).filter((k) => !a.items[k] || !sameJson(a.items[k].v, b.items[k].v) || a.items[k].ts !== b.items[k].ts);
        return { here: d(local, merged).filter((k) => !sameJson((local.items[k] || {}).v, merged.items[k].v)), there: remote ? d(remote, merged) : Object.keys(merged.items) };
    }
    function applySyncDoc(doc) {
        const store = loadStore();
        const meta = { items: {} };
        const next = { version: 1, buildings: {}, templates: {} };
        for (const [k, it] of Object.entries(doc.items)) {
            meta.items[k] = it.ts;
            const id = k.slice(2);
            if (k.startsWith('b:') && it.v !== null) next.buildings[id] = it.v;
            else if (k.startsWith('t:') && it.v !== null) next.templates[id] = it.v;
            else if (k.startsWith('s:') && SYNC_SETTINGS.includes(id)) GM_setValue(id, it.v);
        }
        // Wachen/Vorlagen ohne Eintrag im Dokument (nie gestempelt) bleiben, wie sie sind
        for (const [id, v] of Object.entries(store.buildings)) if (!(`b:${id}` in doc.items)) next.buildings[id] = v;
        for (const [id, v] of Object.entries(store.templates)) if (!(`t:${id}` in doc.items)) next.templates[id] = v;
        GM_setValue(STORE_KEY, next);
        GM_setValue(SYNCMETA_KEY, meta);
    }

    // --- Einsatz-Daten (v0.39): Einsatz-Protokoll + gesehene Einsätze, eigene Datei im selben Gist ---
    // Protokoll: Vereinigung nach Einsatz-ID (beim selben Einsatz gilt das frühere Öffnen), höchstens MISSIONLOG_MAX.
    // Gesehene Einsätze: jedes Gerät schreibt nur seinen eigenen Platz (seen[geräteId]); zusammengezählt wird beim Lesen
    // (combineSeen), so zählt kein Abgleich doppelt.
    const SYNC_FILE_M = 'lwp-einsaetze.json';
    const SYNC_FILE_A = 'lwp-aktivitaet.json';
    function syncDeviceId() {
        let { dev } = syncCfg();
        if (!dev) { dev = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`; setSyncCfg({ dev }); }
        return dev;
    }
    function mergeLogs(a, b) {
        const byId = new Map();
        for (const e of [...((a && a.list) || []), ...((b && b.list) || [])]) {
            if (!e || !e.i) continue;
            const o = byId.get(e.i);
            if (!o || (e.t || 0) < (o.t || 0)) byId.set(e.i, e);
        }
        const list = [...byId.values()].sort((x, y) => (x.t || 0) - (y.t || 0)).slice(-MISSIONLOG_MAX);
        const sinces = [a && a.since, b && b.since].filter(Boolean);
        return { since: sinces.length ? Math.min(...sinces) : Date.now(), list };
    }
    // → { doc (fürs Gist), log (für hier), peers (andere Geräte, für hier) }
    function mergeMissionDoc(localLog, ownSeen, dev, remote) {
        const r = remote && typeof remote === 'object' ? remote : {};
        const log = mergeLogs(localLog, r.log);
        const seen = { ...(r.seen || {}), [dev]: { since: ownSeen.since, c: ownSeen.c, m: ownSeen.m || {} } };
        const peers = { ...seen };
        delete peers[dev];
        return { doc: { version: 1, log, seen }, log, peers };
    }

    // --- GitHub-Gist (nur mit Schlüssel) ---
    // Erst GM_xmlhttpRequest (Schlüssel für Seiten-Scripts unsichtbar). Blockt Tampermonkey die Adresse
    // (z. B. altes Lade-Script ohne @connect api.github.com), direkt per fetch – die GitHub-API erlaubt das (CORS).
    const ghError = (status) => new Error(status === 401 ? 'Schlüssel ungültig oder abgelaufen'
        : status === 404 ? 'Gist nicht gefunden (Schlüssel ohne Recht „gist“?)'
            : status === 403 ? 'GitHub verweigert (Limit erreicht oder Schlüssel ohne Recht „gist“)' : `GitHub ${status}`);
    function ghGm(method, url, headers, data) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') { reject(Object.assign(new Error('kein GM'), { blocked: true })); return; }
            GM_xmlhttpRequest({
                method, url, headers, data, timeout: 20000,
                onload: (r) => resolve({ status: r.status, text: r.responseText }),
                onerror: () => reject(Object.assign(new Error('blockiert'), { blocked: true })),
                ontimeout: () => reject(new Error('GitHub antwortet nicht')),
            });
        });
    }
    async function ghFetch(method, url, headers, data) {
        let r;
        try { r = await fetch(url, { method, headers, body: data, cache: 'no-store' }); } catch (e) { throw new Error('GitHub nicht erreichbar (Internet?)'); }
        return { status: r.status, text: await r.text() };
    }
    let ghDirect = false; // nach einer Blockade in dieser Sitzung gleich direkt
    async function ghRaw(method, url, headers, data) {
        if (!ghDirect) {
            try { return await ghGm(method, url, headers, data); } catch (e) { if (!e.blocked) throw e; ghDirect = true; }
        }
        return ghFetch(method, url, headers, data);
    }
    async function ghApi(method, path, body) {
        const { token } = syncCfg();
        const r = await ghRaw(method, `https://api.github.com${path}`,
            { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
            body ? JSON.stringify(body) : undefined);
        if (r.status < 200 || r.status >= 300) throw ghError(r.status);
        return r.text ? JSON.parse(r.text) : null;
    }
    async function syncFindGist() {
        const cfg = syncCfg();
        if (cfg.gistId) {
            try { return await ghApi('GET', `/gists/${cfg.gistId}`); } catch (e) { if (!/nicht gefunden/.test(e.message)) throw e; }
        }
        for (let page = 1; page <= 5; page++) {
            const list = await ghApi('GET', `/gists?per_page=100&page=${page}`);
            const hit = (list || []).find((g) => g.description === SYNC_DESC && g.files && g.files[SYNC_FILE]);
            if (hit) { setSyncCfg({ gistId: hit.id }); return ghApi('GET', `/gists/${hit.id}`); }
            if (!list || list.length < 100) break;
        }
        return null;
    }
    async function syncGistText(g, name) {
        const f = g && g.files && g.files[name];
        if (!f) return null;
        return f.truncated ? (await ghRaw('GET', f.raw_url, {}, undefined)).text : f.content;
    }
    async function syncGistContent(g) {
        const doc = JSON.parse((await syncGistText(g, SYNC_FILE)) || '{}');
        return doc && doc.items ? doc : null;
    }
    // Einsatz-Daten aus dem Gist; kaputte/fehlende Datei → null (wird dann neu geschrieben)
    async function syncGistMissions(g) {
        try { const d = JSON.parse((await syncGistText(g, SYNC_FILE_M)) || 'null'); return d && d.version ? d : null; } catch (e) { return null; }
    }
    // Verbands-Aktivität aus dem Gist; kaputt/fehlend → null
    async function syncGistActivity(g) {
        try { return JSON.parse((await syncGistText(g, SYNC_FILE_A)) || 'null'); } catch (e) { return null; }
    }

    let syncBusy = null;
    let syncTimer = null;
    // Ergebnis: { ok, here, there, error }
    function syncNow(force = false) {
        if (syncBusy) return syncBusy;
        const cfg = syncCfg();
        if (!cfg.token) return Promise.resolve({ ok: false, off: true });
        if (!force && cfg.lastSync && Date.now() - cfg.lastSync < SYNC_MIN_GAP && !cfg.dirty) return Promise.resolve({ ok: true, skipped: true });
        const started = Date.now();
        syncBusy = (async () => {
            try {
                const g = await syncFindGist();
                const remote = g ? await syncGistContent(g) : null;
                const local = syncDocLocal();
                const merged = mergeSync(local, remote);
                const diff = syncDiff(local, merged, remote);
                if (diff.here.length) { snapshot('vor Abgleich'); applySyncDoc(merged); }
                // Einsatz-Daten
                const remoteM = g ? await syncGistMissions(g) : null;
                const localLog = missionLogStore();
                const mm = mergeMissionDoc(localLog, missionSeenOwn(), syncDeviceId(), remoteM);
                const newHere = mm.log.list.length - localLog.list.length;
                if (!sameJson(localLog, mm.log)) GM_setValue(MISSIONLOG_KEY, mm.log);
                GM_setValue(SEEN_PEERS_KEY, mm.peers);
                const files = {};
                if (diff.there.length || !g) files[SYNC_FILE] = { content: JSON.stringify(merged) };
                if (!sameJson(remoteM, mm.doc)) files[SYNC_FILE_M] = { content: JSON.stringify(mm.doc) };
                // Verbands-Aktivität: Messungen aller Geräte vereinen
                const remoteA = g ? await syncGistActivity(g) : null;
                const localA = GM_getValue(ACT_KEY, null);
                const act = mergeActivity(localA, remoteA);
                if (act && !sameJson(localA, act)) GM_setValue(ACT_KEY, act);
                if (act && !sameJson(remoteA, act)) files[SYNC_FILE_A] = { content: JSON.stringify(act) };
                if (Object.keys(files).length) {
                    if (g) await ghApi('PATCH', `/gists/${g.id}`, { files });
                    else { const created = await ghApi('POST', '/gists', { description: SYNC_DESC, public: false, files }); setSyncCfg({ gistId: created.id }); }
                }
                // Während des Hochladens geändert? Dann bleibt „dirty“ und es wird gleich noch einmal abgeglichen
                const again = (syncCfg().dirtyAt || 0) >= started;
                if (again) { clearTimeout(syncTimer); syncTimer = setTimeout(() => { syncNow(true); }, 5000); }
                setSyncCfg({ lastSync: Date.now(), lastError: null, dirty: again, lastHere: diff.here.length, lastThere: diff.there.length, lastLog: Math.max(0, newHere) });
                return { ok: true, here: diff.here.length, there: diff.there.length, log: Math.max(0, newHere) };
            } catch (e) {
                console.warn('[Wachenplaner] Abgleich', e);
                setSyncCfg({ lastError: e.message, lastErrorTs: Date.now() });
                return { ok: false, error: e.message };
            } finally { syncBusy = null; }
        })();
        return syncBusy;
    }
    // Nach eigener Änderung: 5 s warten (mehrere Klicks zusammen), dann hochladen
    function scheduleSync() {
        if (!syncCfg().token) return;
        setSyncCfg({ dirty: true, dirtyAt: Date.now() });
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => { syncNow(true); }, 5000);
    }

    // Kasten im Reiter „Sicherung“
    function syncBoxHtml() {
        const c = syncCfg();
        const st = !c.token ? statusLine('unk', 'Abgleich aus – auf diesem Gerät ist kein Schlüssel eingetragen.')
            : c.lastError ? statusLine('bad', `Abgleich fehlgeschlagen (${esc(c.lastError)}${c.lastErrorTs ? `, ${esc(fmtDate(c.lastErrorTs))}` : ''}). Pläne bleiben hier gespeichert und werden beim nächsten Mal abgeglichen.`)
                : c.lastSync ? statusLine('ok', `Abgeglichen ${esc(fmtDate(c.lastSync))}${c.lastHere ? ` · ${c.lastHere} Einträge von anderen Geräten übernommen` : ''}${c.lastThere ? ` · ${c.lastThere} hochgeladen` : ''}${c.lastLog ? ` · ${c.lastLog} Einsätze von anderen Geräten ins Protokoll` : ''}`)
                    : statusLine('wip', 'Schlüssel eingetragen – noch nicht abgeglichen.');
        return section('sync', '🔄 Abgleich zwischen Geräten (GitHub-Gist)', `<div class="lwp-section-box" style="margin:6px 0;padding:8px 10px;border:1px solid var(--lwp-line);border-radius:6px">
            <div class="lwp-sub">Pläne, Vorlagen, Einstellungen, Einsatz-Protokoll und Verbands-Aktivität gleich auf allen Geräten. Gespeichert in einem geheimen Gist deines GitHub-Kontos
            (nicht auffindbar, aber für jeden lesbar, der die genaue Adresse kennt). Je Wache/Vorlage gewinnt die neuere Änderung; vorher wird ein Schnappschuss angelegt.</div>
            ${st}
            ${c.token ? `<div style="margin-top:6px"><button class="btn btn-default btn-xs" data-lwp-syncnow>Jetzt abgleichen</button>
                <button class="btn btn-link btn-xs" data-lwp-syncoff>Schlüssel auf diesem Gerät entfernen</button>${c.gistId ? ` <span class="lwp-sub">Gist ${esc(String(c.gistId).slice(0, 8))}…</span>` : ''}</div>`
        : `<div style="margin-top:6px"><input type="text" autocomplete="off" spellcheck="false" name="lwp-gist-key" data-lwp-synctoken placeholder="GitHub-Schlüssel (ghp_…) einfügen" style="width:min(360px,100%);-webkit-text-security:disc">
                <button class="btn btn-default btn-xs" data-lwp-syncsave>Speichern und abgleichen</button>
                <div class="lwp-sub">Schlüssel anlegen: GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic) → nur „gist“ ankreuzen. Er bleibt nur auf diesem Gerät.</div></div>`}
        </div>`);
    }
    async function syncBoxClick(t) {
        if (t.closest('[data-lwp-syncsave]')) {
            const inp = ov.el.querySelector('[data-lwp-synctoken]');
            const token = inp && inp.value.trim();
            if (!token) return true;
            // Nur echte GitHub-Schlüssel (schützt davor, dass ein vom Browser eingetragenes Passwort gespeichert wird)
            if (!/^(ghp_|github_pat_)[A-Za-z0-9_]{20,}$/.test(token)) { inp.value = ''; alert('Wachenplaner: Das ist kein GitHub-Schlüssel (beginnt mit ghp_ oder github_pat_).'); return true; }
            setSyncCfg({ token, lastError: null });
            inp.value = '';
            renderOverview();
            await syncNow(true);
            ov.store = loadStore();
            computeEntries();
            renderOverview();
            return true;
        }
        if (t.closest('[data-lwp-syncnow]')) {
            await syncNow(true);
            ov.store = loadStore();
            computeEntries();
            renderOverview();
            return true;
        }
        if (t.closest('[data-lwp-syncoff]')) {
            if (!confirm('Schlüssel auf diesem Gerät entfernen? Pläne bleiben hier und im Gist erhalten, nur der Abgleich hört auf.')) return true;
            setSyncCfg({ token: null, lastError: null });
            renderOverview();
            return true;
        }
        return false;
    }
    // ---------- Reiter „Dienst & Ausbau“ (v0.44.0) ----------
    // Wachen und ihre Erweiterungen in einer Liste: Wache oder einzelne Erweiterung außer Dienst/in Dienst stellen,
    // einzelne Erweiterung mit Credits bauen. Ein Klick = genau eine Spielaktion (vom Nutzer gewünscht, 19.12.2026).
    // Keine Schleifen, kein „alle“-Knopf, nie Coins. Kaufen nur nach Rückfrage mit Preis. Plan: docs/2026-12-19-reiter-dienst-ausbau.md
    const da = { q: '', filter: 'all', busy: null, msg: {}, last: null }; // last = letzte Meldung (für „Nächste Schritte“)

    // Spiel-Adresse für genau eine Aktion (im Spiel geprüft 19.12.2026). Nie Coins.
    function daAction(kind, buildingId, typeId) {
        const id = Number(buildingId);
        if (!(id > 0)) return null;
        if (kind === 'wache') return { method: 'GET', url: `/buildings/${id}/active` };
        // Nächste Stufe: Link „Ausbauen (… Credits)“ auf /expand, level = jetzige Stufe (im Spiel geprüft 19.12.2026)
        if (kind === 'stufe') { const l = Number(typeId); return l >= 0 ? { method: 'GET', url: `/buildings/${id}/expand_do/credits?level=${l}` } : null; }
        const t = Number(typeId);
        if (!(t >= 0)) return null;
        if (kind === 'erw') return { method: 'POST', url: `/buildings/${id}/extension_ready/${t}/${id}` };
        if (kind === 'bau') return { method: 'POST', url: `/buildings/${id}/extension/credits/${t}?redirect_building_id=${id}` };
        return null;
    }

    // Hat das Spiel die Aktion wirklich übernommen? Vergleich vorher/nachher (Antwort 200 heißt nur „Seite geliefert“).
    function daChanged(kind, before, after, typeId) {
        if (!before || !after) return null;
        const ext = (b) => (b.extensions || []).find((e) => Number(e.type_id) === Number(typeId));
        if (kind === 'wache') return after.enabled !== before.enabled;
        if (kind === 'erw') return !!ext(after) && !!ext(before) && ext(after).enabled !== ext(before).enabled;
        if (kind === 'bau') return !!ext(after) && !ext(before);
        if (kind === 'stufe') return (Number(after.level) || 0) > (Number(before.level) || 0);
        return null;
    }

    // Führt genau eine Aktion aus und liest danach nur diese Wache neu. Doppelklick/zweite Aktion gesperrt, solange eine läuft.
    async function daRun(kind, buildingId, typeId, doFetch = fetch) {
        if (da.busy) return false;
        const a = daAction(kind, buildingId, typeId);
        if (!a || /coins/i.test(a.url)) return false;
        const key = `${buildingId}:${kind}:${typeId ?? ''}`;
        da.busy = key;
        da.msg[buildingId] = { level: 'unk', text: '⏳ Spiel wird gefragt …' };
        try {
            // Kauf nur, wenn der Stand noch zum Knopf passt (Knopf kann veraltet sein, z. B. Stufe schon erhöht)
            let before = (ov.buildings || []).find((b) => b.id === Number(buildingId)) || null;
            if (kind === 'stufe' || kind === 'bau') {
                before = await gameJson(`/api/buildings/${Number(buildingId)}`);
                const stale = kind === 'stufe' ? (Number(before && before.level) || 0) !== Number(typeId)
                    : (before && before.extensions || []).some((e) => Number(e.type_id) === Number(typeId));
                if (stale) {
                    da.msg[buildingId] = { level: 'unk', text: 'Nichts gekauft: die Wache hat sich inzwischen geändert – „Neu laden“ drücken.' };
                    da.last = da.msg[buildingId];
                    return false;
                }
            }
            const token = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
            const opt = { method: a.method, credentials: 'same-origin', redirect: 'follow' };
            if (a.method === 'POST') {
                opt.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
                opt.body = `_method=post&authenticity_token=${encodeURIComponent(token)}`;
            }
            const res = await doFetch(a.url, opt);
            if (!res.ok) throw new Error(`Spiel antwortet ${res.status}`);
            const fresh = await gameJson(`/api/buildings/${Number(buildingId)}`);
            const i = (ov.buildings || []).findIndex((b) => b.id === Number(buildingId));
            if (fresh && i >= 0) ov.buildings[i] = fresh;
            // Übersicht, Nächste Schritte und Kacheln rechnen mit ov.entries → neu berechnen, sonst stünde ein schon gekaufter Schritt noch da
            if (typeof computeEntries === 'function' && ov.store) computeEntries();
            const changed = daChanged(kind, before, fresh, typeId);
            da.msg[buildingId] = changed === false
                ? { level: 'unk', text: 'Das Spiel meldet noch keine Änderung – bitte auf der Wachenseite nachsehen (evtl. zu wenig Credits).' }
                : { level: 'ok', text: kind === 'bau' ? 'Bau gestartet – das Spiel zeigt die Bauzeit auf der Wachenseite.' : kind === 'stufe' ? 'Ausbau gestartet.' : 'Umgestellt.' };
            da.last = da.msg[buildingId];
            return true;
        } catch (e) {
            da.msg[buildingId] = { level: 'bad', text: `Hat nicht geklappt: ${e.message}` };
            da.last = da.msg[buildingId];
            return false;
        } finally {
            da.busy = null;
        }
    }

    // Noch nicht gebaute Erweiterungen. Gleichnamige (Abrollbehälter-/Anhänger-Stellplatz) kann man nur nacheinander bauen →
    // je Name nur die nächste (kleinste Nummer) zeigen, mit Zahl der übrigen (v0.44.1).
    // planned = Erweiterungen laut Plan/Vorlage der Wache ({id: true}); nur die werden angeboten (v0.44.2).
    function daNextBuildable(catB, have, planned = {}) {
        const byName = new Map();
        for (const [id, e] of Object.entries(catB.extensions || {})) {
            if (!e || have.has(String(id)) || !(Number(e.credits) > 0) || !planned[id]) continue;
            const caption = e.caption || extensionCaption(catB, id);
            const hit = byName.get(caption);
            if (hit) { hit.more++; continue; }
            byName.set(caption, { id: Number(id), caption, credits: Number(e.credits), more: 0 });
        }
        return [...byName.values()];
    }

    function daRows() {
        const q = da.q.trim().toLowerCase();
        const out = [];
        for (const b of ov.buildings || []) {
            const catB = (ov.catalog.buildings || {})[b.building_type] || {};
            const have = new Map((b.extensions || []).map((e) => [String(e.type_id), e]));
            const eff = effectivePlan(getPlan(ov.store, b.id), ov.store);
            const hasPlan = !!(eff.template || Object.keys(eff.extensions || {}).length || isSet(eff.level));
            const missing = daNextBuildable(catB, have, eff.extensions || {});
            const lvl = Number(b.level) || 0;
            const planLevel = isSet(eff.level) ? Math.min(Number(eff.level), Number(catB.maxLevel) || 0) : null;
            const prices = (catB.levelPrices && catB.levelPrices.credits) || [];
            const nextLevel = planLevel !== null && lvl < planLevel ? { level: lvl, target: lvl + 1, plan: planLevel, credits: Number(prices[lvl]) || 0 } : null;
            const off = b.enabled === false || (b.extensions || []).some((e) => e.enabled === false);
            if (da.filter === 'off' && !off) continue;
            if (da.filter === 'bau' && !missing.length && !nextLevel) continue;
            if (q && !String(b.caption).toLowerCase().includes(q) && !String(catB.caption || '').toLowerCase().includes(q)) continue;
            out.push({ b, catB, missing, nextLevel, hasPlan, typeCap: catB.caption || `Typ ${b.building_type}` });
        }
        return out.sort((x, y) => x.typeCap.localeCompare(y.typeCap, 'de') || String(x.b.caption).localeCompare(String(y.b.caption), 'de', { numeric: true }));
    }

    // Kopfzahlen (früher Reiter „Ausbaubar“): Stufen offen, nächste Stufe überall, bis Plan
    function daSums(rows) {
        let open = 0, next = 0, toPlan = 0;
        for (const b of ov.buildings || []) {
            const catB = (ov.catalog.buildings || {})[b.building_type] || {};
            const max = Number(catB.maxLevel) || 0;
            const lvl = Number(b.level) || 0;
            if (!max || lvl >= max) continue;
            const prices = (catB.levelPrices && catB.levelPrices.credits) || [];
            open++;
            next += Number(prices[lvl]) || 0;
        }
        for (const r of rows) {
            if (!r.nextLevel) continue;
            const prices = (r.catB.levelPrices && r.catB.levelPrices.credits) || [];
            for (let i = Number(r.b.level) || 0; i < r.nextLevel.plan; i++) toPlan += Number(prices[i]) || 0;
        }
        const stat = (n, label) => `<div class="lwp-kpi"><b>${n}</b><span>${label}</span></div>`;
        return `<div class="lwp-da-sums">${stat(open, 'Gebäude unter Höchststufe')}${stat(fmtCredits(toPlan), 'Credits bis Plan-Stufe')}${stat(fmtCredits(next), 'nächste Stufe überall')}</div>`;
    }

    function renderDienstTab() {
        const rows = daRows();
        const dis = (k) => (da.busy ? ' disabled' : '') + (da.busy === k ? ' aria-busy="true"' : '');
        const pill = (lvl, txt) => `<span class="lwp-da-pill is-${lvl}">${txt}</span>`;
        const groups = new Map();
        for (const r of rows) (groups.get(r.typeCap) || groups.set(r.typeCap, []).get(r.typeCap)).push(r);
        const card = ({ b, catB, missing, nextLevel, hasPlan }) => {
            const maxLevel = Number(catB.maxLevel) || 0;
            const on = b.enabled !== false;
            const anyOff = !on || (b.extensions || []).some((e) => e.enabled === false);
            const exts = (b.extensions || []).map((e) => {
                const eon = e.enabled !== false;
                const st = !e.available ? pill('wip', '⏳ im Bau') : eon ? pill('ok', '✅ bereit') : pill('bad', '🛑 aus');
                const btn = e.available ? `<button class="btn btn-default btn-xs" data-lwp-da="erw" data-b="${b.id}" data-t="${e.type_id}"${dis(`${b.id}:erw:${e.type_id}`)}>${eon ? 'ausschalten' : 'einschalten'}</button>` : '';
                return `<li><span class="lwp-da-name">${esc(e.caption)}</span>${st}${btn}</li>`;
            }).join('');
            const bau = missing.map((m) => `<li><span class="lwp-da-name">${esc(m.caption)}${m.more ? ` <span class="lwp-sub">(danach noch ${m.more})</span>` : ''}</span>
                <span class="lwp-da-price">${fmtCredits(m.credits)} Cr.</span>
                <button class="btn btn-success btn-xs" data-lwp-da="bau" data-b="${b.id}" data-t="${m.id}" data-price="${m.credits}" data-cap="${esc(m.caption)}"${dis(`${b.id}:bau:${m.id}`)}>bauen</button></li>`).join('');
            const msg = da.msg[b.id] ? statusLine(da.msg[b.id].level, esc(da.msg[b.id].text)) : '';
            return `<article class="lwp-tplcard lwp-da-card${anyOff ? ' is-off' : ''}">
                <div class="lwp-tplcard-head"><h4>${esc(b.caption)}</h4>${on ? pill('ok', '✅ im Dienst') : pill('bad', '🛑 Status 6')}</div>
                <div class="lwp-da-row"><span class="lwp-sub">Stufe ${b.level ?? '–'}${maxLevel ? ` von ${maxLevel}` : ''}</span>
                    <button class="btn btn-default btn-xs" data-lwp-da="wache" data-b="${b.id}"${dis(`${b.id}:wache:`)}>${on ? 'Wache auf Status 6' : 'Wache in Dienst'}</button></div>
                ${nextLevel ? `<div class="lwp-da-row lwp-da-level"><span>⬆️ Stufe ${nextLevel.target} <span class="lwp-sub">(Plan: ${nextLevel.plan})</span></span>
                    <span class="lwp-da-price">${fmtCredits(nextLevel.credits)} Cr.</span>
                    <button class="btn btn-success btn-xs" data-lwp-da="stufe" data-b="${b.id}" data-t="${nextLevel.level}" data-price="${nextLevel.credits}" data-cap="Ausbau auf Stufe ${nextLevel.target}"${dis(`${b.id}:stufe:${nextLevel.level}`)}>ausbauen</button></div>` : ''}
                ${msg}
                ${exts ? `<div class="lwp-da-sec">Erweiterungen</div><ul class="lwp-da-list">${exts}</ul>` : ''}
                ${hasPlan ? '' : '<div class="lwp-sub">❔ Kein Plan – Ausbau und Erweiterungen werden erst nach einer Vorlage oder einem Plan angeboten.</div>'}
                ${bau ? section(`${da.filter === 'bau' ? 'dabf' : 'dab'}-${b.id}`, `🔨 Als Nächstes baubar (${missing.length})`, `<ul class="lwp-da-list">${bau}</ul>`, da.filter === 'bau', 'lwp-da-sec') : ''}
            </article>`;
        };
        // Zu, solange nichts gesucht/gefiltert wird (im Spiel war die Seite 13.000 px lang); Treffer stehen gleich offen da
        const found = da.filter !== 'all' || !!da.q.trim();
        const html = [...groups].map(([cap, list]) => {
            const off = list.filter(({ b }) => b.enabled === false || (b.extensions || []).some((e) => e.available && e.enabled === false)).length;
            const bau = list.filter((r) => r.missing.length || r.nextLevel).length;
            return section(`${found ? 'daf' : 'da'}-${list[0].b.building_type}`, `${esc(cap)} <span class="lwp-sub">${list.length} ${list.length === 1 ? 'Wache' : 'Wachen'}${off ? ` · 🛑 ${off} mit etwas außer Dienst` : ''}${bau ? ` · 🔨 ${bau} baubar` : ''}</span>`,
                `<div class="lwp-tplgrid">${list.map(card).join('')}</div>`, found || groups.size === 1);
        }).join('');
        const all = (ov.buildings || []).length;
        const f = (id, label) => `<button class="btn btn-xs ${da.filter === id ? 'btn-danger' : 'btn-default'}" data-lwp-daf="${id}" aria-pressed="${da.filter === id}">${label}</button>`;
        return `<div class="lwp-scroll">
            ${daSums(rows)}
            <div class="lwp-da-bar">
                <input type="search" class="form-control input-sm" data-lwp-daq placeholder="🔎 Wache oder Typ suchen" aria-label="Wache suchen" value="${esc(da.q)}">
                <div class="lwp-da-seg">${f('all', `Alle (${all})`)}${f('off', '🛑 Etwas außer Dienst')}${f('bau', '🔨 Baubar')}</div>
                <span class="lwp-sub">Jeder Knopf = genau eine Aktion im Spiel. Angeboten wird nur, was im Plan bzw. in der Vorlage der Wache steht. Bauen und Ausbauen fragen vorher mit Preis nach.</span>
            </div>
            ${html || '<p class="lwp-empty">Keine Wache passt zur Suche oder zum Filter.</p>'}
        </div>`;
    }

    // Klick im Reiter → true, wenn behandelt. ask = Rückfrage (im Test austauschbar).
    function daClick(t, ask = (s) => window.confirm(s)) {
        const f = t.closest('[data-lwp-daf]');
        if (f) { da.filter = f.dataset.lwpDaf; renderOverview(); return true; }
        const btn = t.closest('[data-lwp-da]');
        if (!btn) return false;
        if (btn.disabled || da.busy) return true;
        const kind = btn.dataset.lwpDa;
        const b = (ov.buildings || []).find((x) => x.id === Number(btn.dataset.b));
        if (!b) return true;
        if ((kind === 'bau' || kind === 'stufe') && !ask(`${btn.dataset.cap} an „${b.caption}“ für ${fmtCredits(btn.dataset.price)} Credits ${kind === 'bau' ? 'bauen' : 'starten'}?`)) return true;
        daRun(kind, b.id, btn.dataset.t).then(() => renderOverview());
        renderOverview();
        return true;
    }
    // ---------------------------------------------------------------
    // Bauabstand (v0.46): Beim Bauen eines Gebäudes (Formular auf der Hauptseite) Abstand zum nächsten eigenen
    // Gebäude desselben Typs zeigen und Kreise mit deinem Ø-Abstand auf die Karte zeichnen.
    // Maßstab = Durchschnitt der Abstände deiner Gebäude dieses Typs zum jeweils nächsten Nachbarn.
    // Nur lesen und zeichnen – baut nichts.
    // ---------------------------------------------------------------
    const SPACING_NEAR = 0.7; // unter 70 % vom Ø → zu nah
    const SPACING_FAR = 1.3;  // über 130 % vom Ø → zu weit
    // Wunschabstand je Gebäudetyp in km (vom Spieler festgelegt 26.12.2026, für alle Leitstellen: FW, RW, Polizei 5, KH 8, SEG 9, THW/BP 12, Hubschrauber 20;
    // übrige aus seinen echten Abständen abgerundet). Nicht gelistete Typen: Ø der eigenen Gebäude, abgerundet.
    const SPACING_KM = { 0: 5, 18: 5, 2: 5, 20: 5, 6: 5, 19: 5, 9: 12, 12: 9, 11: 12, 4: 8, 5: 20, 13: 20, 28: 20, 25: 2, 26: 9, 29: 10, 15: 5, 21: 10, 24: 10, 17: 10 };
    // Standort nach Gelände (Berge, Wasser): weiter weg ist gewollt → nur „zu nah“ warnen, nie „zu weit“
    const SPACING_TERRAIN = [15, 25];
    // Schulen, Leitstelle, Bereitstellungsraum, Komplexe, Verbandszellen: Abstand egal
    const SPACING_NONE = [1, 3, 7, 8, 10, 14, 16, 22, 23, 27];
    // → { km, fixed } oder null (Abstand egal / noch kein Vergleich)
    function spacingFor(type, spacing) {
        if (SPACING_NONE.includes(Number(type))) return null;
        if (SPACING_KM[type]) return { km: SPACING_KM[type], fixed: true, terrain: SPACING_TERRAIN.includes(Number(type)) };
        const avg = (spacing[type] || {}).avg;
        return avg ? { km: Math.max(1, Math.floor(avg)), fixed: false } : null;
    }

    function distKm(a, b) {
        const t = Math.PI / 180;
        const dLa = (b.latitude - a.latitude) * t;
        const dLo = (b.longitude - a.longitude) * t;
        const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.latitude * t) * Math.cos(b.latitude * t) * Math.sin(dLo / 2) ** 2;
        return 2 * 6371 * Math.asin(Math.sqrt(x));
    }

    // Ø Abstand zum nächsten Nachbarn je Gebäudetyp: { typ: { avg, n } } (avg = null bei weniger als 2 Gebäuden)
    function typeSpacing(buildings) {
        const by = {};
        for (const b of buildings || []) {
            if (!Number.isFinite(Number(b.latitude)) || !Number.isFinite(Number(b.longitude))) continue;
            (by[b.building_type] = by[b.building_type] || []).push(b);
        }
        const out = {};
        for (const [t, list] of Object.entries(by)) {
            if (list.length < 2) { out[t] = { avg: null, n: list.length }; continue; }
            const nn = list.map((a) => Math.min(...list.filter((b) => b !== a).map((b) => distKm(a, b))));
            out[t] = { avg: nn.reduce((s, x) => s + x, 0) / nn.length, n: list.length };
        }
        return out;
    }

    // Nächstes eigenes Gebäude dieses Typs zu einem Punkt: { b, d } oder null
    function nearestOfType(point, buildings, type) {
        let best = null;
        for (const b of buildings || []) {
            if (String(b.building_type) !== String(type)) continue;
            const d = distKm(point, b);
            if (!best || d < best.d) best = { b, d };
        }
        return best;
    }

    // Einordnung: { lvl: 'ok'|'warn'|'unk', text }
    function spacingVerdict(d, avg, terrain = false) {
        if (!avg) return { lvl: 'unk', text: 'noch kein Vergleich (weniger als 2 Gebäude dieses Typs)' };
        if (d < avg * SPACING_NEAR) return { lvl: 'warn', text: 'zu nah' };
        if (!terrain && d > avg * SPACING_FAR) return { lvl: 'warn', text: 'zu weit' };
        return { lvl: 'ok', text: 'passt' };
    }

    function spacingBoxHtml(point, buildings, type, typeName, spacing) {
        if (SPACING_NONE.includes(Number(type))) return statusLine('unk', `📏 Bei ${esc(typeName)} spielt der Abstand keine Rolle.`);
        const want = spacingFor(type, spacing);
        const near = nearestOfType(point, buildings, type);
        const km = (x) => x.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
        if (!near) return statusLine('unk', `📏 Dein erstes Gebäude vom Typ ${esc(typeName)} – kein Abstand zu vergleichen.`);
        const v = spacingVerdict(near.d, want && want.km, want && want.terrain);
        const range = !want ? '' : want.terrain ? ` · mindestens ${km(want.km * SPACING_NEAR)} km, weiter ist ok (Standort nach Gelände)`
            : ` · ${want.fixed ? 'Wunsch' : 'dein Ø'} ${km(want.km)} km, gut ${km(want.km * SPACING_NEAR)}–${km(want.km * SPACING_FAR)} km`;
        return statusLine(v.lvl, `📏 Nächstes Gebäude ${esc(typeName)}: <b>${esc(near.b.caption)}</b>, ${km(near.d)} km – ${esc(v.text)}${range}`);
    }

    const bauab = { list: null, ts: 0, type: null, circles: [] };
    function spacingClearCircles() {
        for (const c of bauab.circles) { try { c.remove(); } catch (e) { /* Karte weg */ } }
        bauab.circles = [];
    }
    function spacingDrawCircles(buildings, type, avg, win) {
        spacingClearCircles();
        if (!avg || !win || !win.L || !win.map || typeof win.L.circle !== 'function') return;
        for (const b of buildings) {
            if (String(b.building_type) !== String(type)) continue;
            bauab.circles.push(win.L.circle([b.latitude, b.longitude], { radius: avg * 1000, color: '#1565c0', weight: 1, opacity: 0.7, fillOpacity: 0.04, interactive: false }).addTo(win.map));
        }
    }

    async function spacingTick(doc = document, win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window) {
        const sel = doc.getElementById('building_building_type');
        const la = doc.getElementById('building_latitude');
        const lo = doc.getElementById('building_longitude');
        if (!sel || !la || !lo) {
            if (bauab.type !== null) { spacingClearCircles(); bauab.type = null; }
            return;
        }
        if (!bauab.list || Date.now() - bauab.ts > 60000) {
            bauab.ts = Date.now();
            bauab.list = await gameJson('/api/buildings').catch(() => bauab.list || []);
            bauab.spacing = typeSpacing(bauab.list);
        }
        const type = sel.value;
        // Marker direkt lesen (aktuell auch während des Ziehens), sonst die versteckten Felder des Formulars
        const mk = win && win.building_new_marker && typeof win.building_new_marker.getLatLng === 'function' ? win.building_new_marker.getLatLng() : null;
        const point = mk ? { latitude: Number(mk.lat), longitude: Number(mk.lng) } : { latitude: Number(la.value), longitude: Number(lo.value) };
        let box = doc.getElementById('lwp-bauabstand');
        if (!box) {
            box = doc.createElement('div');
            box.id = 'lwp-bauabstand';
            box.style.margin = '6px 0';
            (sel.closest('.form-group') || sel.closest('.input-group') || sel).insertAdjacentElement('afterend', box);
        }
        // Nichts verschoben, gleicher Typ, gleiche Liste → nicht alle 0,5 s neu rechnen und zeichnen
        const sig = [type, point.latitude, point.longitude, bauab.ts].join();
        if (bauab.box === box && bauab.sig === sig) return;
        bauab.box = box;
        bauab.sig = sig;
        const spacing = bauab.spacing || (bauab.spacing = typeSpacing(bauab.list));
        if (type === '' || !Number.isFinite(point.latitude) || !point.latitude) {
            box.innerHTML = statusLine('unk', '📏 Gebäudetyp wählen und Marker setzen – dann zeigt der Planer den Abstand zu deinen Gebäuden.');
        } else {
            const name = (sel.options[sel.selectedIndex] || {}).textContent || `Typ ${type}`;
            box.innerHTML = spacingBoxHtml(point, bauab.list, type, name.trim(), spacing);
        }
        if (type !== bauab.type) {
            bauab.type = type;
            const want = spacingFor(type, spacing);
            spacingDrawCircles(bauab.list, type, want && want.km, win);
        }
    }

    function initBuildSpacing() {
        let busy = false;
        setInterval(() => {
            if (busy) return;
            busy = true;
            spacingTick().catch((e) => console.error('[Wachenplaner] Bauabstand', e)).finally(() => { busy = false; });
        }, 500);
    }
    // ---------------------------------------------------------------
    // Eingebauter Katalog (Wachen, Fahrzeuge, Ausbildungen) – erzeugt von tools/katalog-bauen.js, nicht von Hand ändern.
    // Quelle: Seiten des Spiels, Stand 2026-12-25: 30 Wachentypen, 193 Fahrzeugtypen, 5 Schularten.
    // 613 Einzelwerte (v. a. Preise schon gebauter Erweiterungen, Lehrgangsdauern, nicht vorhandene Wachentypen) stammen noch
    // aus der LSSM-API (https://github.com/LSS-Manager/LSSM-V.4, CC BY-NC-SA 4.0); Liste: tools/katalog-luecken.json
    // ---------------------------------------------------------------
    const CATALOG_BUILTIN_STAND = '2026-12-25';
    const CATALOG_BUILTIN = {"buildings":{"0":{"startParkingLots":1,"caption":"Feuerwache","schoolingTypes":["Feuerwehr"],"schools":[1],"extensions":[{"caption":"Rettungsdienst","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[28,38,29,73,74,97]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Wasserrettung","credits":400000,"duration":"7 Tage","unlocksVehicleTypes":[63,64,70]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Flughafenfeuerwehr","credits":300000,"duration":"7 Tage","unlocksVehicleTypes":[75,76]},{"caption":"Großwache","credits":1000000,"duration":"7 Tage","givesParkingLots":10},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Werkfeuerwehr","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[83,84,85,86]},{"caption":"Netzersatzanlage 50","credits":100000,"duration":"5 Tage","unlocksVehicleTypes":[111,179]},{"caption":"Netzersatzanlage 200","credits":200000,"duration":"7 Tage","unlocksVehicleTypes":[113,180],"givesParkingLots":2,"parkingLotReservations":[[113],[180]]},{"caption":"Großlüfter","credits":75000,"duration":"5 Tage","unlocksVehicleTypes":[114,115,116]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Drohneneinheit","credits":150000,"duration":"5 Tage","unlocksVehicleTypes":[126,128,129],"givesParkingLots":1,"parkingLotReservations":[[126,128,129]]},{"caption":"Verpflegungsdienst","credits":200000,"duration":"5 Tage","unlocksVehicleTypes":[139,141,142,138,140],"givesParkingLots":2,"parkingLotReservations":[[139,141,138,140],[139,141,138,140]]},{"caption":"Anhänger-Stellplatz","credits":75000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[111,115,141,70,143,168,186,191]]},{"caption":"Anhänger-Stellplatz","credits":75000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[111,115,141,70,143,168,186,191]]},{"caption":"Anhänger-Stellplatz","credits":75000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[111,115,141,70,143,168,186,191]]},{"caption":"Anhänger-Stellplatz","credits":75000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[111,115,141,70,143,168,186,191]]},{"caption":"Anhänger-Stellplatz","credits":75000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[111,115,141,70,143,168,186,191]]},{"caption":"Bahnrettung","credits":125000,"duration":"5 Tage","unlocksVehicleTypes":[162,163,164],"givesParkingLots":1,"parkingLotReservations":[[162,163]]},{"caption":"Abrollbehälter-Stellplatz","credits":150000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":150000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Abrollbehälter-Stellplatz","credits":150000,"duration":"7 Tage","unlocksVehicleTypes":[46,47,48,49,54,62,71,77,78,108,116,117,119,142,169,170],"givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164,169,170,179,180,192]]},{"caption":"Tierrettung","credits":100000,"duration":"3 Tage","unlocksVehicleTypes":[185,186],"givesParkingLots":1,"parkingLotReservations":[[185,186,104,105,106,107,108,11]]},{"caption":"Wald- und Vegetationsbrandbekämpfung","credits":200000,"duration":"5 Tage","unlocksVehicleTypes":[187,188,189,190,191,192],"givesParkingLots":4,"parkingLotReservations":[[187,188,189,190,191,104,105,106,107,46,11],[187,188,189,190,191,104,105,106,107,46,11],[187,188,189,190,191,104,105,106,107,46,11],[187,188,189,190,191,104,105,106,107,46,11]]}],"levelPrices":{"credits":[10000,50000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000]},"maxLevel":19},"1":{"startClassrooms":1,"caption":"Feuerwehrschule","school":"Feuerwehr","extensions":[{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"}],"levelPrices":{"credits":[]},"maxLevel":0},"2":{"startParkingLots":1,"caption":"Rettungswache","schoolingTypes":["Rettungsdienst"],"schools":[3],"extensions":[{"caption":"Großwache","credits":1000000,"duration":"7 Tage","givesParkingLots":10}],"levelPrices":{"credits":[10000,50000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000]},"maxLevel":14},"3":{"startClassrooms":1,"caption":"Rettungsschule","school":"Rettungsdienst","extensions":[{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"}],"levelPrices":{"credits":[]},"maxLevel":0},"4":{"caption":"Krankenhaus","extensions":[{"credits":10000,"duration":"7 Tage","caption":"Allgemeine Innere"},{"credits":10000,"duration":"7 Tage","caption":"Allgemeine Chirurgie"},{"credits":70000,"duration":"7 Tage","caption":"Gynäkologie"},{"credits":70000,"duration":"7 Tage","caption":"Urologie"},{"credits":70000,"duration":"7 Tage","caption":"Unfallchirurgie"},{"credits":70000,"duration":"7 Tage","caption":"Neurologie"},{"credits":70000,"duration":"7 Tage","caption":"Neurochirurgie"},{"credits":70000,"duration":"7 Tage","caption":"Kardiologie"},{"credits":70000,"duration":"7 Tage","caption":"Kardiochirurgie"},{"caption":"Großkrankenhaus","credits":200000,"duration":"7 Tage"}],"levelPrices":{"credits":[19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000,19000]},"maxLevel":20},"5":{"startParkingLots":1,"caption":"Rettungshubschrauber-Station","schoolingTypes":["Rettungsdienst"],"schools":[3],"extensions":[{"credits":200000,"duration":"3 Tage","caption":"Windenrettung","unlocksVehicleTypes":[157]}],"maxLevel":-1,"levelPrices":{"credits":[1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000]}},"6":{"startParkingLots":1,"caption":"Polizeiwache","schoolingTypes":["Polizei"],"schools":[8],"extensions":[{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":100000,"duration":"5 Tage","caption":"Diensthundestaffel","unlocksVehicleTypes":[94],"givesParkingLots":1,"parkingLotReservations":[[94]]},{"credits":100000,"duration":"7 Tage","caption":"Kriminalpolizei","unlocksVehicleTypes":[98]},{"credits":200000,"duration":"7 Tage","caption":"Dienstgruppenleitung","unlocksVehicleTypes":[103],"givesParkingLots":1,"parkingLotReservations":[[103]]},{"credits":75000,"duration":"2 Tage","caption":"Motorradstaffel","unlocksVehicleTypes":[95],"givesParkingLots":2,"parkingLotReservations":[[95],[95]]},{"caption":"Großwache","credits":1000000,"duration":"7 Tage","givesParkingLots":10},{"caption":"Großgewahrsam","credits":200000,"duration":"7 Tage","unlocksVehicleTypes":[52],"givesParkingLots":1,"parkingLotReservations":[[52]]},{"caption":"Autobahnpolizei","credits":75000,"duration":"2 Tage","unlocksVehicleTypes":[184],"givesParkingLots":2,"parkingLotReservations":[[184],[184]]}],"levelPrices":{"credits":[10000,50000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000]},"maxLevel":14},"7":{"caption":"Leitstelle","isDispatchCenter":true,"extensions":[],"levelPrices":{"credits":[]},"maxLevel":0},"8":{"startClassrooms":1,"caption":"Polizeischule","school":"Polizei","extensions":[{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"}],"levelPrices":{"credits":[]},"maxLevel":0},"9":{"startParkingLots":1,"caption":"THW","schoolingTypes":["THW"],"schools":[10],"extensions":[{"credits":25000,"duration":"7 Tage","caption":"1. Technischer Zug: Fachgruppe Notversorgung/Notinstandsetzung","unlocksVehicleTypes":[41,110],"givesParkingLots":2,"parkingLotReservations":[[41],[110]]},{"credits":25000,"duration":"7 Tage","caption":"1. Technischer Zug: Zugtrupp","unlocksVehicleTypes":[40],"givesParkingLots":1,"parkingLotReservations":[[40]]},{"credits":25000,"duration":"7 Tage","caption":"Fachgruppe Räumen","unlocksVehicleTypes":[42,43,44,45],"givesParkingLots":4,"parkingLotReservations":[[42],[43],[44],[45]]},{"credits":500000,"duration":"7 Tage","caption":"Fachgruppe Wassergefahren","unlocksVehicleTypes":[69,65,66,67,68],"givesParkingLots":5,"parkingLotReservations":[[69],[65],[66],[67],[68]]},{"credits":25000,"duration":"7 Tage","caption":"2. Technischer Zug - Bergungsgruppe","unlocksVehicleTypes":[39],"givesParkingLots":1,"parkingLotReservations":[[39]]},{"credits":25000,"duration":"7 Tage","caption":"2. Technischer Zug: Fachgruppe Notversorgung/Notinstandsetzung","unlocksVehicleTypes":[41,110],"givesParkingLots":2,"parkingLotReservations":[[41],[110]]},{"credits":25000,"duration":"7 Tage","caption":"2. Technischer Zug: Zugtrupp","unlocksVehicleTypes":[40],"givesParkingLots":1,"parkingLotReservations":[[40]]},{"credits":450000,"duration":"7 Tage","caption":"Fachgruppe Ortung","unlocksVehicleTypes":[93,92],"givesParkingLots":4,"parkingLotReservations":[[93],[93],[92],[92]]},{"credits":200000,"duration":"7 Tage","caption":"Fachgruppe Wasserschaden/Pumpen","unlocksVehicleTypes":[123,100,101,102],"givesParkingLots":4,"parkingLotReservations":[[123],[100],[101],[102]]},{"credits":200000,"duration":"7 Tage","caption":"Fachgruppe Schwere Bergung","unlocksVehicleTypes":[109],"givesParkingLots":1,"parkingLotReservations":[[109]]},{"credits":200000,"duration":"7 Tage","caption":"Fachgruppe Elektroversorgung","unlocksVehicleTypes":[122,112],"givesParkingLots":2,"parkingLotReservations":[[122],[112]]},{"credits":50000,"duration":"3 Tage","caption":"Ortsverbands-Mannschaftstransportwagen","unlocksVehicleTypes":[124],"givesParkingLots":2,"parkingLotReservations":[[124],[124]]},{"credits":50000,"duration":"5 Tage","caption":"Trupp Unbemannte Luftfahrtsysteme","unlocksVehicleTypes":[125],"givesParkingLots":1,"parkingLotReservations":[[125]]},{"credits":300000,"duration":"7 Tage","caption":"Fachzug Führung und Kommunikation","unlocksVehicleTypes":[144,145,146,147,148],"givesParkingLots":5,"parkingLotReservations":[[144],[145],[146],[147],[148]]},{"credits":50000,"duration":"7 Tage","caption":"Fachgruppe Logistik-Verpflegung","unlocksVehicleTypes":[177,176,178],"givesParkingLots":3,"parkingLotReservations":[[177],[176],[178]]},{"credits":50000,"duration":"7 Tage","caption":"Fachgruppe Brückenbau","unlocksVehicleTypes":[181,182,183],"givesParkingLots":3,"parkingLotReservations":[[181],[182],[183]]}],"levelPrices":{"credits":[]},"maxLevel":0},"10":{"startClassrooms":1,"caption":"THW Bundesschule","school":"THW","extensions":[{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"}],"levelPrices":{"credits":[]},"maxLevel":0},"11":{"startParkingLots":4,"caption":"Bereitschaftspolizei","schoolingTypes":["Polizei"],"schools":[8],"extensions":[{"credits":25000,"duration":"3 Tage","caption":"2. Zug der 1. Hundertschaft","unlocksVehicleTypes":[50,35],"givesParkingLots":4,"parkingLotReservations":[[50],[50],[50],[35]]},{"credits":25000,"duration":"3 Tage","caption":"3. Zug der 1. Hundertschaft","unlocksVehicleTypes":[50,35,51],"givesParkingLots":5,"parkingLotReservations":[[50],[50],[50],[35],[51]]},{"credits":25000,"duration":"3 Tage","caption":"Sonderfahrzeug: Gefangenenkraftwagen","unlocksVehicleTypes":[52],"givesParkingLots":1,"parkingLotReservations":[[52]]},{"credits":25000,"duration":"3 Tage","caption":"Technischer Zug: Wasserwerfer","unlocksVehicleTypes":[35,72],"givesParkingLots":4,"parkingLotReservations":[[35],[72],[72],[72]]},{"credits":100000,"duration":"7 Tage","caption":"SEK: 1. Zug","unlocksVehicleTypes":[51,79,80],"givesParkingLots":5,"parkingLotReservations":[[51],[79],[79],[79],[80]]},{"credits":100000,"duration":"7 Tage","caption":"SEK: 2. Zug","unlocksVehicleTypes":[51,79,80],"givesParkingLots":5,"parkingLotReservations":[[51],[79],[79],[79],[80]]},{"credits":100000,"duration":"7 Tage","caption":"MEK: 1. Zug","unlocksVehicleTypes":[51,81,82],"givesParkingLots":5,"parkingLotReservations":[[51],[81],[81],[81],[82]]},{"credits":100000,"duration":"7 Tage","caption":"MEK: 2. Zug","unlocksVehicleTypes":[51,81,82],"givesParkingLots":5,"parkingLotReservations":[[51],[81],[81],[81],[82]]},{"credits":100000,"duration":"5 Tage","caption":"Diensthundestaffel","unlocksVehicleTypes":[94],"givesParkingLots":3,"parkingLotReservations":[[94],[94],[94]]},{"credits":300000,"duration":"5 Tage","caption":"Reiterstaffel","unlocksVehicleTypes":[134,135,137,136],"givesParkingLots":6,"parkingLotReservations":[[134,135,136],[134,135,136],[134,135,136],[137],[137],[137]]},{"credits":100000,"duration":"5 Tage","caption":"Sonderfahrzeug: Lautsprecherkraftwagen","unlocksVehicleTypes":[165],"givesParkingLots":1,"parkingLotReservations":[[165]]}],"levelPrices":{"credits":[]},"maxLevel":0},"12":{"startParkingLots":1,"caption":"Schnelleinsatzgruppe (SEG)","schoolingTypes":["Rettungsdienst"],"schools":[3],"extensions":[{"credits":25000,"duration":"3 Tage","unlocksVehicleTypes":[59],"caption":"Führung","givesParkingLots":1,"parkingLotReservations":[[59]]},{"credits":25500,"duration":"3 Tage","unlocksVehicleTypes":[28,58,60],"caption":"Sanitätsdienst","givesParkingLots":4,"parkingLotReservations":[[58],[58],[28],[60]]},{"credits":500000,"duration":"7 Tage","unlocksVehicleTypes":[63,64,70],"caption":"Wasserrettung","givesParkingLots":3,"parkingLotReservations":[[64],[70],[63]]},{"credits":350000,"duration":"7 tage","unlocksVehicleTypes":[91],"caption":"Rettungshundestaffel","givesParkingLots":2,"parkingLotReservations":[[91],[91]]},{"credits":50000,"duration":"5 Tage","caption":"SEG Drohne","unlocksVehicleTypes":[127],"givesParkingLots":1,"parkingLotReservations":[[127]]},{"credits":200000,"duration":"5 Tage","caption":"Betreuungs- und Verpflegungsdienst","unlocksVehicleTypes":[130,131,132,133],"givesParkingLots":10,"parkingLotReservations":[[130,131,132,133],[130,131,132,133],[130,131,132,133],[130,131,132,133],[130,131,132,133],[130,131,132,133],[130,131,132,133],[133],[133],[133]]},{"credits":200000,"duration":"5 Tage","caption":"Technik und Sicherheit","unlocksVehicleTypes":[171,173,172,174,175],"givesParkingLots":6,"parkingLotReservations":[[171,173,172,174,175],[171,173,172,174,175],[171,173,172,174,175],[171,173,172,174,175],[171,173,172,174,175],[171,173,172,174,175]]}],"levelPrices":{"credits":[]},"maxLevel":0},"13":{"startParkingLots":1,"caption":"Polizeihubschrauberstation","schoolingTypes":["Polizei"],"schools":[8],"extensions":[{"credits":200000,"duration":"3 Tage","givesParkingLots":1,"givesParkingLotsPerLevel":1,"parkingLotReservations":[[96]],"caption":"Außenlastbehälter","unlocksVehicleTypes":[96]},{"credits":200000,"duration":"3 Tage","caption":"Windenrettung","unlocksVehicleTypes":[156]}],"maxLevel":-1,"levelPrices":{"credits":[1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000,1000000]}},"14":{"caption":"Bereitstellungsraum","isStagingArea":true,"extensions":[],"levelPrices":{"credits":[]},"maxLevel":0},"15":{"maxLevel":5,"levelPrices":{"credits":[10000,50000,100000,100000,100000]},"startParkingLots":1,"caption":"Wasserrettung","schoolingTypes":["Rettungsdienst"],"schools":[3],"extensions":[]},"16":{"caption":"Verbandszellen","extensions":[{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Großgewahrsam","credits":200000,"duration":"7 Tage"}],"levelPrices":{"credits":[]},"maxLevel":0},"17":{"startParkingLots":0,"caption":"Polizei-Sondereinheiten","schoolingTypes":["Polizei"],"schools":[8],"extensions":[{"caption":"SEK: 1. Zug","credits":100000,"duration":"7 Tage","givesParkingLots":5,"parkingLotReservations":[[51],[79],[79],[79],[80]],"unlocksVehicleTypes":[51,79,80]},{"caption":"SEK: 2. Zug","credits":100000,"duration":"7 Tage","givesParkingLots":5,"parkingLotReservations":[[51],[79],[79],[79],[80]],"unlocksVehicleTypes":[51,79,80]},{"caption":"MEK: 1. Zug","credits":100000,"duration":"7 Tage","givesParkingLots":5,"parkingLotReservations":[[51],[81],[81],[81],[82]],"unlocksVehicleTypes":[51,81,82]},{"caption":"MEK: 2. Zug","credits":100000,"duration":"7 Tage","givesParkingLots":5,"parkingLotReservations":[[51],[81],[81],[81],[82]],"unlocksVehicleTypes":[51,81,82]},{"caption":"Diensthundestaffel","credits":100000,"duration":"5 Tage","givesParkingLots":3,"parkingLotReservations":[[94],[94],[94]],"unlocksVehicleTypes":[94]}],"levelPrices":{"credits":[]},"maxLevel":0},"18":{"maxLevel":5,"levelPrices":{"credits":[10000,50000,100000,100000,100000]},"startParkingLots":1,"caption":"Feuerwache (Kleinwache)","schoolingTypes":["Feuerwehr"],"schools":[1],"extensions":[{"caption":"Rettungsdienst","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[28,29,38,73,74,97]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164]],"unlocksVehicleTypes":[47,48,49,54,62,71,77,78,108,116,117,119]},{"caption":"Abrollbehälter-Stellplatz","credits":100000,"duration":"7 Tage","givesParkingLots":1,"parkingLotReservations":[[47,48,49,54,62,71,77,78,108,116,117,119,142,164]],"unlocksVehicleTypes":[47,48,49,54,62,71,77,78,108,116,117,119]},null,null,null,{"caption":"Wasserrettung","credits":400000,"duration":"7 Tage","unlocksVehicleTypes":[64,63,70]},null,{"caption":"Flughafenfeuerwehr","credits":300000,"duration":"7 Tage","unlocksVehicleTypes":[75,76]},null,null,null,null,{"caption":"Werkfeuerwehr","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[83,84,85,86]},{"caption":"Netzersatzanlage 50","credits":100000,"duration":"5 Tage","unlocksVehicleTypes":[111]},null,{"caption":"Großlüfter","credits":75000,"duration":"5 Tage","unlocksVehicleTypes":[114,115,116]},null,{"caption":"Drohneneinheit","credits":150000,"duration":"5 Tage","givesParkingLots":1,"parkingLotReservations":[[126,128]],"unlocksVehicleTypes":[126,128]},{"caption":"Verpflegungsdienst","credits":200000,"duration":"5 Tage","givesParkingLots":2,"parkingLotReservations":[[138,139,140,141],[138,139,140,141]],"unlocksVehicleTypes":[138,139,140,141,142]},{"caption":"Anhänger-Stellplatz","credits":75000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[70,111,115,141,143,168,186,191]]},{"caption":"Anhänger-Stellplatz","credits":75000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[70,111,115,141,143,168,186,191]]},null,null,null,{"caption":"Bahnrettung","credits":150000,"duration":"5 Tage","givesParkingLots":1,"parkingLotReservations":[[162,163]],"unlocksVehicleTypes":[162,163,164]},null,null,null,{"caption":"Tierrettung","credits":100000,"duration":"3 Tage","givesParkingLots":1,"parkingLotReservations":[[11,104,105,106,107,108,185,186]],"unlocksVehicleTypes":[185,186]},{"caption":"Wald- und Vegetationsbrandbekämpfung","credits":200000,"duration":"5 Tage","givesParkingLots":4,"parkingLotReservations":[[187,188,189,190,191,192,11,104,105,106,107,46]],"unlocksVehicleTypes":[187,188,189,190,191,192]}]},"19":{"maxLevel":5,"levelPrices":{"credits":[10000,50000,100000,100000,100000]},"startParkingLots":1,"caption":"Polizeiwache (Kleinwache)","schoolingTypes":["Polizei"],"schools":[8],"extensions":[{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},null,null,null,null,null,null,null,null,{"caption":"Diensthundestaffel","credits":100000,"duration":"5 Tage","givesParkingLots":1,"parkingLotReservations":[[94]],"unlocksVehicleTypes":[94]},{"caption":"Kriminalpolizei","credits":100000,"duration":"7 Tage","unlocksVehicleTypes":[98]},{"caption":"Dienstgruppenleitung","credits":200000,"duration":"7 Tage","givesParkingLots":1,"parkingLotReservations":[[103]],"unlocksVehicleTypes":[103]},{"caption":"Motorradstaffel","credits":75000,"duration":"2 Tage","givesParkingLots":2,"parkingLotReservations":[[95],[95]],"unlocksVehicleTypes":[95]},{"caption":"Autobahnpolizei","credits":75000,"duration":"2 Tage","givesParkingLots":2,"parkingLotReservations":[[184],[184]],"unlocksVehicleTypes":[184]}]},"20":{"maxLevel":5,"levelPrices":{"credits":[10000,50000,100000,100000,100000]},"startParkingLots":1,"caption":"Rettungswache (Kleinwache)","schoolingTypes":["Rettungsdienst"],"schools":[3],"extensions":[]},"21":{"maxLevel":5,"levelPrices":{"credits":[10000,50000,100000,100000,100000]},"startParkingLots":2,"caption":"Rettungshundestaffel","schoolingTypes":["Rettungsdienst"],"schools":[3],"extensions":[]},"22":{"caption":"Großer Komplex","maxLevel":5,"startParkingLots":0,"schools":[],"schoolingTypes":[],"extensions":[],"levelPrices":{"credits":[]}},"23":{"caption":"Kleiner Komplex","maxLevel":5,"startParkingLots":0,"schools":[],"schoolingTypes":[],"extensions":[],"levelPrices":{"credits":[]}},"24":{"startParkingLots":6,"caption":"Reiterstaffel","schoolingTypes":["Polizei"],"schools":[8],"extensions":[{"caption":"Reiterstaffel","credits":300000,"duration":"5 Tage","givesParkingLots":6,"parkingLotReservations":[[134,135,136],[134,135,136],[134,135,136],[137],[137],[137]]},{"caption":"Reiterstaffel","credits":300000,"duration":"5 Tage","givesParkingLots":6,"parkingLotReservations":[[134,135,136],[134,135,136],[134,135,136],[137],[137],[137]]},{"caption":"Reiterstaffel","credits":300000,"duration":"5 Tage","givesParkingLots":6,"parkingLotReservations":[[134,135,136],[134,135,136],[134,135,136],[137],[137],[137]]},{"caption":"Reiterstaffel","credits":300000,"duration":"5 Tage","givesParkingLots":6,"parkingLotReservations":[[134,135,136],[134,135,136],[134,135,136],[137],[137],[137]]},{"caption":"Reiterstaffel","credits":300000,"duration":"5 Tage","givesParkingLots":6,"parkingLotReservations":[[134,135,136],[134,135,136],[134,135,136],[137],[137],[137]]},{"caption":"Reiterstaffel","credits":300000,"duration":"5 Tage","givesParkingLots":6,"parkingLotReservations":[[134,135,136],[134,135,136],[134,135,136],[137],[137],[137]]}],"levelPrices":{"credits":[]},"maxLevel":0},"25":{"startParkingLots":1,"caption":"Bergrettungswache","schoolingTypes":["Rettungsdienst"],"schools":[3],"extensions":[{"credits":50000,"duration":"5 Tage","caption":"Höhenrettung","unlocksVehicleTypes":[158,155],"givesParkingLots":2,"parkingLotReservations":[[158,155],[158,155]]},{"credits":75000,"duration":"5 Tage","caption":"Drohneneinheit"},{"credits":350000,"duration":"5 tage","caption":"Rettungshundestaffel","unlocksVehicleTypes":[153],"givesParkingLots":2,"parkingLotReservations":[[153],[153]]},{"credits":100000,"duration":"7 Tage","caption":"Rettungsdienst","unlocksVehicleTypes":[28,38,29,73,74,97]}],"levelPrices":{"credits":[10000,50000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000,100000]},"maxLevel":14},"26":{"maxLevel":4,"levelPrices":{"credits":[10000,50000,100000,100000]},"startParkingLots":1,"caption":"Seenotrettungswache","schoolingTypes":["Wasserrettung"],"schools":[27],"extensions":[]},"27":{"startClassrooms":1,"caption":"Schule für Seefahrt und Seenotrettung","school":"Wasserrettung","extensions":[{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"},{"credits":400000,"duration":"7 Tage","caption":"Weiterer Klassenraum"}],"levelPrices":{"credits":[]},"maxLevel":0},"28":{"startParkingLots":1,"caption":"Hubschrauberstation (Seenotrettung)","schoolingTypes":["Wasserrettung"],"schools":[27],"extensions":[],"levelPrices":{"credits":[]},"maxLevel":0},"29":{"startParkingLots":1,"caption":"Autobahnpolizei","schoolingTypes":["Polizei"],"schools":[8],"extensions":[{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"caption":"Zelle","credits":25000,"duration":"7 Tage"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"},{"credits":25000,"duration":"7 Tage","caption":"Zelle"}],"levelPrices":{"credits":[10000,50000,100000,100000,100000,100000,100000,100000,100000]},"maxLevel":9}},"vehicles":{"0":{"caption":"LF 20","credits":5000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":2000,"pumpCapacity":2000,"foamTank":150,"canBeRefit":true},"1":{"caption":"LF 10","credits":5000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":1200,"pumpCapacity":1000,"foamTank":150,"canBeRefit":true},"2":{"caption":"DLK 23","credits":10000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"3":{"caption":"ELW 1","credits":10000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"4":{"caption":"RW","credits":12180,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"5":{"caption":"GW-A","credits":11680,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"6":{"caption":"LF 8/6","credits":5000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":600,"pumpCapacity":800,"foamTank":150,"canBeRefit":true},"7":{"caption":"LF 20/16","credits":5000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":1600,"pumpCapacity":2000,"foamTank":150,"canBeRefit":true},"8":{"caption":"LF 10/6","credits":5000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":600,"pumpCapacity":1000,"foamTank":150,"canBeRefit":true},"9":{"caption":"LF 16-TS","credits":5000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"pumpCapacity":1600,"foamTank":150,"canBeRefit":true},"10":{"caption":"GW-Öl","credits":12000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"11":{"caption":"GW-L2-Wasser","credits":17300,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"12":{"caption":"GW-Messtechnik","credits":18300,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"gw_messtechnik":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"13":{"caption":"SW 1000","credits":17300,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"14":{"caption":"SW 2000","credits":17300,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6},"15":{"caption":"SW 2000-Tr","credits":17300,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"16":{"caption":"SW-KatS","credits":17300,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"17":{"caption":"TLF 2000","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":2000,"pumpCapacity":1000,"foamTank":150,"canBeRefit":true},"18":{"caption":"TLF 3000","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":3000,"pumpCapacity":2000,"foamTank":150,"canBeRefit":true},"19":{"caption":"TLF 8/8","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":800,"pumpCapacity":800,"foamTank":150,"canBeRefit":true},"20":{"caption":"TLF 8/18","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":1800,"pumpCapacity":800,"foamTank":150,"canBeRefit":true},"21":{"caption":"TLF 16/24-Tr","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":2400,"pumpCapacity":1600,"foamTank":150,"canBeRefit":true},"22":{"caption":"TLF 16/25","credits":5000,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6,"waterTank":2400,"pumpCapacity":1600,"foamTank":750,"canBeRefit":true},"23":{"caption":"TLF 16/45","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":4500,"pumpCapacity":1600,"foamTank":750,"canBeRefit":true},"24":{"caption":"TLF 20/40","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":4000,"pumpCapacity":2000,"foamTank":150,"canBeRefit":true},"25":{"caption":"TLF 20/40-SL","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":4000,"pumpCapacity":2000,"foamTank":750,"canBeRefit":true},"26":{"caption":"TLF 16","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":1800,"pumpCapacity":1600,"foamTank":150,"canBeRefit":true},"27":{"caption":"GW-Gefahrgut","credits":19200,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"gw_gefahrgut":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"28":{"caption":"RTW","credits":5000,"staff":{"min":1,"max":2},"possibleBuildings":[0,2,12,25,18,20],"minPersonnel":1,"maxPersonnel":2},"29":{"caption":"NEF","credits":20000,"staff":{"min":1,"max":2,"training":{"Feuerwehr":{"notarzt":{"all":true}},"Rettungsdienst":{"notarzt":{"all":true}}}},"possibleBuildings":[0,2,25,18,20],"minPersonnel":1,"maxPersonnel":2},"30":{"caption":"HLF 20","credits":20000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":1600,"pumpCapacity":2000,"foamTank":150,"canBeRefit":true},"31":{"caption":"RTH","credits":300000,"staff":{"min":1,"max":2,"training":{"Rettungsdienst":{"notarzt":{"min":1}}}},"possibleBuildings":[5],"minPersonnel":1,"maxPersonnel":2},"32":{"caption":"FuStW","credits":5000,"staff":{"min":1,"max":2},"possibleBuildings":[6,19],"minPersonnel":1,"maxPersonnel":2},"33":{"caption":"GW-Höhenrettung","credits":19500,"staff":{"min":1,"max":9,"training":{"Feuerwehr":{"gw_hoehenrettung":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9},"34":{"caption":"ELW 2","credits":25500,"staff":{"min":1,"max":6,"training":{"Feuerwehr":{"elw2":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6},"35":{"caption":"leBefKw","credits":10000,"staff":{"min":1,"max":3,"training":{"Polizei":{"police_einsatzleiter":{"all":true}}}},"possibleBuildings":[11],"minPersonnel":1,"maxPersonnel":3},"36":{"caption":"MTW","credits":2500,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9},"37":{"caption":"TSF-W","credits":5000,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6,"waterTank":500,"pumpCapacity":1000,"foamTank":150,"canBeRefit":true},"38":{"caption":"KTW","credits":5000,"staff":{"min":1,"max":2},"possibleBuildings":[0,2,25,18,20],"minPersonnel":1,"maxPersonnel":2},"39":{"caption":"GKW","credits":13000,"staff":{"min":1,"max":9},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":9},"40":{"caption":"MTW-TZ","credits":2500,"staff":{"min":1,"max":4,"training":{"THW":{"thw_zugtrupp":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":4},"41":{"caption":"MzGW (FGr N)","credits":15000,"staff":{"min":1,"max":9},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":9},"42":{"caption":"LKW K 9","credits":15000,"staff":{"min":1,"max":3,"training":{"THW":{"thw_raumen":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":3},"43":{"caption":"BRmG R","credits":15000,"staff":{"min":0,"max":0},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[42]},"44":{"caption":"Anh DLE","credits":10000,"staff":{"min":0,"max":0},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[39,41,45]},"45":{"caption":"MLW 5","credits":2500,"staff":{"min":1,"max":6,"training":{"THW":{"thw_raumen":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":6},"46":{"caption":"WLF","credits":5000,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"wechsellader":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"47":{"caption":"AB-Rüst","credits":6000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"48":{"caption":"AB-Atemschutz","credits":6000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"49":{"caption":"AB-Öl","credits":6000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"50":{"caption":"GruKw","credits":10000,"staff":{"min":1,"max":9},"possibleBuildings":[11],"minPersonnel":1,"maxPersonnel":9},"51":{"caption":"FüKW (Polizei)","credits":17500,"staff":{"min":1,"max":3,"training":{"Polizei":{"police_fukw":{"all":true}}}},"possibleBuildings":[11,17],"minPersonnel":1,"maxPersonnel":3},"52":{"caption":"GefKw","credits":13000,"staff":{"min":1,"max":2},"possibleBuildings":[6,11],"minPersonnel":1,"maxPersonnel":2},"53":{"caption":"Dekon-P","credits":23100,"staff":{"min":1,"max":6,"training":{"Feuerwehr":{"dekon_p":{"min":0}}},"trainingAtScene":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6},"54":{"caption":"AB-Dekon-P","credits":6000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"dekon_p":{"all":true}}},"trainingAtScene":6},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"55":{"caption":"KdoW-LNA","credits":20000,"staff":{"min":1,"max":1,"training":{"Rettungsdienst":{"lna":{"all":true}}}},"possibleBuildings":[2,20],"minPersonnel":1,"maxPersonnel":1},"56":{"caption":"KdoW-OrgL","credits":20000,"staff":{"min":1,"max":1,"training":{"Rettungsdienst":{"orgl":{"all":true}}}},"possibleBuildings":[2,20],"minPersonnel":1,"maxPersonnel":1},"57":{"caption":"FwK","credits":30000,"staff":{"min":1,"max":2,"training":{"Feuerwehr":{"fwk":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":2},"58":{"caption":"KTW Typ B","credits":5000,"staff":{"min":1,"max":2},"possibleBuildings":[12],"minPersonnel":1,"maxPersonnel":2},"59":{"caption":"ELW 1 (SEG)","credits":5000,"staff":{"min":1,"max":2,"training":{"Rettungsdienst":{"seg_elw":{"all":true}}}},"possibleBuildings":[12],"minPersonnel":1,"maxPersonnel":2},"60":{"caption":"GW-San","credits":10000,"staff":{"min":6,"max":6,"training":{"Rettungsdienst":{"seg_gw_san":{"all":true}}}},"possibleBuildings":[12],"minPersonnel":6,"maxPersonnel":6},"61":{"caption":"Polizeihubschrauber","credits":300000,"staff":{"min":1,"max":3,"training":{"Polizei":{"polizeihubschrauber":{"all":true}}}},"possibleBuildings":[13],"minPersonnel":1,"maxPersonnel":3},"62":{"caption":"AB-Schlauch","credits":6000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"63":{"caption":"GW-Taucher","credits":10000,"staff":{"min":2,"max":2,"training":{"Feuerwehr":{"gw_taucher":{"all":true}},"Rettungsdienst":{"gw_taucher":{"all":true}}}},"possibleBuildings":[0,12,15,18],"minPersonnel":2,"maxPersonnel":2},"64":{"caption":"GW-Wasserrettung","credits":10000,"staff":{"min":1,"max":6,"training":{"Feuerwehr":{"gw_wasserrettung":{"all":true}},"Rettungsdienst":{"gw_wasserrettung":{"all":true}}}},"possibleBuildings":[0,12,15,18],"minPersonnel":1,"maxPersonnel":6},"65":{"caption":"LKW 7 Lkr 19 tm","credits":15000,"staff":{"min":1,"max":2},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":2},"66":{"caption":"Anh MzB","credits":6000,"staff":{"min":0,"max":0,"training":{"THW":{"gw_wasserrettung":{"all":true}}},"trainingAtScene":4},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[65]},"67":{"caption":"Anh SchlB","credits":6000,"staff":{"min":0,"max":0,"training":{"THW":{"gw_wasserrettung":{"all":true}}},"trainingAtScene":4},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[65]},"68":{"caption":"Anh MzAB","credits":6000,"staff":{"min":0,"max":0,"training":{"THW":{"gw_wasserrettung":{"all":true}}},"trainingAtScene":4},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[65]},"69":{"caption":"Tauchkraftwagen","credits":10000,"staff":{"min":1,"max":2,"training":{"THW":{"gw_taucher":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":2},"70":{"caption":"MZB","credits":6000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"gw_wasserrettung":{"all":true}},"Rettungsdienst":{"gw_wasserrettung":{"all":true}}},"trainingAtScene":4},"possibleBuildings":[0,12,15,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[63,64]},"71":{"caption":"AB-MZB","credits":6000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"gw_wasserrettung":{"all":true}}},"trainingAtScene":4},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"72":{"caption":"WaWe 10","credits":32000,"staff":{"min":5,"max":5,"training":{"Polizei":{"police_wasserwerfer":{"all":true}}}},"possibleBuildings":[11],"minPersonnel":5,"maxPersonnel":5},"73":{"caption":"GRTW","credits":25000,"staff":{"min":6,"max":6,"training":{"Feuerwehr":{"notarzt":{"min":1}},"Rettungsdienst":{"notarzt":{"min":1}}}},"possibleBuildings":[0,2,25,18,20],"minPersonnel":6,"maxPersonnel":6},"74":{"caption":"NAW","credits":25000,"staff":{"min":3,"max":3,"training":{"Feuerwehr":{"notarzt":{"min":1}},"Rettungsdienst":{"notarzt":{"min":1}}}},"possibleBuildings":[0,2,25,18,20],"minPersonnel":3,"maxPersonnel":3},"75":{"caption":"FLF","credits":80000,"staff":{"min":2,"max":3,"training":{"Feuerwehr":{"arff":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":2,"maxPersonnel":3,"waterTank":12000,"foamTank":1500,"canBeRefit":true},"76":{"caption":"Rettungstreppe","credits":20000,"staff":{"min":2,"max":2,"training":{"Feuerwehr":{"rettungstreppe":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":2,"maxPersonnel":2},"77":{"caption":"AB-Gefahrgut","credits":6000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"gw_gefahrgut":{"all":true}}},"trainingAtScene":1},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"78":{"caption":"AB-Einsatzleitung","credits":6000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"elw2":{"all":true}}},"trainingAtScene":1},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"79":{"caption":"SEK - ZF","credits":10000,"staff":{"min":3,"max":4,"training":{"Polizei":{"police_sek":{"all":true}}}},"possibleBuildings":[11,17],"minPersonnel":3,"maxPersonnel":4},"80":{"caption":"SEK - MTF","credits":10000,"staff":{"min":9,"max":9,"training":{"Polizei":{"police_sek":{"all":true}}}},"possibleBuildings":[11,17],"minPersonnel":9,"maxPersonnel":9},"81":{"caption":"MEK - ZF","credits":10000,"staff":{"min":3,"max":4,"training":{"Polizei":{"police_mek":{"all":true}}}},"possibleBuildings":[11,17],"minPersonnel":3,"maxPersonnel":4},"82":{"caption":"MEK - MTF","credits":10000,"staff":{"min":9,"max":9,"training":{"Polizei":{"police_mek":{"all":true}}}},"possibleBuildings":[11,17],"minPersonnel":9,"maxPersonnel":9},"83":{"caption":"GW-Werkfeuerwehr","credits":15000,"staff":{"min":1,"max":9,"training":{"Feuerwehr":{"werkfeuerwehr":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9},"84":{"caption":"ULF mit Löscharm","credits":20000,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"werkfeuerwehr":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":5000,"foamTank":3000,"canBeRefit":true},"85":{"caption":"TM 50","credits":20000,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"werkfeuerwehr":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"86":{"caption":"Turbolöscher","credits":12500,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"werkfeuerwehr":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"87":{"caption":"TLF 4000","credits":5000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":4000,"pumpCapacity":2000,"foamTank":500},"88":{"caption":"KLF","credits":5000,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6,"waterTank":500,"pumpCapacity":1000,"foamTank":150,"canBeRefit":true},"89":{"caption":"MLF","credits":5000,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6,"waterTank":1000,"pumpCapacity":1000,"foamTank":150,"canBeRefit":true},"90":{"caption":"HLF 10","credits":20000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":1000,"pumpCapacity":1000,"foamTank":150,"canBeRefit":true},"91":{"caption":"Rettungshundefahrzeug","credits":25000,"staff":{"min":4,"max":5,"training":{"Rettungsdienst":{"seg_rescue_dogs":{"all":true}}}},"possibleBuildings":[12,21],"minPersonnel":4,"maxPersonnel":5},"92":{"caption":"Anh Hund","credits":6000,"staff":{"min":0,"max":0,"training":{"THW":{"thw_rescue_dogs":{"min":4}}}},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[93]},"93":{"caption":"MTW-O","credits":19000,"staff":{"min":4,"max":5},"possibleBuildings":[9],"minPersonnel":4,"maxPersonnel":5},"94":{"caption":"DHuFüKW","credits":15000,"staff":{"min":1,"max":2,"training":{"Polizei":{"k9":{"all":true}}}},"possibleBuildings":[6,11,17,19],"minPersonnel":1,"maxPersonnel":2},"95":{"caption":"Polizeimotorrad","credits":3000,"staff":{"min":1,"max":1,"training":{"Polizei":{"police_motorcycle":{"all":true}}}},"possibleBuildings":[6,19],"minPersonnel":1,"maxPersonnel":1},"96":{"caption":"Außenlastbehälter (allgemein)","credits":50000,"staff":{"min":0,"max":0,"training":{"Polizei":{"police_firefighting":{"all":true}}}},"possibleBuildings":[13],"minPersonnel":0,"maxPersonnel":0,"waterTank":1000,"isTrailer":true,"tractiveVehicles":[61,156]},"97":{"caption":"ITW","credits":30000,"staff":{"min":3,"max":3,"training":{"Feuerwehr":{"notarzt":{"min":1},"intensive_care":{"min":2}},"Rettungsdienst":{"notarzt":{"min":1},"intensive_care":{"min":2}}}},"possibleBuildings":[0,2,25,18,20],"minPersonnel":3,"maxPersonnel":3},"98":{"caption":"Zivilstreifenwagen","credits":5000,"staff":{"min":1,"max":2,"training":{"Polizei":{"criminal_investigation":{"all":true}}}},"possibleBuildings":[6,19],"minPersonnel":1,"maxPersonnel":2},"100":{"caption":"MLW 4","credits":15000,"staff":{"min":1,"max":7,"training":{"THW":{"water_damage_pump":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":7},"101":{"caption":"Anh SwPu","credits":15000,"staff":{"min":0,"max":0,"training":{"THW":{"water_damage_pump":{"min":1}}}},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"pumpCapacity":15000,"isTrailer":true,"tractiveVehicles":[100,123]},"102":{"caption":"Anh 7","credits":15000,"staff":{"min":0,"max":0,"training":{"THW":{"water_damage_pump":{"min":1}}}},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"pumpCapacity":12400,"isTrailer":true,"tractiveVehicles":[100,123]},"103":{"caption":"FuStW (DGL)","credits":25000,"staff":{"min":1,"max":2,"training":{"Polizei":{"police_service_group_leader":{"min":1}}}},"possibleBuildings":[6,19],"minPersonnel":1,"maxPersonnel":2},"104":{"caption":"GW-L1","credits":8000,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6},"105":{"caption":"GW-L2","credits":12000,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6},"106":{"caption":"MTF-L","credits":4000,"staff":{"min":1,"max":6},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":6},"107":{"caption":"LF-L","credits":9000,"staff":{"min":1,"max":9},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":2000,"pumpCapacity":2000,"foamTank":150,"canBeRefit":true},"108":{"caption":"AB-L","credits":7000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"109":{"caption":"MzGW SB","credits":15000,"staff":{"min":1,"max":9,"training":{"THW":{"heavy_rescue":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":9},"110":{"caption":"NEA50","credits":10000,"staff":{"min":0,"max":0},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[41]},"111":{"caption":"NEA50","credits":10000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[1,4,6,8,9,15,16,18,21,22,27,46,53,83,90,104,105]},"112":{"caption":"NEA200","credits":50000,"staff":{"min":0,"max":0,"training":{"THW":{"thw_energy_supply":{"min":1}}}},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[122]},"113":{"caption":"NEA200","credits":50000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"energy_supply":{"min":1}}}},"possibleBuildings":[0],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[1,4,6,8,9,15,16,18,21,22,27,46,53,90,104,105]},"114":{"caption":"GW-Lüfter","credits":25000,"staff":{"min":1,"max":2},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":2},"115":{"caption":"Anh Lüfter","credits":10000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[1,4,5,6,8,9,15,16,18,21,22,27,46,53,83,90,104,105]},"116":{"caption":"AB-Lüfter","credits":7000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"117":{"caption":"AB-Tank","credits":4000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"waterTank":10000,"isTrailer":true,"tractiveVehicles":[46]},"118":{"caption":"Kleintankwagen","credits":10000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":10000},"119":{"caption":"AB-Lösch","credits":8000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"waterTank":8000,"isTrailer":true,"tractiveVehicles":[46],"canBeRefit":true},"120":{"caption":"Tankwagen","credits":15000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":20000},"121":{"caption":"GTLF","credits":10000,"staff":{"min":1,"max":3},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":10000,"foamTank":1500,"canBeRefit":true},"122":{"caption":"LKW 7 Lbw (FGr E)","credits":15000,"staff":{"min":1,"max":3},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":3},"123":{"caption":"LKW 7 Lbw (FGr WP)","credits":15000,"staff":{"min":1,"max":3},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":3},"124":{"caption":"MTW-OV","credits":15000,"staff":{"min":1,"max":7},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":7},"125":{"caption":"MTW-Tr UL","credits":10000,"staff":{"min":4,"max":4,"training":{"THW":{"thw_drone":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":4,"maxPersonnel":4},"126":{"caption":"MTF Drohne","credits":10000,"staff":{"min":4,"max":5,"training":{"Feuerwehr":{"fire_drone":{"min":4}}}},"possibleBuildings":[0,18],"minPersonnel":4,"maxPersonnel":5},"127":{"caption":"GW-UAS","credits":10000,"staff":{"min":4,"max":4,"training":{"Rettungsdienst":{"seg_drone":{"all":true}}}},"possibleBuildings":[12],"minPersonnel":4,"maxPersonnel":4},"128":{"caption":"ELW Drohne","credits":20000,"staff":{"min":4,"max":5,"training":{"Feuerwehr":{"fire_drone":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":4,"maxPersonnel":5},"129":{"caption":"ELW 2 Drohne","credits":35000,"staff":{"min":4,"max":6,"training":{"Feuerwehr":{"elw2":{"all":true},"fire_drone":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":4,"maxPersonnel":6},"130":{"caption":"GW-Bt","credits":35000,"staff":{"min":3,"max":3,"training":{"Rettungsdienst":{"care_service_equipment":{"min":2},"care_service":{"min":1}}}},"possibleBuildings":[12],"minPersonnel":3,"maxPersonnel":3},"131":{"caption":"Bt-Kombi","credits":25000,"staff":{"min":1,"max":9,"training":{"Rettungsdienst":{"care_service":{"all":true}}}},"possibleBuildings":[12],"minPersonnel":1,"maxPersonnel":9},"132":{"caption":"FKH","credits":20000,"staff":{"min":0,"max":0},"possibleBuildings":[12],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[133]},"133":{"caption":"Bt LKW","credits":15000,"staff":{"min":3,"max":3,"training":{"Rettungsdienst":{"care_service_equipment":{"min":2},"care_service":{"min":1}}}},"possibleBuildings":[12],"minPersonnel":3,"maxPersonnel":3},"134":{"caption":"Pferdetransporter klein","credits":20000,"staff":{"min":2,"max":4,"training":{"Polizei":{"police_horse":{"min":2}}}},"possibleBuildings":[11,24],"minPersonnel":2,"maxPersonnel":4},"135":{"caption":"Pferdetransporter groß","credits":120000,"staff":{"min":2,"max":2,"training":{"Polizei":{"police_horse":{"min":0}}},"trainingAtScene":4},"possibleBuildings":[11,24],"minPersonnel":2,"maxPersonnel":2},"136":{"caption":"Anh Pferdetransport","credits":15000,"staff":{"min":0,"max":0,"training":{"Polizei":{"police_horse":{"min":0}}},"trainingAtScene":2},"possibleBuildings":[11,24],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[134,135,137]},"137":{"caption":"Zugfahrzeug Pferdetransport","credits":5000,"staff":{"min":1,"max":6},"possibleBuildings":[11,24],"minPersonnel":1,"maxPersonnel":6},"138":{"caption":"GW-Verpflegung","credits":20000,"staff":{"min":3,"max":6,"training":{"Feuerwehr":{"care_service_equipment":{"min":2},"fire_care_service":{"min":1}}}},"possibleBuildings":[0,18],"minPersonnel":3,"maxPersonnel":6},"139":{"caption":"GW-Küche","credits":35000,"staff":{"min":3,"max":3,"training":{"Feuerwehr":{"care_service_equipment":{"min":2},"fire_care_service":{"min":1}}}},"possibleBuildings":[0,18],"minPersonnel":3,"maxPersonnel":3},"140":{"caption":"MTW-Verpflegung","credits":15000,"staff":{"min":6,"max":6,"training":{"Feuerwehr":{"fire_care_service":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":6,"maxPersonnel":6},"141":{"caption":"FKH","credits":10000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[138]},"142":{"caption":"AB-Küche","credits":7000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"143":{"caption":"Anh Schlauch","credits":5000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[1,4,5,6,8,9,15,16,18,21,22,27,36,37,53,88,89,90,104,105]},"144":{"caption":"FüKW (THW)","credits":15000,"staff":{"min":1,"max":4,"training":{"THW":{"thw_command":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":4},"145":{"caption":"FüKomKW","credits":25000,"staff":{"min":1,"max":7,"training":{"THW":{"thw_command":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":7},"146":{"caption":"Anh FüLa","credits":10000,"staff":{"min":0,"max":0},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[145]},"147":{"caption":"FmKW","credits":20000,"staff":{"min":1,"max":7,"training":{"THW":{"thw_command":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":7},"148":{"caption":"MTW-FGr K","credits":20000,"staff":{"min":4,"max":4,"training":{"THW":{"thw_command":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":4,"maxPersonnel":4},"149":{"caption":"GW-Bergrettung (NEF)","credits":25000,"staff":{"min":3,"max":6,"training":{"Rettungsdienst":{"notarzt":{"min":1}}}},"possibleBuildings":[25],"minPersonnel":3,"maxPersonnel":6},"150":{"caption":"GW-Bergrettung","credits":15000,"staff":{"min":3,"max":6},"possibleBuildings":[25],"minPersonnel":3,"maxPersonnel":6},"151":{"caption":"ELW Bergrettung","credits":25000,"staff":{"min":1,"max":3,"training":{"Rettungsdienst":{"mountain_command":{"all":true}}}},"possibleBuildings":[25],"minPersonnel":1,"maxPersonnel":3},"152":{"caption":"ATV","credits":5000,"staff":{"min":1,"max":1},"possibleBuildings":[25],"minPersonnel":1,"maxPersonnel":1},"153":{"caption":"Hundestaffel (Bergrettung)","credits":25000,"staff":{"min":4,"max":5,"training":{"Rettungsdienst":{"seg_rescue_dogs":{"all":true}}}},"possibleBuildings":[25],"minPersonnel":4,"maxPersonnel":5},"154":{"caption":"Schneefahrzeug","credits":10000,"staff":{"min":1,"max":1},"possibleBuildings":[25],"minPersonnel":1,"maxPersonnel":1},"155":{"caption":"Anh Höhenrettung (Bergrettung)","credits":10000,"staff":{"min":0,"max":0,"training":{"Rettungsdienst":{"mountain_height_rescue":{"min":4}}}},"possibleBuildings":[25],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[149,150]},"156":{"caption":"Polizeihubschrauber mit verbauter Winde","credits":400000,"staff":{"min":1,"max":3,"training":{"Polizei":{"police_helicopter_lift":{"min":1},"polizeihubschrauber":{"min":1}}}},"possibleBuildings":[13],"minPersonnel":1,"maxPersonnel":3},"157":{"caption":"RTH Winde","credits":400000,"staff":{"min":2,"max":2,"training":{"Rettungsdienst":{"notarzt":{"min":1},"rescue_helicopter_lift":{"min":1}}}},"possibleBuildings":[5],"minPersonnel":2,"maxPersonnel":2},"158":{"caption":"GW-Höhenrettung (Bergrettung)","credits":25000,"staff":{"min":4,"max":4,"training":{"Rettungsdienst":{"mountain_height_rescue":{"all":true}}}},"possibleBuildings":[25],"minPersonnel":4,"maxPersonnel":4},"159":{"caption":"Seenotrettungskreuzer","credits":75000,"staff":{"min":4,"max":9,"training":{"Wasserrettung":{"coastal_rescue":{"all":true}}}},"possibleBuildings":[26],"minPersonnel":4,"maxPersonnel":9},"160":{"caption":"Seenotrettungsboot","credits":50000,"staff":{"min":1,"max":2},"possibleBuildings":[26],"minPersonnel":1,"maxPersonnel":2},"161":{"caption":"Hubschrauber (Seenotrettung)","credits":400000,"staff":{"min":3,"max":4,"training":{"Wasserrettung":{"coastal_helicopter":{"min":1},"coastal_helicopter_lift":{"min":1},"emergency_paramedic_water_rescue":{"min":1}}}},"possibleBuildings":[28],"minPersonnel":3,"maxPersonnel":4},"162":{"caption":"RW-Schiene","credits":18500,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"railway_fire":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3},"163":{"caption":"HLF Schiene","credits":30000,"staff":{"min":1,"max":9,"training":{"Feuerwehr":{"railway_fire":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":9,"waterTank":1460,"pumpCapacity":2400,"foamTank":150,"canBeRefit":true},"164":{"caption":"AB-Schiene","credits":7000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"165":{"caption":"LauKw","credits":32000,"staff":{"min":5,"max":5,"training":{"Polizei":{"police_speaker_operator":{"all":true}}}},"possibleBuildings":[11],"minPersonnel":5,"maxPersonnel":5},"166":{"caption":"PTLF 4000","credits":10000,"staff":{"min":1,"max":2},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":2,"waterTank":4000,"pumpCapacity":2000,"foamTank":1000,"canBeRefit":true},"167":{"caption":"SLF","credits":10000,"staff":{"min":1,"max":2},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":2,"waterTank":3500,"foamTank":5000,"canBeRefit":true},"168":{"caption":"Anh Sonderlöschmittel","credits":5000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"foamTank":250,"isTrailer":true,"tractiveVehicles":[1,4,6,8,9,15,16,18,21,22,27,36,37,53,88,89,90,104,105],"canBeRefit":true},"169":{"caption":"AB-Sonderlöschmittel","credits":6000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"foamTank":10000,"isTrailer":true,"tractiveVehicles":[46],"canBeRefit":true},"170":{"caption":"AB-Wasser/Schaum","credits":6000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"waterTank":3000,"foamTank":5000,"isTrailer":true,"tractiveVehicles":[46],"canBeRefit":true},"171":{"caption":"GW-TeSi","credits":35000,"staff":{"min":1,"max":5,"training":{"Rettungsdienst":{"disaster_response_technology":{"all":true}}}},"possibleBuildings":[12],"minPersonnel":1,"maxPersonnel":5},"172":{"caption":"LKW Technik (Notstrom)","credits":30000,"staff":{"min":2,"max":6,"training":{"Rettungsdienst":{"disaster_response_technology":{"min":1}}}},"possibleBuildings":[12],"minPersonnel":2,"maxPersonnel":6},"173":{"caption":"MTW-TeSi","credits":20000,"staff":{"min":1,"max":7,"training":{"Rettungsdienst":{"disaster_response_technology":{"min":1}}}},"possibleBuildings":[12],"minPersonnel":1,"maxPersonnel":7},"174":{"caption":"Anh TeSi","credits":10000,"staff":{"min":0,"max":0,"training":{"Rettungsdienst":{"disaster_response_technology":{"min":2}}}},"possibleBuildings":[12],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[171,173]},"175":{"caption":"Anh NEA 50","credits":10000,"staff":{"min":0,"max":0,"training":{"Rettungsdienst":{"disaster_response_technology":{"min":2}}}},"possibleBuildings":[12],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[172]},"176":{"caption":"LKW 7 Lbw (FGr Log-V)","credits":15000,"staff":{"min":3,"max":3,"training":{"THW":{"care_service_equipment":{"min":2},"thw_care_service":{"min":1}}}},"possibleBuildings":[9],"minPersonnel":3,"maxPersonnel":3},"177":{"caption":"MTW-FGr Log-V","credits":2500,"staff":{"min":5,"max":5,"training":{"THW":{"thw_care_service":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":5,"maxPersonnel":5},"178":{"caption":"Anh 12 Lbw (FGr Log-V)","credits":5000,"staff":{"min":0,"max":0},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[176]},"179":{"caption":"AB-NEA50","credits":5000,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"180":{"caption":"AB-NEA200","credits":8000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"energy_supply":{"min":1}}}},"possibleBuildings":[0],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[46]},"181":{"caption":"MzGW (FGr BrB)","credits":15000,"staff":{"min":6,"max":9,"training":{"THW":{"thw_bridge_construction":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":6,"maxPersonnel":9},"182":{"caption":"Mobilkran","credits":30000,"staff":{"min":1,"max":1,"training":{"THW":{"thw_bridge_construction_crane":{"all":true}}}},"possibleBuildings":[9],"minPersonnel":1,"maxPersonnel":1},"183":{"caption":"Anh Plattform (FGr BrB)","credits":6000,"staff":{"min":0,"max":0,"training":{"THW":{"thw_bridge_construction":{"min":6}}}},"possibleBuildings":[9],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[181]},"184":{"caption":"FuStW (AP)","credits":12500,"staff":{"min":2,"max":2,"training":{"Polizei":{"highway_police":{"all":true}}}},"possibleBuildings":[6,29,19],"minPersonnel":2,"maxPersonnel":2},"185":{"caption":"GW-Tierrettung","credits":15000,"staff":{"min":2,"max":6},"possibleBuildings":[0,18],"minPersonnel":2,"maxPersonnel":6},"186":{"caption":"Anh Tierrettung","credits":6500,"staff":{"min":0,"max":0},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"isTrailer":true,"tractiveVehicles":[1,4,5,6,8,9,15,16,18,21,22,27,36,37,53,88,89,90,104,105,185]},"187":{"caption":"TLF 3000 W","credits":5000,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"wildfire":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":3000,"pumpCapacity":2000,"foamTank":150,"canBeRefit":true},"188":{"caption":"TLF 5000 W","credits":5000,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"wildfire":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":5000,"pumpCapacity":2000,"foamTank":500,"canBeRefit":true},"189":{"caption":"GTLF 10000 W","credits":10000,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"wildfire":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":10000,"pumpCapacity":2000,"foamTank":1000,"canBeRefit":true},"190":{"caption":"GW-Waldbrand","credits":20000,"staff":{"min":1,"max":3,"training":{"Feuerwehr":{"wildfire":{"all":true}}}},"possibleBuildings":[0,18],"minPersonnel":1,"maxPersonnel":3,"waterTank":500,"pumpCapacity":500,"foamTank":50,"canBeRefit":true},"191":{"caption":"Anh Waldbrand","credits":15000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"wildfire":{"min":1}}}},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"waterTank":500,"pumpCapacity":500,"foamTank":50,"isTrailer":true,"tractiveVehicles":[11,104,105,106,107,190],"canBeRefit":true},"192":{"caption":"AB-Waldbrand","credits":6000,"staff":{"min":0,"max":0,"training":{"Feuerwehr":{"wildfire":{"min":1}}}},"possibleBuildings":[0,18],"minPersonnel":0,"maxPersonnel":0,"pumpCapacity":500,"isTrailer":true,"tractiveVehicles":[46],"canBeRefit":true},"193":{"caption":"ITH","credits":400000,"staff":{"min":3,"max":4,"training":{"Rettungsdienst":{"notarzt":{"min":1},"intensive_care":{"min":2}}}},"possibleBuildings":[5],"minPersonnel":3,"maxPersonnel":4}},"schoolings":{"Feuerwehr":[{"key":"gw_messtechnik","caption":"GW-Messtechnik Lehrgang","staffList":"GW-Messtechnik","duration":"3 Tage"},{"key":"gw_gefahrgut","caption":"GW-Gefahrgut Lehrgang","staffList":"GW-Gefahrgut","duration":"3 Tage"},{"key":"gw_hoehenrettung","caption":"Höhenrettung Lehrgang","staffList":"GW-Höhenrettung","duration":"4 Tage"},{"key":"elw2","caption":"ELW 2 Lehrgang","staffList":"ELW 2","duration":"7 Tage"},{"key":"wechsellader","caption":"Wechsellader Lehrgang","staffList":"Wechsellader","duration":"2 Tage"},{"key":"dekon_p","caption":"Dekon-P Lehrgang","staffList":"Dekon-P","duration":"3 Tage"},{"key":"fwk","caption":"Feuerwehrkran Lehrgang","staffList":"Feuerwehrkran","duration":"3 Tage"},{"key":"gw_wasserrettung","caption":"GW-Wasserrettung Lehrgang","staffList":"GW-Wasserrettung","duration":"3 Tage"},{"key":"gw_taucher","caption":"GW-Taucher Lehrgang","staffList":"GW-Taucher","duration":"5 Tage"},{"key":"notarzt","caption":"Notarzt-Ausbildung","staffList":"Notarzt","duration":"7 Tage"},{"key":"arff","caption":"Flugfeldlöschfahrzeug-Ausbildung","staffList":"Flugfeldlöschfahrzeug","duration":"7 Tage"},{"key":"rettungstreppe","caption":"Rettungstreppen-Ausbildung","staffList":"Rettungstreppe","duration":"2 Tage"},{"key":"werkfeuerwehr","caption":"Werkfeuerwehr-Ausbildung","staffList":"Werkfeuerwehr","duration":"2 Tage"},{"key":"intensive_care","caption":"Intensivpflege","staffList":"Intensivpflege","duration":"3 Tage"},{"key":"energy_supply","caption":"NEA200 Fortbildung","staffList":"NEA200","duration":"7 Tage"},{"key":"fire_drone","caption":"Drohnen-Schulung","staffList":"Drohnen-Schulung","duration":"3 Tage"},{"key":"fire_care_service","caption":"Feuerwehr-Verpflegungseinheit","staffList":"Feuerwehr-Verpflegungseinheit","duration":"3 Tage"},{"key":"care_service_equipment","caption":"Verpflegungshelfer","staffList":"Verpflegungshelfer","duration":"3 Tage"},{"key":"railway_fire","caption":"Bahnrettung","staffList":"Bahnrettung","duration":"3 Tage"},{"key":"wildfire","caption":"Wald- und Vegetationsbrandbekämpfung","staffList":"Wald- und Vegetationsbrandbekämpfung","duration":"1 Tag"}],"Polizei":[{"key":"police_einsatzleiter","caption":"Zugführer (leBefKw)","staffList":"Zugführer (leBefKw)","duration":"7 Tage"},{"key":"police_fukw","caption":"Hundertschaftsführer (FüKW)","staffList":"Hundertschaftsführer (FüKW)","duration":"7 Tage"},{"key":"polizeihubschrauber","caption":"Polizeihubschrauber","staffList":"Polizeihubschrauber","duration":"7 Tage"},{"key":"police_wasserwerfer","caption":"Wasserwerfer","staffList":"Wasserwerfer","duration":"7 Tage"},{"key":"police_sek","caption":"SEK","staffList":"SEK","duration":"7 Tage"},{"key":"police_mek","caption":"MEK","staffList":"MEK","duration":"7 Tage"},{"key":"k9","caption":"Hundeführer (Schutzhund)","staffList":"Hundeführer (Schutzhund)","duration":"7 Tage"},{"key":"police_motorcycle","caption":"Motorradstaffel","staffList":"Motorradstaffel","duration":"3 Tage"},{"key":"police_firefighting","caption":"Brandbekämpfung","staffList":"Brandbekämpfung","duration":"3 Tage"},{"key":"criminal_investigation","caption":"Kriminalpolizei","staffList":"Kriminalpolizist","duration":"7 Tage"},{"key":"police_service_group_leader","caption":"Dienstgruppenleitung","staffList":"Dienstgruppenleitung","duration":"7 Tage"},{"key":"police_horse","caption":"Reiterstaffel","staffList":"Reiterstaffel","duration":"3 Tage"},{"key":"police_helicopter_lift","caption":"Windenoperator","staffList":"Windenoperator","duration":"5 Tage"},{"key":"police_speaker_operator","caption":"Lautsprecheroperator","staffList":"Lautsprecheroperator","duration":"3 Tage"},{"key":"highway_police","caption":"Autobahnpolizei","staffList":"Autobahnpolizei","duration":"3 Tage"}],"Rettungsdienst":[{"key":"notarzt","caption":"Notarzt-Ausbildung","staffList":"Notarzt","duration":"7 Tage"},{"key":"lna","caption":"LNA-Ausbildung","staffList":"LNA","duration":"9 Tage"},{"key":"orgl","caption":"OrgL-Ausbildung","staffList":"OrgL","duration":"11 Tage"},{"key":"seg_elw","caption":"SEG - Einsatzleitung","staffList":"Einsatzleitung (SEG)","duration":"4 Tage"},{"key":"seg_gw_san","caption":"SEG - GW-San","staffList":"GW-San","duration":"3 Tage"},{"key":"gw_wasserrettung","caption":"GW-Wasserrettung Lehrgang","staffList":"GW-Wasserrettung","duration":"3 Tage"},{"key":"gw_taucher","caption":"GW-Taucher Lehrgang","staffList":"GW-Taucher","duration":"5 Tage"},{"key":"seg_rescue_dogs","caption":"Rettungshundeführer","staffList":"Rettungshundeführer","duration":"5 Tage"},{"key":"intensive_care","caption":"Intensivpflege","staffList":"Intensivpflege","duration":"3 Tage"},{"key":"seg_drone","caption":"Drohnenoperator","staffList":"Drohnenoperator","duration":"3 Tage"},{"key":"care_service","caption":"Betreuungsdienst","staffList":"Betreuungshelfer","duration":"3 Tage"},{"key":"care_service_equipment","caption":"Verpflegungshelfer","staffList":"Verpflegungshelfer","duration":"3 Tage"},{"key":"mountain_height_rescue","caption":"Höhenretter","staffList":"Höhenretter","duration":"5 Tage"},{"key":"rescue_helicopter_lift","caption":"Windenoperator","staffList":"Windenoperator","duration":"5 Tage"},{"key":"mountain_command","caption":"Einsatzleiter Bergrettung","staffList":"EL Bergrettung","duration":"5 Tage"},{"key":"disaster_response_technology","caption":"Technik und Sicherheit","staffList":"SEG - Technik und Sicherheit","duration":"5 Tage"}],"THW":[{"key":"thw_zugtrupp","caption":"Zugtrupp","staffList":"Zugtrupp","duration":"7 Tage"},{"key":"thw_raumen","caption":"Fachgruppe Räumen","staffList":"Fachgruppe Räumen","duration":"7 Tage"},{"key":"gw_wasserrettung","caption":"Fachgruppe Wassergefahren","staffList":"GW-Wasserrettung","duration":"3 Tage"},{"key":"gw_taucher","caption":"Fachgruppe Bergungstaucher","staffList":"GW-Taucher","duration":"5 Tage"},{"key":"thw_rescue_dogs","caption":"Fachgruppe Rettungshundeführer","staffList":"Rettungshundeführer (THW)","duration":"5 Tage"},{"key":"water_damage_pump","caption":"Fachgruppe Wasserschaden/Pumpen","staffList":"Fachgruppe Wasserschaden/Pumpen","duration":"7 Tage"},{"key":"heavy_rescue","caption":"Fachgruppe Schwere Bergung","staffList":"FGr SB","duration":"7 Tage"},{"key":"thw_energy_supply","caption":"Fachgruppe Elektroversorgung","staffList":"FGr E","duration":"7 Tage"},{"key":"thw_drone","caption":"Trupp Unbemannte Luftfahrtsysteme","staffList":"Tr UL","duration":"3 Tage"},{"key":"thw_command","caption":"Fachzug Führung und Kommunikation","staffList":"Fachzug Führung und Kommunikation","duration":"7 Tage"},{"key":"thw_care_service","caption":"Logistik-Verpflegung","staffList":"Logistik-Verpflegung","duration":"3 Tage"},{"key":"care_service_equipment","caption":"Verpflegungshelfer","staffList":"Verpflegungshelfer","duration":"3 Tage"},{"key":"thw_bridge_construction","caption":"Fachgruppe Brückenbau","staffList":"Fachgruppe Brückenbau","duration":"3 Tage"},{"key":"thw_bridge_construction_crane","caption":"Kranführer","staffList":"Kranführer","duration":"3 Tage"}],"Wasserrettung":[{"key":"coastal_rescue","caption":"Seenotretter","staffList":"Seenotretter","duration":"5 Tage"},{"key":"coastal_helicopter","caption":"Hubschrauberpilot (Seenotrettung)","staffList":"Hubschrauberpilot (Seenotrettung)","duration":"5 Tage"},{"key":"coastal_helicopter_lift","caption":"Windenoperator","staffList":"Windenoperator","duration":"5 Tage"},{"key":"emergency_paramedic_water_rescue","caption":"Wasserrettungsausbildung für Notfallsanitäter","staffList":"Notfallsanitäter mit Wasserrettungsausbildung","duration":"7 Tage"}]}};
    // ---------------------------------------------------------------
    // Credits-Info in der Kopfleiste (Ersatz für LSSM „creditsextension“)
    // Nur Anzeige: Gesamt verdient, nächster Dienstgrad, Toplisten-Platz, Verbandskasse.
    // Credits/Coins/Sale zeigt das Spiel selbst, sobald das LSSM-Modul aus ist.
    // ---------------------------------------------------------------
    // Dienstgrade ab Gesamt-Credits (Spiel DE, Stand 12/2026; Quelle: LSSM i18n de_DE ranks)
    const RANKS = {
        feuerwehr: [[0, 'Anwärter(in)'], [200, 'Feuerwehrmann/-frau'], [1e4, 'Oberfeuerwehrmann/-frau'], [1e5, 'Hauptfeuerwehrmann/-frau'],
            [1e6, 'Stv. Gruppenführer(in)'], [5e6, 'Gruppenführer(in)'], [1e7, 'Stv. Zugführer(in)'], [2e7, 'Zugführer(in)'],
            [5e7, 'Stv. Wehrführer(in)'], [1e8, 'Wehrführer(in)'], [2e8, 'Stv. Kreisbrandmeister(in)'], [5e8, 'Kreisbrandmeister(in)'],
            [1e9, 'Stv. Landesbrandmeister(in)'], [2e9, 'Landesbrandmeister(in)'], [5e9, 'Ehrenmitglied'], [1e10, 'Stv. Bundesbranddirektor(in)'],
            [2e10, 'Bundesbranddirektor(in)'], [5e10, 'Stv. Internationale(r) Branddirektor(in)'], [1e11, 'Internationaler Branddirektor(in)']],
        polizei: [[0, 'Polizeimeisteranwärter(in)'], [200, 'Polizeimeister(in)'], [1e4, 'Polizeiobermeister(in)'], [1e5, 'Polizeihauptmeister(in)'],
            [1e6, 'Polizeikommissar(in)'], [5e6, 'Polizeioberkommissar(in)'], [1e7, 'Polizeihauptkommissar(in)'], [2e7, 'Erste(r) Polizeihauptkommissar(in)'],
            [5e7, 'Polizeirat / Polizeirätin'], [1e8, 'Polizeioberrat / Polizeioberrätin'], [2e8, 'Polizeidirektor(in)'], [5e8, 'Leitende(r) Polizeidirektor(in)'],
            [1e9, 'Direktor(in) der Bundespolizei'], [2e9, 'Präsident(in) der Bundespolizeidirektion'], [5e9, 'Vizepräsident(in) der Bundespolizei'],
            [1e10, 'Präsident(in) der Bundespolizei'], [2e10, 'Generalinspekteur(in) der Polizei'], [5e10, 'Oberste(r) Polizeidirektor(in)'], [1e11, 'Generaloberkommissar(in)']],
    };

    // Nächster Dienstgrad aus Gesamt-Credits. Liste nach dem jetzigen Titel (Polizei-Spielmodus), sonst Feuerwehr.
    // → { next: 'Name', rest: Credits } oder null (höchster Dienstgrad erreicht / Daten fehlen)
    function nextRank(total, title) {
        if (typeof total !== 'number' || !isFinite(total)) return null;
        const list = RANKS.polizei.some(([, n]) => n === title) ? RANKS.polizei : RANKS.feuerwehr;
        const nxt = list.find(([min]) => min > total);
        return nxt ? { next: nxt[1], rest: nxt[0] - total } : null;
    }

    const fmtCr = (n) => (typeof n === 'number' ? n.toLocaleString('de-DE') : '–');

    // Zeilen fürs Menü (testbar, ohne DOM): [[Text, Wert], …]; '-' = Trennlinie
    function creditsRows(c) {
        if (!c || typeof c !== 'object') return [['Credits-Info', 'nicht geladen']];
        const rows = [['Credits', fmtCr(c.credits_user_current)], ['Coins', fmtCr(c.coins_user_current)], '-',
            ['Gesamt verdient', fmtCr(c.credits_user_total)]];
        if (c.user_level_title) rows.push(['Dienstgrad', c.user_level_title]);
        const r = nextRank(c.credits_user_total, c.user_level_title);
        rows.push(r ? [`Nächster: ${r.next}`, `noch ${fmtCr(r.rest)}`] : ['Nächster Dienstgrad', 'höchster erreicht']);
        if (typeof c.user_toplist_position === 'number') rows.push(['Toplisten-Platz', fmtCr(c.user_toplist_position)]);
        if (c.credits_alliance_active) rows.push('-', ['Verbandskasse aktuell', fmtCr(c.credits_alliance_current)], ['Verbandskasse gesamt', fmtCr(c.credits_alliance_total)]);
        return rows;
    }

    function initCreditsInfo() {
        const nav = document.querySelector('#navbar-main-collapse ul.navbar-right') || document.querySelector('#navbar-main-collapse ul.nav');
        if (!nav || document.getElementById('lwp-credits')) return;
        const li = document.createElement('li');
        li.id = 'lwp-credits';
        li.className = 'dropdown';
        li.innerHTML = '<a href="#" class="dropdown-toggle" title="Credits-Info (Wachenplaner)">📈 <span data-lwp-cr>…</span></a>'
            + '<ul class="dropdown-menu" style="min-width:260px;padding:6px 10px"></ul>';
        // Neben die Credits des Spiels, sonst vor das Hilfe-Menü, sonst ans Ende
        const gameCr = document.getElementById('navigation_top');
        const gameLi = gameCr && gameCr.closest('li');
        const help = document.getElementById('help_menu');
        if (gameLi && gameLi.parentElement === nav) nav.insertBefore(li, gameLi.nextSibling);
        else if (help && help.parentElement === nav) nav.insertBefore(li, help);
        else nav.appendChild(li);
        const menu = li.querySelector('ul');
        li.querySelector('a').addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); li.classList.toggle('open'); });
        document.addEventListener('click', (e) => { if (!li.contains(e.target)) li.classList.remove('open'); });

        const render = (c) => {
            li.querySelector('[data-lwp-cr]').textContent = c && typeof c.user_toplist_position === 'number' ? `Platz ${fmtCr(c.user_toplist_position)}` : 'Credits';
            menu.innerHTML = creditsRows(c).map((r) => (r === '-' ? '<li class="divider"></li>'
                : `<li style="display:flex;justify-content:space-between;gap:12px;padding:2px 0"><span>${esc(r[0])}</span><b>${esc(r[1])}</b></li>`)).join('')
                + `<li class="divider"></li><li style="color:#888;font-size:11px">Wird alle 5 Minuten aktualisiert (${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}).</li>`;
        };
        // Beim Start immer laden (auch im Hintergrund-Tab – sonst blieb „…“ stehen, im Spiel gefunden 22.12.2026),
        // danach alle 5 Min. nur, wenn die Seite sichtbar ist, und beim Zurückkehren in den Tab
        const load = () => gameJson('/api/credits').then(render, () => render(null));
        let lastLoad = Date.now();
        load();
        setInterval(() => { if (!document.hidden) { lastLoad = Date.now(); load(); } }, 5 * 60 * 1000);
        document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastLoad > 5 * 60 * 1000) { lastLoad = Date.now(); load(); } });
    }
    // ---------------------------------------------------------------
    // Sprechwünsche (Ersatz für LSSM „enhancedTransportRequests“), vom Nutzer freigegeben am 22.12.2026
    // - Du öffnest ein Fahrzeug mit Sprechwunsch (🚑 in der Kopfleiste oder ganz normal) und wählst das Ziel
    //   („Anfahren“ beim Krankenhaus bzw. die Zelle).
    // - Danach öffnet das Script das nächste Fahrzeug mit Status 5. Gibt es keins mehr, bleibt alles, wie das Spiel es zeigt.
    // - Kopfleiste: 🚑 n = Fahrzeuge mit Sprechwunsch, Klick öffnet den ersten
    // Das Ziel wählst immer du. Das Script öffnet nur Seiten /vehicles/<id> (reines Seitenöffnen, keine Spielaktion).
    // Im Spiel geprüft 23.12.2026: Ziel-Links sind a#btn_approach_<Krankenhaus> mit href /vehicles/<id>/patient/<id> (auch Boote/
    // Übergabepunkte). Danach lädt das Spiel die Ergebnisseite /vehicles/<id>/patient/<id> („Patient wird transportiert“) mit
    // „Zum nächsten Fahrzeug im Status 5“. v0.51.1: Gesprungen wird NUR von dieser Ergebnisseite – die alte Seite sprang nach
    // 2,5 s selbst und brach bei langsamer Antwort das „Anfahren“ ab (Kette lief bei 5 Fahrzeugen nur 1×).
    // ---------------------------------------------------------------
    const SW_SAFE_HREF = /^\/vehicles\/\d+\/?$/;
    const SW_KEY = 'lwp_sw_chain';
    const SW_FRESH = 60 * 1000;      // so lange nach deiner Zielwahl darf gesprungen werden
    const SW_IDLE = 10 * 60 * 1000;  // danach beginnt eine neue Kette (Liste „erledigt“ leer)

    // Ist dieser Link eine Zielwahl für genau dieses Fahrzeug? (rein, testbar)
    function sprechIsTargetLink(href, vehicleId) {
        const m = String(href || '').match(/^\/vehicles\/(\d+)\/(patient|gefangener)\/\d+/);
        return !!m && String(m[1]) === String(vehicleId);
    }

    // Nächstes Fahrzeug mit Sprechwunsch: Status 5, noch nicht in dieser Kette erledigt, kleinste ID zuerst (rein, testbar)
    function sprechNext(list, done) {
        const skip = new Set((done || []).map(String));
        const ids = (list || []).filter((v) => v && Number(v.fms_real) === 5 && !skip.has(String(v.id))).map((v) => Number(v.id)).sort((x, y) => x - y);
        return ids.length ? ids[0] : null;
    }

    // Spiel-Knopf „Zum nächsten Fahrzeug im Status 5“ auf der Ergebnisseite: nur nutzen, wenn er auf eine Fahrzeugseite
    // zeigt und nicht auf ein schon erledigtes Fahrzeug (rein, testbar). links: [{ href, text }]
    function sprechGameNext(links, done) {
        const skip = new Set((done || []).map(String));
        for (const l of links || []) {
            if (!/nächsten Fahrzeug/i.test(l.text || '')) continue;
            const m = String(l.href || '').match(/^\/vehicles\/(\d+)\/?$/);
            if (m && !skip.has(m[1])) return `/vehicles/${m[1]}`;
        }
        return null;
    }
    // Ist diese Seite die Ergebnisseite nach einer Zielwahl? (rein, testbar)
    const sprechIsResultPage = (path) => /^\/vehicles\/\d+\/(patient|gefangener)\/\d+\/?$/.test(String(path || ''));

    // Kettenzustand nach deiner Zielwahl (rein, testbar)
    function sprechMark(chain, vehicleId, now = Date.now()) {
        const old = chain && now - (chain.ts || 0) < SW_IDLE ? chain.done || [] : [];
        return { done: [...new Set([...old.map(String), String(vehicleId)])], pending: true, ts: now };
    }
    // Soll diese Seite weiterspringen? → Zustand danach + ob gesprungen werden soll (rein, testbar)
    function sprechConsume(chain, now = Date.now()) {
        if (!chain || !chain.pending || now - (chain.ts || 0) > SW_FRESH) return { go: false, chain };
        return { go: true, chain: { ...chain, pending: false } };
    }

    // Schutz gegen Endlosschleifen: derselbe Sprung zweimal binnen 3 s → anhalten
    function sprechLoopGuard(href, store = sessionStorage, now = Date.now()) {
        let last = null;
        try { last = JSON.parse(store.getItem('lwp_sw_last') || 'null'); } catch (e) { last = null; }
        if (last && last.href === href && now - last.ts < 3000) return false;
        store.setItem('lwp_sw_last', JSON.stringify({ href, ts: now }));
        return true;
    }

    // Ist ein LSSM-Modul noch an? Dann macht der Wachenplaner es nicht doppelt. (liest nur; legt keine Datenbank an)
    // Nur wenn LSSM auch wirklich läuft: Ist LSSM in Tampermonkey aus, bleibt seine Modulliste trotzdem im Browser
    // gespeichert (im Spiel gefunden 22.12.2026) – dann zählt sie nicht.
    // Warten, ob LSSM noch startet: 5 s nur, wenn LSSM in den letzten 7 Tagen lief. Sonst gar nicht – der Wachenplaner
    // hat eigene Listen; ausgeschaltetes LSSM mit gespeicherter Modulliste bremste sonst JEDE Seite um 5 s (23.12.2026, v0.51.1).
    const LSSM_SEEN_KEY = 'lwp_lssm_seen';
    const lssmWaitFor = (seenTs, now = Date.now()) => (seenTs && now - seenTs < 7 * 86400000 ? 5000 : 0);
    async function lssmRunning(win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window, waitMs = lssmWaitFor(GM_getValue(LSSM_SEEN_KEY, 0))) {
        for (let t = 0; t <= waitMs; t += 200) {
            if (win.lssmv4) { GM_setValue(LSSM_SEEN_KEY, Date.now()); return true; }
            if (t < waitMs) await new Promise((r) => setTimeout(r, 200));
        }
        return false;
    }
    let lssmModulesP = null;
    function lssmActiveModules() {
        if (!lssmModulesP) {
            lssmModulesP = (async () => {
                // LSSM läuft nicht und lief lange nicht → seine gespeicherte Liste gar nicht erst lesen
                if (!lssmWaitFor(GM_getValue(LSSM_SEEN_KEY, 0)) && !(await lssmRunning())) return [];
                if (!indexedDB.databases) return [];
                const dbs = await indexedDB.databases();
                if (!dbs.some((d) => d.name === 'lssmv4')) return [];
                const db = await new Promise((res, rej) => { const q = indexedDB.open('lssmv4'); q.onsuccess = () => res(q.result); q.onerror = rej; });
                try {
                    if (!db.objectStoreNames.contains('lssmv4Storage')) return [];
                    const v = await new Promise((res) => { const q = db.transaction('lssmv4Storage').objectStore('lssmv4Storage').get('activeModules'); q.onsuccess = () => res(q.result); q.onerror = () => res(null); });
                    return Array.isArray(v) ? v : (v && Array.isArray(v.value) ? v.value : []);
                } finally { db.close(); }
            })().then(async (list) => (list.length && await lssmRunning() ? list : [])).catch(() => []);
        }
        return lssmModulesP;
    }
    const lssmModuleActive = async (name) => (await lssmActiveModules()).includes(name);

    async function initSprechwunsch() {
        const result = sprechIsResultPage(location.pathname);
        if (await lssmModuleActive('enhancedTransportRequests')) return;
        const read = () => { try { return JSON.parse(sessionStorage.getItem(SW_KEY) || 'null'); } catch (e) { return null; } };
        const write = (c) => sessionStorage.setItem(SW_KEY, JSON.stringify(c));
        const jump = async () => {
            const r = sprechConsume(read());
            if (!r.go) return;
            write(r.chain);
            // Schnell: Spiel-Knopf der Ergebnisseite; sonst die (große) Fahrzeugliste fragen
            let href = sprechGameNext([...document.querySelectorAll('a[href]')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent })), r.chain.done);
            if (!href) {
                const list = await gameList('/api/vehicles', { fresh: true }).catch(() => null);
                const next = sprechNext(list, r.chain.done);
                if (!next) return; // keiner mehr: Spielseite bleibt, wie sie ist
                href = `/vehicles/${next}`;
            }
            if (!SW_SAFE_HREF.test(href) || !sprechLoopGuard(href)) return;
            location.href = href;
        };
        // Fahrzeugseite: deine Zielwahl merken
        // Einsatzfenster (v0.69.0): dort stehen die Zellen je Polizeifahrzeug, das Fahrzeug steht im Link
        const vm = location.pathname.match(/^\/vehicles\/(\d+)\/?$/);
        if (vm || missionMatch) {
            document.addEventListener('click', (e) => {
                const a = e.target.closest && e.target.closest('a[href]');
                const veh = a && (vm || String(a.getAttribute('href')).match(/^\/vehicles\/(\d+)\//) || [])[1];
                if (!veh || !sprechIsTargetLink(a.getAttribute('href'), veh)) return;
                write(sprechMark(read(), veh)); // kein eigener Sprung hier: das Spiel lädt gleich die Ergebnisseite
            }, true);
        }
        // Ergebnisseite nach deiner Zielwahl: sofort zum nächsten Sprechwunsch
        if (result) jump().catch(() => null);
    }

    // --- Kopfleiste: 🚑 Zähler -------------------------------------------------
    function initSprechCounter() {
        const nav = document.querySelector('#navbar-main-collapse ul.navbar-right') || document.querySelector('#navbar-main-collapse ul.nav');
        if (!nav || document.getElementById('lwp-sw')) return;
        const s5 = new Map(); // Fahrzeug-ID → Einsatz-ID
        const li = document.createElement('li');
        li.id = 'lwp-sw';
        li.style.display = 'none';
        li.innerHTML = '<a href="#" title="Sprechwünsche: öffnet das erste Fahrzeug mit Status 5 (Wachenplaner)">🚑 <span class="badge" style="background:#c9302c">0</span></a>';
        const cr = document.getElementById('lwp-credits');
        nav.insertBefore(li, cr || nav.firstChild);
        const render = () => {
            li.style.display = s5.size && featOn('swcount') ? '' : 'none';
            li.querySelector('.badge').textContent = String(s5.size);
            titleBadges.set('sw', s5.size && featOn('swcount') ? `🚑 ${s5.size}` : '');
            mapNotice.set('sw', s5.size ? `🚑 ${pl(s5.size, 'Sprechwunsch', 'Sprechwünsche')}` : '', 'Öffnet das erste Fahrzeug mit Sprechwunsch', openFirst);
        };
        const openFirst = () => {
            const id = [...s5.keys()].sort((a, b) => a - b)[0];
            if (!id) return;
            const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
            if (typeof w.lightboxOpen === 'function') w.lightboxOpen(`/vehicles/${id}`); else location.href = `/vehicles/${id}`;
        };
        li.querySelector('a').addEventListener('click', (e) => { e.preventDefault(); openFirst(); });
        // Startwert aus der Fahrzeugliste, danach live über die Funksprüche des Spiels (radioMessage, im Spiel geprüft 22.12.2026)
        gameList('/api/vehicles', { share: true }).then((list) => {
            for (const v of list || []) if (Number(v.fms_real) === 5) s5.set(v.id, v.queued_mission_id || null);
            render();
        }).catch(() => null);
        const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const orig = w.radioMessage;
        if (typeof orig === 'function') {
            w.radioMessage = function (e) {
                try {
                    if (e && e.id != null && e.fms_real != null) {
                        const isNew = Number(e.fms_real) === 5 && !s5.has(e.id);
                        if (Number(e.fms_real) === 5) s5.set(e.id, e.mission_id || null); else s5.delete(e.id);
                        if (isNew) swSignal(s5.size);
                        render();
                    }
                } catch (err) { /* nur Anzeige */ }
                return orig.apply(this, arguments);
            };
        }
    }
    // ---------------------------------------------------------------
    // Einsatzfenster-Extras (Ersatz für LSSM „extendedCallWindow“) – nur Anzeige, klickt nichts
    // - 🕓 Entstehungszeit + Alter des Einsatzes (data-generation-time, im Spiel geprüft 22.12.2026)
    // - Fahrzeugtyp hinter dem Fahrzeugnamen in der Alarmliste (wenn der Name ihn nicht schon nennt)
    // - Zähler über dem Alarm-Knopf: n ausgewählt, nach Typ gruppiert
    // - Alarm-Knöpfe bleiben beim Scrollen oben sichtbar
    // ---------------------------------------------------------------
    // „04:01 (vor 3 Std. 12 Min.)“ bzw. mit Datum, wenn nicht von heute
    function genTimeText(iso, now = Date.now()) {
        const t = Date.parse(iso);
        if (!isFinite(t)) return null;
        const d = new Date(t);
        const min = Math.max(0, Math.round((now - t) / 60000));
        const ago = min < 60 ? `${min} Min.` : min < 1440 ? `${Math.floor(min / 60)} Std. ${min % 60} Min.` : `${Math.floor(min / 1440)} T. ${Math.floor((min % 1440) / 60)} Std.`;
        const hm = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        const sameDay = new Date(now).toDateString() === d.toDateString();
        return `${sameDay ? hm : `${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} ${hm}`} (vor ${ago})`;
    }

    // Ausgewählte Fahrzeuge → „3 ausgewählt: 2× HLF 20, 1× RTW“ (Reihenfolge: häufigste zuerst)
    function selectionSummary(typeIds, caption) {
        if (!typeIds.length) return '';
        const n = {};
        for (const t of typeIds) { const c = caption(t) || `Typ ${t}`; n[c] = (n[c] || 0) + 1; }
        const parts = Object.entries(n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de')).map(([c, k]) => `${k}× ${c}`);
        return `${typeIds.length} ausgewählt: ${parts.join(', ')}`;
    }

    // Steht der Typ schon im Fahrzeugnamen? (z. B. „HLF 20 1/47-1“ → ja; „Florian 1/47“ → nein)
    const nameHasType = (name, cap) => {
        const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9äöüß]/g, '');
        return !!cap && norm(name).includes(norm(cap));
    };

    // Eigene Zeile direkt unter dem Einsatznamen (Entstehungszeit links, Anfahrtszeit daneben)
    function missionHeadRow() {
        const h1 = document.getElementById('missionH1');
        let row = document.getElementById('lwp-headrow');
        if (!row && h1) {
            row = document.createElement('div');
            row.id = 'lwp-headrow';
            row.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:2px 0 4px';
            h1.insertAdjacentElement('afterend', row);
        }
        return row;
    }

    async function initMissionExtras() {
        const info = document.getElementById('mission_general_info');
        if (!info || await lssmModuleActive('extendedCallWindow')) return;
        const catalog = await loadCatalog().catch(() => null);
        const cap = (t) => (catalog && catalog.vehicles[t] ? catalog.vehicles[t].caption : null);

        // 🕓 Entstehungszeit
        const gen = info.getAttribute('data-generation-time');
        const h1 = document.getElementById('missionH1');
        if (gen && h1 && !document.getElementById('lwp-gen')) {
            const s = document.createElement('div');
            s.id = 'lwp-gen';
            s.style.cssText = 'font-size:12px;color:#888';
            const upd = () => { const t = genTimeText(gen); s.textContent = t ? `🕓 entstanden ${t}` : ''; };
            upd();
            setInterval(upd, 60000);
            missionHeadRow().prepend(s);
        }

        // Fahrzeugtyp in der Alarmliste (Liste wächst beim Nachladen → beobachten)
        const tagRows = () => {
            for (const cb of document.querySelectorAll('input.vehicle_checkbox[vehicle_type_id]:not([data-lwp-typ])')) {
                cb.setAttribute('data-lwp-typ', '1');
                const c = cap(cb.getAttribute('vehicle_type_id'));
                const tr = cb.closest('tr');
                const link = tr && tr.querySelector('a[href^="/vehicles/"]');
                const cell = link ? link.closest('td') : tr && tr.cells[2];
                if (!c || !cell || nameHasType(cell.textContent, c)) continue;
                const sp = document.createElement('small');
                sp.className = 'lwp-vtyp';
                sp.style.cssText = 'color:#888;margin-left:4px';
                sp.textContent = `(${c})`;
                (cell.querySelector('a') || cell).insertAdjacentElement('afterend', sp);
            }
        };
        tagRows();
        const list = document.getElementById('vehicle_list_step') || document.body;
        let tagTimer = null; // viele Änderungen auf einmal (Nachladen) → einmal beschriften
        new MutationObserver(() => { if (!tagTimer) tagTimer = setTimeout(() => { tagTimer = null; tagRows(); }, 100); }).observe(list, { childList: true, subtree: true });

        // Zähler über den Alarm-Knöpfen + Knöpfe fest oben
        const btns = document.getElementById('dispatch_buttons');
        if (btns && !document.getElementById('lwp-selcount')) {
            const bg = getComputedStyle(document.body).backgroundColor;
            Object.assign(btns.style, { position: 'sticky', top: '0', zIndex: '20', padding: '4px 0', backgroundColor: bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#fff' });
            const c = document.createElement('div');
            c.id = 'lwp-selcount';
            c.style.cssText = 'font-size:12px;margin-bottom:3px';
            btns.insertAdjacentElement('afterbegin', c);
            let last = null;
            // Die AAO-Knöpfe des Spiels haken ohne change-Ereignis an → kurz nachsehen (nur lesen)
            const draw = () => {
                const ids = [...document.querySelectorAll('input.vehicle_checkbox:checked')].map((x) => x.getAttribute('vehicle_type_id'));
                const txt = selectionSummary(ids, cap);
                if (txt === last) return;
                last = txt;
                c.textContent = txt ? `✅ ${txt}` : '';
            };
            draw();
            setInterval(() => { if (!document.hidden) draw(); }, 500);
        }
    }
    // ---------------------------------------------------------------
    // Einsatzliste auf der Hauptseite (Ersatz für LSSM „extendedCallList“) – nur Anzeige, klickt nichts
    // - je Einsatz: 💰 Ø Credits · ⏱ Restzeit (aus dem Fortschrittsbalken geschätzt) · 🩺 Patienten · ⛓️ Gefangene
    // - Leiste über der Liste: Sortierung (Spiel / Credits / neueste) und „Kompakt“ (nur Kopfzeile mit Credits + Restzeit,
    //   ohne Fortschrittsbalken – Wunsch 22.12.2026; die Restzeit wird weiter aus dem ausgeblendeten Balken gemessen)
    // Sortiert wird nur optisch (CSS order) – die Liste des Spiels bleibt unangetastet.
    // Im Spiel geprüft 22.12.2026: .missionSideBarEntry[mission_id][mission_type_id][data-additive-overlays],
    // #mission_caption_N, #mission_bar_N (style.width %), #mission_patients_N, #mission_prisoners_N
    // ---------------------------------------------------------------
    const CALLLIST_KEY = 'lwp_calllist';

    // Restzeit in Minuten aus Messpunkten [{ t: ms, w: % }] (ältester zuerst). null = unbekannt/steht still
    // Der Balken des Spiels zeigt die RESTARBEIT: er wird kleiner, solange Einheiten arbeiten (im Spiel gemessen 22.12.2026: 70 % → 69 %, 6 % → 3 %)
    function etaMinutes(samples) {
        if (!samples || samples.length < 2) return null;
        const a = samples[0], b = samples[samples.length - 1];
        if (b.w <= 0) return 0;
        if (b.t - a.t < 20000 || b.w >= a.w) return null; // zu kurz gemessen oder kein Fortschritt
        const perMs = (a.w - b.w) / (b.t - a.t);
        return Math.max(1, Math.round(b.w / perMs / 60000));
    }

    // Sortier-Schlüssel (kleiner = weiter oben). mode: spiel | credits | neu
    function callSortKey(mode, e) {
        if (mode === 'credits') return -(e.cr || 0);
        if (mode === 'neu') return -Number(e.id || 0);
        return 0;
    }

    const missionCredits = (missions, type, overlay) => {
        const m = (overlay && missions[`${type}/${overlay}`]) || missions[type];
        return m && m.cr ? m.cr : 0;
    };

    // Kompakt ohne Adresse (Wunsch 24.12.2026): das Spiel schreibt „Name, <small id=mission_address_N>Straße</small>“ → Komma am Namen weg,
    // Adresse als Hinweis beim Darüberfahren. Kompakt aus → alles wie vorher.
    function callCaption(cap, id, compact) {
        const t = cap.firstChild;
        const adr = cap.querySelector(`#mission_address_${id}`);
        if (!t || t.nodeType !== 3 || !adr) return;
        const name = t.data.replace(/,\s*$/, '');
        const want = !compact && adr.textContent.trim() ? `${name}, ` : name;
        if (compact ? t.data !== want : cap.dataset.lwpCap && t.data !== want) t.data = want;
        if (compact) { cap.dataset.lwpCap = '1'; const tip = adr.textContent.trim(); if (cap.title !== tip) cap.title = tip; }
        else if (cap.dataset.lwpCap) { delete cap.dataset.lwpCap; cap.removeAttribute('title'); }
    }

    // Stand eines Einsatzes als Symbol (nie nur Farbe). Farbe des Spiels: rot = unbearbeitet, gelb = bearbeitet (jemand vor Ort),
    // grün = in Durchführung (Bezeichnungen der Spiel-Filter, geprüft 25.12.2026). mine = eigene Fahrzeuge alarmiert.
    function callState(color, mine, missing) {
        if (color === 'green') return ['✅', 'In Durchführung – alles Nötige ist da'];
        if (missing && (mine || color === 'yellow')) return ['⚠️', 'Es fehlt noch etwas'];
        if (color === 'yellow') return ['⏳', 'In Bearbeitung'];
        if (color === 'red') return mine ? ['⏳', 'Fahrzeuge von dir alarmiert, noch nicht in Durchführung'] : ['🛑', 'Von dir noch nichts alarmiert'];
        return ['❔', 'Stand unbekannt'];
    }

    async function initCallList() {
        const eventMark = featOn('eventmark');
        const root = document.getElementById('missions');
        if (!root || document.getElementById('lwp-calllist') || await lssmModuleActive('extendedCallList')) return;
        const missions = await missionCache().catch(() => ({}));
        const cfg = Object.assign({ sort: 'spiel', compact: false, ally: '', head: false }, GM_getValue(CALLLIST_KEY, {}));
        const bars = new Map(); // Einsatz-ID → Messpunkte

        const style = document.createElement('style');
        style.textContent = `.missionSideBarEntry.lwp-cl-hide{display:none!important}
            .lwp-cl-state{margin-right:4px;font-size:14px;cursor:help}
            #missions-panel-head.lwp-head-off,#missions .mission-sorting.lwp-sort-off{display:none!important}
            .missionSideBarEntry.lwp-cd-hot>.panel{outline:2px solid #d9534f;outline-offset:-2px}
            .missionSideBarEntry.lwp-cd-hot .lwp-cl{color:#d9534f;font-weight:bold}
            .lwp-cl{font-size:11px;margin-left:4px;color:#888;white-space:nowrap}
            body.lwp-compact .missionSideBarEntry [id^="mission_missing_"],body.lwp-compact .missionSideBarEntry [id^="mission_patients_"],
            body.lwp-compact .missionSideBarEntry [id^="mission_patient_summary_"],body.lwp-compact .missionSideBarEntry [id^="mission_prisoners_"],
            body.lwp-compact .missionSideBarEntry [id^="mission_pump_progress_"],body.lwp-compact .missionSideBarEntry [id^="mission_bar_outer_"]{display:none!important}
            body.lwp-compact .missionSideBarEntry [id^="mission_address_"]{display:none!important}
            body.lwp-compact .missionSideBarEntry .lwp-cl{font-size:12px;color:inherit;font-weight:bold;float:right;margin:3px 0 0 8px}
            body.lwp-compact .missionSideBarEntry .panel{position:relative}
            body.lwp-compact .missionSideBarEntry .panel-heading{padding-left:32px;min-height:28px}
            body.lwp-compact .missionSideBarEntry .panel-body{padding:0;border:0}
            body.lwp-compact .missionSideBarEntry .panel-body>.row{margin:0}
            body.lwp-compact .missionSideBarEntry .panel-body .col-xs-1{position:absolute;left:6px;top:0;height:28px;width:auto;padding:0;display:flex;align-items:center}
            body.lwp-compact .missionSideBarEntry .mission_vehicle_state{height:20px!important;width:auto!important}`;
            // Kompakt: Einsatzsymbol nur per CSS links neben „Alarm“ – Element bleibt an seinem Platz, das Spiel färbt es weiter über die ID um
        document.head.appendChild(style);

        const bar = document.createElement('div');
        bar.id = 'lwp-calllist';
        bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:4px 0;font-size:12px';
        bar.innerHTML = `<span title="Wachenplaner">📋</span>
            <select class="form-control input-sm" style="width:auto;height:24px;padding:0 4px" title="Sortierung der Einsatzliste">
              <option value="spiel">Sortierung: Spiel</option><option value="credits">💰 Credits zuerst</option><option value="neu">🆕 Neueste zuerst</option></select>
            <button type="button" class="btn btn-xs btn-default" title="Nur Kopfzeilen der Einsätze zeigen">▭ Kompakt</button>
            <select class="form-control input-sm" data-lwp-ally style="width:auto;height:24px;padding:0 4px" title="Nur Verbandseinsätze filtern (eigene bleiben immer sichtbar)">
              <option value="">🤝 Verband: alle</option><option value="ohne">🤝 Verband: ohne mich</option><option value="5000">🤝 Verband: ab 5.000</option><option value="10000">🤝 Verband: ab 10.000</option><option value="20000">🤝 Verband: ab 20.000</option></select>
            <button type="button" class="btn btn-xs btn-default" data-lwp-swsig title="Ton bei neuem Sprechwunsch (Browser-Meldung, wenn der Tab im Hintergrund ist)"></button>
            ${missionSignalSelect()}
            <button type="button" class="btn btn-xs btn-default" data-lwp-head></button>`;
        root.insertAdjacentElement('beforebegin', bar);
        const sel = bar.querySelector('select');
        const ally = bar.querySelector('[data-lwp-ally]');
        ally.value = cfg.ally || '';
        ally.addEventListener('change', () => { cfg.ally = ally.value; save(); refresh(); });
        const btn = bar.querySelector('button');
        sel.value = cfg.sort;
        const save = () => GM_setValue(CALLLIST_KEY, cfg);
        const applyCompact = () => { document.body.classList.toggle('lwp-compact', cfg.compact); btn.classList.toggle('active', cfg.compact); btn.textContent = cfg.compact ? '▭ Kompakt ✅' : '▭ Kompakt'; };
        applyCompact();
        btn.addEventListener('click', () => { cfg.compact = !cfg.compact; save(); applyCompact(); refresh(); });
        sel.addEventListener('change', () => { cfg.sort = sel.value; save(); applyHead(); refresh(); });
        // Leiste des Spiels (Tempo, Filter, Suche) einklappen; seine Sortierung nur zeigen, wenn „Sortierung: Spiel“ gewählt ist.
        // Eingeklappt sagt der Knopf, ob dort etwas ausgeblendet, gesucht oder das Tempo angehalten ist – sonst fehlten Einsätze ohne Hinweis.
        const headBtn = bar.querySelector('[data-lwp-head]');
        const applyHead = () => {
            const head = document.getElementById('missions-panel-head');
            headBtn.style.display = head ? '' : 'none';
            if (!head) return;
            head.classList.toggle('lwp-head-off', !cfg.head);
            const srt = head.querySelector('.mission-sorting');
            if (srt) srt.classList.toggle('lwp-sort-off', cfg.sort !== 'spiel');
            const off = [...head.querySelectorAll('.mission_selection.btn-danger')].map((a) => a.getAttribute('title') || a.dataset.originalTitle || '').filter(Boolean);
            const q = ((head.querySelector('#search_input_field_missions') || {}).value || '').trim();
            const pause = head.querySelector('#mission_speed_pause');
            const paused = !!pause && getComputedStyle(pause).display !== 'none';
            const txt = `${cfg.head ? '▾' : '▸'} Filter${off.length ? ` (${off.length} aus)` : ''}${q ? ' 🔎' : ''}${paused ? ' ⏸️' : ''}`;
            if (headBtn.textContent !== txt) headBtn.textContent = txt;
            const tip = `Leiste des Spiels ${cfg.head ? 'einklappen' : 'zeigen'} (Tempo, Filter, Suche)${off.length ? ` · ausgeblendet: ${off.join(', ')}` : ''}${q ? ` · Suche: ${q}` : ''}${paused ? ' · Einsätze angehalten' : ''}`;
            if (headBtn.title !== tip) headBtn.title = tip;
            headBtn.setAttribute('aria-expanded', String(!!cfg.head));
        };
        headBtn.addEventListener('click', () => { cfg.head = !cfg.head; save(); applyHead(); });
        const sig = bar.querySelector('[data-lwp-swsig]');
        const applySig = () => { const on = swSignalCfg().on; sig.textContent = on ? '🔔 Sprechwunsch' : '🔕 Sprechwunsch'; sig.classList.toggle('active', on); sig.setAttribute('aria-pressed', String(on)); };
        bar.querySelector('[data-lwp-msig]').addEventListener('change', (ev) => missionSignalSet(ev.target.value));
        applySig();
        sig.addEventListener('click', () => { swSignalToggle(); applySig(); });

        // only: nur diese Einträge (v0.71.2: vorher bei jedem Countdown-Schritt alle Einsätze neu gerechnet)
        function refresh(only = null) {
            const now = Date.now();
            if (!only) applyHead();
            const entries = only || root.querySelectorAll('.missionSideBarEntry[mission_id]');
            for (const e of entries) {
                if (only && !e.isConnected) continue;
                const id = e.getAttribute('mission_id');
                const cr = missionCredits(missions, e.getAttribute('mission_type_id'), e.getAttribute('data-additive-overlays') || '');
                // Restzeit: Breite des Balkens mitschreiben (höchstens 10 Min. zurück)
                const b = e.querySelector(`#mission_bar_${id}`);
                const w = b ? parseFloat(b.style.width) : NaN;
                let eta = null;
                if (isFinite(w)) {
                    const s = (bars.get(id) || []).filter((p) => now - p.t < 600000 && p.w >= w); // springt der Balken hoch (neue Anforderung), neu messen
                    s.push({ t: now, w });
                    bars.set(id, s);
                    eta = etaMinutes(s);
                }
                const pat = e.querySelectorAll(`#mission_patients_${id} > *`).length;
                const pri = e.querySelectorAll(`#mission_prisoners_${id} > *`).length;
                // Countdown des Spiels: bald vorbei und noch Fahrzeuge fehlen → ⏰ + roter Rahmen
                const cdEl = e.querySelector('.mission_overview_countdown');
                const cd = cdEl ? cdSeconds(cdEl.textContent, cdEl.getAttribute('timeleft')) : null;
                const miss = e.querySelector(`#mission_missing_${id}`);
                const hot = cdHot(cd, miss ? miss.textContent : '');
                e.classList.toggle('lwp-cd-hot', hot);
                const txt = [eventMark && missionSourceOf(e) === 'event' && '🎪 Großeinsatz', hot && `⏰ ${fmtSec(cd)} – es fehlt noch`, cr && `💰 ${cr.toLocaleString('de-DE')}`, eta > 0 && `⏱ ~${eta} Min.`, pat && `🩺 ${pat}`, pri && `⛓️ ${pri}`].filter(Boolean).join(' · ');
                let tag = e.querySelector('.lwp-cl');
                const cap = e.querySelector(`#mission_caption_${id}`);
                if (cap) callCaption(cap, id, cfg.compact);
                if (!tag && cap) { tag = document.createElement('span'); tag.className = 'lwp-cl'; cap.insertAdjacentElement('afterend', tag); }
                if (tag && tag.textContent !== txt) tag.textContent = txt;
                // Stand als Symbol vor dem Alarm-Knopf
                const pan = e.querySelector('.panel');
                const part = e.querySelector(`#mission_participant_${id}`);
                const [sym, tip] = callState(((pan && pan.className.match(/mission_panel_(red|yellow|green)/)) || [])[1], !!part && !part.classList.contains('hidden'), !!miss && !!miss.textContent.trim());
                let st = e.querySelector('.lwp-cl-state');
                if (!st) { const al = e.querySelector(`#alarm_button_${id}`) || cap; if (al) { st = document.createElement('span'); st.className = 'lwp-cl-state'; al.insertAdjacentElement('beforebegin', st); } }
                if (st && st.textContent !== sym) st.textContent = sym;
                if (st && st.title !== tip) { st.title = tip; st.setAttribute('aria-label', tip); }
                // Sortierung nur optisch
                const list = e.parentElement;
                if (cfg.sort !== 'spiel' && list && list.style.display !== 'flex') Object.assign(list.style, { display: 'flex', flexDirection: 'column' });
                if (cfg.sort === 'spiel' && list && list.style.display === 'flex') { list.style.display = ''; list.style.flexDirection = ''; }
                e.style.order = cfg.sort === 'spiel' ? '' : String(callSortKey(cfg.sort, { id, cr }));
                // Verbandseinsätze filtern: „ohne mich“ = Personen-Symbol des Spiels ausgeblendet (eigene Fahrzeuge noch nicht dort)
                const inAlly = !!e.closest('[id^="mission_list"][id*="alliance"]');
                const p = e.querySelector(`#mission_participant_${id}`);
                const show = !inAlly || callAllianceVisible(cfg.ally, { mine: !!p && !p.classList.contains('hidden'), credits: cr || 0 });
                e.classList.toggle('lwp-cl-hide', !show);
            }
            if (!only) { const ids = new Set([...entries].map((e) => e.getAttribute('mission_id'))); for (const id of bars.keys()) if (!ids.has(id)) bars.delete(id); }
            mo.takeRecords(); // eigene Änderungen zählen nicht
        }
        let t = null;
        const dirty = new Set();
        let all = false; // Einsatz dazu/weg oder Leiste des Spiels geändert → alles neu
        const mo = new MutationObserver((muts) => {
            // eigene Änderungen und fremde Klassenwechsel (außer Einsatzfarbe) überspringen
            if (muts.every((m) => m.target.classList && (m.type === 'attributes' ? !m.target.classList.contains('panel') : /(^| )lwp-cl/.test(m.target.className)))) return;
            for (const m of muts) {
                const e = m.target.closest('.missionSideBarEntry[mission_id]');
                if (!e) { all = true; continue; }
                if (dirty.has(e)) continue;
                // Countdown-Schritt: nur wichtig, wenn der Einsatz deshalb hervorgehoben ist oder es jetzt wird
                const cd = m.type === 'childList' && m.target.closest('.mission_overview_countdown');
                if (cd && !e.classList.contains('lwp-cd-hot')) {
                    const miss = e.querySelector(`#mission_missing_${e.getAttribute('mission_id')}`);
                    if (!cdHot(cdSeconds(cd.textContent, cd.getAttribute('timeleft')), miss ? miss.textContent : '')) continue;
                }
                dirty.add(e);
            }
            if (t || (!all && !dirty.size)) return;
            t = setTimeout(() => {
                t = null;
                const only = all ? null : [...dirty];
                all = false;
                dirty.clear();
                if (!document.hidden) refresh(only);
            }, 1000);
        });
        refresh();
        setInterval(() => { if (!document.hidden) refresh(); }, 10000);
        mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        // Tab im Hintergrund: nichts zeichnen, beim Zurückkehren sofort
        document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    }
    // ---------------------------------------------------------------
    // Fahrzeugliste der Wachenseite (Ersatz für LSSM „extendedBuilding“)
    // - Fahrzeugtyp hinter dem Namen (wenn der Name ihn nicht nennt)
    // - Besatzung zugewiesen/max mit Symbol (nur Fahrzeuge mit Pflichtausbildung), Link zur Personalzuweisung (nur Link)
    // - Status-Knopf je Fahrzeug: ⏸ 6 (aus dem Dienst) bzw. ▶ 2 (zurück) – 1 Klick = 1 Fahrzeug, Doppelklick-Sperre
    //   (GET /vehicles/<id>/set_fms/<2|6>, wie der Fahrzeugstatus im Wachenplaner seit v0.18; vom Nutzer freigegeben 22.12.2026)
    // Im Spiel geprüft 22.12.2026: #vehicle_table, Spalten Bild | Name | Bearbeiten | FMS | Einsatz | Besatzung
    // ---------------------------------------------------------------
    // Besatzung → { sym, text }. max = eigener Höchstwert (max_personnel_override) oder Katalog
    function crewBadge(assigned, min, max) {
        if (assigned === null || assigned === undefined || assigned === '' || !Number.isFinite(Number(assigned)) || !max) return { sym: '❔', text: `?/${max || '?'}` };
        assigned = Number(assigned);
        if (assigned >= max) return { sym: '✅', text: `${assigned}/${max}` };
        if (min && assigned < min) return { sym: '⚠️', text: min >= max ? `${assigned}/${max}` : `${assigned}/${max} (min ${min})` };
        return { sym: '🔁', text: `${assigned}/${max}` };
    }
    // Zahl aus der Spalte „Besatzung (Maximal)“ (nur die erste ganze Zahl, sonst 0)
    const gameCrewMax = (text) => { const m = String(text || '').trim().match(/^(\d+)/); return m ? Number(m[1]) : 0; };
    // Welcher Status-Wechsel ist erlaubt? 1/2 → 6, 6 → 2, sonst (im Einsatz) keiner
    const fmsToggleTarget = (fmsNow) => ([1, 2].includes(Number(fmsNow)) ? 6 : Number(fmsNow) === 6 ? 2 : null);

    async function enhanceVehicleTable(catalog, vehicles) {
        const table = document.getElementById('vehicle_table');
        if (!table || await lssmModuleActive('extendedBuilding')) return;
        const byId = new Map(vehicles.map((v) => [String(v.id), v]));
        for (const tr of table.querySelectorAll('tbody tr')) {
            const a = tr.querySelector('a[href^="/vehicles/"]:not([href$="/edit"])');
            const v = a && byId.get((a.getAttribute('href').match(/\/vehicles\/(\d+)/) || [])[1]);
            if (!v || tr.dataset.lwpVeh) continue;
            tr.dataset.lwpVeh = '1';
            const c = catalog.vehicles[v.vehicle_type] || {};
            if (c.caption && !nameHasType(a.textContent, c.caption)) {
                const s = document.createElement('small');
                s.style.cssText = 'color:#888;display:block';
                s.textContent = c.caption;
                a.insertAdjacentElement('afterend', s);
            }
            const delay = featOn('delay') ? Number(v.alarm_delay) || 0 : 0;
            if (delay > 0) {
                const s = document.createElement('small');
                s.className = 'lwp-delay';
                s.style.cssText = 'display:block;font-weight:bold';
                s.textContent = `⏱️ +${delay} s`;
                s.title = `Ausrückeverzögerung: fährt ${delay} Sekunden später los (Fahrzeug bearbeiten)`;
                a.insertAdjacentElement('afterend', s);
            }
            // Besatzung nur bei Fahrzeugen mit Pflichtausbildung: alle anderen besetzt das Spiel selbst aus der Wache
            // (im Spiel gesehen 22.12.2026: DLK 23 mit 0 zugewiesen fährt normal). Ziel wie im Wachenplaner-Kasten (assignRequirement).
            const needs = hasCrewTraining(c);
            const crewCell = tr.cells[tr.cells.length - 1];
            // Höchstwert: die Zahl, die das Spiel in „Besatzung (Maximal)“ zeigt (eigene Einstellung des Fahrzeugs);
            // Katalog/override nur, wenn sie fehlt (im Spiel gesehen 22.12.2026: GW-G zeigt 3, Katalog sagt 9)
            const max = gameCrewMax(crewCell && crewCell.textContent) || Number(v.max_personnel_override) || (c.staff && c.staff.max) || 0;
            const b = needs ? crewBadge(v.assigned_personnel_count, Math.min(assignRequirement(v, c).target || max, max), max) : null;
            if (crewCell && b) {
                const l = document.createElement('a');
                l.href = `/vehicles/${v.id}/zuweisung`;
                l.className = 'btn btn-default btn-xs';
                l.style.marginLeft = '6px';
                l.title = 'Zugewiesenes Personal / Höchstwert – Personal zuweisen (Wachenplaner)';
                l.textContent = `${b.sym} 👥 ${b.text}`;
                crewCell.appendChild(l);
            }
            const fmsCell = tr.cells[3];
            if (!fmsCell) continue;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-default btn-xs';
            btn.style.marginLeft = '4px';
            let now = Number(v.fms_real ?? v.fms_show);
            const draw = () => {
                const t = fmsToggleTarget(now);
                btn.style.display = t ? '' : 'none';
                btn.textContent = t === 6 ? '⏸ 6' : '▶ 2';
                btn.title = t === 6 ? 'Fahrzeug aus dem Dienst nehmen (Status 6)' : 'Fahrzeug wieder in Dienst stellen (Status 2)';
            };
            draw();
            btn.addEventListener('click', async () => {
                const t = fmsToggleTarget(now);
                if (!t || btn.disabled) return;
                btn.disabled = true;
                try {
                    const r = await fetch(`/vehicles/${v.id}/set_fms/${t}`, { credentials: 'same-origin' });
                    if (!r.ok) throw new Error(`HTTP ${r.status}`);
                    now = t;
                    const f = fmsCell.querySelector('.building_list_fms');
                    if (f) { f.textContent = String(t); f.className = f.className.replace(/building_list_fms_\d+/, `building_list_fms_${t}`); }
                } catch (e) {
                    btn.title = `🛑 Status nicht geändert (${e.message})`;
                } finally {
                    draw();
                    // Sperre noch 1,5 s: ein Doppelklick darf den Status nicht gleich wieder zurückschalten
                    setTimeout(() => { btn.disabled = false; }, 1500);
                }
            });
            fmsCell.appendChild(btn);
        }
    }
    // ---------------------------------------------------------------
    // Gebäudeliste filtern (Ersatz für LSSM „buildingListFilter“) – Hauptseite, nur Anzeige
    // Knöpfe nach Bereich über #building_list (li[building_type_id], im Spiel geprüft 22.12.2026), Leiste bleibt oben.
    // Mehrere Bereiche gleichzeitig möglich; Auswahl wird gemerkt. Blendet nur aus (eigene Klasse), entfernt nichts.
    // ---------------------------------------------------------------
    const BFILTER_KEY = 'lwp_bfilter';
    const BUILDING_GROUPS = [
        { k: 'fw', label: '🚒 FW', types: [0, 18] },
        { k: 'rd', label: '🚑 RD', types: [2, 20, 5, 12, 21] },
        { k: 'pol', label: '🚓 Polizei', types: [6, 19, 11, 13, 17, 24, 29, 16] },
        { k: 'thw', label: '🔧 THW', types: [9] },
        { k: 'wasser', label: '🌊 Wasser/Berg', types: [15, 25, 26, 28] },
        { k: 'schule', label: '🎓 Schulen', types: [1, 3, 8, 10, 27] },
        { k: 'rest', label: '🏥 Sonstige', types: [4, 7, 14, 22, 23] },
    ];
    // Bereich eines Gebäudetyps (unbekannte neue Typen → „rest“)
    const buildingGroupOf = (type) => (BUILDING_GROUPS.find((g) => g.types.includes(Number(type))) || { k: 'rest' }).k;
    // Sichtbar? Leere Auswahl = alles zeigen
    const buildingVisible = (type, selected) => !selected.length || selected.includes(buildingGroupOf(type));

    async function initBuildingFilter() {
        const ul = document.getElementById('building_list');
        if (!ul || document.getElementById('lwp-bfilter') || await lssmModuleActive('buildingListFilter')) return;
        let sel = GM_getValue(BFILTER_KEY, []);
        const st = document.createElement('style');
        st.textContent = '#building_list li.lwp-bf-hidden{display:none!important} #btn-group-building-select.lwp-bf-game{display:none!important}';
        document.head.appendChild(st);
        const bar = document.createElement('div');
        bar.id = 'lwp-bfilter';
        bar.style.cssText = 'position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:3px;padding:3px 0;background:inherit';
        const bg = getComputedStyle(ul.parentElement).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)') bar.style.backgroundColor = bg;
        ul.insertAdjacentElement('beforebegin', bar);
        const present = () => new Set([...ul.querySelectorAll('li[building_type_id]')].map((li) => buildingGroupOf(li.getAttribute('building_type_id'))));
        const apply = () => {
            for (const li of ul.querySelectorAll('li[building_type_id]')) li.classList.toggle('lwp-bf-hidden', !buildingVisible(li.getAttribute('building_type_id'), sel));
        };
        const draw = () => {
            const have = present();
            bar.innerHTML = `<button type="button" class="btn btn-xs ${sel.length ? 'btn-default' : 'btn-success'}" data-k="">${sel.length ? '' : '✅ '}Alle</button>`
                + BUILDING_GROUPS.filter((g) => have.has(g.k)).map((g) => `<button type="button" class="btn btn-xs ${sel.includes(g.k) ? 'btn-success' : 'btn-default'}" data-k="${g.k}">${sel.includes(g.k) ? '✅ ' : ''}${g.label}</button>`).join('');
        };
        bar.addEventListener('click', (e) => {
            const b = e.target.closest('button[data-k]');
            if (!b) return;
            const k = b.dataset.k;
            sel = !k ? [] : sel.includes(k) ? sel.filter((x) => x !== k) : [...sel, k];
            GM_setValue(BFILTER_KEY, sel);
            draw(); apply();
        });
        draw(); apply();
        // Kategorien des Spiels ausblenden (Wunsch 24.12.2026: nur eine Leiste). Ist dort etwas abgewählt, bleiben sie sichtbar –
        // sonst fehlten Wachen in der Liste, ohne dass man sie zurückholen könnte.
        const game = document.getElementById('btn-group-building-select');
        if (game) {
            const hideGame = () => {
                const all = [...game.querySelectorAll('.building_selection')];
                game.classList.toggle('lwp-bf-game', all.length > 0 && all.every((b) => b.classList.contains('btn-success')));
            };
            hideGame();
            new MutationObserver((m) => { if (m.some((x) => x.target !== game)) hideGame(); }).observe(game, { attributes: true, attributeFilter: ['class'], subtree: true });
        }
        // Neue Gebäude (Bau, Nachladen) ebenfalls filtern
        let t = null;
        new MutationObserver(() => { if (!t) t = setTimeout(() => { t = null; apply(); }, 500); }).observe(ul, { childList: true });
    }
    // ---------------------------------------------------------------
    // Chat & Allgemeines (Ersatz für LSSM „chatExtras“ und „generalExtensions“) – Hauptseite, nur Anzeige
    // - Chat: Uhrzeit an jeder Nachricht, Erwähnung/Flüstern farbig + 🔔, Links klickbar (ohne Bildvorschau:
    //   fremde Bilder würden deine IP an beliebige Seiten schicken)
    // - Tab-Titel: „🔔 2 · 🚑 3 · Leitstellenspiel“ – ungelesene Erwähnungen (solange der Tab im Hintergrund ist) und Sprechwünsche
    // - Neues Gebäude: zuletzt gewählter Gebäudetyp und Leitstelle sind vorausgewählt (bauen musst du selbst)
    // Im Spiel geprüft 22.12.2026: allianceChat(e) mit e.id, e.message, e.username, e.whisper, e.iso_timestamp; li#chat_message_<id>
    // ---------------------------------------------------------------
    const titleBadges = {
        parts: {}, base: null,
        set(key, text) {
            if (this.base === null) this.base = document.title;
            if (text) this.parts[key] = text; else delete this.parts[key];
            const pre = ['mention', 'sw'].map((k) => this.parts[k]).filter(Boolean).join(' · ');
            document.title = pre ? `${pre} · ${this.base}` : this.base;
        },
    };

    // Wird der Nutzer erwähnt? (@Name oder Name als eigenes Wort, Groß/klein egal)
    function chatMentions(message, username) {
        if (!username || !message) return false;
        const u = String(username).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(^|[^\\wäöüß])@?${u}($|[^\\wäöüß])`, 'i').test(String(message));
    }
    const chatTime = (iso) => { const t = Date.parse(iso); return isFinite(t) ? new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : ''; };
    // Text in Teile zerlegen: [{ text } | { url }] – nur http(s), Satzzeichen am Ende gehören nicht zum Link
    function splitLinks(text) {
        const out = [];
        let last = 0;
        for (const m of String(text).matchAll(/https?:\/\/[^\s<>"']+/g)) {
            let url = m[0].replace(/[.,;:!?)\]]+$/, '');
            if (m.index > last) out.push({ text: text.slice(last, m.index) });
            out.push({ url });
            last = m.index + url.length;
        }
        if (last < text.length) out.push({ text: text.slice(last) });
        return out;
    }

    async function initChatExtras() {
        if (await lssmModuleActive('chatExtras')) return;
        const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const orig = w.allianceChat;
        if (typeof orig !== 'function') return;
        const me = w.username || '';
        let unread = 0;
        document.addEventListener('visibilitychange', () => { if (!document.hidden) { unread = 0; titleBadges.set('mention', ''); } });
        const linkify = (el) => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            const nodes = [];
            while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('a') && /https?:\/\//.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
            for (const n of nodes) {
                const frag = document.createDocumentFragment();
                for (const p of splitLinks(n.nodeValue)) {
                    if (p.text) frag.appendChild(document.createTextNode(p.text));
                    else { const a = document.createElement('a'); a.href = p.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = p.url; frag.appendChild(a); }
                }
                n.replaceWith(frag);
            }
        };
        w.allianceChat = function (e) {
            const r = orig.apply(this, arguments);
            try {
                const li = e && document.getElementById(`chat_message_${e.id}`);
                if (li && !li.dataset.lwp) {
                    li.dataset.lwp = '1';
                    const t = chatTime(e.iso_timestamp);
                    if (t && !/\b\d{1,2}:\d{2}\b/.test(li.textContent)) {
                        const s = document.createElement('small');
                        s.style.cssText = 'color:#888;margin-right:4px';
                        s.textContent = t;
                        li.prepend(s);
                    }
                    const mine = String(e.user_id) === String(w.user_id);
                    const hit = !mine && (e.whisper || chatMentions(e.message, me));
                    if (hit) {
                        li.style.cssText += ';background:rgba(255,193,7,.18);border-left:3px solid #f0ad4e;padding-left:3px';
                        li.prepend(document.createTextNode(e.whisper ? '🤫 ' : '🔔 '));
                        if (document.hidden) { unread++; titleBadges.set('mention', `🔔 ${unread}`); }
                    }
                    const txt = li.querySelector('.chat-message-text') || li;
                    linkify(txt);
                }
            } catch (err) { /* nur Anzeige */ }
            return r;
        };
    }

    // Neues Gebäude: letzten Typ + Leitstelle vorauswählen (nur Auswahl im Formular, kein Bauen)
    const NEWBUILD_KEY = 'lwp_newbuild';
    async function initNewBuildingMemory() {
        if (await lssmModuleActive('generalExtensions')) return;
        let open = false;
        new MutationObserver(() => {
            if (!document.getElementById('new_building')) { open = false; return; }
            const form = document.querySelector('#new_building[action="/buildings"]');
            if (!form) { open = false; return; }
            if (open) return;
            open = true;
            const mem = GM_getValue(NEWBUILD_KEY, {});
            for (const [id, key] of [['building_building_type', 'type'], ['building_leitstelle_building_id', 'ls']]) {
                const sel = form.querySelector(`#${id}`);
                if (!sel) continue;
                if (mem[key] && [...sel.options].some((o) => o.value === mem[key]) && sel.value !== mem[key]) {
                    sel.value = mem[key];
                    sel.dispatchEvent(new Event('change', { bubbles: true }));
                }
                sel.addEventListener('change', () => { const m = GM_getValue(NEWBUILD_KEY, {}); m[key] = sel.value; GM_setValue(NEWBUILD_KEY, m); });
            }
        }).observe(document.body, { childList: true, subtree: true });
    }
    // ---------------------------------------------------------------
    // Verbands-Aktivität (für Admins) – nur lesen; seit v0.53 im Geräte-Abgleich (Gist-Datei lwp-aktivitaet.json)
    // Das Spiel zeigt pro Mitglied nur „Verdiente Credits“ (Gesamtsumme) und „online ja/nein“, kein „zuletzt online“.
    // Deshalb: einmal am Tag die Mitgliederliste lesen und die Credits merken. Wer seitdem verdient hat, spielt.
    // - Mitgliederseite /verband/mitglieder/<id>: Knopf „📊 Aktivität“ mit Zählern und Tabelle (Credits/Tag), Namen kopieren
    // - Hauptseite: misst danach selbst einmal am Tag weiter (nur wenn die Übersicht schon einmal geöffnet wurde)
    // - Nicht im Export (Datei); im geheimen Gist nur, wenn der Abgleich eingerichtet ist
    // Im Spiel geprüft 23.12.2026: /api/allianceinfo → id, users[{id,name,roles,online}]; Mitgliederseite 20 pro Seite (?page=N),
    // Spalten Name | Rolle | Verdiente Credits | Mitglied seit (leer) | (leer)
    // ---------------------------------------------------------------
    const ACT_KEY = 'lwp_alliance_activity'; // { alliance, names: {id: name}, roles: {id: rolle}, snaps: [{ t, c: {id: credits} }] }
    const ACT_KEEP = 60 * 86400000;
    const ACT_SAME = 20 * 3600000;   // ab diesem Abstand gilt „nichts verdient“ als inaktiv
    const ACT_MIN = 6 * 3600000;     // Mindestabstand für einen Vergleich
    const actDay = (t) => new Date(t).toDateString(); // eine Messung je Kalendertag (wie mergeActivity)
    const ACT_WEEK = 3 * 86400000;   // Vergleich bevorzugt mit einer Messung, die mind. 3 Tage alt ist
    const actDecode = htmlText;
    // Eine Seite der Mitgliederliste → [{ id, name, role, credits }] (ohne DOM, damit auch im Test lesbar)
    function actParseMembers(html) {
        const body = String(html).split(/<tbody[^>]*>/i).slice(1).join('');
        const out = [];
        for (const tr of body.split(/<tr[\s>]/i).slice(1)) {
            const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => x[1]);
            const link = cells[0] && cells[0].match(/<a[^>]*href="\/profile\/(\d+)"[^>]*>([\s\S]*?)<\/a>/i);
            if (!link || cells.length < 3) continue;
            out.push({ id: link[1], name: actDecode(link[2]), role: actDecode(cells[1]), credits: Number(actDecode(cells[2]).replace(/\D/g, '')) || 0 });
        }
        return out;
    }
    // Neue Messung dazu (ersetzt eine von heute), alte über 60 Tage weg, anderer Verband → neu anfangen
    function actAddSnapshot(state, alliance, members, now = Date.now()) {
        const s = state && state.alliance === alliance ? { ...state, names: { ...state.names }, roles: { ...(state.roles || {}) }, snaps: [...state.snaps] } : { alliance, names: {}, roles: {}, snaps: [] };
        const c = {};
        for (const m of members) { c[m.id] = m.credits; s.names[m.id] = m.name; if (m.role !== undefined) s.roles[m.id] = m.role; }
        for (const id of Object.keys(s.names)) if (!(id in c)) { delete s.names[id]; delete s.roles[id]; } // ausgetreten
        const last = s.snaps[s.snaps.length - 1];
        if (last && actDay(last.t) === actDay(now)) s.snaps.pop();
        s.snaps.push({ t: now, c });
        s.snaps = s.snaps.filter((x) => now - x.t <= ACT_KEEP);
        return s;
    }
    const actDue = (state, now = Date.now()) => !state || !state.snaps.length || (now - state.snaps[state.snaps.length - 1].t >= ACT_MIN && actDay(state.snaps[state.snaps.length - 1].t) !== actDay(now));
    // Einstufen: ✅ verdient, ⚠️ sehr wenig (unter 10 % des mittleren Aktiven), 🛑 nichts verdient, ❔ neu / noch kein Vergleich
    function actClassify(state, now = Date.now()) {
        if (!state || !state.snaps.length) return [];
        const cur = state.snaps[state.snaps.length - 1];
        const older = state.snaps.slice(0, -1);
        const ref = [...older].reverse().find((x) => cur.t - x.t >= ACT_WEEK) || older.find((x) => cur.t - x.t >= ACT_MIN) || null;
        const rows = Object.keys(cur.c).map((id) => {
            const r = { id, name: state.names[id] || `#${id}`, role: (state.roles || {})[id] || '', credits: cur.c[id], level: 'unk', perDay: null, days: null };
            if (!ref) { r.why = older.length ? 'Vergleich in ein paar Stunden' : 'Vergleich ab morgen'; return r; }
            if (!(id in ref.c)) { r.why = 'neu im Verband'; return r; }
            r.days = Math.round((cur.t - ref.t) / 86400000 * 10) / 10;
            r.perDay = Math.max(0, cur.c[id] - ref.c[id]) / ((cur.t - ref.t) / 86400000);
            if (!r.perDay && cur.t - ref.t < ACT_SAME) { r.why = `noch nichts seit ${Math.round((cur.t - ref.t) / 3600000)} Std.`; r.perDay = null; return r; }
            r.level = r.perDay > 0 ? 'ok' : 'bad';
            return r;
        });
        const pos = rows.filter((r) => r.perDay > 0).map((r) => r.perDay).sort((a, b) => a - b);
        const median = pos.length ? pos[Math.floor(pos.length / 2)] : 0;
        for (const r of rows) if (r.level === 'ok' && r.perDay < median * 0.1) r.level = 'warn';
        const rank = { ok: 0, warn: 1, unk: 2, bad: 3 };
        return rows.sort((a, b) => rank[a.level] - rank[b.level] || (b.perDay || 0) - (a.perDay || 0) || a.name.localeCompare(b.name, 'de'));
    }
    const actCounts = (rows) => rows.reduce((n, r) => { n[r.level]++; return n; }, { ok: 0, warn: 0, unk: 0, bad: 0 });
    // Geräte-Abgleich (v0.53): Messungen zweier Geräte vereinen – je Kalendertag die späteste, über 60 Tage alt weg.
    // Namen/Rollen und Mitgliederkreis von der neuesten Messung. Anderer Verband → der Stand mit der neueren Messung.
    function mergeActivity(a, b, now = Date.now()) {
        const ok = (s) => s && typeof s === 'object' && s.alliance && Array.isArray(s.snaps) && s.snaps.length ? s : null;
        const A = ok(a);
        const B = ok(b);
        if (!A || !B) return A || B || null;
        const lastT = (s) => s.snaps[s.snaps.length - 1].t;
        const [old, neu] = lastT(A) > lastT(B) ? [B, A] : [A, B];
        if (old.alliance !== neu.alliance) return neu;
        const byDay = new Map();
        for (const x of [...old.snaps, ...neu.snaps].sort((p, q) => p.t - q.t)) {
            if (x && x.c && now - x.t <= ACT_KEEP) byDay.set(new Date(x.t).toDateString(), x);
        }
        const snaps = [...byDay.values()];
        if (!snaps.length) return neu;
        const cur = snaps[snaps.length - 1].c;
        const names = {};
        const roles = {};
        for (const id of Object.keys(cur)) {
            names[id] = (neu.names || {})[id] || (old.names || {})[id] || `#${id}`;
            const r = (neu.roles || {})[id] !== undefined ? neu.roles[id] : (old.roles || {})[id];
            if (r !== undefined) roles[id] = r;
        }
        return { alliance: neu.alliance, names, roles, snaps };
    }

    // ---- Anzeige und Laden ----
    // Alle Seiten der Mitgliederliste lesen (nacheinander, kurze Pause, höchstens 30 Seiten)
    async function actFetchMembers(alliance) {
        const all = new Map();
        for (let p = 1; p <= 30; p++) {
            const html = await fetch(`/verband/mitglieder/${alliance}?page=${p}`, { credentials: 'include' }).then((r) => r.text());
            const got = actParseMembers(html).filter((m) => !all.has(m.id));
            if (!got.length) break;
            for (const m of got) all.set(m.id, m);
            await new Promise((r) => setTimeout(r, 400));
        }
        return [...all.values()];
    }
    // Nur Verbandsleitung (Wunsch 25.12.2026): Gründer, Admin, Co-Admin laut Spiel (role_flags, im Spiel geprüft 25.12.2026).
    // Andere Rechte (Lehrgänge, Finanzen, Sprechwunsch-Admin …) reichen nicht. Unklar → nein.
    function actAllowed(info, userId) {
        const me = userId && info && Array.isArray(info.users) ? info.users.find((u) => String(u.id) === String(userId)) : null;
        const f = (me && me.role_flags) || {};
        return f.owner === true || f.admin === true || f.coadmin === true;
    }
    async function actInfo() {
        const info = await fetch('/api/allianceinfo', { credentials: 'include' }).then((r) => r.json());
        if (!info || !info.id) throw new Error('Kein Verband');
        const own = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).user_id || (await gameJson('/api/credits')).user_id;
        if (!actAllowed(info, own)) throw new Error('Nur für Verbands-Admins und Co-Admins');
        return info;
    }
    async function actMeasure() {
        const info = await actInfo();
        const members = await actFetchMembers(info.id);
        if (!members.length) throw new Error('Mitgliederliste leer');
        const state = actAddSnapshot(GM_getValue(ACT_KEY, null), info.id, members);
        GM_setValue(ACT_KEY, state);
        scheduleSync(); // neue Messung an die anderen Geräte
        return { state, online: new Set((info.users || []).filter((u) => u.online).map((u) => String(u.id))) };
    }
    // Hauptseite: einmal am Tag still weitermessen, aber nur wenn die Übersicht schon benutzt wird
    function initAllianceActivityAuto() {
        const run = () => { const st = GM_getValue(ACT_KEY, null); if (st && actDue(st)) actMeasure().catch(() => null); };
        setTimeout(run, 30000);
        setInterval(run, 60 * 60000); // Spiel bleibt oft über Nacht offen → stündlich schauen, ob ein neuer Tag fällig ist
    }
    async function initAllianceActivity() {
        const table = document.querySelector('table');
        try { await actInfo(); } catch (e) { return; } // ohne Verbandsleitung weder Knopf noch gespeicherte Werte
        if (!table || document.getElementById('lwp-act')) return;
        const box = document.createElement('div');
        box.id = 'lwp-act';
        box.style.cssText = 'margin:8px 0;padding:8px;border:1px solid #ccc;border-radius:4px;font-size:13px';
        box.innerHTML = `<button type="button" class="btn btn-default btn-sm" data-act="go">📊 Aktivität messen</button>
            <span class="lwp-act-msg" style="margin-left:8px;color:#666"></span><div class="lwp-act-out"></div>`;
        table.insertAdjacentElement('beforebegin', box);
        const msg = box.querySelector('.lwp-act-msg');
        const out = box.querySelector('.lwp-act-out');
        const fmt = (n) => Math.round(n).toLocaleString('de-DE');
        let rows = [];
        const render = (state, online) => {
            rows = actClassify(state);
            const n = actCounts(rows);
            const first = state.snaps[0];
            const since = first ? new Date(first.t).toLocaleDateString('de-DE') : '–';
            const tr = rows.map((r) => `<tr><td>${SYM[r.level]}</td><td><a href="/profile/${esc(r.id)}">${esc(r.name)}</a>${online && online.has(r.id) ? ' <span title="gerade online">🟢</span>' : ''}</td>
                <td style="color:#666">${esc(r.role)}</td><td style="text-align:right">${r.perDay === null ? esc(r.why || '') : `${fmt(r.perDay)}/Tag`}</td><td style="color:#666">${r.days ? `über ${String(r.days).replace('.', ',')} Tage` : ''}</td></tr>`).join('');
            out.innerHTML = `<p style="margin:8px 0 4px"><b>${SYM.ok} ${n.ok} aktiv · ${SYM.warn} ${n.warn} wenig · ${SYM.bad} ${n.bad} inaktiv · ${SYM.unk} ${n.unk} unklar</b>
                <span style="color:#666">– gemessen seit ${esc(since)}, ${state.snaps.length} Messung(en), letzte ${esc(new Date(state.snaps[state.snaps.length - 1].t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}${syncCfg().token ? ' (alle Geräte)' : ' auf diesem Gerät'}</span></p>
                <p style="margin:0 0 6px;color:#666">Credits/Tag = verdiente Credits seit der Vergleichsmessung. ${SYM.warn} = unter 10 % eines mittleren Aktiven.</p>
                <button type="button" class="btn btn-default btn-xs" data-act="copy">📋 Namen der Aktiven kopieren (${n.ok + n.warn})</button>
                <table class="table table-condensed" style="margin-top:6px"><thead><tr><th></th><th>Name</th><th>Rolle</th><th style="text-align:right">Credits</th><th></th></tr></thead><tbody>${tr}</tbody></table>`;
        };
        const saved = GM_getValue(ACT_KEY, null);
        if (saved && saved.snaps && saved.snaps.length) render(saved, null);
        box.addEventListener('click', async (e) => {
            const b = e.target.closest('button[data-act]');
            if (!b || b.disabled) return;
            if (b.dataset.act === 'copy') {
                const names = rows.filter((r) => r.level === 'ok' || r.level === 'warn').map((r) => r.name).join(', ');
                try { await navigator.clipboard.writeText(names); msg.textContent = `${SYM.ok} kopiert`; } catch (err) { msg.textContent = `${SYM.bad} Kopieren ging nicht`; }
                return;
            }
            b.disabled = true;
            msg.textContent = `${SYM.wip} lese Mitgliederliste …`;
            try {
                const { state, online } = await actMeasure();
                render(state, online);
                msg.textContent = `${SYM.ok} ${Object.keys(state.snaps[state.snaps.length - 1].c).length} Mitglieder gelesen`;
            } catch (err) { msg.textContent = `${SYM.bad} ${err.message || 'Fehler beim Lesen'}`; }
            b.disabled = false;
        });
    }
    // ---------------------------------------------------------------
    // Verband (v0.51.0) – alles nur Anzeige, jede Spielaktion klickst du selbst
    // 1. Reiter „Verband“: freie Verbandslehrgänge (mit deinem Ausbildungsbedarf) und Verbands-Krankenhäuser (für Admins)
    // 2. Sprechwunsch: ⭐ markiert ein empfohlenes Krankenhaus – anfahren musst du selbst
    // 3. Einsatzliste: Filter für Verbandseinsätze (ohne mich / ab X Credits)
    // Im Spiel geprüft 23.12.2026: /api/alliance_schoolings → {result:[{id, education_title, running, open_spaces, finish_time, building_id}]};
    // /api/alliance_buildings → [{id, caption, building_type (4 = KH), level, patient_count, extensions:[{caption, available, enabled}],
    // alliance_share_credits_percentage, enabled}]; Betten = 10 + Stufe (eigene KH: Stufe 20 → 30 Betten, Stufe 0 → 10)
    // ---------------------------------------------------------------
    const VB_KH_TYPE = 4;
    const VB_KH_MAX_LEVEL = 20;
    // "2026-12-09 14:24:10 +0100" → ms (wie im Kalender)
    const vbTime = (s) => new Date(String(s || '').trim().replace(' ', 'T').replace(/\s*([+-]\d{2}):?(\d{2})$/, '$1:$2')).getTime() || null;
    // Lehrgangs-Schlüssel aus dem Titel (Katalog: caption / staffList / ohne „Lehrgang“)
    function vbCourseKey(catalog, title) {
        const all = Object.values((catalog && catalog.schoolings) || {}).flat();
        const t = String(title || '').trim();
        const s = all.find((x) => x.caption === t || x.staffList === t || String(x.caption).replace(/ Lehrgang$/, '') === t);
        return s ? s.key : null;
    }
    // Freie Plätze je Lehrgang: [{ title, key, open, rooms:[{id, open, end, school}], end (frühestes Ende), need }]
    function vbFreeCourses(list, schoolNames, catalog, need = {}, now = Date.now()) {
        const by = new Map();
        for (const r of list || []) {
            const end = vbTime(r.finish_time);
            if (!courseJoinable(r) || (end && end < now)) continue; // läuft schon = keine Anmeldung mehr (bis v0.65 mitgezählt)
            const g = by.get(r.education_title) || { title: r.education_title, key: vbCourseKey(catalog, r.education_title), open: 0, rooms: [], end: null };
            g.open += r.open_spaces;
            g.rooms.push({ id: r.id, open: r.open_spaces, end, school: (schoolNames || {})[r.building_id] || `Schule ${r.building_id}` });
            if (end && (!g.end || end < g.end)) g.end = end;
            by.set(r.education_title, g);
        }
        return [...by.values()].map((g) => ({ ...g, need: g.key && need[g.key] ? need[g.key] : 0, rooms: g.rooms.sort((a, b) => b.open - a.open) }))
            .sort((a, b) => (b.need > 0) - (a.need > 0) || b.need - a.need || b.open - a.open || String(a.title).localeCompare(String(b.title), 'de'));
    }
    // Ausbildungsbedarf (🛑 ausbilden) je Lehrgangs-Schlüssel aus den Lücken der Besatzung
    const vbNeedByKey = (gaps) => (gaps || []).filter((g) => g.level === 'bad').reduce((n, g) => { n[g.key] = (n[g.key] || 0) + (g.missing || 0); return n; }, {});
    // Verbands-Krankenhäuser: Stufe, Betten, Belegung, fehlende Fachabteilungen, Abgabe
    function vbHospitals(albs) {
        const khs = (albs || []).filter((b) => b.building_type === VB_KH_TYPE);
        const deps = [...new Set(khs.flatMap((b) => (b.extensions || []).map((e) => e.caption)))].sort((a, b) => a.localeCompare(b, 'de'));
        const rows = khs.map((b) => {
            const have = new Set((b.extensions || []).filter((e) => e.enabled && e.available).map((e) => e.caption));
            const beds = 10 + (Number(b.level) || 0);
            const r = { id: b.id, caption: b.caption, level: Number(b.level) || 0, beds, patients: Number(b.patient_count) || 0,
                share: Number(b.alliance_share_credits_percentage) || 0, missing: deps.filter((d) => !have.has(d)), enabled: b.enabled !== false };
            r.issues = (r.level < VB_KH_MAX_LEVEL ? 1 : 0) + r.missing.length + (r.enabled ? 0 : 1) + (r.patients >= beds ? 1 : 0);
            return r;
        }).sort((a, b) => b.issues - a.issues || a.level - b.level || String(a.caption).localeCompare(String(b.caption), 'de'));
        const sum = {
            n: rows.length, beds: rows.reduce((s, r) => s + r.beds, 0), patients: rows.reduce((s, r) => s + r.patients, 0),
            lowLevel: rows.filter((r) => r.level < VB_KH_MAX_LEVEL).length, missingDeps: rows.filter((r) => r.missing.length).length,
            full: rows.filter((r) => r.patients >= r.beds).length, off: rows.filter((r) => !r.enabled).length,
            shares: [...new Set(rows.map((r) => r.share))].sort((a, b) => a - b), deps,
        };
        return { rows, sum };
    }
    // Sprechwunsch: bestes Krankenhaus – freies Bett, Fachabteilung passt, eigenes vor Verband (keine Abgabe), dann wenig Abgabe, dann nah
    // rows: [{ key, own, dist, free, dept (true/false/null), share }] → key oder null
    function swBestHospital(rows) {
        const ok = (rows || []).filter((r) => r.free > 0);
        if (!ok.length) return null;
        const deptRank = (r) => (r.dept === true ? 0 : r.dept === null ? 1 : 2);
        const cost = (r) => (r.own ? 0 : (r.share || 0));
        ok.sort((a, b) => deptRank(a) - deptRank(b) || cost(a) - cost(b) || (a.dist ?? 1e9) - (b.dist ?? 1e9));
        return ok[0].key;
    }
    // Einsatzliste: Verbandseinsatz zeigen? f = '' | 'ohne' | Zahl (Mindest-Credits)
    function callAllianceVisible(f, info) {
        if (!f) return true;
        if (f === 'ohne') return !info.mine;
        return (info.credits || 0) >= Number(f);
    }

    // ---- Anzeige ----
    // Reiter „Verband“ in der Übersicht – lädt beim ersten Öffnen (nur GET)
    function renderVerbandTab() {
        if (!ov.vb) {
            if (!ov.vbLoading) {
                ov.vbLoading = true;
                Promise.all([gameJson('/api/alliance_schoolings').catch(() => null), gameJson('/api/alliance_buildings').catch(() => null)])
                    .then(([s, b]) => {
                        selfCheck('verband-lehrgaenge', !s || Array.isArray(s.result), 'Liste der Verbandslehrgänge hat ein anderes Format');
                        selfCheck('verband-gebaeude', !b || Array.isArray(b), 'Liste der Verbandsgebäude hat ein anderes Format');
                        ov.vb = { schoolings: s && Array.isArray(s.result) ? s.result : null, buildings: Array.isArray(b) ? b : null, at: Date.now() };
                    })
                    .finally(() => { ov.vbLoading = false; if (ov.tab === 'verband') renderOverview(); });
            }
            return '<div class="lwp-scroll"><p class="lwp-empty" style="margin-top:14px">Lade Verbandsdaten …</p></div>';
        }
        const names = {};
        for (const b of ov.vb.buildings || []) names[b.id] = b.caption;
        let need = {};
        let needKnown = true;
        try { const co = crewOverview(); need = vbNeedByKey(co.gaps); needKnown = !co.unknownStations; } catch (e) { needKnown = false; }
        const cap = (c) => (c.key ? trainingCaption(ov.catalog, c.key) : c.title);
        const ends = (t) => (t ? `endet ${esc(fmtDate(t))}` : '');
        let courses;
        if (!ov.vb.schoolings) courses = statusLine('unk', 'Verbandslehrgänge nicht lesbar (kein Verband?).');
        else {
            const list = vbFreeCourses(ov.vb.schoolings, names, ov.catalog, need);
            courses = list.length ? list.map((c) => statusLine(c.need ? 'bad' : 'ok',
                `<b>${esc(cap(c))}</b>: ${pl(c.open, 'Platz', 'Plätze')} frei${c.need ? ` · <b>dir fehlen ${c.need}</b>` : ''} <span class="lwp-sub">${pl(c.rooms.length, 'Raum', 'Räume')}, ${ends(c.end)}</span>`
                + `<div class="lwp-sub">${c.rooms.map((r) => `<a href="/schoolings/${esc(r.id)}" data-lwp-href="/schoolings/${esc(r.id)}">${esc(r.school)}: ${r.open} frei</a>`).join(' · ')}</div>`)).join('')
                : statusLine('ok', 'Gerade keine freien Plätze in Verbandslehrgängen.');
            if (!needKnown) courses += statusLine('unk', 'Dein Ausbildungsbedarf ist noch nicht vollständig geladen – „dir fehlen“ erst nach „Ausbildungsstand laden“ unter Wachen → Personal.');
        }
        let khs;
        if (!ov.vb.buildings) khs = statusLine('unk', 'Verbandsgebäude nicht lesbar.');
        else {
            const { rows, sum } = vbHospitals(ov.vb.buildings);
            const line = (r) => `<tr><td>${SYM[r.issues ? (r.enabled ? 'warn' : 'bad') : 'ok']}</td><td>${esc(r.caption)}</td><td style="text-align:right">${r.level}/${VB_KH_MAX_LEVEL}</td>
                <td style="text-align:right">${r.patients}/${r.beds}${r.patients >= r.beds ? ' 🛏️' : ''}</td><td style="text-align:right">${r.share} %</td>
                <td>${r.missing.length ? `fehlt: ${esc(r.missing.join(', '))}` : '–'}${r.enabled ? '' : ' · außer Dienst'}</td></tr>`;
            khs = sum.n ? `
                ${statusLine(sum.lowLevel ? 'warn' : 'ok', `${sum.lowLevel} von ${sum.n} Krankenhäusern unter Stufe ${VB_KH_MAX_LEVEL} <span class="lwp-sub">(jede Stufe = 1 Bett mehr)</span>`)}
                ${statusLine(sum.missingDeps ? 'warn' : 'ok', `${sum.missingDeps} mit fehlender Fachabteilung`)}
                ${statusLine(sum.full ? 'warn' : 'ok', `Belegt: ${sum.patients} von ${sum.beds} Betten${sum.full ? ` · ${sum.full} voll` : ''}`)}
                ${sum.off ? statusLine('bad', `${sum.off} außer Dienst`) : ''}
                ${statusLine('unk', `Abgabe an den Verband: ${esc(sum.shares.join(' / '))} % <span class="lwp-sub">(ändern nur als Admin im Spiel)</span>`)}
                <table class="table table-condensed" style="margin-top:6px"><thead><tr><th></th><th>Krankenhaus</th><th style="text-align:right">Stufe</th><th style="text-align:right">Patienten</th><th style="text-align:right">Abgabe</th><th>Hinweis</th></tr></thead>
                <tbody>${rows.map(line).join('')}</tbody></table>` : statusLine('ok', 'Der Verband hat keine Krankenhäuser.');
        }
        return `<div class="lwp-scroll">
            <div class="lwp-toolbar"><span>Stand ${esc(fmtDate(ov.vb.at))} · nur Anzeige, anmelden/ausbauen machst du im Spiel</span>
                <button class="btn btn-default btn-sm" data-lwp-vbreload style="margin-left:auto">Aktualisieren</button></div>
            ${section('vb-kurse', '🎓 Freie Plätze in Verbandslehrgängen', courses)}
            ${section('vb-kh', '🏥 Verbands-Krankenhäuser', khs)}</div>`;
    }

    // Sprechwunsch-Seite: ⭐ am empfohlenen Krankenhaus (Spalten über die Überschriften, damit Umstellungen nicht falsch lesen)
    function swHospitalRows() {
        const tables = [...document.querySelectorAll('table')].filter((t) => t.querySelector('a[id^="btn_approach_"]'));
        const rows = [];
        tables.forEach((t, ti) => {
            const heads = [...t.querySelectorAll('thead th, tr:first-child th')].map((h) => h.textContent.trim().toLowerCase());
            const col = (re) => heads.findIndex((h) => re.test(h));
            const cDist = col(/entfernung/);
            const cBeds = col(/betten/);
            const cShare = col(/abgabe/);
            const cDept = col(/fachabteilung/);
            // Eigene Krankenhäuser: erste Tabelle ohne Abgabe-Spalte
            const own = cShare < 0;
            for (const tr of t.querySelectorAll('tbody tr')) {
                const btn = tr.querySelector('a[id^="btn_approach_"]');
                if (!btn) continue;
                const td = [...tr.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim());
                const num = (i) => (i < 0 ? null : Number(String(td[i] || '').replace(/\./g, '').replace(',', '.').match(/[\d.]+/) || NaN));
                const freeTxt = cBeds < 0 ? '' : String(td[cBeds] || '');
                const dept = cDept < 0 ? null : /\bja\b/i.test(td[cDept] || '') ? true : /\bnein\b/i.test(td[cDept] || '') ? false : null;
                const dist = num(cDist);
                rows.push({ key: btn.id, own, dist: Number.isFinite(dist) ? dist : null, free: cBeds < 0 ? 1 : (Number((freeTxt.match(/\d+/) || [0])[0]) || 0), dept, share: cShare < 0 ? 0 : (num(cShare) || 0), t: ti, tr, btn, table: t, name: td[0] || '', freeText: freeTxt });
            }
        });
        return rows;
    }
    function initSwHospitalHint() {
        const rows = swHospitalRows();
        if (!rows.length || document.querySelector('.lwp-sw-best')) return;
        const best = swBestHospital(rows);
        if (!best) return;
        const b = document.getElementById(best);
        const r = rows.find((x) => x.key === best);
        const tag = document.createElement('span');
        tag.className = 'lwp-sw-best label label-info';
        tag.style.cssText = 'margin-left:6px;font-size:11px';
        tag.textContent = '⭐ Tipp';
        tag.title = `Wachenplaner-Tipp: freies Bett${r.dept === true ? ', Fachabteilung passt' : ''}, ${r.own ? 'eigenes Krankenhaus (keine Abgabe)' : `Verband ${r.share} % Abgabe`}${r.dist !== null ? `, ${String(r.dist).replace('.', ',')} km` : ''}. Anfahren musst du selbst.`;
        b.insertAdjacentElement('afterend', tag);
    }
    // ---------------------------------------------------------------
    // Lage (v0.52.0, Wunsch 23.12.2026) – nur Anzeige, jede Spielaktion klickst du selbst:
    // - Reiter „Lage“: hängende Fahrzeuge (Status zu lange gleich), eigene Krankenhäuser (Betten, Fachabteilungen, wie oft voll)
    // - Sprechwunsch-Signal: Ton (+ Browser-Meldung, wenn der Tab im Hintergrund ist) bei neuem Status 5, an/aus in der Einsatzleiste
    // - Einsatzliste: ⏰ an Einsätzen mit laufendem Countdown (≤ 15 Min.), denen noch Fahrzeuge fehlen
    // - Einsätze auswerten: Häufigste Einsatzarten + AAO-Reihenfolge nach Nutzung
    // Im Spiel geprüft 23.12.2026: /api/vehicles fms_real; /api/buildings KH building_type 4 mit level, patient_count,
    // extensions[{caption,enabled,available}]; jeder Einsatz hat .mission_overview_countdown[timeleft] (ohne Countdown: leer, 0),
    // #mission_missing_N „Fehlende Fahrzeuge: …“. Ein laufender Countdown war beim Prüfen nicht da (❔ Text-Format).
    // ---------------------------------------------------------------
    const FMS_SINCE_KEY = 'lwp_fms_since';
    const KH_HIST_KEY = 'lwp_kh_hist';
    const SW_SIGNAL_KEY = 'lwp_sw_signal';
    // Ab wann ein Status auffällt (Minuten)
    const FMS_LIMITS = {
        3: { min: 60, txt: 'Anfahrt dauert lange' }, 4: { min: 240, txt: 'lange am Einsatzort' },
        5: { min: 10, txt: 'wartet auf Sprechwunsch' }, 6: { min: 12 * 60, txt: 'außer Dienst' }, 7: { min: 60, txt: 'Transport dauert lange' },
    };
    const CD_HOT_SEC = 15 * 60;

    // Seit wann steht jedes Fahrzeug in seinem Status? since: { id: [fms, ms, sicher] } (rein)
    // sicher = Wechsel selbst gesehen; sonst „seit mindestens“ (Spiel liefert keinen Zeitpunkt)
    function fmsTrack(since, list, now = Date.now()) {
        const out = {};
        for (const v of list || []) {
            const s = Number(v.fms_real);
            const p = since && since[v.id];
            out[v.id] = p && p[0] === s ? p : [s, now, !!p];
        }
        return out;
    }
    function fmsSet(since, id, fms, now = Date.now()) {
        const s = Number(fms);
        const p = since[id];
        if (!p || p[0] !== s) since[id] = [s, now, !!p];
        return since;
    }
    // Fahrzeuge, die zu lange im selben Status stehen, längste zuerst (rein)
    function fmsStuck(list, since, now = Date.now()) {
        const rows = [];
        for (const v of list || []) {
            const s = Number(v.fms_real);
            const lim = FMS_LIMITS[s];
            const p = since && since[v.id];
            if (!lim || !p || p[0] !== s) continue;
            const min = Math.floor((now - p[1]) / 60000);
            if (min >= lim.min) rows.push({ id: v.id, caption: v.caption || v.vehicle_type_caption || `Fahrzeug ${v.id}`, fms: s, min, sure: !!p[2], txt: lim.txt, building: v.building_id });
        }
        return rows.sort((a, b) => b.min - a.min);
    }
    const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} Std.${m % 60 ? ` ${m % 60} Min.` : ''}` : `${m} Min.`);

    // Krankenhaus-Messungen: höchstens alle 30 Min. eine, 14 Tage aufheben (rein). hist: { s: [{ t, full: [ids] }] }
    function khHistAdd(hist, rows, now = Date.now()) {
        const s = (hist && Array.isArray(hist.s) ? hist.s : []).filter((x) => now - x.t < 14 * 86400000);
        if (s.length && now - s[s.length - 1].t < 30 * 60000) return { s };
        s.push({ t: now, full: rows.filter((r) => r.patients >= r.beds).map((r) => r.id) });
        return { s };
    }
    const khFullCount = (hist, id) => (hist && hist.s ? hist.s.filter((x) => x.full.includes(id)).length : 0);

    // Restzeit des Spiel-Countdowns in Sekunden: Text „hh:mm:ss“/„mm:ss“, sonst timeleft (ms). null = kein Countdown (rein)
    function cdSeconds(text, timeleft) {
        const m = String(text || '').match(/(\d+):(\d{2})(?::(\d{2}))?/);
        if (m) return m[3] !== undefined ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
        const t = Number(timeleft);
        return t > 0 ? Math.round(t / 1000) : null;
    }
    // Hervorheben? Nur wenn der Countdown bald abläuft UND noch Fahrzeuge fehlen (rein)
    const cdHot = (sec, missingText) => sec !== null && sec <= CD_HOT_SEC && /\S/.test(String(missingText || '').replace(/^[^:]*:/, ''));
    const fmtSec = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

    // Häufigste Einsatzarten aus dem Einsatz-Protokoll (Varianten zusammengefasst) (rein)
    function missionTypeRanking(log) {
        const n = {};
        for (const e of log || []) { const k = String(e.k).split('/')[0]; n[k] = (n[k] || 0) + 1; }
        const total = (log || []).length;
        return Object.entries(n).map(([k, c]) => ({ k, n: c, share: total ? c / total : 0 })).sort((a, b) => b.n - a.n || Number(a.k) - Number(b.k));
    }
    // AAO-Reihenfolge nach Nutzung je Spalte: wie oft der Planer den Knopf vorgeschlagen hat (rein)
    // → [{ column, rows: [{ id, caption, color, n, now (Platz heute), want (Platz nach Nutzung) }], moves }]
    function aaoUsageOrder(log, aaos) {
        const n = {};
        for (const e of log || []) for (const id of new Set((e.pk || []).map(String))) n[id] = (n[id] || 0) + 1;
        const num = (c) => { const m = String(c).match(/^(\d+)\.(\d+)/); return m ? Number(m[1]) * 100 + Number(m[2]) : Infinity; };
        const cols = {};
        for (const a of aaos || []) (cols[a.column] = cols[a.column] || []).push({ id: String(a.id), caption: a.caption, color: a.color, n: n[String(a.id)] || 0, num: num(a.caption) });
        return Object.entries(cols).map(([column, list]) => {
            const cur = list.slice().sort((a, b) => a.num - b.num || String(a.caption).localeCompare(String(b.caption), 'de'));
            cur.forEach((r, i) => { r.now = i + 1; });
            const want = cur.slice().sort((a, b) => b.n - a.n || a.now - b.now);
            want.forEach((r, i) => { r.want = i + 1; });
            return { column: Number(column), rows: want, used: want.some((r) => r.n), moves: want.filter((r) => r.n && r.now !== r.want).length };
        }).filter((c) => c.used).sort((a, b) => a.column - b.column);
    }

    // --- Sprechwunsch-Signal ---------------------------------------------------
    const swSignalCfg = () => Object.assign({ on: false }, GM_getValue(SW_SIGNAL_KEY, {}));
    function swBeep(tones = [660, 880]) {
        try {
            const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
            const AC = w.AudioContext || w.webkitAudioContext;
            if (!AC) return;
            const ac = swBeep.ac = swBeep.ac || new AC();
            if (ac.resume) ac.resume();
            tones.forEach((hz, i) => {
                const d = i * 0.25;
                const o = ac.createOscillator();
                const g = ac.createGain();
                o.frequency.value = hz;
                g.gain.value = 0.15;
                o.connect(g); g.connect(ac.destination);
                o.start(ac.currentTime + d); o.stop(ac.currentTime + d + 0.18);
            });
        } catch (e) { /* ohne Ton */ }
    }
    // Neuer Sprechwunsch: Ton + (Tab im Hintergrund) Browser-Meldung, höchstens alle 20 s über alle Tabs
    function swSignal(count, now = Date.now()) {
        if (!swSignalCfg().on) return false;
        const last = Number(GM_getValue('lwp_sw_signal_last', 0)) || 0;
        if (now - last < 20000) return false;
        GM_setValue('lwp_sw_signal_last', now);
        swBeep();
        try {
            if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                new Notification('🚑 Sprechwunsch', { body: `${count} Fahrzeug${count === 1 ? '' : 'e'} mit Status 5`, tag: 'lwp-sw' });
            }
        } catch (e) { /* ohne Meldung */ }
        return true;
    }
    function swSignalToggle() {
        const c = swSignalCfg();
        c.on = !c.on;
        GM_setValue(SW_SIGNAL_KEY, c);
        if (c.on) {
            swBeep(); // Probeton – zeigt zugleich, dass der Browser Ton erlaubt
            try { if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { /* egal */ }
        }
        return c.on;
    }

    // --- Hauptseite: Status-Wechsel mitschreiben (für „hängende Fahrzeuge“) + Krankenhaus-Messung ---------------
    function initFmsWatch() {
        let since = GM_getValue(FMS_SINCE_KEY, {}) || {};
        let dirty = false;
        gameList('/api/vehicles', { share: true }).then((list) => { since = fmsTrack(since, list); GM_setValue(FMS_SINCE_KEY, since); }).catch(() => null);
        const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const orig = w.radioMessage;
        if (typeof orig === 'function') {
            w.radioMessage = function (e) {
                try { if (e && e.id != null && e.fms_real != null) { fmsSet(since, e.id, e.fms_real); dirty = true; } } catch (err) { /* nur Anzeige */ }
                return orig.apply(this, arguments);
            };
        }
        setInterval(() => { if (dirty) { dirty = false; GM_setValue(FMS_SINCE_KEY, since); } }, 30000);
        const khSample = () => gameList('/api/buildings', { share: true }).then((b) => {
            GM_setValue(KH_HIST_KEY, khHistAdd(GM_getValue(KH_HIST_KEY, null), vbHospitals((b || []).filter((x) => x.building_type === VB_KH_TYPE)).rows));
        }).catch(() => null);
        setTimeout(khSample, 60000);
        setInterval(() => { if (!document.hidden) khSample(); }, 30 * 60000);
    }

    // --- Lage: Bereiche in der „Übersicht“ (bis v0.62 eigener Reiter) ---------------
    function lageStuckHtml() {
        const vehicles = Object.values(ov.vehByBuilding || {}).flat();
        const since = fmsTrack(GM_getValue(FMS_SINCE_KEY, {}) || {}, vehicles);
        GM_setValue(FMS_SINCE_KEY, since);
        const bName = {};
        for (const b of ov.buildings || []) bName[b.id] = b.caption;
        const stuck = fmsStuck(vehicles, since);
        const byS = {};
        for (const r of stuck) byS[r.fms] = (byS[r.fms] || 0) + 1;
        const stuckHtml = stuck.length
            ? `${statusLine('warn', `${pl(stuck.length, 'Fahrzeug', 'Fahrzeuge')} auffällig lange im selben Status: ${Object.entries(byS).map(([s, n]) => `Status ${s}: ${n}`).join(' · ')}`)}
                <table class="table table-condensed" style="margin-top:6px"><thead><tr><th>Fahrzeug</th><th>Wache</th><th>Status</th><th style="text-align:right">seit</th></tr></thead><tbody>
                ${stuck.slice(0, 60).map((r) => `<tr><td><a href="/vehicles/${esc(r.id)}" data-lwp-href="/vehicles/${esc(r.id)}">${esc(r.caption)}</a></td><td>${esc(bName[r.building] || '')}</td>
                    <td>${r.fms} · ${esc(r.txt)}</td><td style="text-align:right">${r.sure ? '' : '≥ '}${fmtMin(r.min)}</td></tr>`).join('')}</tbody></table>
                ${stuck.length > 60 ? `<div class="lwp-sub">… und ${stuck.length - 60} weitere</div>` : ''}`
            : statusLine('ok', 'Kein Fahrzeug hängt.');
        return section('lage-fms', `🚦 Hängende Fahrzeuge ${stuck.length ? `(⚠️ ${stuck.length})` : '(✅ keine)'}`, `${stuckHtml}
            <div class="lwp-sub">Grenzen: ${Object.entries(FMS_LIMITS).map(([k, l]) => `Status ${k} ab ${fmtMin(l.min)}`).join(' · ')} – „≥“ = Wechsel nicht selbst gesehen (Hauptseite war zu), mindestens so lange.</div>`, false);
    }
    function lageKhHtml() {
        const kh = vbHospitals((ov.buildings || []).filter((b) => b.building_type === VB_KH_TYPE));
        const hist = khHistAdd(GM_getValue(KH_HIST_KEY, null), kh.rows);
        GM_setValue(KH_HIST_KEY, hist);
        const nS = hist.s.length;
        const khRow = (r) => {
            const full = khFullCount(hist, r.id);
            const lvl = r.level < VB_KH_MAX_LEVEL;
            const sym = !r.enabled ? 'bad' : (lvl || r.missing.length || full) ? 'warn' : 'ok';
            const tips = [lvl && `Ausbau bis Stufe ${VB_KH_MAX_LEVEL} = ${VB_KH_MAX_LEVEL - r.level} Betten mehr`, r.missing.length && `fehlt: ${r.missing.join(', ')}`,
                full && `${full}× von ${nS} Messungen voll`, !r.enabled && 'außer Dienst'].filter(Boolean);
            return `<tr><td>${SYM[sym]}</td><td><a href="/buildings/${esc(r.id)}" data-lwp-href="/buildings/${esc(r.id)}">${esc(r.caption)}</a></td><td style="text-align:right">${r.level}/${VB_KH_MAX_LEVEL}</td>
                <td style="text-align:right">${r.beds - r.patients} von ${r.beds}${r.patients >= r.beds ? ' 🛏️' : ''}</td><td>${tips.length ? esc(tips.join(' · ')) : '–'}</td></tr>`;
        };
        const s = kh.sum;
        const khHtml = s.n ? `
            ${statusLine(s.lowLevel ? 'warn' : 'ok', `${s.lowLevel} von ${s.n} Krankenhäusern unter Stufe ${VB_KH_MAX_LEVEL} <span class="lwp-sub">(jede Stufe = 1 Bett mehr)</span>`)}
            ${statusLine(s.missingDeps ? 'warn' : 'ok', `${s.missingDeps} mit fehlender Fachabteilung`)}
            ${statusLine(s.full ? 'warn' : 'ok', `Frei: ${s.beds - s.patients} von ${s.beds} Betten${s.full ? ` · ${s.full} gerade voll` : ''}`)}
            <table class="table table-condensed" style="margin-top:6px"><thead><tr><th></th><th>Krankenhaus</th><th style="text-align:right">Stufe</th><th style="text-align:right">Betten frei</th><th>Hinweis</th></tr></thead>
            <tbody>${kh.rows.map(khRow).join('')}</tbody></table>
            <div class="lwp-sub">„voll“ zählt die Hauptseite alle 30 Min. mit (${pl(nS, 'Messung', 'Messungen')} in 14 Tagen).</div>`
            : statusLine('ok', 'Du hast keine Krankenhäuser.');
        return section('lage-kh', `🏥 Eigene Krankenhäuser (${s.n ? `${s.beds - s.patients} von ${s.beds} Betten frei${s.full ? ` · ⚠️ ${s.full} voll` : ''}` : 'keine'})`, khHtml, false);
    }
    // Schalter für den Ton (Reiter „Einstellungen“)
    function swSignalHtml() {
        const sw = swSignalCfg().on;
        return section('swsignal', '🔔 Sprechwunsch-Signal', statusLine(sw ? 'ok' : 'off', `${sw ? 'An' : 'Aus'}: Ton bei neuem Sprechwunsch, Browser-Meldung wenn der Spiel-Tab im Hintergrund ist (nur Hauptseite).`,
        `<button class="btn btn-default btn-xs" data-lwp-swsignal>${sw ? '🔕 Ausschalten' : '🔔 Einschalten'}</button>`))
            + section('msignal', '🚨 Ton bei neuen Einsätzen', `<p style="margin:6px 0">${missionSignalSelect()}</p><p class="lwp-sub">🎪 = Großeinsätze des Verbands. Nur solange die Hauptseite offen ist. Nach dem Neuladen erlaubt der Browser Ton erst nach deinem ersten Klick auf die Seite.</p>`)
            + section('kursmeldung', '🎓 Meldung bei neuen Verbandslehrgängen', `<p style="margin:6px 0"><select class="form-control input-sm" data-lwp-coursemode aria-label="Welche Lehrgänge melden" style="width:auto"><option value="">Alle offenen Lehrgänge</option><option value="bedarf"${GM_getValue(COURSE_MODE_KEY, '') === 'bedarf' ? ' selected' : ''}>Nur was mir fehlt</option></select></p>`);
    }

    // Einsätze auswerten: häufigste Einsatzarten + AAO-Reihenfolge nach Nutzung (HTML)
    function renderMissionStats(log, missions, aaos) {
        const few = (log || []).length < 30;
        const rank = missionTypeRanking(log).slice(0, 15);
        const name = (k) => ((missions || {})[k] || {}).n || `Einsatz ${k}`;
        const rankHtml = rank.length ? `<table class="lwp-table"><thead><tr><th>Einsatzart</th><th class="lwp-right">gesehen</th><th class="lwp-right">Anteil</th></tr></thead><tbody>
            ${rank.map((r) => `<tr><td>${esc(name(r.k))}</td><td class="lwp-right">${r.n}</td><td class="lwp-right"><span class="lwp-usebar" style="--p:${Math.max(2, Math.round(r.share * 100))}%"></span> ${Math.round(r.share * 100)} %</td></tr>`).join('')}</tbody></table>` : '';
        const cols = aaoUsageOrder(log, aaos || []);
        const colHtml = cols.map((c) => `<div style="margin-top:6px"><b>Spalte ${c.column}</b> ${c.moves ? `<span class="lwp-sub">· ${pl(c.moves, 'Knopf steht', 'Knöpfe stehen')} anders als nach Nutzung</span>` : '✅ <span class="lwp-sub">Reihenfolge passt</span>'}
            <table class="lwp-table"><thead><tr><th class="lwp-right">Platz</th><th>Knopf</th><th class="lwp-right">vorgeschlagen</th><th>heute</th></tr></thead><tbody>
            ${c.rows.slice(0, 12).map((r) => `<tr><td class="lwp-right">${r.want}</td><td><span class="lwp-aao-chip" style="background:#${esc(r.color || 'ccc')};color:${aaoTextColor(r.color || 'cccccc')}">${esc(r.caption)}</span></td>
                <td class="lwp-right">${r.n ? `${r.n}×` : '–'}</td><td>${r.now === r.want ? '=' : r.now > r.want ? `⬆️ steht auf Platz ${r.now}` : `⬇️ steht auf Platz ${r.now}`}</td></tr>`).join('')}</tbody></table></div>`).join('');
        return section('ew-haeufig', '📈 Welche Einsätze kommen am häufigsten?', `${few ? statusLine('wip', `Erst ${(log || []).length} Einsätze gesammelt – aussagekräftig ab etwa 30.`) : ''}
            ${rankHtml || statusLine('unk', 'Noch keine Einsätze gesammelt – gezählt wird jedes Einsatzfenster, das du vor dem Alarmieren öffnest.')}
            <h5 style="margin-top:10px">🔢 AAO-Reihenfolge nach Nutzung</h5>
            ${colHtml || statusLine('unk', 'Noch keine AAO-Vorschläge gesammelt.')}
            <div class="lwp-sub">„vorgeschlagen“ = wie oft der Planer den Knopf im Einsatzfenster empfohlen hat. Umsortieren (Nummern ändern) machst du im Spiel – oder sag Bescheid, wenn ich es wie beim letzten Mal übernehmen soll.</div>`, false);
    }
    // ---------------------------------------------------------------
    // Einstellungen (v0.62.0): Reiter „⚙️ Einstellungen“ – jede Funktion einzeln an/aus, je Gerät (nicht im Abgleich,
    // damit am Handy weniger laufen kann als am PC). Dazu dunkle Karte und Textvorlagen (Texte werden abgeglichen).
    // Ausschalten löscht nichts: gespeicherte Daten bleiben. Wirkt nach dem Neuladen der Spielseite (Karte sofort).
    // ---------------------------------------------------------------
    const FEAT_KEY = 'lwp_features'; // { schlüssel: true/false } – nur Abweichungen vom Standard
    const FEATURES = [
        ['🗺️ Hauptseite', [
            ['calllist', '📋 Einsatzliste', 'Credits, Restzeit, Stand-Symbole, Sortieren, Kompakt'],
            ['eventmark', '🎪 Großeinsatz-Marke', 'kennzeichnet Verbandsgroßeinsätze in der Einsatzliste'],
            ['bfilter', '🏠 Gebäudefilter', 'Knöpfe FW, RD, Polizei … über der Wachenliste'],
            ['credits', '📈 Credits-Info', 'Platz, Dienstgrad, Verbandskasse in der Kopfleiste'],
            ['creditsplit', '⚖️ Credits getrennt', 'zählt eigene, Verbands- und Großeinsätze für den Reiter Credits mit'],
            ['chat', '💬 Chat-Extras', 'Uhrzeit, 🔔 Erwähnung, anklickbare Links'],
            ['notice', '📣 Startmeldung', 'Hinweis nach dem Laden (fertige Lehrgänge, Ausbauten …)'],
            ['mapnotice', '📍 Meldung auf der Karte', 'anklickbar: 🚑 Sprechwünsche und 🔥 Ausbreitungen'],
            ['darkmap', '🌙 Dunkle Karte', 'Karte abdunkeln – wirkt sofort', false],
        ]],
        ['🚨 Einsatzfenster', [
            ['aao', '👉 AAO-Vorschlag', 'welche AAO-Knöpfe zum Einsatz passen'],
            ['ems', '🚑 Rettungsdienst-Vorschlag', 'RTW, NEF, GRTW … für die Patienten'],
            ['hlf', '👥 HLF bei fehlendem Personal', 'füllt fehlende Feuerwehrleute mit HLF auf'],
            ['care', '🏕️ Betreuung & Verpflegung', 'Bedarf und passende Knöpfe'],
            ['mextra', '🕓 Zusatzangaben', 'Entstehungszeit, Fahrzeugtyp, Zähler der Auswahl'],
            ['vgroups', '🚒 Fahrzeuge gruppieren', 'ab 4 Fahrzeugen: Anzahl je Bereich und Typ, wie viele vor Ort sind'],
            ['arrival', '🏁 Längste Anfahrt', 'wann das letzte gewählte Fahrzeug da ist'],
            ['patfold', '🤕 Patienten einklappen', 'ab 7 Patienten nur die mit besonderem Bedarf zeigen'],
            ['slf', '⚠️ SLF-Warnung', 'wenn ein AAO-Knopf ein SLF statt eines LF auswählt'],
        ]],
        ['📻 Sprechwünsche & Texte', [
            ['swcount', '🚑 Zähler in der Kopfleiste', 'Fahrzeuge mit Sprechwunsch'],
            ['swchain', '⏭️ Sprechwunsch-Kette', 'öffnet nach deiner Zielwahl das nächste Fahrzeug'],
            ['expchain', '🔥 Ausbreitungs-Kette', 'öffnet nach deinem Alarmieren den nächsten Einsatz mit Ausbreitung'],
            ['swhospital', '⭐ Krankenhaus-Tipp', 'markiert das passende Krankenhaus'],
            ['targets', '🏥 Ziele sortieren', 'Krankenhäuser und Zellen sortieren und filtern'],
            ['cells', '⛓️ Zellen im Einsatzfenster', 'je Polizeifahrzeug die drei besten Zellen, ⭐ an der besten'],
            ['texts', '📝 Textvorlagen', 'Knopf im Chat und bei Nachrichten – abschicken musst du'],
        ]],
        ['🚒 Wachen', [
            ['shoplist', '🛒 Einkaufsliste', 'unter Nächste Schritte, zum Kopieren und Drucken – wirkt sofort'],
            ['tplfile', '📤 Vorlagen als Datei', 'einzelne Vorlagen weitergeben und einlesen – wirkt sofort'],
            ['whocan', '🔎 Wer kann was?', 'Ausbildung suchen unter Personal – wirkt sofort'],
            ['delay', '⏱️ Ausrückeverzögerung', 'in der Fahrzeugliste der Wache anzeigen'],
            ['market', '🛒 Fahrzeugmarkt', 'eigene Anzahl zeigen, nicht Kaufbares ausblenden'],
        ]],
        ['🤝 Verband', [
            ['newcourses', '🎓 Neue Lehrgänge', 'Meldung auf der Karte, wenn der Verband einen Lehrgang öffnet'],
            ['coursetools', '🔎 Lehrgänge suchen', 'Suche und Filter auf der Lehrgangsseite'],
            ['activity', '📊 Verbands-Aktivität', 'nur für Verbands-Admins, Co-Admins und Gründer'],
        ]],
    ];
    const FEAT_NOW = new Set(['shoplist', 'tplfile', 'whocan']); // nur im Planer-Fenster: gilt ohne Neuladen
    const FEATURE_LIST = FEATURES.flatMap(([, l]) => l);
    function featOn(key, stored = GM_getValue(FEAT_KEY, null)) {
        const f = FEATURE_LIST.find(([k]) => k === key);
        const v = (stored || {})[key];
        return typeof v === 'boolean' ? v : !(f && f[3] === false);
    }

    // ---- 🌙 Dunkle Karte: nur die Kartenbilder umfärben, Symbole der Wachen und Einsätze bleiben wie sie sind ----
    function applyDarkMap(on) {
        const old = document.getElementById('lwp-darkmap');
        if (!on) { if (old) old.remove(); return; }
        if (old) return;
        const st = document.createElement('style');
        st.id = 'lwp-darkmap';
        st.textContent = '.leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) brightness(.85) contrast(.9)}';
        document.head.appendChild(st);
    }

    // ---- 📝 Textvorlagen ----
    const TEXTS_KEY = 'lwp_texts'; // [{ id, title, text }] – im Geräte-Abgleich
    const loadTexts = () => { const l = GM_getValue(TEXTS_KEY, null); return Array.isArray(l) ? l : []; };
    // Text an der Schreibmarke einsetzen; einzeiliges Feld (Chat) verträgt keine Zeilenumbrüche → { value, pos }
    function insertText(value, start, end, text, singleLine) {
        const t = singleLine ? String(text).replace(/\s*\n\s*/g, ' ').trim() : String(text);
        const pre = value.slice(0, start);
        const gap = singleLine && pre && !/\s$/.test(pre) ? ' ' : '';
        return { value: pre + gap + t + value.slice(end), pos: (pre + gap + t).length };
    }
    function attachTexts(field, place) {
        if (!field || document.getElementById('lwp-texts')) return;
        const single = field.tagName === 'INPUT';
        const wrap = document.createElement('span');
        wrap.id = 'lwp-texts';
        wrap.style.cssText = 'position:relative;display:inline-block;margin:2px 0';
        wrap.innerHTML = '<button type="button" class="btn btn-default btn-xs" title="Textvorlage einsetzen (Wachenplaner) – abschicken musst du selbst">📝 Vorlagen</button>';
        place(wrap);
        const menu = document.createElement('div');
        menu.id = 'lwp-texts-menu';
        menu.style.cssText = 'display:none;position:fixed;z-index:9999;max-width:320px;max-height:50vh;overflow:auto;background:#fff;color:#222;border:1px solid #888;border-radius:4px;padding:4px;box-shadow:0 2px 8px rgba(0,0,0,.4)';
        document.body.appendChild(menu);
        const btn = wrap.querySelector('button');
        const close = () => { menu.style.display = 'none'; };
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (menu.style.display !== 'none') { close(); return; }
            const list = loadTexts().filter((x) => x.text);
            menu.innerHTML = list.map((x, i) => `<button type="button" class="btn btn-default btn-sm" data-i="${i}" title="${esc(x.text)}" style="display:block;width:100%;text-align:left;margin:2px 0;white-space:normal">${esc(x.title || x.text.slice(0, 40))}</button>`).join('')
                || '<div style="padding:6px">Noch keine Vorlagen. Anlegen: 📋 Wachenplaner → ⚙️ Einstellungen → 📝 Textvorlagen.</div>';
            menu.style.display = 'block';
            const r = btn.getBoundingClientRect();
            const h = menu.offsetHeight;
            menu.style.left = `${Math.max(4, Math.min(r.left, innerWidth - menu.offsetWidth - 4))}px`;
            menu.style.top = `${r.bottom + h + 4 <= innerHeight ? r.bottom + 2 : Math.max(4, r.top - h - 2)}px`;
            menu.onclick = (ev) => {
                const b = ev.target.closest('button[data-i]');
                if (!b) return;
                const s = field.selectionStart === null || field.selectionStart === undefined ? field.value.length : field.selectionStart;
                const n = insertText(field.value, s, field.selectionEnd === null || field.selectionEnd === undefined ? s : field.selectionEnd, list[Number(b.dataset.i)].text, single);
                field.value = n.value;
                field.dispatchEvent(new Event('input', { bubbles: true }));
                field.focus();
                field.setSelectionRange(n.pos, n.pos);
                close();
            };
        });
        document.addEventListener('click', (e) => { if (!menu.contains(e.target)) close(); });
        window.addEventListener('scroll', (e) => { if (e.target !== menu) close(); }, true);
    }
    function initChatTexts() {
        const f = document.getElementById('alliance_chat_message');
        const form = f && f.closest('form');
        if (form) attachTexts(f, (w) => form.insertAdjacentElement('afterend', w));
    }
    function initMessageTexts() {
        const f = document.querySelector('textarea#message_body, textarea[name="message[body]"]');
        if (f) attachTexts(f, (w) => f.insertAdjacentElement('beforebegin', w));
    }

    // ---- Reiter ----
    function renderEinstellungenTab() {
        const st = GM_getValue(FEAT_KEY, null);
        const rows = FEATURES.map(([group, list]) => section(`feat-${list[0][0]}`, `${group} <span class="lwp-sub">${list.filter(([k]) => featOn(k, st)).length} von ${list.length} an</span>`, `<table class="lwp-table">${list.map(([k, name, info]) => {
            const on = featOn(k, st);
            return `<tr><td style="white-space:nowrap"><button type="button" class="btn btn-xs ${on ? 'btn-success' : 'btn-default'}" data-lwp-feat="${k}" aria-pressed="${on}" style="min-width:72px">${on ? '✅ An' : '⏸️ Aus'}</button></td><td><b>${name}</b></td><td class="lwp-sub">${esc(info)}</td></tr>`;
        }).join('')}</table>`)).join('');
        const texts = loadTexts().map((x) => `<div data-lwp-text="${esc(x.id)}" style="margin:0 0 10px">
            <div style="display:flex;gap:6px;margin-bottom:3px"><input type="text" class="form-control input-sm" data-f="title" maxlength="60" placeholder="Name, z. B. Danke" value="${esc(x.title)}">
            <button type="button" class="btn btn-default btn-sm" data-lwp-textdel="${esc(x.id)}">🗑️ Löschen</button></div>
            <textarea class="form-control input-sm" data-f="text" rows="2" placeholder="Text">${esc(x.text)}</textarea></div>`).join('');
        return `<div class="lwp-scroll">
            ${ov.featChanged ? statusLine('warn', '<b>Geändert.</b> Wirkt nach dem Neuladen der Spielseite.', '<button type="button" class="btn btn-danger btn-xs" data-lwp-pagereload>🔄 Jetzt neu laden</button>') : ''}
            <p class="lwp-sub" style="margin:8px 0">Gilt nur für dieses Gerät. Ausschalten löscht keine Daten.</p>
            ${rows}
            ${swSignalHtml()}
            ${section('aaoswap', '🚨 AAO-Wechsel', `<p style="margin:6px 0">${aaoSwapSelect()}</p>`)}
            ${section('texts', `📝 Textvorlagen (${loadTexts().length})`, `<p class="lwp-sub">Speichert beim Verlassen des Feldes und gilt auf allen Geräten mit Abgleich. Im Chat wird alles in eine Zeile gesetzt.</p>${texts}
                <button type="button" class="btn btn-default btn-sm" data-lwp-textadd>➕ Neue Vorlage</button>`)}
        </div>`;
    }
    function einstellungenClick(t) {
        const f = t.closest('[data-lwp-feat]');
        if (f) {
            const k = f.dataset.lwpFeat;
            const on = !featOn(k);
            GM_setValue(FEAT_KEY, { ...(GM_getValue(FEAT_KEY, null) || {}), [k]: on });
            if (k === 'darkmap') applyDarkMap(on); else if (!FEAT_NOW.has(k)) ov.featChanged = true;
            renderKeepScroll();
            return true;
        }
        if (t.closest('[data-lwp-pagereload]')) { location.reload(); return true; }
        if (t.closest('[data-lwp-textadd]')) {
            setSyncedSetting(TEXTS_KEY, [...loadTexts(), { id: `t${Date.now().toString(36)}`, title: '', text: '' }]);
            (ov.secOpen = ov.secOpen || {}).texts = true;
            renderKeepScroll();
            return true;
        }
        const d = t.closest('[data-lwp-textdel]');
        if (d) {
            const x = loadTexts().find((y) => y.id === d.dataset.lwpTextdel);
            if (x && (x.title || x.text) && !confirm(`Vorlage „${x.title || x.text.slice(0, 40)}“ löschen?`)) return true;
            setSyncedSetting(TEXTS_KEY, loadTexts().filter((y) => y.id !== d.dataset.lwpTextdel));
            renderKeepScroll();
            return true;
        }
        return false;
    }
    function einstellungenChange(t) {
        if (t.matches('[data-lwp-msig]')) { missionSignalSet(t.value); return true; }
        if (t.matches('[data-lwp-coursemode]')) { GM_setValue(COURSE_MODE_KEY, t.value); return true; }
        const row = t.closest('[data-lwp-text]');
        if (!row || !t.dataset.f) return false;
        setSyncedSetting(TEXTS_KEY, loadTexts().map((x) => (x.id === row.dataset.lwpText ? { ...x, [t.dataset.f]: t.value } : x)));
        return true;
    }
    // Neu zeichnen, ohne nach oben zu springen
    function renderKeepScroll() {
        const top = (s) => { const e = ov.el.querySelector(s); return e ? e.scrollTop : 0; };
        const a = top('.lwp-modal'); const b = top('.lwp-scroll'); const c = top('.lwp-tabpane');
        renderOverview();
        const m = ov.el.querySelector('.lwp-modal'); if (m) m.scrollTop = a;
        const s = ov.el.querySelector('.lwp-scroll'); if (s) s.scrollTop = b;
        const p = ov.el.querySelector('.lwp-tabpane'); if (p) p.scrollTop = c;
    }
    // ---------------------------------------------------------------
    // Reiter „💶 Credits“ (v0.62.0) – nur lesen
    // 1. Tagesübersicht: /credits/daily (heute) bzw. ?page=-1 (gestern) … nach Bereichen zusammengefasst
    // 2. Baukosten-Rechner: Preise aus dem Bauformular /buildings/new, Anstieg nach Formel
    // Im Spiel geprüft 25.12.2026: Tabelle Credits | Ø | Anzahl | Beschreibung, Werte in td[sortvalue]; Ausgaben negativ.
    // Bauknöpfe id="build_credits_<Typ>" „Bauen 840.088 Credits“. Formeln: Baukostenrechner aus jxn-30/LSS-Scripts,
    // passend zu den Spielpreisen bei 35 Feuerwachen (840.088) und 6 THW (480.735).
    // ---------------------------------------------------------------
    function dailyParse(html) {
        const out = [];
        for (const tr of String(html).split(/<tr[\s>]/i).slice(1)) {
            const v = [...tr.matchAll(/<td[^>]*?\ssortvalue="([^"]*)"/gi)].map((m) => actDecode(m[1]));
            if (v.length < 4 || !isFinite(Number(v[0])) || v[0] === '') continue;
            out.push({ sum: Number(v[0]), n: Number(v[2]) || 0, text: v[3] });
        }
        return out;
    }
    const DAILY_GROUPS = { einsatz: '🚨 Einsätze', rd: '🚑 Patienten', pol: '🚓 Gefangene', bonus: '🎁 Bonus & Aufgaben',
        ausbau: '🏗️ Ausbau & Erweiterungen', bau: '🏠 Neue Gebäude', fzg: '🚒 Fahrzeuge kaufen', umr: '🔧 Umrüsten', aus: '💸 Sonstige Ausgaben' };
    function dailyGroupOf(r) {
        const t = r.text;
        if (r.sum < 0) {
            const end = t.split(' - ').pop(); // davor steht oft der Wachenname
            if (/umgerüstet/i.test(t)) return 'umr';
            if (/erweiter|ausgebaut|ausbau/i.test(end)) return 'ausbau';
            if (/gebäude|gebaut/i.test(end)) return 'bau';
            if (/fahrzeug|gekauft/i.test(end)) return 'fzg';
            return 'aus';
        }
        if (/^Patienten |^Intensivverlegung|Verbandseinlieferung/.test(t)) return 'rd';
        if (/^Gefangene/.test(t)) return 'pol';
        if (/Login-Bonus|^Erfüllte Aufgabe/.test(t)) return 'bonus';
        return 'einsatz';
    }
    // → { plus, minus, cancelled, groups: [{ k, sum, n, items }] } (Einnahmen zuerst, je absteigend)
    function dailySummary(rows) {
        const g = {};
        let cancelled = 0;
        for (const r of rows) {
            if (r.sum === 0 && / - Abgebrochen$/.test(r.text)) { cancelled += r.n; continue; }
            const k = dailyGroupOf(r);
            const x = g[k] = g[k] || { k, sum: 0, n: 0, by: {} };
            x.sum += r.sum; x.n += r.n;
            const y = x.by[r.text] = x.by[r.text] || { text: r.text, sum: 0, n: 0 };
            y.sum += r.sum; y.n += r.n;
        }
        const groups = Object.values(g).map(({ by, ...x }) => ({ ...x, items: Object.values(by).sort((a, b) => Math.abs(b.sum) - Math.abs(a.sum)) }))
            .sort((a, b) => b.sum - a.sum);
        const total = (f) => groups.filter((x) => f(x.sum)).reduce((s, x) => s + x.sum, 0);
        return { plus: total((s) => s > 0), minus: total((s) => s < 0), cancelled, groups };
    }

    // Preis des n-ten Gebäudes (n = wievieltes du damit hast); ohne Formel bleibt der Preis gleich
    const priceFw = (n) => 1e5 + 2e5 * Math.log2(Math.max(1, n - 23));
    const priceBerg = (n) => 1e5 + 1e5 * Math.log(Math.max(1, n - 10)) / Math.log(5);
    const BUILD_FORMULAS = {
        0: priceFw, 6: priceFw, 18: (n) => Math.min(priceFw(n) / 2, 1e6), 19: (n) => Math.min(priceFw(n) / 2, 1e6),
        9: (n) => 2e5 + 1e5 * Math.log2(Math.max(1, n)), 25: priceBerg, 26: priceBerg,
    };
    const BUILD_COUNT_WITH = { 0: [0, 18], 18: [0, 18], 6: [6, 19], 19: [6, 19] }; // Kleinwachen zählen mit
    // Nächste Preise. live = Preis im Bauformular (immer der erste). Passt die Formel nicht dazu → sure = false, Preis bleibt gleich
    function buildCosts(type, have, live, count) {
        const f = BUILD_FORMULAS[type];
        const near = (n) => Math.abs(f(n) - live) <= 1.5;
        let start = null;
        if (f) {
            if (near(have + 1)) start = have + 1;
            else for (let n = 1; n <= 3000 && start === null; n++) if (f(n) > (type === 9 ? 2e5 : f(1)) && near(n)) start = n;
        }
        const prices = Array.from({ length: Math.max(0, count) }, (_, i) => (i === 0 || start === null ? live : Math.round(f(start + i))));
        return { prices, sum: prices.reduce((s, p) => s + p, 0), sure: !f || start !== null, rising: !!f };
    }
    // Wie viele davon reicht das Geld?
    function buildAffordable(type, have, live, credits) {
        if (!(live > 0) || !(credits >= live)) return 0;
        let left = credits; let n = 0;
        for (const p of buildCosts(type, have, live, 200).prices) { if (p > left) break; left -= p; n++; }
        return n;
    }

    const geld = { day: 0, days: {}, week: null, prices: null, type: null, n: 5, err: '', busy: false, premium: null };
    const dayUrl = (d) => `/credits/daily${d ? `?page=${d}` : ''}`;
    const geldText = async (url) => { const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' }); if (r.ok === false) throw new Error(`HTTP ${r.status}`); return r.text(); };
    async function geldDay(d) {
        if (geld.days[d]) return geld.days[d];
        const html = await geldText(dayUrl(d));
        if (!/Beschreibung/.test(html)) throw new Error('Tagesübersicht nicht lesbar');
        return (geld.days[d] = dailyParse(html));
    }
    async function geldRun(fn) {
        if (geld.busy) return;
        geld.busy = true; geld.err = '';
        const draw = () => { if (ov.el && ov.tab === 'geld' && ov.el.style.display !== 'none') renderKeepScroll(); };
        draw();
        try { await fn(); } catch (e) { geld.err = e.message || 'Fehler beim Laden'; }
        geld.busy = false;
        draw();
    }
    const geldLoad = () => geldRun(async () => {
        await geldDay(geld.day);
        // „Einnahmen der letzten 7 Tage“ ist eine Premium-Funktion des Spiels → die Wochenansicht nur mit Premium zeigen
        if (geld.premium === null) {
            try { geld.premium = (await gameJson('/api/userinfo')).user_premium === true; } catch (e) { geld.premium = null; }
        }
        if (geld.prices) return;
        const doc = new DOMParser().parseFromString(await geldText('/buildings/new'), 'text/html');
        const p = {};
        for (const b of doc.querySelectorAll('[id^="build_credits_"]')) {
            const n = Number(String(b.value || b.textContent || '').replace(/\D/g, ''));
            if (n > 0) p[b.id.slice(14)] = n;
        }
        if (!Object.keys(p).length) throw new Error('Baupreise nicht lesbar');
        geld.prices = p;
    });
    const geldWeek = () => geldRun(async () => {
        const all = [];
        for (let d = 0; d > -7; d--) {
            if (!geld.days[d] && d) await new Promise((r) => setTimeout(r, 400));
            all.push(...await geldDay(d));
        }
        geld.week = all;
    });

    function dailyHtml(rows, week, day = 0) {
        const s = dailySummary(rows);
        const m = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtCredits(Math.abs(n))}`;
        const line = (x) => `<tr><td>${esc(x.text)}</td><td class="lwp-right">${x.n}×</td><td class="lwp-right">${m(x.sum)}</td></tr>`;
        const grp = s.groups.map((g) => section(`geldg-${g.k}`, `<span style="flex:1">${DAILY_GROUPS[g.k]} <span class="lwp-sub">${g.n}× · Ø ${fmtCredits(Math.round(Math.abs(g.sum) / Math.max(1, g.n)))}</span></span><b>${m(g.sum)}</b>`, `<table class="lwp-table">${g.items.slice(0, 15).map(line).join('')}${g.items.length > 15 ? `<tr><td colspan="3" class="lwp-sub">… und ${g.items.length - 15} weitere</td></tr>` : ''}</table>`, false, 'lwp-moneysec')).join('');
        return `<p style="margin:8px 0"><b>➕ ${fmtCredits(s.plus)} verdient · ➖ ${fmtCredits(-s.minus)} ausgegeben · = ${m(s.plus + s.minus)}</b>${week ? ` <span class="lwp-sub">· Ø ${fmtCredits(Math.round(s.plus / 7))} verdient je Tag</span>` : ''}</p>
            ${creditSplitHtml((s.groups.find((g) => g.k === 'einsatz') || {}).items, week ? [0, -1, -2, -3, -4, -5, -6] : [day])}
            ${grp || '<p class="lwp-empty">An diesem Tag keine Buchungen.</p>'}${s.cancelled ? `<p class="lwp-sub">${pl(s.cancelled, 'Einsatz', 'Einsätze')} ohne Credits abgebrochen</p>` : ''}`;
    }
    function costHtml() {
        if (!geld.prices) return `<p class="lwp-empty">${geld.err ? '🛑 Preise nicht geladen.' : '⏳ Lade Preise …'}</p>`;
        const cat = { ...CATALOG_BUILTIN.buildings, ...((ov.catalog || {}).buildings || {}) };
        const types = Object.keys(geld.prices).filter((t) => cat[t]).sort((a, b) => cat[a].caption.localeCompare(cat[b].caption, 'de'));
        const t = types.includes(String(geld.type)) ? String(geld.type) : types.includes('0') ? '0' : types[0];
        const count = (l) => (ov.buildings || []).filter((b) => l.includes(Number(b.building_type))).length;
        const have = count(BUILD_COUNT_WITH[t] || [Number(t)]);
        const c = buildCosts(Number(t), have, geld.prices[t], geld.n);
        const afford = ov.credits === null ? null : buildAffordable(Number(t), have, geld.prices[t], ov.credits);
        return `<div class="lwp-toolbar"><select class="form-control input-sm" data-lwp-costtype aria-label="Gebäude" style="width:auto">${types.map((x) => `<option value="${x}"${x === t ? ' selected' : ''}>${esc(cat[x].caption)}</option>`).join('')}</select>
            <label>Anzahl <input type="number" class="form-control input-sm" data-lwp-costn min="1" max="100" value="${geld.n}" style="display:inline-block;width:75px"></label></div>
            <p style="margin:8px 0"><b>${geld.n}× ${esc(cat[t].caption)} = ${fmtCredits(c.sum)} Credits</b>${afford === null ? '' : ` <span class="lwp-sub">· dein Geld reicht für ${afford >= 200 ? 'über 200' : afford}</span>`}</p>
            ${c.sure ? '' : statusLine('warn', 'Nur der erste Preis ist sicher: Die Formel passt nicht mehr zum Spiel.')}
            <p class="lwp-sub">${c.rising ? `Einzelpreise: ${c.prices.slice(0, 20).map(fmtCredits).join(' · ')}${c.prices.length > 20 ? ' …' : ''}` : `je ${fmtCredits(geld.prices[t])}, Preis steigt nicht`}. Ohne Ausbau, Erweiterungen und Fahrzeuge.</p>`;
    }
    function renderGeldTab() {
        if (!geld.busy && !geld.err && (!geld.days[geld.day] || !geld.prices)) setTimeout(geldLoad, 0);
        const d = new Date(); d.setDate(d.getDate() + geld.day);
        const rows = geld.week || geld.days[geld.day];
        const name = geld.week ? 'Letzte 7 Tage' : `${geld.day === 0 ? 'Heute, ' : geld.day === -1 ? 'Gestern, ' : ''}${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`;
        const b = (a, l, off) => `<button type="button" class="btn btn-default btn-sm" data-lwp-geld="${a}"${off || geld.busy ? ' disabled' : ''}>${l}</button>`;
        return `<div class="lwp-scroll">
            ${geld.err ? statusLine('bad', esc(geld.err), b('reload', '🔄 Nochmal')) : ''}
            ${section('geld-tag', '💶 Tagesübersicht', `<div class="lwp-toolbar">${b('prev', '◀ Tag davor')}<b>${name}</b>${b('next', 'Tag danach ▶', geld.day === 0 && !geld.week)}${geld.premium ? b('week', '📅 7 Tage') : ''}${b('reload', '🔄 Neu')}</div>
                ${rows ? dailyHtml(rows, !!geld.week, geld.day) : `<p class="lwp-empty">${geld.err ? '' : '⏳ Lade Tagesübersicht …'}</p>`}`)}
            ${section('geld-bau', '🧮 Baukosten-Rechner', costHtml())}
        </div>`;
    }
    function geldClick(t) {
        const b = t.closest('[data-lwp-geld]');
        if (!b) return false;
        const a = b.dataset.lwpGeld;
        geld.err = '';
        if (a === 'week') { if (geld.premium) geldWeek(); return true; }
        if (a === 'reload') { geld.days = {}; geld.prices = null; if (geld.week) { geldWeek(); return true; } }
        else if (geld.week) geld.week = null;
        else geld.day = Math.min(0, geld.day + (a === 'prev' ? -1 : 1));
        renderKeepScroll();
        return true;
    }
    function geldChange(t) {
        if (t.matches('[data-lwp-costtype]')) geld.type = t.value;
        else if (t.matches('[data-lwp-costn]')) geld.n = Math.min(100, Math.max(1, Math.round(Number(t.value)) || 1));
        else return false;
        renderKeepScroll();
        return true;
    }
    // ---------------------------------------------------------------
    // Einsatzfenster (v0.62.0) – nur Anzeige, hakt nichts an oder ab
    // - 🏁 Längste Anfahrt der gewählten Fahrzeuge oben beim Einsatznamen (v0.67.2, Wunsch vom 25.12.2026)
    // - ⚠️ SLF (Typ 167, höchstens 2 Leute) zählt für AAO als LF → warnen, wenn ein AAO-Knopf eins auswählt
    // Im Spiel geprüft 25.12.2026: Zelle #vehicle_sort_<Fahrzeug> mit sortvalue = Sekunden (198 = „03 Min. 18 Sek.“);
    // noch nicht berechnet = sehr große Zahl
    // ---------------------------------------------------------------
    const SLF_TYPE = '167';
    const fmtDrive = (s) => (s < 3600 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')} Min.` : `${Math.floor(s / 3600)} Std. ${Math.round((s % 3600) / 60)} Min.`);
    // list: [{ sec, name }] → Text oder ''
    function arrivalText(list) {
        if (!list.length) return '';
        const ok = list.filter((x) => isFinite(x.sec) && x.sec >= 0 && x.sec < 1e6);
        const open = list.length - ok.length;
        if (!ok.length) return '🏁 Anfahrt noch nicht berechnet';
        const max = ok.reduce((a, b) => (b.sec > a.sec ? b : a));
        const min = ok.reduce((a, b) => (b.sec < a.sec ? b : a));
        return `🏁 letztes Fahrzeug in ${fmtDrive(Math.floor(max.sec))}${max.name ? ` (${max.name})` : ''}${ok.length > 1 ? ` · erstes in ${fmtDrive(Math.floor(min.sec))}` : ''}${open ? ` · ${open} ohne Zeit` : ''}`;
    }
    // Kurzform für die Kopfzeile: nur die Zeit des letzten Fahrzeugs (und ob Zeiten fehlen)
    const arrivalShort = (full) => full.replace(/( Min\.) \(.*?\)(?= · (?:erstes|\d+ ohne)|$)/, '$1').replace(/ · erstes in [^·]*?Min\./, '');
    async function initArrival() {
        const btns = document.getElementById('dispatch_buttons');
        const wantTime = featOn('arrival') && !(await lssmModuleActive('extendedCallWindow'));
        const wantSlf = featOn('slf');
        if (!btns || (!wantTime && !wantSlf) || document.getElementById('lwp-arrival')) return;
        // Zeit: klein oben beim Einsatznamen (Variante B: ohne Feld, vom Spieler ausgesucht), Einzelheiten als Hinweis beim Draufzeigen; feste Zeilenhöhe → beim Auswählen springt nichts
        const box = document.createElement('div');
        box.id = 'lwp-arrival';
        box.style.cssText = 'font-size:12px;font-weight:bold;line-height:17px;color:inherit';
        box.hidden = true;
        const row = wantTime ? missionHeadRow() : null;
        if (row) { row.style.minHeight = '17px'; row.append(box); } else btns.insertAdjacentElement('afterbegin', box);
        // SLF-Warnung bleibt bei den Alarm-Knöpfen
        const slfBox = document.createElement('div');
        slfBox.id = 'lwp-slf';
        slfBox.style.cssText = 'font-size:12px;margin-bottom:3px';
        const cnt = document.getElementById('lwp-selcount');
        if (cnt) cnt.insertAdjacentElement('afterend', slfBox); else btns.insertAdjacentElement('afterbegin', slfBox);
        const checked = () => [...new Map([...document.querySelectorAll('input.vehicle_checkbox:checked')].map((c) => [c.value, c])).values()];
        const slfIds = () => checked().filter((c) => c.getAttribute('vehicle_type_id') === SLF_TYPE).map((c) => c.value);
        // Merken, welche SLF ein AAO-Knopf dazugeholt hat (selbst angehakte nicht melden)
        const byAao = new Set();
        let click = null;
        const wanted = (id) => { const a = ((GM_getValue(AAOLIST_KEY, null) || {}).list || []).find((x) => String(x.id) === String(id)); return !!(a && a.vehicle_types && a.vehicle_types[SLF_TYPE]); };
        const collect = () => { if (click) for (const id of slfIds()) if (!click.before.has(id)) byAao.add(id); };
        if (wantSlf) document.addEventListener('click', (e) => {
            const b = e.target.closest && e.target.closest('a[aao_id]');
            collect();
            click = b && !wanted(b.getAttribute('aao_id')) ? { before: new Set(slfIds()), t: Date.now() } : null;
        }, true);
        const put = (el, txt) => { if (el.textContent !== txt) el.textContent = txt; };
        const draw = () => {
            const sel = checked();
            if (click) { collect(); if (Date.now() - click.t > 1500) click = null; }
            for (const id of byAao) if (!sel.some((c) => c.value === id)) byAao.delete(id);
            if (wantTime) { const full = arrivalText(sel.map((c) => {
                const cell = document.getElementById(`vehicle_sort_${c.value}`);
                const v = cell ? cell.getAttribute('sortvalue') : null;
                const tr = c.closest('tr');
                const a = tr && tr.querySelector('a[href^="/vehicles/"]');
                return { sec: v ? Number(v) : NaN, name: a ? a.textContent.trim().slice(0, 40) : '' };
            })); if (box.title !== full) box.title = full; put(box, arrivalShort(full)); box.hidden = !full; }
            put(slfBox, byAao.size ? `⚠️ AAO hat ${byAao.size}× SLF gewählt (nur 2 Leute, ein LF bringt bis zu 9) – bei Bedarf gegen ein LF tauschen` : '');
        };
        draw();
        setInterval(() => { if (!document.hidden) draw(); }, 500);
    }
    // ---------------------------------------------------------------
    // Meldung auf der Karte + Ausbreitungs-Kette (v0.62.0), Wunsch vom 25.12.2026
    // - Karte: anklickbar „🚑 3 Sprechwünsche“ und „🔥 2 Ausbreitungen“ (öffnet Fahrzeug bzw. Einsatz)
    // - Kette: Nach DEINEM Alarmieren öffnet sich der nächste Einsatz mit Ausbreitung. Alarmiert wird nie selbst.
    // Im Spiel-Code gelesen 25.12.2026: Eine Ausbreitung kommt als radioMessage(e) mit e.additionalText (Text) und e.mission_id;
    // das Spiel hängt „Zum Einsatz“ und a.radio_message_close[vehicle_id] („Verstanden“) an. „Verstanden“ entfernt nur die Zeile,
    // ohne Anfrage ans Spiel. Alarmieren = Formular #mission-form → /missions/<id>/alarm; „und weiter“ setzt #next_mission.
    // Die Liste liegt in sessionStorage: Hauptseite und Einsatzfenster (iframe) im selben Tab teilen sie sich.
    // ---------------------------------------------------------------
    const EXP_KEY = 'lwp_expansions';    // [{ m: Einsatz, v: Fahrzeug, t: seit, s: Reihenfolge, x: Text }]
    const EXP_PEND = 'lwp_exp_pending';  // { from, next, ids, t }
    const EXP_MAX_AGE = 3 * 3600000;
    const EXP_FRESH = 60000;

    // Funkspruch → Eintrag oder null (nur eigene Fahrzeuge)
    function expFromMessage(e, me, now = Date.now()) {
        const text = htmlText((e && e.additionalText) || '');
        if (!text || !(Number(e.mission_id) > 0)) return null;
        if (e.user_id != null && me != null && String(e.user_id) !== String(me)) return null;
        return { m: String(e.mission_id), v: String(e.id), t: now, s: now, x: text.slice(0, 160) };
    }
    const expAdd = (q, x) => (q.some((y) => y.m === x.m) ? q.map((y) => (y.m === x.m ? { ...y, v: x.v, t: x.t, x: x.x } : y)) : [...q, x].slice(-50));
    // Alte und verschwundene Einsätze weg. known = Einsatz-IDs der Einsatzliste (null = Liste noch nicht geladen)
    const expPrune = (q, known, now = Date.now()) => q.filter((x) => now - x.t < EXP_MAX_AGE && (!known || now - x.t < 60000 || known.has(x.m)));
    const expSorted = (q) => [...q].sort((a, b) => a.s - b.s);
    const expNext = (q, current) => (expSorted(q).find((x) => x.m !== String(current)) || {}).m || null;
    // Nach dem Alarmieren weiterspringen? here = Einsatz dieser Seite, sent = eines der gewählten Fahrzeuge steht jetzt beim Einsatz
    function expShouldJump(p, here, sent, now = Date.now()) {
        if (!p || now - p.t > EXP_FRESH) return false;
        return String(here) === p.from ? sent : !!p.next; // anderer Einsatz: nur wenn „Alarmieren und weiter“ geklickt war
    }

    const expRead = (key = EXP_KEY, def = []) => { try { return JSON.parse(sessionStorage.getItem(key) || 'null') || def; } catch (e) { return def; } };
    const expWrite = (q, key = EXP_KEY) => { try { sessionStorage.setItem(key, JSON.stringify(q)); } catch (e) { /* Speicher voll/gesperrt */ } };
    const expGo = (id) => { const href = `/missions/${id}`; if (/^\/missions\/\d+$/.test(href) && sprechLoopGuard(href)) location.href = href; };

    // ---- Meldung auf der Karte ----
    const mapNotice = {
        items: {}, el: null,
        set(key, text, title, onClick) {
            if (text) this.items[key] = { text, title, onClick }; else delete this.items[key];
            this.draw();
        },
        draw() {
            if (!featOn('mapnotice') && !this.items.kurs) return;
            const map = document.getElementById('map');
            if (!map) return;
            if (!this.el || !this.el.isConnected) {
                this.el = document.createElement('div');
                this.el.id = 'lwp-mapnotice';
                this.el.style.cssText = 'position:absolute;top:10px;left:50%;transform:translateX(-50%);z-index:1001;display:flex;flex-wrap:wrap;gap:6px;justify-content:center;max-width:calc(100% - 120px);pointer-events:none';
                // Klick gehört dem Knopf, nicht der Karte (sonst Verschieben/Zoomen)
                for (const ev of ['click', 'dblclick', 'mousedown', 'pointerdown', 'touchstart', 'wheel']) this.el.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
                map.appendChild(this.el);
            }
            const sig = JSON.stringify(Object.entries(this.items).map(([k, x]) => [k, x.text, x.title]));
            if (this.el.dataset.sig === sig) return;
            this.el.dataset.sig = sig;
            this.el.replaceChildren(...['sw', 'exp', 'kurs'].filter((k) => this.items[k] && (k === 'kurs' || featOn('mapnotice'))).map((k) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'btn btn-default';
                b.dataset.k = k;
                b.style.cssText = 'pointer-events:auto;font-weight:bold;border:2px solid #222;background:#fff;color:#222;box-shadow:0 2px 6px rgba(0,0,0,.5)';
                b.textContent = this.items[k].text;
                b.title = this.items[k].title;
                b.addEventListener('click', () => this.items[k] && this.items[k].onClick());
                return b;
            }));
        },
    };
    const openInGame = (url) => { const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window; if (typeof w.lightboxOpen === 'function') w.lightboxOpen(url); else location.href = url; };

    // ---- Hauptseite: Ausbreitungen sammeln und anzeigen ----
    function initExpansions() {
        if (!featOn('mapnotice') && !featOn('expchain')) return;
        const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const rows = () => [...document.querySelectorAll('#radio_messages_important li')].filter((li) => li.querySelector('.radio_message_close'));
        const missionOf = (li) => { const a = li.querySelector('a.mission-radio-button'); return ((a && a.getAttribute('href') || '').match(/\/missions\/(\d+)/) || [])[1]; };
        const known = () => { const l = document.querySelectorAll('.missionSideBarEntry[mission_id]'); return l.length ? new Set([...l].map((x) => x.getAttribute('mission_id'))) : null; };
        const name = (id) => { const c = document.getElementById(`mission_caption_${id}`); return c ? (c.firstChild && c.firstChild.nodeValue || c.textContent).replace(/,\s*$/, '').trim() : `Einsatz ${id}`; };
        let before = expRead();
        const draw = () => {
            const cur = expRead();
            const q = cur.length ? expPrune(cur, known()) : cur;
            if (q.length !== cur.length) expWrite(q);
            // im Einsatzfenster erledigt → Funkzeile wie bei „Verstanden“ ausblenden (nur Ausbreitungen, keine Sprechwünsche)
            for (const o of before) if (!q.some((x) => x.m === o.m)) for (const li of rows()) if (missionOf(li) === o.m) li.remove();
            before = q;
            const list = expSorted(q);
            mapNotice.set('exp', q.length ? `🔥 ${pl(q.length, 'Ausbreitung', 'Ausbreitungen')}` : '', list.map((x) => `${name(x.m)}: ${x.x}`).join('\n'), () => { const n = expNext(expRead(), null); if (n) openInGame(`/missions/${n}`); });
        };
        // Schon vor dem Start des Scripts gemeldet
        for (const li of rows()) {
            const m = missionOf(li);
            if (m) expWrite(expAdd(expRead(), { m, v: li.querySelector('.radio_message_close').getAttribute('vehicle_id'), t: Date.now(), s: Date.now(), x: 'Ausbreitung' }));
        }
        const orig = w.radioMessage;
        if (typeof orig === 'function') {
            w.radioMessage = function (e) {
                try { const x = expFromMessage(e, w.user_id); if (x) { expWrite(expAdd(expRead(), x)); draw(); } } catch (err) { /* nur Anzeige */ }
                return orig.apply(this, arguments);
            };
        }
        document.addEventListener('click', (e) => {
            const b = e.target.closest && e.target.closest('.radio_message_close');
            const li = b && b.closest('li');
            const m = li && missionOf(li);
            if (m) { expWrite(expRead().filter((x) => x.m !== m)); draw(); }
        }, true);
        window.addEventListener('storage', (e) => { if (e.key === EXP_KEY) draw(); });
        draw();
        setInterval(() => { if (!document.hidden) draw(); }, 3000);
    }

    // ---- Einsatzfenster: Kette ----
    function initExpansionChain(id) {
        if (!featOn('expchain')) return;
        const pend = expRead(EXP_PEND, null);
        if (pend) {
            sessionStorage.removeItem(EXP_PEND); // gilt nur für genau eine Seite
            const here = [...document.querySelectorAll('#mission_vehicle_driving a[href], #mission_vehicle_at_mission a[href]')].map((a) => (a.getAttribute('href').match(/^\/vehicles\/(\d+)/) || [])[1]);
            const sent = pend.ids.some((v) => here.includes(v));
            if (expShouldJump(pend, id, sent)) {
                const q = expRead().filter((x) => x.m !== pend.from);
                expWrite(q);
                const n = expNext(q, pend.from);
                if (n && n !== String(id)) { expGo(n); return; }
            }
        }
        const mine = () => expRead().some((x) => x.m === String(id));
        if (!mine()) return;
        document.addEventListener('click', (e) => {
            const b = e.target.closest && e.target.closest('#alert_btn, #mission_alarm_btn, #mission_alarm_btn_mobile, .alert_next, .alert_next_alliance');
            if (!b || !mine()) return;
            const ids = [...new Set([...document.querySelectorAll('input.vehicle_checkbox:checked')].map((c) => String(c.value)))];
            if (ids.length) expWrite({ from: String(id), next: b.matches('.alert_next, .alert_next_alliance'), ids, t: Date.now() }, EXP_PEND);
        }, true);
        const h1 = document.getElementById('missionH1');
        if (!h1 || document.getElementById('lwp-exp')) return;
        const bar = document.createElement('div');
        bar.id = 'lwp-exp';
        bar.style.cssText = 'margin:4px 0;padding:5px 8px;border:2px solid #222;border-radius:4px;background:#fff;color:#222';
        const draw = () => {
            const q = expRead();
            const cur = q.find((x) => x.m === String(id));
            const more = q.length - (cur ? 1 : 0);
            bar.innerHTML = `<b>🔥 Ausbreitung</b> ${cur ? esc(cur.x) : ''} · ${more ? `noch ${more} weitere, öffnet nach dem Alarmieren` : 'keine weitere'}
                ${more ? '<button type="button" class="btn btn-default btn-xs" data-e="next" title="Diesen später bearbeiten">⏭️ Nächste</button>' : ''}
                <button type="button" class="btn btn-default btn-xs" data-e="done" title="Meldung für diesen Einsatz weg, ohne zu alarmieren">✅ Erledigt</button>`;
        };
        draw();
        window.addEventListener('storage', (e) => { if (e.key === EXP_KEY && bar.isConnected) draw(); });
        bar.addEventListener('click', (e) => {
            const b = e.target.closest('button[data-e]');
            if (!b) return;
            // Nächste = hinten anstellen, Erledigt = aus der Liste
            const q = b.dataset.e === 'done' ? expRead().filter((x) => x.m !== String(id)) : expRead().map((x) => (x.m === String(id) ? { ...x, s: Date.now() } : x));
            expWrite(q);
            const n = expNext(q, id);
            if (n) expGo(n); else bar.remove();
        });
        (document.getElementById('lwp-headrow') || h1).insertAdjacentElement('afterend', bar);
    }
    // ---------------------------------------------------------------
    // Eigener Katalog: liest Fahrzeuge, Erweiterungen und Ausbildungen aus den Seiten des Spiels (reine Funktionen).
    // Genutzt beim Bauen (tools/katalog-bauen.js) und im Spiel beim Auffrischen (57-katalog-auffrischen.js).
    // ---------------------------------------------------------------
    const katNum = (s) => Number(String(s).replace(/\./g, ''));

    // Schulart je Wachentyp (steht im Spiel auf der Schulseite: welche Wachen dort Personal schicken können)
    const SCHOOL_GROUP_OF = { 0: 'Feuerwehr', 18: 'Feuerwehr', 2: 'Rettungsdienst', 5: 'Rettungsdienst', 12: 'Rettungsdienst', 15: 'Rettungsdienst', 20: 'Rettungsdienst', 21: 'Rettungsdienst', 25: 'Rettungsdienst',
        6: 'Polizei', 11: 'Polizei', 13: 'Polizei', 17: 'Polizei', 19: 'Polizei', 24: 'Polizei', 29: 'Polizei', 9: 'THW', 26: 'Wasserrettung', 28: 'Wasserrettung' };

    // Eine Fahrzeugkarte der Kaufseite: { caption, credits, coins, min, max, water, foam, pump, bonus, needs:[{n, names}], towed:[Namen], trailer, carrierTraining }
    function parseVehicleText(t) {
        t = t.replace(/ (Nicht )?[Ee]insatzbereit/g, '');
        const g = (re) => { const m = t.match(re); return m ? katNum(m[1]) : undefined; };
        const max = g(/Max\. Personen: (\d+)/) || 0;
        const o = { max, min: g(/Min\. Personen: (\d+)/) ?? (max ? 1 : 0), water: g(/Wassermenge: ([\d.]+) Liter/), foam: g(/Sonderlöschmittelmenge: ([\d.]+)/), pump: g(/Pumpenleistung: ([\d.]+)/) };
        // Klammern dürfen selbst Klammern enthalten: „(Zugführer (leBefKw))“
        const inner = (from) => { let d = 0; for (let i = from; i < t.length; i++) { if (t[i] === '(') d++; if (t[i] === ')' && --d === 0) return t.slice(from + 1, i); } return ''; };
        const split = (s) => { const out = []; let d = 0, cur = ''; for (const c of s) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && !d) { out.push(cur.trim()); cur = ''; } else cur += c; } if (cur.trim()) out.push(cur.trim()); return out; };
        o.trailer = /Es handelt sich um einen Anhänger|Benötigt ein Tragefahrzeug/.test(t);
        let i = t.search(/der ein Zugfahrzeug benötigt\. \(|Tragefahrzeug \(/);
        o.towedBy = i >= 0 ? split(inner(t.indexOf('(', i))) : [];
        o.needs = [];
        i = t.indexOf('Sonderausbildung an der Schule: ');
        if (i >= 0) {
            const rest = t.slice(i + 32).trim();
            if (rest[0] === '(') split(inner(t.indexOf('(', i))).forEach((name) => o.needs.push({ all: true, name }));
            else for (const m of rest.matchAll(/(\d+)x (.+?)(?= \d+x |$)/g)) o.needs.push({ n: Number(m[1]), name: m[2].trim() });
        }
        const c = t.match(/Benötigt (\d+) Person(?:en)? mit Sonderausbildung an der Schule für das (?:Zugfahrzeug|Wechselladerfahrzeug)\. \(/);
        if (c) split(inner(c.index + c[0].length - 1)).forEach((name) => o.needs.push({ carrier: Number(c[1]), name }));
        i = t.indexOf('Sonderausbildung an der Schule für das tragende Fahrzeug (');
        if (i >= 0) split(inner(t.indexOf('(', i))).forEach((name) => o.needs.push({ all: true, name }));
        return o;
    }

    // Namensliste „A, B und C“ → Typnummern (längster Name zuerst, damit „Anh NEA 50“ nicht „NEA50“ trifft)
    function namesToIds(list, idsOf) {
        const out = [];
        for (const n of list.split(/, | und /).map((s) => s.trim()).filter(Boolean)) for (const id of idsOf(n)) if (!out.includes(id)) out.push(id);
        return out;
    }

    // Eine Zeile des Reiters „Erweiterungen“: { unlocks, lots:[[ids], …], credits, coins, duration, extra }
    function parseExtensionText(t, idsOf) {
        t = t.replace(/ (?:Nicht )?[Ee]insatzbereit| Bereits fertig gebaut/g, '').replace(/ Einsatzbe$/, '');
        const o = {};
        const veh = t.match(/Fahrzeuge: (.+?)(?= Stellplätze: | Abrollbehälter-Stellplätze: | Ermöglicht Einsatzarten: | \d+ Tage?\b| 1\. Technischer Zug| 2\. Technischer Zug| 2\. Zug der| 3\. Zug der| SEK: 1| MEK: 1| Restzeit| Nicht |$)/);
        if (veh) o.unlocks = namesToIds(veh[1], idsOf);
        const lots = [];
        for (const part of t.matchAll(/tellplätze: ((?:\d+x .+?)(?= Abrollbehälter-Stellplätze: | Ermöglicht Einsatzarten: | \d+ Tage?\b| 1\. Technischer Zug| 2\. Technischer Zug| 2\. Zug der| 3\. Zug der| SEK: 1| MEK: 1| Restzeit| Nicht |$))/g)) {
            for (const m of part[1].matchAll(/(\d+)x (.+?)(?= \d+x |$)/g)) { const ids = namesToIds(m[2], idsOf); for (let i = 0; i < Number(m[1]); i++) lots.push(ids); }
        }
        if (lots.length) o.lots = lots;
        const extra = t.match(/(\d+) (?:zusätzliche )?Stellplätze (?:können|hinzu)/);
        if (extra) o.extra = Number(extra[1]);
        const price = t.match(/([\d.]+) Credits (\d+) Coins/);
        if (price) { o.credits = katNum(price[1]); o.coins = Number(price[2]); }
        const dur = [...t.matchAll(/(\d+ Tage?)\b/g)].pop();
        if (dur) o.duration = dur[1];
        return o;
    }

    // Kartentext ohne Kaufknöpfe und ohne „3 in Besitz“
    const cleanCardText = (s) => String(s).replace(/\s+/g, ' ').trim().replace(/Fahrzeug kaufen.*?Pro Fahrzeug: [\d.]+ Coins oder [\d.]+ Credits/, '§').replace(/\d+ in Besitz/, '').replace(/ {2,}/g, ' ');

    // Katalogeintrag aus einer gelesenen Karte. idsOf: Name → Typnummern, schoolings: Ausbildungen je Schulart,
    // rule: eigene Regel (tools/katalog-regeln.js). Ergebnis enthält nur, was der Planer braucht.
    function catalogVehicle(card, idsOf, schoolings, rule) {
        const p = parseVehicleText(card.text);
        const container = card.tab === 'Abrollbehälter' && card.caption !== 'WLF';
        const v = { caption: card.caption, credits: card.credits, staff: { min: p.min, max: p.max }, possibleBuildings: card.buildings.slice(), minPersonnel: p.min, maxPersonnel: p.max };
        if (p.water) v.waterTank = p.water;
        if (p.pump) v.pumpCapacity = p.pump;
        if (p.foam) v.foamTank = p.foam;
        if (p.trailer || container) { v.isTrailer = true; v.tractiveVehicles = container ? idsOf('WLF') : [...new Set(p.towedBy.flatMap(idsOf))].sort((a, b) => a - b); }
        const training = {};
        const put = (g, key, q) => { (training[g] = training[g] || {})[key] = q; };
        const same = (x, name) => [x.caption, x.staffList, x.caption.replace(/ Lehrgang$|-Ausbildung$/, '')].some((c) => c.toLowerCase() === name.toLowerCase());
        v.unknownTraining = [];
        for (const g of new Set(card.buildings.map((b) => SCHOOL_GROUP_OF[b]).filter(Boolean))) {
            const list = schoolings[g] || [];
            if (rule && rule.need) { for (const [k, q] of Object.entries(rule.need)) if (list.some((x) => x.key === k)) put(g, k, q); continue; }
            for (const n of p.needs) {
                const hit = list.find((x) => same(x, n.name));
                if (hit) put(g, hit.key, n.all ? { all: true } : { min: n.n || n.carrier }); else v.unknownTraining.push(n.name);
            }
        }
        if (Object.keys(training).length) v.staff.training = training;
        if (rule && rule.atScene) v.staff.trainingAtScene = rule.atScene;
        if (!v.unknownTraining.length) delete v.unknownTraining;
        return v;
    }

    // ---------------------------------------------------------------
    // „Katalog auffrischen“ (v0.65.0): liest neue Fahrzeugtypen, Preise und Besatzungen aus den Seiten des Spiels.
    // Ein Klick, nur lesen (GET), eine Seite nach der anderen mit Pause, festes Ende (höchstens 2 Seiten je Wachentyp).
    // Kauft und baut nichts. Ergebnis liegt nur in diesem Browser (lwp_catalog) über dem eingebauten Katalog.
    // ---------------------------------------------------------------
    const KAT_PAUSE = 350;
    const katRun = { busy: false, text: '', err: '' };

    // Kaufseite → [{ id, caption, credits, tab, text, buildings: [Wachentyp] }] (Karten ohne Kaufknopf haben keine Nummer → aus)
    function readBuyPage(doc, buildingType) {
        const out = [];
        for (const c of doc.querySelectorAll('.vehicle_type')) {
            const a = c.querySelector('a.buy-vehicle-btn');
            const s = c.querySelector('[data-vehicle-name]');
            const m = a && (a.getAttribute('href') || '').match(/vehicle\/\d+\/(\d+)(?:\D|$)/);
            const credits = s ? Number(s.dataset.creditsUnit) : 0;
            if (!m || !s || !s.dataset.vehicleName || !(credits > 0)) continue;
            const pane = c.closest('.tab-pane');
            const tab = pane && doc.querySelector(`a[href="#${pane.id}"]`);
            out.push({ id: Number(m[1]), caption: s.dataset.vehicleName, credits, tab: tab ? tab.textContent.trim() : '', text: cleanCardText(c.textContent), buildings: [Number(buildingType)] });
        }
        return out;
    }

    // Wachenseite → { Erweiterungsnummer: { credits, duration, caption } } für noch nicht gebaute Erweiterungen
    function readExtensionPrices(doc) {
        const out = {};
        for (const a of doc.querySelectorAll('#ausbauten a[href*="/extension/credits/"]')) {
            const id = (a.getAttribute('href').match(/\/extension\/credits\/(\d+)/) || [])[1];
            const row = a.closest('tr');
            if (!id || !row) continue;
            const p = parseExtensionText(row.textContent.replace(/\s+/g, ' ').trim(), () => []);
            const credits = p.credits || katNum((a.textContent.match(/([\d.]+) Credits/) || [])[1] || 0);
            const name = row.querySelector('b, strong');
            if (credits > 0) out[id] = { credits, ...(p.duration ? { duration: p.duration } : {}), ...(name ? { caption: name.textContent.trim() } : {}) };
        }
        return out;
    }

    // Gelesene Karten + Preise → Eintrag für den Speicher, dazu was sich gegenüber dem bisherigen Katalog ändert (rein, testbar)
    function catalogFromGame(cards, extensions, base, now) {
        const byId = {};
        for (const c of cards) {
            if (byId[c.id]) byId[c.id].buildings = [...new Set([...byId[c.id].buildings, ...c.buildings])];
            else byId[c.id] = { ...c };
        }
        const names = { ...Object.fromEntries(Object.entries(base.vehicles).map(([id, v]) => [id, { caption: v.caption, b: v.possibleBuildings || [] }])),
            ...Object.fromEntries(Object.entries(byId).map(([id, c]) => [id, { caption: c.caption, b: c.buildings }])) };
        const idsOf = (bt) => (n) => {
            const all = Object.entries(names).filter(([, x]) => x.caption === n);
            const own = all.filter(([, x]) => bt.some((b) => x.b.includes(b)));
            return (own.length ? own : all).map(([id]) => Number(id));
        };
        const vehicles = {}; const neu = []; const changed = [];
        for (const [id, c] of Object.entries(byId)) {
            const v = catalogVehicle(c, idsOf(c.buildings), base.schoolings, null);
            const old = base.vehicles[id];
            if (!old) neu.push(v.caption);
            else if (old.credits !== v.credits || (old.staff || {}).max !== v.staff.max) changed.push(v.caption);
            vehicles[id] = v;
        }
        const ext = {};
        for (const [t, list] of Object.entries(extensions)) {
            for (const [i, e] of Object.entries(list)) {
                const old = (((base.buildings[t] || {}).extensions || [])[i]) || null;
                const x = { ...e };
                if (old && old.caption) delete x.caption; // Name aus der Zeile nur für neue Erweiterungen
                if (!old) neu.push(x.caption || `Erweiterung ${i}`);
                else if (old.credits !== x.credits) changed.push(old.caption);
                (ext[t] = ext[t] || {})[i] = x;
            }
        }
        return { read: { ts: now, source: 'spiel', vehicles, extensions: ext }, neu, changed: [...new Set(changed)] };
    }

    // Je Wachentyp eine Wache zum Lesen: die mit den wenigsten Erweiterungen zeigt die meisten Preise
    function catalogReadPlan(buildings) {
        const best = {};
        for (const b of buildings) {
            const n = (b.extensions || []).length;
            if (!best[b.building_type] || n < best[b.building_type].n) best[b.building_type] = { id: b.id, type: Number(b.building_type), n };
        }
        return Object.values(best);
    }

    async function refreshCatalog() {
        if (katRun.busy) return;
        Object.assign(katRun, { busy: true, err: '', text: 'Starte …' });
        const draw = () => {
            const el = ov.el && ov.el.querySelector('[data-lwp-kattext]');
            if (el) el.textContent = katRun.text;
        };
        renderKeepScroll();
        const page = async (url) => {
            const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
            await new Promise((ok) => setTimeout(ok, KAT_PAUSE));
            return doc;
        };
        try {
            const base = gameCatalog();
            const plan = catalogReadPlan(ov.buildings);
            const cards = []; const ext = {};
            for (const [i, p] of plan.entries()) {
                katRun.text = `${i + 1} von ${plan.length}: ${typeCaption(base, p.type)} …`; draw();
                if (Number((base.buildings[p.type] || {}).startParkingLots) >= 0) cards.push(...readBuyPage(await page(`/buildings/${p.id}/vehicles/new`), p.type));
                if (((base.buildings[p.type] || {}).extensions || []).length) ext[p.type] = readExtensionPrices(await page(`/buildings/${p.id}`));
            }
            if (!cards.length) throw new Error('keine Fahrzeuge auf den Kaufseiten gefunden');
            const r = catalogFromGame(cards, ext, base, Date.now());
            const old = GM_getValue(CATALOG_KEY, null);
            // früher Gelesenes behalten (z. B. Preise von Erweiterungen, die inzwischen überall gebaut sind)
            if (old && old.source === 'spiel') {
                r.read.vehicles = { ...old.vehicles, ...r.read.vehicles };
                for (const [t, l] of Object.entries(old.extensions || {})) r.read.extensions[t] = { ...l, ...(r.read.extensions[t] || {}) };
            }
            GM_setValue(CATALOG_KEY, r.read);
            ov.catalog = await loadCatalog();
            computeEntries();
            const names = (l) => `${l.slice(0, 5).join(', ')}${l.length > 5 ? ' …' : ''}`;
            katRun.text = `${new Set(cards.map((c) => c.id)).size} Fahrzeugtypen gelesen · ${r.neu.length ? `neu: ${names(r.neu)}` : 'nichts Neues'} · ${r.changed.length ? `geändert: ${names(r.changed)}` : 'keine Änderungen'}`;
        } catch (e) { katRun.err = e.message || 'Fehler beim Lesen'; katRun.text = ''; }
        katRun.busy = false;
        (ov.secOpen = ov.secOpen || {}).katalog = true;
        if (ov.el && ov.tab === 'sicherung') renderKeepScroll();
    }

    // Fahrzeugtypen in deinen Wachen, die der Katalog nicht kennt (das Spiel hat etwas Neues eingeführt)
    const unknownTypes = () => [...new Set(Object.values(ov.vehByBuilding || {}).flat().map((v) => String(v.vehicle_type)))].filter((t) => !((ov.catalog || {}).vehicles || {})[t]);
    const catalogStandText = () => {
        const read = catalogSource === 'spiel' ? GM_getValue(CATALOG_KEY, null) : null;
        return `📦 eingebaut, Stand ${CATALOG_BUILTIN_STAND.split('-').reverse().join('.')}${read ? ` · 🔄 aufgefrischt ${fmtDate(read.ts)}` : ''}`;
    };
    function catalogHtml() {
        const unk = unknownTypes();
        const btn = `<button type="button" class="btn btn-default btn-xs" data-lwp-katalog${katRun.busy ? ' disabled' : ''}>🔄 Katalog auffrischen</button>`;
        return `${katRun.err ? statusLine('bad', `Auffrischen abgebrochen: ${esc(katRun.err)}. Der bisherige Stand gilt weiter.`) : ''}
            ${unk.length ? statusLine('warn', `${pl(unk.length, 'Fahrzeugtyp', 'Fahrzeugtypen')} in deinen Wachen kennt der Katalog nicht (Nr. ${esc(unk.join(', '))}) – bitte auffrischen.`, btn)
        : statusLine(katRun.busy ? 'wip' : 'ok', `<span data-lwp-kattext>${esc(katRun.text || 'Alle deine Fahrzeugtypen sind bekannt.')}</span>`, btn)}
            <p class="lwp-sub" style="margin:4px 0">Liest Preise, Besatzung und neue Typen von den Kauf- und Wachenseiten des Spiels (nur lesen, ca. 30 Sekunden). Nötig nur nach Neuerungen im Spiel. Kein fremder Server.</p>`;
    }

    // ---------------------------------------------------------------
    // Neue Einsätze (v0.66.0) – nur Anzeige/Ton, klickt nichts
    // 1. Ton bei neuen Einsätzen: aus / eigene / eigene + Großeinsätze / alle (je Gerät, Standard aus)
    // 2. Abgeschlossene Einsätze mitzählen (eigen / Verband / Großeinsatz) → Aufteilung im Reiter „Credits“
    // Im Spiel geprüft 25.12.2026: Listen #mission_list, …_krankentransporte, …_sicherheitswache (je auch …_alliance),
    // #mission_list_alliance, #mission_list_alliance_event (Großeinsatz = Einsatz ohne Besitzer). missionDelete(id) läuft beim
    // Ende eines Einsatzes, der Eintrag steht dann noch in der Liste. Gemerkt wird nur Einsatzname + Anzahl, keine Mitspieler.
    // ---------------------------------------------------------------
    const MSIG_KEY = 'lwp_mission_signal';
    const MSIG_MODES = [['', '🔕 Einsatz-Ton aus'], ['eigene', '🔔 Ton: eigene'], ['gross', '🔔 Ton: eigene + 🎪'], ['alle', '🔔 Ton: alle neuen']]; // 🎪 = Großeinsatz
    const MSIG_GAP = 5000;      // höchstens ein Ton je 5 s
    const MSIG_SETTLE = 15000;  // was in dieser Zeit nach dem Laden kommt, stand schon da
    const MLOG_KEY = 'lwp_mlog'; // { d: { 'JJJJ-MM-TT': { Einsatzname: [eigene, Verband, Großeinsatz] } }, r: [letzte IDs] }
    const MLOG_DAYS = 8;

    // Kennung der Liste → own | ally | event | null
    function missionSource(listId) {
        const s = String(listId || '');
        if (!/^mission_list/.test(s)) return null;
        return /alliance_event/.test(s) ? 'event' : /alliance/.test(s) ? 'ally' : 'own';
    }
    const missionSourceOf = (entry) => { const l = entry && entry.closest('[id^="mission_list"]'); return missionSource(l && l.id); };
    const missionWanted = (mode, src) => (mode === 'alle' ? !!src : mode === 'gross' ? src === 'own' || src === 'event' : mode === 'eigene' ? src === 'own' : false);
    const missionSignalMode = () => { const m = GM_getValue(MSIG_KEY, ''); return MSIG_MODES.some(([k]) => k === m) ? m : ''; };
    const missionBeep = () => swBeep([523, 659, 784]);
    function missionSignalSet(mode) {
        GM_setValue(MSIG_KEY, mode);
        if (!mode) return;
        missionBeep(); // Probeton – zeigt zugleich, dass der Browser Ton erlaubt
        try { if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { /* egal */ }
    }
    const missionSignalSelect = () => `<select class="form-control input-sm" data-lwp-msig aria-label="Ton bei neuen Einsätzen" title="Ton bei neuen Einsätzen (Browser-Meldung, wenn der Tab im Hintergrund ist)" style="width:auto;max-width:150px;height:24px;padding:0 4px;display:inline-block">${MSIG_MODES.map(([k, l]) => `<option value="${k}"${k === missionSignalMode() ? ' selected' : ''}>${l}</option>`).join('')}</select>`;

    function initMissionSignal() {
        const root = document.getElementById('missions');
        if (!root) return;
        const start = Date.now();
        const known = new Set([...root.querySelectorAll('.missionSideBarEntry[mission_id]')].map((e) => e.getAttribute('mission_id')));
        let last = 0;
        new MutationObserver((muts) => {
            const fresh = [];
            for (const m of muts) for (const n of m.addedNodes) {
                if (n.nodeType !== 1) continue;
                const list = n.matches('.missionSideBarEntry[mission_id]') ? [n] : n.querySelectorAll('.missionSideBarEntry[mission_id]');
                for (const e of list) {
                    const id = e.getAttribute('mission_id');
                    if (known.has(id)) continue;
                    known.add(id);
                    fresh.push(e);
                }
            }
            const now = Date.now();
            const mode = missionSignalMode();
            if (!fresh.length || !mode || now - start < MSIG_SETTLE || now - last < MSIG_GAP) return;
            const hits = fresh.filter((e) => missionWanted(mode, missionSourceOf(e)));
            if (!hits.length) return;
            last = now;
            missionBeep();
            try {
                if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                    new Notification(hits.length > 1 ? `🚨 ${hits.length} neue Einsätze` : '🚨 Neuer Einsatz', { body: hits.slice(0, 3).map(missionName).filter(Boolean).join(', '), tag: 'lwp-mission' });
                }
            } catch (e) { /* ohne Meldung */ }
        }).observe(root, { childList: true, subtree: true });
    }

    // --- Abgeschlossene Einsätze mitzählen ---------------
    // „[Verband] Brennender Müll, “ → „Brennender Müll“ (so heißt er auch in der Credits-Tagesübersicht)
    const missionCleanName = (s) => String(s || '').replace(/^\s*(\[[^\]]*\]\s*)+/, '').replace(/[,\s]+$/, '').replace(/ - Fehlalarm$/, '').trim();
    function missionName(entry) {
        const c = entry.querySelector('[id^="mission_caption_"]');
        const t = c && [...c.childNodes].find((n) => n.nodeType === 3 && n.data.trim());
        return missionCleanName(t ? t.data : '');
    }
    const mlogDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    // Einen Abschluss eintragen (rein); doppelte ID (zweiter Tab) zählt nicht
    function mlogAdd(log, id, name, src, now = new Date()) {
        const i = ['own', 'ally', 'event'].indexOf(src);
        const out = { d: { ...((log && log.d) || {}) }, r: [...((log && log.r) || [])] };
        if (i < 0 || !name || out.r.includes(String(id))) return out;
        out.r = [...out.r, String(id)].slice(-300);
        const day = mlogDay(now);
        const x = { ...(out.d[day] || {}) };
        const n = [...(x[name] || [0, 0, 0])];
        n[i]++;
        x[name] = n;
        out.d[day] = x;
        const oldest = new Date(now); oldest.setDate(oldest.getDate() - MLOG_DAYS);
        for (const k of Object.keys(out.d)) if (k < mlogDay(oldest)) delete out.d[k];
        return out;
    }
    // Zähler mehrerer Tage zusammenlegen: offsets = [0, -1, …]
    function mlogMerge(log, offsets, now = new Date()) {
        const out = {};
        for (const o of offsets) {
            const d = new Date(now); d.setDate(d.getDate() + o);
            for (const [name, n] of Object.entries(((log && log.d) || {})[mlogDay(d)] || {})) out[name] = (out[name] || [0, 0, 0]).map((v, i) => v + n[i]);
        }
        return out;
    }
    // Einsatz-Buchungen [{ text, sum, n }] nach Herkunft aufteilen. Nicht mitgezählte Einsätze bleiben „unk“.
    // Gleicher Einsatzname eigen und fremd → anteilig (est = true), denn die Tagesübersicht nennt nur die Summe je Name.
    function creditSplit(items, counts) {
        const out = { own: { sum: 0, n: 0 }, ally: { sum: 0, n: 0 }, event: { sum: 0, n: 0 }, unk: { sum: 0, n: 0 }, est: false };
        const by = {}; // „X“ und „X - Fehlalarm“ sind derselbe Einsatzname
        for (const it of items || []) { const k = missionCleanName(it.text); const x = by[k] = by[k] || { k, sum: 0, n: 0 }; x.sum += it.sum; x.n += it.n; }
        for (const it of Object.values(by)) {
            const c = (counts || {})[it.k] || [0, 0, 0];
            const seen = c[0] + c[1] + c[2];
            const f = seen > it.n ? it.n / seen : 1; // mehr gezählt als gebucht (z. B. ohne Credits beendet) → auf die Buchungen kürzen
            if (c.filter(Boolean).length > 1 || (seen > 0 && seen < it.n)) out.est = true;
            let sum = it.sum; let n = it.n;
            ['own', 'ally', 'event'].forEach((k, i) => {
                if (!c[i] || !it.n) return;
                const kn = Math.min(n, Math.round(c[i] * f));
                const ks = Math.min(sum, Math.round(it.sum * c[i] * f / it.n));
                out[k].n += kn; out[k].sum += ks; n -= kn; sum -= ks;
            });
            out.unk.n += n; out.unk.sum += sum;
        }
        return out;
    }
    function creditSplitHtml(items, offsets) {
        if (!featOn('creditsplit') || !items || !items.length) return '';
        const s = creditSplit(items, mlogMerge(GM_getValue(MLOG_KEY, null), offsets));
        const known = s.own.n + s.ally.n + s.event.n;
        const row = (label, x) => (x.n || x.sum ? `<tr><td>${label}</td><td class="lwp-right">${s.est ? '~' : ''}${x.n}×</td><td class="lwp-right">${s.est ? '~' : ''}${fmtCredits(x.sum)}</td></tr>` : '');
        return section('geld-split', '⚖️ Einsätze: eigene und Verband getrennt', known
            ? `<table class="lwp-table">${row('🏠 Eigene Einsätze', s.own)}${row('🤝 Verbandseinsätze', s.ally)}${row('🎪 Großeinsätze', s.event)}${row('❔ Unbekannt', s.unk)}</table>
                <p class="lwp-sub">${s.unk.n ? '❔ = Hauptseite war auf diesem Gerät nicht offen. ' : ''}${s.est ? '~ = geschätzt: Das Spiel nennt nur die Summe je Einsatzname.' : ''}</p>`
            : statusLine('unk', 'Für diesen Tag noch nichts mitgezählt. Gezählt wird, solange die Hauptseite auf diesem Gerät offen ist.'));
    }
    function initMissionLog() {
        const w = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const orig = w.missionDelete;
        if (typeof orig !== 'function') return;
        w.missionDelete = function (id) {
            try {
                const e = document.querySelector(`.missionSideBarEntry[mission_id="${Number(id)}"]`);
                const p = document.getElementById(`mission_participant_${Number(id)}`);
                // nur mit eigener Beteiligung: sonst gibt es keine Credits
                if (e && p && !p.classList.contains('hidden')) GM_setValue(MLOG_KEY, mlogAdd(GM_getValue(MLOG_KEY, null), id, missionName(e), missionSourceOf(e)));
            } catch (err) { /* nur Anzeige */ }
            return orig.apply(this, arguments);
        };
    }
    // ---------------------------------------------------------------
    // Sprechwunsch-Seite: Krankenhäuser und Zellen sortieren und filtern (v0.66.0) – anfahren musst du selbst
    // Krankenhäuser: Tabellen wie im ⭐-Tipp (swHospitalRows in 50-verband.js). Verschoben werden nur die Zeilen bzw. der
    // Original-Knopf des Spiels, es entstehen keine eigenen Ziel-Knöpfe.
    // Zellen: im Spiel geprüft 26.12.2026 (div.prison-select > a.btn); passt der Text nicht, bleibt die Seite unverändert.
    // ---------------------------------------------------------------
    const TARGET_KEY = 'lwp_targets';
    const targetCfg = () => Object.assign({ sort: 'spiel', dept: false, free: false, merge: false }, GM_getValue(TARGET_KEY, {}));
    // Zahl auf Deutsch („1.234,5 km“) → 1234.5 oder null
    const deNum = (s) => { const m = String(s ?? '').match(/-?\d[\d.]*(?:,\d+)?/); return m ? Number(m[0].replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')) : null; };
    // Text eines Zellen-Links → { free, dist, share } (null = steht nicht da)
    function cellInfo(text) {
        const t = String(text || '').replace(/\s+/g, ' ');
        const get = (re) => { const m = t.match(re); return m ? deNum(m[1]) : null; };
        return { free: get(/Freie\s*(?:Zellen|Plätze)\D{0,3}(-?\d+)/i), dist: get(/Entfernung\D{0,3}(\d[\d.,]*)/i), share: get(/Abgabe[^%\d]*(\d[\d.,]*)\s*%/i) };
    }
    // Reihenfolge (rein): rows [{ i (Reihenfolge im Spiel), dist, free, share }] → sortierte Kopie, Unbekanntes hinten
    function targetSort(rows, mode) {
        const last = (v, dir) => (v === null || v === undefined || Number.isNaN(v) ? Infinity : v * dir);
        const cmp = (a, b, k, dir) => { const x = last(a[k], dir); const y = last(b[k], dir); return x === y ? 0 : x - y; };
        const by = { dist: (a, b) => cmp(a, b, 'dist', 1), share: (a, b) => cmp(a, b, 'share', 1) || cmp(a, b, 'dist', 1), free: (a, b) => cmp(a, b, 'free', -1) || cmp(a, b, 'dist', 1) }[mode];
        return [...rows].sort((a, b) => (by ? by(a, b) : 0) || a.i - b.i);
    }
    const targetVisible = (r, cfg) => !(cfg.free && r.free !== null && r.free <= 0) && !(cfg.dept && r.dept === false);

    function targetBar(kinds, cfg, onChange) {
        const bar = document.createElement('div');
        bar.id = 'lwp-targets';
        bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:8px 0';
        const chk = (k, label) => `<label style="font-weight:normal;margin:0"><input type="checkbox" data-t="${k}"${cfg[k] ? ' checked' : ''}> ${label}</label>`;
        bar.innerHTML = `<span title="Wachenplaner">📋</span><select class="form-control input-sm" data-t="sort" aria-label="Sortierung" style="width:auto">
            <option value="spiel">Sortierung: Spiel</option><option value="dist">📏 Entfernung</option><option value="share">💶 wenig Abgabe</option><option value="free">🛏️ viel frei</option></select>
            ${chk('free', 'nur mit freiem Platz')}${kinds.hospital ? chk('dept', 'nur passende Fachabteilung') : ''}${kinds.merge ? chk('merge', 'eigene + Verband in einer Liste') : ''}<span data-t-info></span>`;
        bar.querySelector('select').value = cfg.sort;
        bar.addEventListener('change', (ev) => {
            const k = ev.target.dataset.t;
            if (!k) return;
            cfg[k] = k === 'sort' ? ev.target.value : ev.target.checked;
            GM_setValue(TARGET_KEY, { ...targetCfg(), [k]: cfg[k] });
            onChange();
        });
        return bar;
    }
    const targetInfo = (bar, all, shown) => { bar.querySelector('[data-t-info]').textContent = !shown && all ? '⚠️ Kein Ziel passt zum Filter.' : all > shown ? `🙈 ${all - shown} ausgeblendet` : ''; };

    function initHospitalTools(rows) {
        const tables = [...new Set(rows.map((r) => r.table))];
        rows.forEach((r, i) => { r.i = i; r.body = r.tr.parentElement; r.cell = r.btn.parentElement; });
        const cfg = targetCfg();
        const own = rows.some((r) => r.own);
        const canMerge = own && rows.some((r) => !r.own);
        const all = document.createElement('table');
        all.id = 'lwp-sw-all';
        all.className = 'table table-striped';
        all.innerHTML = '<thead><tr><th></th><th>Krankenhaus</th><th>Entfernung</th><th>Freie Betten</th><th>Abgabe</th><th>Fachabteilung</th><th></th></tr></thead><tbody></tbody>';
        const heads = tables.map((t) => t.previousElementSibling).filter((h) => h && /^H[1-6]$/.test(h.tagName));
        const draw = () => {
            const merge = cfg.merge && canMerge;
            // Knöpfe samt ⭐ zurück an ihren Platz, dann neu aufbauen
            for (const r of rows) if (r.mcell) { r.cell.append(...r.mcell.childNodes); r.mcell = null; }
            all.tBodies[0].textContent = '';
            const shown = rows.filter((r) => targetVisible(r, cfg));
            for (const r of targetSort(rows, cfg.sort)) {
                r.tr.style.display = shown.includes(r) ? '' : 'none';
                if (!merge) { r.body.appendChild(r.tr); continue; }
                if (!shown.includes(r)) continue;
                const tr = all.tBodies[0].insertRow();
                const km = r.dist === null ? '❔' : `${r.dist.toLocaleString('de-DE')} km`;
                for (const t of [r.own ? '🏠 eigen' : '🤝 Verband', r.name, km, r.freeText || '❔', r.own ? '–' : `${r.share} %`, r.dept === null ? '❔' : r.dept ? '✅ Ja' : '🛑 Nein']) tr.insertCell().textContent = t;
                r.mcell = tr.insertCell();
                r.mcell.append(...r.cell.childNodes);
            }
            all.style.display = merge ? '' : 'none';
            for (const x of [...tables, ...heads]) x.style.display = merge ? 'none' : '';
            targetInfo(bar, rows.length, shown.length);
        };
        const bar = targetBar({ hospital: true, merge: canMerge }, cfg, draw);
        (heads[0] || tables[0]).before(bar, all);
        draw();
    }

    // Kleinster Block, der genau diesen einen Ziel-Link enthält (Zeile, Listenpunkt oder der Link selbst) – nie über eine Überschrift hinaus
    function cellUnit(a, links) {
        let u = a;
        while (u.parentElement && u.parentElement !== document.body && links.filter((x) => u.parentElement.contains(x)).length === 1 && !u.parentElement.querySelector('h1,h2,h3,h4,h5,h6')) u = u.parentElement;
        return u;
    }
    function initCellTools() {
        const veh = (location.pathname.match(/^\/vehicles\/(\d+)/) || [])[1];
        const links = [...document.querySelectorAll('a[href*="/gefangener/"]')].filter((a) => sprechIsTargetLink(a.getAttribute('href'), veh));
        if (links.length < 2) return;
        const rows = links.map((a, i) => { const el = cellUnit(a, links); return { i, el, ...cellInfo(el.textContent) }; });
        if (!rows.some((r) => r.dist !== null || r.free !== null)) { selfCheck('zellen', false, 'Entfernung/freie Zellen auf der Sprechwunsch-Seite nicht lesbar'); return; }
        selfCheck('zellen', true);
        for (const r of rows) if (r.share === null) r.share = 0;
        // Platzhalter: sortiert wird nur innerhalb desselben Blocks (eigene bleiben unter „eigene“)
        const groups = new Map();
        for (const r of rows) {
            r.slot = document.createComment('lwp');
            r.el.before(r.slot);
            const p = r.el.parentElement;
            groups.set(p, [...(groups.get(p) || []), r]);
        }
        if (featOn('cells')) initCellStar(links);
        const cfg = { ...targetCfg(), dept: false };
        const draw = () => {
            for (const g of groups.values()) {
                const slots = g.map((r) => r.slot);
                targetSort(g, cfg.sort).forEach((r, k) => { slots[k].after(r.el); r.el.style.display = targetVisible(r, cfg) ? '' : 'none'; });
            }
            targetInfo(bar, rows.length, rows.filter((r) => targetVisible(r, cfg)).length);
        };
        const bar = targetBar({}, cfg, draw);
        const table = rows[0].el.closest('table, ul, ol');
        (table || rows[0].slot).before(bar);
        draw();
    }
    function initTargetTools() {
        if (document.getElementById('lwp-targets')) return;
        const rows = swHospitalRows();
        if (rows.length > 1) initHospitalTools(rows);
        else if (document.readyState === 'complete') initCellTools();
        else window.addEventListener('load', () => setTimeout(initCellTools, 0)); // das Spiel füllt die Zellen erst beim Laden
    }
    // ---------------------------------------------------------------
    // Fahrzeugmarkt /buildings/N/vehicles/new (v0.66.0) – kauft nichts, klickt keinen Kauf-Knopf
    // - je Fahrzeug: wie viele du hier und insgesamt hast
    // - „Nicht Kaufbares ausblenden“ (je Gerät gemerkt), leere Reiter verschwinden mit
    // Im Spiel geprüft 25.12.2026: div.vehicle_type mit section.purchase[data-max] = so viele kannst du jetzt kaufen (0 = keins)
    // ---------------------------------------------------------------
    const MARKET_KEY = 'lwp_market_hide';
    // data-max der Karte → true/false, null = Angabe fehlt (dann nie ausblenden)
    function marketBuyable(max) { return max === null || max === undefined || max === '' || Number.isNaN(Number(max)) ? null : Number(max) > 0; }
    function marketCounts(vehicles, buildingId) {
        const here = {}; const all = {};
        for (const v of vehicles || []) {
            all[v.vehicle_type] = (all[v.vehicle_type] || 0) + 1;
            if (String(v.building_id) === String(buildingId)) here[v.vehicle_type] = (here[v.vehicle_type] || 0) + 1;
        }
        return { here, all };
    }
    async function initMarket() {
        const cards = [...document.querySelectorAll('div.vehicle_type')].map((el) => {
            const p = el.querySelector('section.purchase[data-max]');
            return { el, box: el.closest('[class*="col-"]') || el, type: buyCardType(el), ok: marketBuyable(p && p.getAttribute('data-max')) };
        });
        if (!cards.length || document.getElementById('lwp-market')) return;
        const blocked = cards.filter((c) => c.ok === false && !c.el.querySelector('.lwp-buy-mark')); // geplantes Fahrzeug bleibt immer sichtbar
        const none = !cards.some((c) => c.ok !== false);
        const bar = document.createElement('div');
        bar.id = 'lwp-market';
        bar.style.cssText = 'margin:8px 0';
        const tabs = [...document.querySelectorAll('.nav-tabs a[href^="#"]')].map((a) => ({ a, li: a.closest('li') || a, pane: document.getElementById(a.getAttribute('href').slice(1)) }));
        const draw = () => {
            const hide = !!GM_getValue(MARKET_KEY, false) && !none;
            for (const c of blocked) c.box.style.display = hide ? 'none' : '';
            for (const t of tabs) {
                const own = t.pane ? cards.filter((c) => t.pane.contains(c.el)) : [];
                t.li.style.display = hide && own.length && own.every((c) => blocked.includes(c)) ? 'none' : '';
            }
            // offener Reiter ist jetzt leer → ersten sichtbaren zeigen (nur Ansicht)
            const open = tabs.find((t) => t.pane && t.pane.classList.contains('active'));
            if (open && open.li.style.display === 'none') { const n = tabs.find((t) => t.li.style.display !== 'none' && t.pane && cards.some((c) => t.pane.contains(c.el))); if (n) n.a.click(); }
            bar.innerHTML = none ? '📋 ⚠️ Hier ist gerade nichts kaufbar (kein freier Stellplatz oder zu wenig Credits).'
                : blocked.length ? `📋 <button type="button" class="btn btn-default btn-sm" aria-pressed="${hide}">${hide ? `👁️ Nicht Kaufbares zeigen (${blocked.length})` : `🙈 Nicht Kaufbares ausblenden (${blocked.length})`}</button>` : '';
        };
        bar.addEventListener('click', (ev) => { if (ev.target.closest('button')) { GM_setValue(MARKET_KEY, !GM_getValue(MARKET_KEY, false)); draw(); } });
        const at = document.querySelector('.nav-tabs') || cards[0].box;
        at.before(bar);
        draw();
        const vehicles = await gameList('/api/vehicles', { share: true }).catch(() => null);
        if (!vehicles) return;
        const n = marketCounts(vehicles, buyMatch[1]);
        for (const c of cards) {
            if (!c.type) continue;
            const s = document.createElement('div');
            s.className = 'lwp-market-n';
            s.style.cssText = 'font-size:12px;margin:2px 0';
            s.textContent = `🚒 ${n.here[c.type] || 0} hier · ${n.all[c.type] || 0} gesamt`;
            const h = c.el.querySelector('h4');
            if (h) (h.parentElement === c.el ? h : h.parentElement).after(s); else c.el.prepend(s);
        }
    }
    // ---------------------------------------------------------------
    // Verbandslehrgänge (v0.66.0) – anmelden musst du selbst
    // 1. Hauptseite: „🎓 neuer Lehrgang“ auf der Karte (alle 10 Min. nachsehen, solange der Tab sichtbar ist)
    // 2. Seite /schoolings: offene Lehrgänge durchsuchen, nach Bereich filtern, „dir fehlen n“
    // Im Spiel geprüft 25.12.2026: table#schooling_opened_table, Zeilen tr[data-education-key], Link „Rettungsdienst - Betreuungsdienst“.
    // Mitmachen geht nur vor dem Start: Einträge mit running = true haben keine Anmeldung mehr.
    // ---------------------------------------------------------------
    const COURSE_SEEN_KEY = 'lwp_courses_seen'; // [IDs], schon angeklickt
    const COURSE_NEED_KEY = 'lwp_course_need';  // { lehrgang: fehlende Personen } – Stand der letzten Übersicht
    const COURSE_MODE_KEY = 'lwp_course_mode';  // '' = alle, 'bedarf' = nur was mir fehlt
    const COURSE_EVERY = 10 * 60000;
    // Kann man sich noch anmelden?
    const courseJoinable = (r) => !!r && r.running !== true && Number(r.open_spaces) > 0;
    // Noch nicht angeklickte offene Lehrgänge, eigener Bedarf zuerst
    function courseNews(list, seen, need, catalog, mode = '') {
        const s = new Set((seen || []).map(String));
        return (list || []).filter((r) => courseJoinable(r) && !s.has(String(r.id)))
            .map((r) => { const key = vbCourseKey(catalog, r.education_title); return { id: r.id, title: r.education_title, open: Number(r.open_spaces), need: (key && (need || {})[key]) || 0 }; })
            .filter((r) => mode !== 'bedarf' || r.need > 0)
            .sort((a, b) => b.need - a.need || b.open - a.open);
    }
    const courseNoticeText = (n) => (!n.length ? '' : n.length === 1 ? `🎓 ${n[0].title}: ${pl(n[0].open, 'Platz', 'Plätze')} frei${n[0].need ? ` · dir fehlen ${n[0].need}` : ''}`
        : `🎓 ${n.length} neue Verbandslehrgänge${n[0].need ? ' · Bedarf dabei' : ''}`);
    // Bedarf merken, damit Hauptseite und Lehrgangsseite ihn ohne neues Laden kennen
    function courseNeedSave(gaps) {
        const need = vbNeedByKey(gaps);
        if (JSON.stringify(need) !== JSON.stringify(GM_getValue(COURSE_NEED_KEY, {}))) GM_setValue(COURSE_NEED_KEY, need);
    }

    function initCourseWatch() {
        let list = [];
        const seen = () => { const s = GM_getValue(COURSE_SEEN_KEY, []); return Array.isArray(s) ? s : []; };
        const draw = async () => {
            const news = courseNews(list, seen(), GM_getValue(COURSE_NEED_KEY, {}), await loadCatalog().catch(() => null), GM_getValue(COURSE_MODE_KEY, ''));
            mapNotice.set('kurs', courseNoticeText(news), news.map((n) => `${n.title}: ${n.open} frei`).join('\n'), () => {
                // nur noch vorhandene IDs aufheben, sonst wächst die Liste
                const ids = new Set(list.map((r) => String(r.id)));
                GM_setValue(COURSE_SEEN_KEY, [...seen().filter((id) => ids.has(String(id))), ...news.map((n) => String(n.id))]);
                openInGame(news.length === 1 ? `/schoolings/${Number(news[0].id)}` : '/schoolings');
                draw();
            });
        };
        const load = async () => {
            if (document.hidden) return;
            const r = await gameJson('/api/alliance_schoolings').catch(() => null);
            if (!r || !Array.isArray(r.result)) return; // kein Verband oder Fehler → nichts melden
            list = r.result;
            await draw();
        };
        setTimeout(load, 8000);
        setInterval(load, COURSE_EVERY);
    }

    // Zeile passt? r = { text, area, need }, f = { q, area, need }
    const courseRowVisible = (r, f) => (!f.q || r.text.toLowerCase().includes(f.q.toLowerCase().trim())) && (!f.area || r.area === f.area) && (!f.need || r.need > 0);
    function initCourseList() {
        const table = document.getElementById('schooling_opened_table');
        if (!table || document.getElementById('lwp-courses')) return;
        const need = GM_getValue(COURSE_NEED_KEY, {}) || {};
        const rows = [...table.querySelectorAll('tbody tr')].map((tr) => {
            const a = tr.querySelector('a[href^="/schoolings/"]');
            const t = a ? a.textContent.replace(/\s+/g, ' ').trim() : '';
            return { tr, a, text: tr.textContent.replace(/\s+/g, ' '), area: t.includes(' - ') ? t.split(' - ')[0].trim() : '', need: Number(need[tr.getAttribute('data-education-key')]) || 0 };
        }).filter((r) => r.a);
        if (!rows.length) return;
        for (const r of rows) if (r.need) r.a.insertAdjacentHTML('afterend', ` <b class="lwp-course-need">🛑 dir fehlen ${r.need}</b>`);
        const areas = [...new Set(rows.map((r) => r.area).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));
        const bar = document.createElement('div');
        bar.id = 'lwp-courses';
        bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:8px 0';
        bar.innerHTML = `<span title="Wachenplaner">📋</span><input type="search" class="form-control input-sm" placeholder="🔎 Lehrgang, Schule, Name …" aria-label="Lehrgänge durchsuchen" style="width:220px">
            ${areas.length > 1 ? `<select class="form-control input-sm" aria-label="Bereich" style="width:auto"><option value="">Alle Bereiche</option>${areas.map((x) => `<option>${esc(x)}</option>`).join('')}</select>` : ''}
            ${rows.some((r) => r.need) ? '<label style="font-weight:normal;margin:0"><input type="checkbox"> nur was mir fehlt</label>' : ''}<span data-info></span>`;
        const draw = () => {
            const sel = bar.querySelector('select'); const chk = bar.querySelector('input[type="checkbox"]');
            const f = { q: bar.querySelector('input[type="search"]').value, area: sel ? sel.value : '', need: !!chk && chk.checked };
            let n = 0;
            for (const r of rows) { const on = courseRowVisible(r, f); r.tr.style.display = on ? '' : 'none'; if (on) n++; }
            bar.querySelector('[data-info]').textContent = n === rows.length ? `${pl(n, 'Lehrgang', 'Lehrgänge')}` : n ? `${n} von ${rows.length}` : '⚠️ Kein Lehrgang passt.';
        };
        bar.addEventListener('input', draw);
        bar.addEventListener('change', draw);
        table.before(bar);
        draw();
    }
    // ---------------------------------------------------------------
    // „Wer kann was?“ (v0.66.0): Ausbildung wählen → Wachen mit passendem Personal (Reiter Wachen → Personal), nur lesen
    // Quelle: gelesene Personallisten (lwp_train). Frei = hat die Ausbildung und ist an kein Fahrzeug gebunden.
    // ---------------------------------------------------------------
    // → { rows: [{ b, n, free (null = unbekannt), kurs, vehs: [[Fahrzeug, Personen]], need, exts: [{ ext, n }] }], unknown, sum }
    function whoCan(key, buildings, vehByBuilding, train, catalog) {
        const rows = [];
        let unknown = 0;
        for (const b of buildings || []) {
            if (!trainingsForType(catalog, b.building_type).some((s) => s.key === key)) continue;
            const t = (train || {})[b.id];
            if (!t || !t.counts) { unknown++; continue; }
            const n = t.counts[key] || 0;
            const kurs = (t.inTraining || {})[key] || 0;
            const vs = vehByBuilding[b.id] || [];
            const need = crewDemand(emptyPlan(), vs, catalog).trainings[key] || 0;
            const exts = extensionVehicleNeeds(b, vs, catalog).filter((x) => x.trainings[key]).map((x) => ({ ext: x.ext, n: x.trainings[key] }));
            if (!n && !kurs) continue;
            const vehs = Object.entries(t.bound || {}).map(([c, x]) => [c, (x.keys || {})[key] || 0]).filter(([, x]) => x);
            rows.push({ b, n, kurs, need, exts, vehs, free: t.bound ? Math.max(0, n - vehs.reduce((s, x) => s + x[1], 0)) : null });
        }
        rows.sort((a, b) => (b.free ?? -1) - (a.free ?? -1) || b.n - a.n || String(a.b.caption).localeCompare(String(b.b.caption), 'de', { numeric: true }));
        return { rows, unknown, sum: { n: rows.reduce((s, r) => s + r.n, 0), free: rows.reduce((s, r) => s + (r.free || 0), 0) } };
    }
    function whoCanHtml() {
        const types = [...new Set((ov.buildings || []).map((b) => b.building_type))];
        const keys = [...new Set(types.flatMap((t) => trainingsForType(ov.catalog, t).map((s) => s.key)))].map((k) => [k, trainingCaption(ov.catalog, k)])
            .map(([k, c], i, l) => [k, l.some((x) => x[0] !== k && x[1] === c) ? `${c} (${types.filter((t) => trainingsForType(ov.catalog, t).some((s) => s.key === k)).map((t) => typeCaption(ov.catalog, t)).slice(0, 2).join(', ')})` : c]) // gleicher Name, andere Schule
            .sort((a, b) => a[1].localeCompare(b[1], 'de'));
        const sel = `<label style="font-weight:normal">Ausbildung <select class="form-control input-sm" data-lwp-who style="display:inline-block;width:auto;max-width:100%"><option value="">– wählen –</option>${keys.map(([k, c]) => `<option value="${esc(k)}"${k === ov.who ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
        if (!ov.who) return sel;
        const w = whoCan(ov.who, ov.buildings, ov.vehByBuilding, ov.train, ov.catalog);
        const line = (r) => {
            const known = r.exts.reduce((s, x) => s + x.n, 0);
            const ext = r.exts.map((x) => `${r.free === null ? '❔' : r.free >= known ? '✅' : '🛑'} Ausbau „${esc(x.ext)}“ braucht ${x.n}`);
            const info = [r.kurs && `⏳ ${r.kurs} im Lehrgang`, r.need && `Fahrzeuge hier brauchen ${r.need}`, r.vehs.length && `gebunden: ${r.vehs.map(([c, n]) => `${esc(c)} (${n})`).join(', ')}`, ...ext].filter(Boolean).join(' · ');
            return statusLine(r.free === null ? 'unk' : r.free ? 'ok' : r.n ? 'warn' : 'wip', `${stationLink(r.b)}: <b>${r.free === null ? `${r.n}, frei unbekannt` : `${r.free} frei`}</b>${r.free === null ? '' : ` von ${r.n}`}${info ? ` <span class="lwp-sub">${info}</span>` : ''}`);
        };
        return `${sel}
            <p style="margin:8px 0"><b>${pl(w.sum.n, 'Person', 'Personen')} in ${pl(w.rows.filter((r) => r.n).length, 'Wache', 'Wachen')}, davon ${w.sum.free} frei</b>${w.rows.some((r) => r.free === null) ? ' <span class="lwp-sub">(❔ = Personalliste zu alt, „Personal prüfen“ klicken)</span>' : ''}</p>
            ${w.rows.map(line).join('') || statusLine('unk', 'In den gelesenen Wachen hat das niemand.')}
            ${w.unknown ? statusLine('unk', `${pl(w.unknown, 'Wache', 'Wachen')} noch nicht gelesen.`, '<button type="button" class="btn btn-default btn-xs" data-lwp-wholoads>👥 Jetzt lesen</button>') : ''}
            <p class="lwp-sub">Frei = an kein Fahrzeug gebunden. Stand der zuletzt gelesenen Personallisten.</p>`;
    }
    async function whoLoad(btn) {
        const ids = ov.buildings.filter((b) => trainingsForType(ov.catalog, b.building_type).some((s) => s.key === ov.who) && !((ov.train || {})[b.id] || {}).counts).map((b) => b.id);
        btn.disabled = true;
        let i = 0;
        for (const id of ids) {
            btn.textContent = `lädt ${++i}/${ids.length} …`;
            try { await fetchTrainingCounts(id); } catch (e) { console.warn('[Wachenplaner] Personal nicht lesbar', id, e); }
            await new Promise((r) => setTimeout(r, 250)); // Spielserver schonen
        }
        computeEntries();
        renderKeepScroll();
    }
    // ---------------------------------------------------------------
    // Einsatzfenster: lange Patientenlisten einklappen (v0.66.0)
    // Ab 7 Patienten stehen zuerst nur die da, die etwas Besonderes verlangen (Hinweis im Kasten, z. B. Notarzt). Ein Klick zeigt alle.
    // Im Spiel geprüft 25.12.2026: #patient_full_view mit .mission_patient, daneben der Knopf des Spiels input#toggle_button.
    // Versteckt wird nur per CSS – die Kästen bleiben auf der Seite, der Rettungsdienst-Vorschlag zählt sie weiter.
    // ---------------------------------------------------------------
    const PAT_FOLD_FROM = 7;
    function initPatientFold() {
        const first = document.querySelector('.mission_patient');
        const view = document.getElementById('patient_full_view') || (first && first.parentElement);
        if (!first || !view || view.querySelectorAll('.mission_patient').length < PAT_FOLD_FROM) return;
        const st = document.createElement('style');
        st.textContent = '.lwp-pat-fold .mission_patient:not(:has(.alert)){display:none!important}';
        document.head.appendChild(st);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'lwp-patfold';
        btn.className = 'btn btn-default btn-xs';
        btn.style.cssText = 'display:block;clear:both;margin:4px 0';
        let fold = true;
        const draw = () => {
            view.classList.toggle('lwp-pat-fold', fold);
            const n = view.querySelectorAll('.mission_patient').length;
            const hid = view.querySelectorAll('.mission_patient:not(:has(.alert))').length;
            btn.textContent = fold ? `▸ Alle ${n} Patienten zeigen (${hid} eingeklappt)` : '▾ Patienten einklappen';
            btn.setAttribute('aria-expanded', String(!fold));
        };
        btn.addEventListener('click', () => { fold = !fold; draw(); });
        view.prepend(btn); // im Block des Spiels: blendet er die Patienten ganz aus, verschwindet auch dieser Knopf
        draw();
        // Das Spiel ergänzt Patienten live → Zahl nachziehen
        new MutationObserver(draw).observe(view, { childList: true });
    }
    // ---------------------------------------------------------------
    // Einsatzfenster: Fahrzeuge im Einsatz nach Bereich und Typ zusammengefasst (v0.67.0) – nur Anzeige
    // „🚒 FW (5): 3× LF 20 (2 vor Ort), 2× DLK 23 (alle vor Ort)“ über den Fahrzeugtabellen, ab 4 Fahrzeugen.
    // Zählt alle Fahrzeuge der Tabellen, also auch die von Mitspielern. Im Spiel geprüft 25.12.2026:
    // #mission_vehicle_driving / #mission_vehicle_at_mission in #col_left, fehlen ganz, wenn sie leer sind.
    // ---------------------------------------------------------------
    const VGROUP_FROM = 4;
    // Bereich eines Fahrzeugtyps aus den Wachen, auf denen er stehen darf. RTW, GW-Wasserrettung & Co. dürfen auf mehrere
    // Arten Wachen: Rettungsmittel → RD, der Rest (Taucher, Wasserrettung, MZB) → Wasser. Unbekannt → „rest“.
    function vehicleGroupOf(typeId, cat) {
        const g = [...new Set(((cat && cat.possibleBuildings) || []).map(buildingGroupOf))];
        return g.length === 1 ? g[0] : !g.length ? 'rest' : EMS_TYPES.has(String(typeId)) ? 'rd' : 'wasser';
    }
    // list: [{ id, type, here }] → { n, here, groups: [{ k, label, n, here, types: [{ t, cap, n, here }] }] }
    // Steht ein Fahrzeug kurz in beiden Tabellen (Ankunft), zählt es einmal – als vor Ort.
    function vehicleGroups(list, vehicles) {
        const byId = new Map();
        for (const v of list) byId.set(v.id, { ...v, here: v.here || (byId.get(v.id) || {}).here || false });
        const groups = {};
        for (const v of byId.values()) {
            const k = vehicleGroupOf(v.type, vehicles[v.type]);
            const g = groups[k] = groups[k] || { k, n: 0, here: 0, types: {} };
            const t = g.types[v.type] = g.types[v.type] || { t: v.type, cap: (vehicles[v.type] || {}).caption || `Typ ${v.type}`, n: 0, here: 0 };
            for (const x of [g, t]) { x.n++; if (v.here) x.here++; }
        }
        const order = BUILDING_GROUPS.map((g) => g.k);
        const all = [...byId.values()];
        return {
            n: all.length,
            here: all.filter((v) => v.here).length,
            groups: Object.values(groups).sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k)).map((g) => ({
                ...g,
                label: g.k === 'rest' ? '🚐 Sonstige' : BUILDING_GROUPS.find((x) => x.k === g.k).label,
                types: Object.values(g.types).sort((a, b) => b.n - a.n || a.cap.localeCompare(b.cap, 'de')),
            })),
        };
    }
    const vehicleHereText = (n, here) => (here === n ? '✅ vor Ort' : here ? `⏳ ${here} von ${n} vor Ort` : '⏳ unterwegs');
    function readMissionVehicles(doc) {
        const read = (t, here) => [...doc.querySelectorAll(`#mission_vehicle_${t} tbody a[vehicle_type_id]`)]
            .map((a) => ({ id: missionVehicleId(a), type: a.getAttribute('vehicle_type_id'), here }));
        return [...read('driving', false), ...read('at_mission', true)];
    }
    // Nur Text geändert (Countdown der Anfahrt), keine Zeile dazu oder weg?
    const onlyTextChanged = (muts) => muts.every((m) => m.type === 'characterData' || ![...m.addedNodes, ...m.removedNodes].some((n) => n.nodeType === 1));
    async function initVehicleGroups() {
        const catalog = await loadCatalog().catch(() => null);
        if (!catalog) return;
        let last = '';
        const draw = () => {
            const s = vehicleGroups(readMissionVehicles(document), catalog.vehicles);
            let box = document.getElementById('lwp-vgroups');
            const table = document.querySelector('#mission_vehicle_driving, #mission_vehicle_at_mission');
            if (!table || s.n < VGROUP_FROM) { if (box) box.remove(); last = ''; return; }
            const html = `<b>🚒 Im Einsatz: ${s.n} Fahrzeuge</b> · ${vehicleHereText(s.n, s.here)}${s.groups.map((g) => `<div style="margin-top:3px"><b>${g.label} (${g.n}):</b> ${g.types
                .map((t) => `<span style="white-space:nowrap">${t.n}× ${esc(t.cap)} <small>${vehicleHereText(t.n, t.here)}</small></span>`).join(' · ')}</div>`).join('')}`;
            if (box && html === last) return;
            last = html;
            if (!box) {
                box = document.createElement('div');
                box.id = 'lwp-vgroups';
                box.style.cssText = 'clear:both;margin:6px 0;padding:6px 8px;border:1px solid rgba(128,128,128,.5);border-radius:4px;font-size:13px';
                table.before(box);
            }
            box.innerHTML = html;
        };
        draw();
        // Fahrzeuge kommen an, fahren ab, Tabellen entstehen erst → beobachten, höchstens 2× je Sekunde zeichnen
        const t0 = document.querySelector('#mission_vehicle_driving, #mission_vehicle_at_mission');
        const root = document.getElementById('col_left') || (t0 && t0.parentElement);
        let timer = null;
        if (root) new MutationObserver((muts) => { if (!timer && !onlyTextChanged(muts)) timer = setTimeout(() => { timer = null; draw(); }, 500); }).observe(root, { childList: true, subtree: true });
    }
    // ---------------------------------------------------------------
    // 🛒 Einkaufsliste (v0.67.0) unter Wachen → Nächste Schritte: was welche Wache noch braucht, mit Preis –
    // zum Kopieren oder Drucken. Kauft nichts. Grundlage sind dieselben Schritte wie in der Tabelle darüber.
    // ---------------------------------------------------------------
    // steps aus nextStepsList() → { total, types: [{ cap, n, cost }], stations: [{ name, cost, items: [{ text, cost }] }] }
    // all = false: nur Fahrzeuge; true: auch Ausbau, Erweiterungen und Umrüsten
    function shoppingList(steps, vehicles, all = false) {
        const use = steps.filter((s) => all || s.kind === 'veh' || s.kind === 'fix');
        const types = {};
        const st = new Map();
        for (const s of use) {
            if ((s.kind === 'veh' || s.kind === 'fix') && s.typeId) {
                const t = types[s.typeId] = types[s.typeId] || { cap: (vehicles[s.typeId] || {}).caption || `Typ ${s.typeId}`, n: 0, cost: 0 };
                // Anzahl steht im Schritt vor dem Namen („… dann 2× HLF 20 kaufen“), ohne Angabe ist es eins
                t.n += s.cnt || (s.kind === 'veh' ? Number((String(s.label).match(/(\d+)× /) || [])[1]) || 1 : 1);
                t.cost += s.cost;
            }
            if (!st.has(s.b.id)) st.set(s.b.id, { name: s.b.caption, cost: 0, items: [] });
            const x = st.get(s.b.id);
            x.cost += s.cost;
            x.items.push({ text: s.label, cost: s.cost });
        }
        return {
            total: use.reduce((n, s) => n + s.cost, 0),
            types: Object.values(types).sort((a, b) => b.n - a.n || a.cap.localeCompare(b.cap, 'de')),
            stations: [...st.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'de', { numeric: true })),
        };
    }
    const shoppingTitle = (all) => (all ? 'Einkaufsliste (mit Ausbau und Umrüsten)' : 'Einkaufsliste Fahrzeuge');
    function shoppingText(l, all, date) {
        return [`${shoppingTitle(all)}, Stand ${date}`, `Zusammen ca. ${fmtCredits(l.total)} Credits`,
            ...(l.types.length ? ['', 'Fahrzeuge gesamt:', ...l.types.map((t) => `- ${t.n}× ${t.cap}: ${fmtCredits(t.cost)}`)] : []),
            ...l.stations.flatMap((s) => ['', `${s.name} (${fmtCredits(s.cost)}):`, ...s.items.map((i) => `[ ] ${i.text}: ${fmtCredits(i.cost)}`)])].join('\n');
    }
    function shoppingPrintHtml(l, all, date) {
        return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${esc(shoppingTitle(all))}</title><style>
            body{font:12px/1.4 Arial,sans-serif;color:#000;background:#fff;margin:12mm}h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:12px 0 3px;break-after:avoid}
            table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #bbb;padding:2px 4px}td:last-child{text-align:right;white-space:nowrap}section{break-inside:avoid}</style></head><body>
            <h1>${esc(shoppingTitle(all))}</h1><div>Stand ${esc(date)} · zusammen ca. ${fmtCredits(l.total)} Credits</div>
            ${l.types.length ? `<section><h2>Fahrzeuge gesamt</h2><table>${l.types.map((t) => `<tr><td>${t.n}× ${esc(t.cap)}</td><td>${fmtCredits(t.cost)}</td></tr>`).join('')}</table></section>` : ''}
            ${l.stations.map((s) => `<section><h2>${esc(s.name)} (${fmtCredits(s.cost)})</h2><table>${s.items.map((i) => `<tr><td>☐ ${esc(i.text)}</td><td>${fmtCredits(i.cost)}</td></tr>`).join('')}</table></section>`).join('')}</body></html>`;
    }
    const shoppingNow = () => shoppingList(nextStepsList(), ov.catalog.vehicles, !!ov.shopAll);
    function shoppingHtml(steps) {
        const l = shoppingList(steps, ov.catalog.vehicles, !!ov.shopAll);
        const cars = l.types.reduce((n, t) => n + t.n, 0);
        return section('schritte-einkauf', `🛒 Einkaufsliste <span class="lwp-sub">(${pl(cars, 'Fahrzeug', 'Fahrzeuge')}, ${pl(l.stations.length, 'Wache', 'Wachen')}, ca. ${fmtCredits(l.total)} Credits)</span>`, `
            <p style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0">
                <button type="button" class="btn btn-default btn-sm" data-lwp-shop="copy">📋 Kopieren</button>
                <button type="button" class="btn btn-default btn-sm" data-lwp-shop="print">🖨️ Drucken</button>
                <button type="button" class="btn btn-default btn-sm" data-lwp-shop="all" aria-pressed="${!!ov.shopAll}">${ov.shopAll ? '✅' : '⬜'} auch Ausbau und Umrüsten</button>
                <span data-lwp-shopmsg role="status"></span></p>
            ${l.types.length ? `<div class="lwp-vtags">${l.types.map((t) => `<span class="lwp-vtag" title="${fmtCredits(t.cost)} Credits"><b>${t.n}×</b> ${esc(t.cap)}</span>`).join('')}</div>` : '<p class="lwp-sub">Kein Fahrzeug offen.</p>'}
            <p class="lwp-sub">Kopiert und gedruckt wird die Liste je Wache mit Kästchen zum Abhaken. Darin stehen deine Wachennamen.</p>`, false);
    }
    function printHtml(html) {
        const old = document.getElementById('lwp-print');
        if (old) old.remove();
        const f = document.createElement('iframe');
        f.id = 'lwp-print';
        f.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0';
        f.addEventListener('load', () => { f.contentWindow.focus(); f.contentWindow.print(); }, { once: true });
        f.srcdoc = html;
        document.body.appendChild(f);
    }
    function shoppingClick(t) {
        const b = t.closest('[data-lwp-shop]');
        if (!b) return false;
        const act = b.dataset.lwpShop;
        if (act === 'all') { ov.shopAll = !ov.shopAll; renderKeepScroll(); return true; }
        const date = new Date().toLocaleDateString('de-DE');
        if (act === 'print') { printHtml(shoppingPrintHtml(shoppingNow(), !!ov.shopAll, date)); return true; }
        const msg = ov.el.querySelector('[data-lwp-shopmsg]');
        const say = (x) => { if (msg) msg.textContent = x; };
        Promise.resolve().then(() => navigator.clipboard.writeText(shoppingText(shoppingNow(), !!ov.shopAll, date)))
            .then(() => say(`${SYM.ok} kopiert`), () => say(`${SYM.bad} Kopieren ging nicht`));
        return true;
    }
    // ---------------------------------------------------------------
    // 📤 Einzelne Vorlage als Datei weitergeben und einlesen (v0.67.0)
    // In der Datei steht nur, was unten aufgezählt ist: keine Wachen, keine IDs, kein Name-Schema der Fahrzeuge.
    // Den Namen der Vorlage bestätigt der Nutzer vorher selbst. Einlesen legt immer eine neue Vorlage an, überschreibt nie.
    // ---------------------------------------------------------------
    const TPL_FILE = 'lss-wachenplaner-vorlage';
    const isPlainObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
    function templateShare(t, name) {
        const specs = {};
        for (const [id, s] of Object.entries(t.vehicleSpecs || {})) {
            const x = {};
            for (const f of SPEC_FIELDS) if (!f.text && isSet((s || {})[f.key]) && Number.isFinite(Number(s[f.key]))) x[f.key] = Number(s[f.key]);
            if (Object.keys(x).length) specs[id] = x;
        }
        return { art: TPL_FILE, version: 1, vorlage: { name, buildingType: Number(t.buildingType), level: isSet(t.level) ? Number(t.level) : null, extensions: onlyTrue(t.extensions), vehicles: onlyPositive(t.vehicles), vehicleSpecs: specs, trainings: onlyPositive(t.trainings) } };
    }
    // Fremde Datei → { tpl, skipped } oder { error }. Übernimmt nur Bekanntes aus dem Katalog, alles andere wird gezählt und weggelassen.
    function templateRead(data, catalog, names = []) {
        if (isPlainObj(data) && isPlainObj(data.buildings)) return { error: 'Das ist eine ganze Sicherung. Bitte unter Einstellungen → Sicherung & Abgleich einlesen.' };
        if (!isPlainObj(data) || data.art !== TPL_FILE || data.version !== 1 || !isPlainObj(data.vorlage)) return { error: 'Das ist keine Vorlagen-Datei des Wachenplaners.' };
        const v = data.vorlage;
        const own = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
        const catB = own(catalog.buildings, String(v.buildingType)) ? catalog.buildings[v.buildingType] : null;
        if (!catB) return { error: 'Den Wachentyp dieser Vorlage kennt der Planer nicht.' };
        let skipped = 0;
        const int = (x, max) => (Number.isInteger(x) && x > 0 && x <= max ? x : null);
        const pick = (o, known, val) => {
            const out = {};
            for (const [k, x] of Object.entries(isPlainObj(o) ? o : {})) {
                const y = known(k) ? val(x) : null;
                if (y === null) skipped++; else out[k] = y;
            }
            return out;
        };
        const trainings = new Set(trainingsForType(catalog, v.buildingType).map((x) => x.key));
        const vehicles = pick(v.vehicles, (k) => own(catalog.vehicles, k), (x) => int(x, 999));
        const base = (String(typeof v.name === 'string' ? v.name : '').replace(/\s+/g, ' ').trim() || 'Vorlage').slice(0, 80);
        let name = base;
        for (let i = 2; names.includes(name); i++) name = `${base} (${i})`;
        return {
            tpl: {
                name,
                buildingType: Number(v.buildingType),
                level: v.level === 0 ? 0 : int(v.level, Number(catB.maxLevel) || 0),
                extensions: pick(v.extensions, (k) => !!(catB.extensions || [])[k] && own(catB.extensions, k), (x) => (x === true ? true : null)),
                vehicles,
                vehicleSpecs: pick(v.vehicleSpecs, (k) => own(vehicles, k), (s) => {
                    const x = pick(s, (k) => SPEC_FIELDS.some((f) => f.key === k && !f.text), (n) => (Number.isInteger(n) && n >= 0 && n <= 1000000 ? n : null));
                    return Object.keys(x).length ? x : null;
                }),
                trainings: pick(v.trainings, (k) => trainings.has(k), (x) => int(x, 9999)),
            },
            skipped,
        };
    }
    function templateFileClick(t) {
        const b = t.closest('[data-lwp-tplfile]');
        if (b) {
            const src = ov.store.templates[b.dataset.lwpTplfile];
            const name = prompt('Unter welchem Namen weitergeben? Der Name steht in der Datei, Wachen und Fahrzeugnamen nicht.', src.name);
            if (name === null || !name.trim()) return true;
            downloadJson(templateShare(src, name.trim()), `vorlage-${name.trim().replace(/[^\wäöüÄÖÜß-]+/g, '-').slice(0, 60)}.json`);
            return true;
        }
        if (!t.closest('[data-lwp-tplread]')) return false;
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/json,.json';
        input.addEventListener('change', async () => {
            const file = input.files[0];
            if (!file) return;
            let r;
            try { r = file.size > 1e6 ? { error: 'Die Datei ist zu groß für eine einzelne Vorlage.' } : templateRead(JSON.parse(await file.text()), ov.catalog, Object.values(ov.store.templates).map((x) => x.name)); }
            catch (e) { r = { error: 'Die Datei ist kein gültiges JSON.' }; }
            if (r.error) { alert(`Wachenplaner: ${r.error}`); return; }
            const n = Object.values(r.tpl.vehicles).reduce((a, x) => a + x, 0);
            if (!confirm(`Vorlage „${r.tpl.name}“ für ${typeCaption(ov.catalog, r.tpl.buildingType)} mit ${pl(n, 'Fahrzeug', 'Fahrzeugen')} anlegen?${r.skipped ? `\n${pl(r.skipped, 'unbekannte Angabe wird', 'unbekannte Angaben werden')} weggelassen.` : ''}`)) return;
            const id = newTemplateId();
            ov.store.templates[id] = { id, ...r.tpl };
            saveOverviewStore();
            renderOverview();
        });
        input.click();
        return true;
    }
    // ---------------------------------------------------------------
    // Gefangene im Einsatzfenster (v0.69.0, Variante C): je Fahrzeug eine Zeile mit den drei besten Zellen – wählen musst du selbst
    // Im Spiel geprüft 26.12.2026: #mission_vehicle_at_mission, Zeile tr#vehicle_row_<id>, darunter td.vehicle_prisoner_select mit
    // div.prison-select > a.btn[data-prison-id] „PI 15(Freie Zellen: 10, Entfernung: 2,24 km)“, voll = btn-danger. Das Spiel füllt
    // sie erst beim Laden per Skript → beobachten. Jedes Polizeifahrzeug vor Ort hat die Liste, auch wenn es weniger Gefangene gibt.
    // Die Knöpfe des Spiels bleiben unverändert: Kurztext und ⭐ kommen nur per CSS dazu (Klasse + data-lwp).
    // ---------------------------------------------------------------
    const CELL_TOP = 3;
    // Beste Zellen (rein): freier Platz, eigene vor Verband, wenig Abgabe, dann nah. left: Rest-Plätze je Zelle
    function cellRank(cells, left = {}) {
        const free = (c) => left[c.id] ?? c.free;
        const own = (c) => (c.share === null || c.share === undefined ? 0 : 1);
        return cells.filter((c) => free(c) > 0)
            .sort((a, b) => own(a) - own(b) || (a.share || 0) - (b.share || 0) || (a.dist ?? 1e9) - (b.dist ?? 1e9));
    }
    // vehicles [{ id, fms, cells: [{ id, free, dist, share }] }], prisoners (null = unbekannt) → { id: { open, best, top } } (rein)
    // Sprechwunsch zuerst, danach nur so viele weitere Fahrzeuge, wie noch Gefangene übrig sind. Der ⭐ zählt mit.
    function cellPlan(vehicles, prisoners) {
        const left = {};
        const out = {};
        [...vehicles].sort((a, b) => (b.fms === 5) - (a.fms === 5)).forEach((v, i) => {
            const open = v.fms === 5 || prisoners === null || i < prisoners;
            const rank = cellRank(v.cells, left);
            const best = open && rank.length ? rank[0] : null;
            out[v.id] = { open, best: best && best.id, top: rank.slice(0, CELL_TOP).map((c) => c.id) };
            if (best) left[best.id] = (left[best.id] ?? best.free) - 1;
        });
        return out;
    }
    // „PI 15(Freie Zellen: 10, …)“ → „PI 15 · 10 frei · 2,24 km“ (leer, wenn der Text anders aussieht)
    function cellLabel(text, c) {
        const name = String(text || '').split(/\(\s*Freie/i)[0].trim();
        if (!name || c.free === null) return '';
        return [name, c.free > 0 ? `${c.free} frei` : '🛑 voll', c.dist === null ? '' : `${c.dist.toLocaleString('de-DE')} km`, c.share === null ? '' : `🤝 ${c.share.toLocaleString('de-DE')} %`].filter(Boolean).join(' · ');
    }
    // Bei jedem Fahrzeug stehen dieselben Zellen mit demselben Text → je Text nur einmal zerlegen (25 Fahrzeuge × 40 Zellen, v0.71.2)
    const CELL_TEXT = new Map();
    function cellRead(text) {
        let x = CELL_TEXT.get(text);
        if (!x) {
            if (CELL_TEXT.size > 500) CELL_TEXT.clear();
            const info = cellInfo(text);
            CELL_TEXT.set(text, x = { info, label: cellLabel(text, info) });
        }
        return x;
    }
    const cellOf = (a) => ({ id: a.getAttribute('data-prison-id') || (a.getAttribute('href').match(/gefangener\/(\d+)/) || [])[1], ...cellRead(a.textContent).info });
    function cellPaint(a, best) {
        const { label } = cellRead(a.textContent);
        if (!label) return;
        a.classList.add('lwp-cell');
        a.classList.toggle('is-best', best);
        const txt = (best ? '⭐ ' : '') + label;
        if (a.dataset.lwp !== txt) a.dataset.lwp = txt;
    }
    // Fahrzeugseite (dorthin springt die Kette): Kurztext + ⭐ an der besten Zelle
    function initCellStar(links) {
        injectStyles();
        const cells = links.map(cellOf);
        const best = (cellRank(cells)[0] || {}).id;
        links.forEach((a, i) => cellPaint(a, cells[i].id === best));
    }

    function initMissionCells() {
        const root = document.getElementById('col_left') || document.body;
        const toggled = new Set(); // Fahrzeuge, deren Liste du auf- bzw. zugeklappt hast
        let moved = false;
        const draw = () => {
            const list = [];
            for (const td of document.querySelectorAll('td.vehicle_prisoner_select')) {
                const links = [...td.querySelectorAll('.prison-select a[href*="/gefangener/"]')];
                const row = td.parentElement.previousElementSibling;
                const id = (String(links[0] && links[0].getAttribute('href')).match(/^\/vehicles\/(\d+)\//) || [])[1];
                if (!id || !row) continue;
                const cells = links.map(cellOf);
                if (cells.some((c) => !c.id || c.free === null)) { selfCheck('zellen-einsatz', false, 'Zellen im Einsatzfenster nicht lesbar'); return; } // Liste bleibt wie im Spiel
                const fms = row.querySelector('.building_list_fms');
                list.push({ id, td, row, links, cells, fms: fms ? Number(fms.textContent) : null });
            }
            let sum = document.getElementById('lwp-cells');
            if (!list.length) { if (sum) sum.remove(); return; }
            selfCheck('zellen-einsatz', true);
            injectStyles();
            const pn = ((document.getElementById('h2_prisoners') || {}).textContent || '').match(/\d+/);
            const prisoners = pn ? Number(pn[0]) : null;
            const plan = cellPlan(list, prisoners);
            // Sprechwünsche einmalig nach oben (danach gilt deine eigene Tabellen-Sortierung)
            if (!moved) {
                moved = true;
                const first = list.findIndex((v) => v.fms !== 5);
                if (first >= 0) for (const v of list.slice(first).filter((x) => x.fms === 5)) list[first].row.before(v.row, v.td.parentElement);
            }
            for (const v of list) {
                const p = plan[v.id];
                const base = p.open && p.top.length ? 'top' : p.open ? 'all' : 'shut';
                const mode = !toggled.has(v.id) ? base : base === 'all' ? 'shut' : 'all';
                v.td.classList.add('lwp-cells');
                v.td.dataset.lwpMode = mode;
                v.links.forEach((a, i) => { cellPaint(a, v.cells[i].id === p.best); a.classList.toggle('is-top', p.top.includes(v.cells[i].id)); });
                let btn = v.td.querySelector('.lwp-cellmore');
                if (!btn) {
                    btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'btn btn-default btn-xs lwp-cellmore';
                    btn.addEventListener('click', () => { if (!toggled.delete(v.id)) toggled.add(v.id); draw(); });
                    v.td.appendChild(btn);
                }
                const text = mode === 'all' ? '▾ weniger' : mode === 'top' ? `▸ alle ${v.links.length}` : `▸ kein Sprechwunsch · ${v.links.length} Zellen zeigen`;
                if (btn.textContent !== text) btn.textContent = text;
                btn.setAttribute('aria-expanded', String(mode === 'all'));
            }
            const wait = list.filter((v) => v.fms === 5).length;
            const all = new Map(list.flatMap((v) => v.cells).map((c) => [c.id, c]));
            const free = (own) => [...all.values()].filter((c) => (c.share === null) === own).reduce((s, c) => s + Math.max(0, c.free), 0);
            const [own, ally] = [free(true), free(false)];
            const html = `<span>⛓️ <b>${prisoners === null ? 'Gefangene' : pl(prisoners, 'Gefangener', 'Gefangene')}</b> · 🚓 ${pl(wait, 'Sprechwunsch', 'Sprechwünsche')} · ${own ? `${pl(own, 'Zelle', 'Zellen')} frei` : '🛑 <b>keine eigene Zelle frei</b>'}${ally ? ` · 🤝 Verband: ${ally} frei` : ''}</span>`;
            if (!sum) {
                sum = document.createElement('div');
                sum.id = 'lwp-cells';
                (document.getElementById('mission_vehicle_at_mission') || list[0].row.closest('table')).before(sum);
            }
            if (sum.dataset.h !== html) { sum.innerHTML = html; sum.dataset.h = html; }
        };
        draw();
        // Nur neu zeichnen, wenn sich Zellen, Status oder die Zahl der Gefangenen ändern – nicht bei jedem Countdown im Fenster
        const SEL = 'td.vehicle_prisoner_select, #h2_prisoners, .building_list_fms';
        const hit = (n) => n.nodeType === 1 && (n.matches(SEL) || !!n.querySelector(SEL));
        let timer = null;
        const mo = new MutationObserver((muts) => {
            if (timer || !muts.some((m) => m.target.closest(SEL) || [...m.addedNodes].some(hit) || [...m.removedNodes].some(hit))) return;
            timer = setTimeout(() => { timer = null; draw(); mo.takeRecords(); }, 150); // eigene Änderungen zählen nicht
        });
        mo.observe(root, { childList: true, subtree: true });
    }
    // Abgleich zwischen Geräten (nur mit Schlüssel): Hauptseite im Hintergrund (und alle 10 Min. fürs Einsatz-Protokoll), Wachenseite kurz abwarten (max. 4 s),
    // damit der Plan-Editor nicht mit einem veralteten Plan startet
    const syncFirst = (fn) => Promise.race([syncNow().catch(() => null), new Promise((r) => setTimeout(r, 4000))]).then(fn, fn);
    if (missionMatch || missionAlarmMatch) initExpansionChain((missionMatch || missionAlarmMatch)[1]);
    if (!IS_MESSAGE && !IS_COURSES && !missionAlarmMatch && featOn('swchain') && (!IS_MAIN || window.top !== window.self)) initSprechwunsch().catch(() => null);
    if (IS_MAIN) { addMenuEntry(); initMissionSignal(); if (featOn('creditsplit')) initMissionLog(); if (featOn('newcourses')) initCourseWatch(); if (featOn('credits')) initCreditsInfo(); if (featOn('swcount') || featOn('mapnotice')) initSprechCounter(); initFmsWatch(); if (featOn('calllist')) initCallList().catch(() => null); if (featOn('bfilter')) initBuildingFilter().catch(() => null); if (featOn('chat')) initChatExtras().catch(() => null); if (featOn('texts')) initChatTexts(); applyDarkMap(featOn('darkmap')); initExpansions(); initNewBuildingMemory().catch(() => null); if (featOn('notice')) initStartNotice(); initMissionSeen(); initBuildSpacing(); if (featOn('activity')) initAllianceActivityAuto(); syncNow().catch(() => null); setInterval(() => syncNow().catch(() => null), 10 * 60 * 1000); }
    else if (missionAlarmMatch) { /* nur Kette (oben) */ }
    else if (LEVEL_HASH) initLevel();
    else if (buyMatch) { if (BUY_HASH) initBuy(); if (featOn('market')) initMarket().catch(() => null); }
    else if (IS_COURSES) { if (featOn('coursetools')) initCourseList(); }
    else if (assignMatch) initAssign();
    else if (missionMatch) { initMission(); if (featOn('patfold')) initPatientFold(); if (featOn('cells')) initMissionCells(); if (featOn('vgroups')) initVehicleGroups().catch(() => null); (featOn('mextra') ? initMissionExtras().catch(() => null) : Promise.resolve()).then(initArrival).catch(() => null); }
    else if (IS_VEHICLE_FORM) prefillVehicleForm();
    else if (IS_ALLIANCE_MEMBERS) { if (featOn('activity')) initAllianceActivity(); }
    else if (IS_MESSAGE) { if (featOn('texts')) initMessageTexts(); }
    else if (IS_SW_PAGE) { if (featOn('swhospital')) initSwHospitalHint(); if (featOn('targets')) initTargetTools(); } // Fahrzeugseite: Sprechwunsch-Kette (oben) + ⭐ Krankenhaus-Tipp
    else syncFirst(init);
})();
