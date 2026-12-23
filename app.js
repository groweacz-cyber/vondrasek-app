/* =========================================================
   VONDRÁŠEK — PROVOZNÍ SYSTÉM
   + Editace vozidel/řidičů/zakázek
   + Filtrování zakázek podle stavu
   + Export jízd podle měsíce
   + Graf km na dashboardu
   + Barevné karty zakázek
========================================================= */

// Data žijí na serveru — pracovní kopie `state`, saveState() a přihlášení jsou v sync.js.
// Tady zůstává jen seznam tras PNS a doplnění chybějící konfigurace trasy.
const PNS_ROUTES = ['20001','20004','20011','20013','20016','20018','20041','20042','20043','20044','20045','20058','20063','20064','20066'];

// Zajistí, že konfigurace existuje pro všechny trasy (i nově přidané), a doplní chybějící pole.
// Volá se u majitele po stažení dat ze serveru (nikdy dřív, ať se nepřepíše to, co na serveru už je).
function ensureRouteConfig() {
  PNS_ROUTES.forEach(r => {
    if (!state.pnsRouteConfig[r]) {
      state.pnsRouteConfig[r] = { cenovyModel: 'km', cenaZaKm: 0, kmZaDen: 0, pausalZaDen: 0, odhadNakladuZaDen: 0, stalyRidic: '' };
    } else if (state.pnsRouteConfig[r].stalyRidic === undefined) {
      state.pnsRouteConfig[r].stalyRidic = '';
    }
  });
}

// Jízdy přihlášeného: majitel i vedoucí dopravy všechny, řidič jen své (server mu stejně pošle jen jeho)
function mojeJizdy() {
  return (state.role === 'owner' || state.role === 'dispecer') ? state.jizdy : state.jizdy.filter(j => String(j.driverId) === String(state.driverId));
}
// Řidiči k výběru ve formulářích: majitel i vedoucí dopravy všechny (zapisují i za jiné), řidič jen sám sebe
function ridiciProVyber() {
  return (state.role === 'owner' || state.role === 'dispecer') ? state.ridici : state.ridici.filter(r => String(r.id) === String(state.driverId));
}
// ID řidiče podle zkráceného jména z výběru ("Jan N."); řidič zapisuje vždy sám za sebe
function idRidiceZVyberu(kratke) {
  if (state.role === 'driver') return state.driverId;
  const r = state.ridici.find(r => kratkeJmenoRidice(r.jmeno) === kratke);
  return r ? r.id : null;
}
// Bezpečný zápis hodnoty do HTML atributu (adresy fotek obsahují &)
const hAttr = (x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

// ---------- ČESKÉ STÁTNÍ SVÁTKY ----------
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year/100), c = year % 100;
  const d = Math.floor(b/4), e = b % 4, f = Math.floor((b+8)/25);
  const g = Math.floor((b-f+1)/3), h = (19*a+b-d-g+15) % 30;
  const i = Math.floor(c/4), k = c % 4, l = (32+2*e+2*i-h-k) % 7;
  const m = Math.floor((a+11*h+22*l)/451);
  const month = Math.floor((h+l-7*m+114)/31), day = ((h+l-7*m+114) % 31) + 1;
  return new Date(year, month-1, day);
}
function addDays(date, n) { const d = new Date(date); d.setDate(d.getDate()+n); return d; }
function toISO(date) { const y=date.getFullYear(), m=String(date.getMonth()+1).padStart(2,'0'), d=String(date.getDate()).padStart(2,'0'); return `${y}-${m}-${d}`; }

function czechHolidays(year) {
  const easter = easterSunday(year);
  const holidays = {
    [`${year}-01-01`]: 'Nový rok',
    [toISO(addDays(easter,-2))]: 'Velký pátek',
    [toISO(addDays(easter,1))]: 'Velikonoční pondělí',
    [`${year}-05-01`]: 'Svátek práce',
    [`${year}-05-08`]: 'Den vítězství',
    [`${year}-07-05`]: 'Cyril a Metoděj',
    [`${year}-07-06`]: 'Jan Hus',
    [`${year}-09-28`]: 'Den české státnosti',
    [`${year}-10-28`]: 'Vznik Československa',
    [`${year}-11-17`]: 'Den boje za svobodu',
    [`${year}-12-24`]: 'Štědrý den',
    [`${year}-12-25`]: '1. svátek vánoční',
    [`${year}-12-26`]: '2. svátek vánoční'
  };
  return holidays;
}
// Cache svátků podle roku, ať se nepočítá pořád dokola
const _holidayCache = {};
function holidayName(iso) {
  const year = +iso.slice(0,4);
  if (!_holidayCache[year]) _holidayCache[year] = czechHolidays(year);
  return _holidayCache[year][iso] || null;
}
// Pravidla jízdních dnů viz dnyNejedeDuvod (PNS) a isEonDay (Eon)
// Malá doprava (PNS): jezdí se vždy až po půlnoci daného dne (datum = den rozvozu). Nejede se o státních svátcích a v neděli;
// výjimka: neděle hned po státním svátku se jede (např. 27. 12. 2026 po svátcích 24.–26. 12.).
function dnyNejedeDuvod(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const sv = holidayName(iso);
  if (sv) return 'státní svátek (' + sv + ')';
  if (new Date(y, m - 1, d).getDay() === 0 && !holidayName(toISO(new Date(y, m - 1, d - 1)))) return 'neděle';
  return null;
}
function isDrivingDay(iso) { return dnyNejedeDuvod(iso) === null; }
// Trasa 20001+ (Eon): jede se pondělí–pátek, o státních svátcích ne
function isEonDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return dow >= 1 && dow <= 5 && !holidayName(iso);
}

// Sjednotí starý formát (hotovo: [...]) i nový formát (trasy: {...}) do jednoho tvaru
// Vrátí "výjimky" pro daný den (přepisy vůči výchozímu nastavení trasy) — nový formát dat
function denniVyjimky(iso) {
  const rec = state.malaDoprava[iso];
  if (!rec) return {};
  if (rec.vyjimky) return rec.vyjimky;
  // Zpětná kompatibilita se staršími formáty dat
  if (rec.trasy) return rec.trasy;
  if (rec.hotovo) {
    const t = {};
    rec.hotovo.forEach(r => t[r] = { objizdkaKm: 0 });
    return t;
  }
  return {};
}

// ---------- NEPŘÍTOMNOSTI (dovolená, nemoc) a zástupy — kolekce `nepritomnosti`, zapisuje jen majitel ----------
// { id, ridic: 'Jméno', od, do, duvod: 'dovolena'|'nemoc'|'jine', zastupy: { '20043': 'Jméno zástupu' }, poznamka }
// Do kalendáře se nic nezapisuje: kdo ten den jede, se dopočítá tady, takže smazání nebo zkrácení volna vrátí vše zpět.
function nepritomnost(jmeno, iso) {
  return jmeno ? (state.nepritomnosti || []).find(n => n.ridic === jmeno && n.od <= iso && iso <= n.do) : undefined;
}
// Kdo trasu ten den jede podle pravidel: stálý řidič, za nepřítomného zapsaný zástup ('' = nikdo)
function ridicTrasyDen(route, iso) {
  const staly = (state.pnsRouteConfig[route] || {}).stalyRidic || '';
  const n = nepritomnost(staly, iso);
  if (!n) return { ridic: staly, zastupZa: '' };
  const z = (n.zastupy || {})[route] || '';
  return { ridic: z && !nepritomnost(z, iso) ? z : '', zastupZa: staly };
}

// Pro danou trasu a den vrátí efektivní údaje (výchozí ze stálé konfigurace a volna, případně přepsané výjimkou)
function efektivniTrasaDen(route, iso) {
  const vyjimka = denniVyjimky(iso)[route];
  const kdo = (vyjimka && vyjimka.ridic) ? { ridic: vyjimka.ridic, zastupZa: '' } : ridicTrasyDen(route, iso);   // ruční zástup z kalendáře má přednost
  return {
    ridic: kdo.ridic,
    zastupZa: kdo.zastupZa,      // jméno nepřítomného stálého řidiče, pokud ten den platí jeho volno
    objizdkaKm: (vyjimka && vyjimka.objizdkaKm) ? +vyjimka.objizdkaKm : 0,
    nejelo: !!(vyjimka && vyjimka.nejelo),
    maVyjimku: !!vyjimka,
    kmSkutecne: (vyjimka && vyjimka.kmSkutecne) ? +vyjimka.kmSkutecne : 0
  };
}

// Spočítá příjem za daný jízdní den přes všechny trasy PNS (automaticky, podle konfigurace + výjimek)
function vypocetPrijemDne(iso) {
  let prijem = 0;
  PNS_ROUTES.forEach(route => {
    const cfg = state.pnsRouteConfig[route];
    const eff = efektivniTrasaDen(route, iso);
    if (eff.nejelo) return; // trasa ten den nejela — bez příjmu
    if (cfg.cenovyModel === 'pausal') prijem += (+cfg.pausalZaDen || 0);
    else prijem += ((+cfg.kmZaDen||0) + eff.objizdkaKm) * (+cfg.cenaZaKm||0);
  });
  return prijem;
}

// Spočítá odhadované náklady za daný jízdní den (ze součtu odhadů jednotlivých tras + ruční doplnění dne)
function vypocetOdhadNakladuDne(iso) {
  let naklady = 0;
  PNS_ROUTES.forEach(route => {
    const cfg = state.pnsRouteConfig[route];
    const eff = efektivniTrasaDen(route, iso);
    if (eff.nejelo) return;
    naklady += (+cfg.odhadNakladuZaDen || 0) + (+cfg.odmenaRidiceZaDen || 0);
  });
  return naklady;
}

// Spočítá celkové km za daný den (základ + objížďky) přes všechny trasy PNS
function vypocetKmDne(iso) {
  let km = 0;
  PNS_ROUTES.forEach(route => {
    const cfg = state.pnsRouteConfig[route];
    const eff = efektivniTrasaDen(route, iso);
    if (eff.nejelo) return;
    km += (+cfg.kmZaDen||0) + eff.objizdkaKm;
  });
  return km;
}


// ---------- LOGIN ----------
// Majitel i řidič se přihlašují čtyřmístným PINem; PIN ověřuje server (v appce žádné PINy nejsou).
let loginRezim = 'driver'; // 'owner' | 'driver'

function otevriPinKrok(rezim) {
  loginRezim = rezim;
  document.getElementById('pinTitle').textContent = rezim === 'owner' ? '👔 Přihlášení majitele' : '👷 Přihlášení řidiče';
  document.getElementById('loginStep1').hidden = true;
  document.getElementById('loginStep2').hidden = false;
  document.getElementById('pinInput').value = '';
  zobrazChybuPinu('');
  document.getElementById('pinInput').focus();
}
function zobrazChybuPinu(text) {
  const el = document.getElementById('pinError');
  el.textContent = text; el.hidden = !text;
}
document.querySelector('[data-role="owner"]').addEventListener('click', () => otevriPinKrok('owner'));
document.getElementById('btnDriverLogin').addEventListener('click', () => otevriPinKrok('driver'));

document.getElementById('btnPinBack').addEventListener('click', () => {
  document.getElementById('loginStep2').hidden = true;
  document.getElementById('loginStep1').hidden = false;
});

let prihlasuje = false;
async function tryPinLogin() {
  if (prihlasuje) return;
  const pin = document.getElementById('pinInput').value.trim();
  if (!/^\d{4}$/.test(pin)) { zobrazChybuPinu('Zadej čtyřmístný PIN.'); return; }
  const tlacitko = document.getElementById('btnPinConfirm');
  prihlasuje = true; tlacitko.disabled = true; tlacitko.textContent = 'Přihlašuji…';
  try {
    await prihlasitPinem(loginRezim, pin);
    showApp();
  } catch (e) {
    zobrazChybuPinu(e.status === 401 ? (loginRezim === 'owner' ? 'PIN nebyl rozpoznán — zkus to znovu.' : 'PIN nebyl rozpoznán — zkus to znovu nebo se zeptej majitele.') : e.message);
    document.getElementById('pinInput').value = '';
    document.getElementById('pinInput').focus();
  } finally {
    prihlasuje = false; tlacitko.disabled = false; tlacitko.textContent = 'Přihlásit se';
  }
}
document.getElementById('btnPinConfirm').addEventListener('click', tryPinLogin);
document.getElementById('pinInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') tryPinLogin(); });
document.getElementById('pinInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
});

function zobrazPrihlaseni(zprava) {
  document.getElementById('app').hidden = true;
  document.getElementById('loginOverlay').style.display = 'flex';
  document.getElementById('loginStep1').hidden = false;
  document.getElementById('loginStep2').hidden = true;
  const hl = document.getElementById('loginMessage');
  hl.textContent = zprava || ''; hl.hidden = !zprava;
}
document.getElementById('logoutBtn').addEventListener('click', async () => {
  if (await odhlasit()) zobrazPrihlaseni();
});

function showApp() {
  document.getElementById('pinInput').value = '';
  document.getElementById('loginOverlay').style.display = 'none';
  document.getElementById('app').hidden = false;
  document.getElementById('content').setAttribute('data-tisk-datum', new Date().toLocaleDateString('cs-CZ'));
  const isOwner = state.role === 'owner';
  const isDispecer = state.role === 'dispecer';
  document.getElementById('userIc').textContent = isOwner ? '👔' : isDispecer ? '🧭' : '🚚';
  document.getElementById('userName').textContent = isOwner ? 'Majitel' : state.driverName;
  document.getElementById('userRole').textContent = isOwner ? 'Plný přístup' : isDispecer ? 'Vedoucí dopravy' : 'Vidí jen svoje';
  applyDriverView(!isOwner);
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.section === 'dashboard'));
  renderSection('dashboard');
  inicializujZvonek();
  inicializujAsistentku();
  spustCasPocasi();
  posliNotifikaceProUpozorneni();
  nastavStav(sync.stav);
  zacniSynchronizaci();
  synchronizuj().then(otevriDenniListZOdkazu);   // odkaz z QR kódu na denním listu objížděk
}
// Řidič vidí jen dashboard, jízdy a tankování (vlastní); zbytek menu je zamčený.
// Při přepnutí zpět na majitele (bez obnovení stránky) se zámek zruší.
function applyDriverView(jeRidic) {
  const allowed = ['dashboard', 'jizdy', 'tankovani'];
  document.querySelectorAll('.nav-item').forEach(item => {
    item.style.opacity = ''; item.style.pointerEvents = '';
    if (jeRidic && !allowed.includes(item.dataset.section)) {
      item.style.opacity = '0.5'; item.style.pointerEvents = 'none';
    }
  });
}
// (auto-login trigger moved to end of file, after SECTIONS is defined)

// ---------- NAVIGATION ----------
document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', (e) => {
    e.preventDefault();
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    item.classList.add('active');
    renderSection(item.dataset.section);
    document.querySelector('.sidebar').classList.remove('open');
  });
});
document.getElementById('menuToggle').addEventListener('click', () => {
  document.querySelector('.sidebar').classList.toggle('open');
});

// ---------- ROUTER ----------
function renderSection(name) {
  if ((state.role === 'driver' || state.role === 'dispecer') && !['dashboard', 'jizdy', 'tankovani'].includes(name)) name = 'dashboard';
  const content = document.getElementById('content');
  document.getElementById('topbarTitle').textContent = SECTIONS[name]?.title || 'Kompletní přehled';
  content.innerHTML = (SECTIONS[name] || SECTIONS.dashboard).render();
  if (SECTIONS[name]?.after) SECTIONS[name].after();
  aktualizujTerminyBadge();
  aktualizujVolnoBadge();
}
// Název aktuálně zvýrazněné sekce v menu — pro znovu-vykreslení po akci v modalu (modal sám neví, odkud byl otevřený)
function aktualniSekceNazev(vychozi) {
  const a = document.querySelector('.nav-item.active');
  return a ? a.dataset.section : vychozi;
}

const SECTIONS = {
  dashboard:    { title: 'Kompletní přehled', render: renderDashboard, after: bindDashboard },
  jizdy:        { title: 'Evidence jízd', render: renderJizdy, after: bindJizdy },
  tankovani:    { title: 'Tankování', render: renderTankovani, after: bindTankovani },
  vozidla:      { title: 'Vozidla', render: renderVozidla, after: bindVozidla },
  ridici:       { title: 'Řidiči', render: renderRidici, after: bindRidici },
  zakazky:      { title: 'Zakázky', render: renderZakazky, after: bindZakazky },
  'velka-cz':   { title: 'Velká doprava (CZ – vnitro)', render: () => renderVelkaDoprava('cz'), after: () => bindVelkaDoprava('cz') },
  'velka-eu':   { title: 'Velká doprava EU (zahraničí)', render: () => renderVelkaDoprava('eu'), after: () => bindVelkaDoprava('eu') },
  'mala-doprava': { title: 'Malá doprava (PNS)', render: renderMalaDoprava, after: bindMalaDoprava },
  terminy:      { title: 'Hlídač termínů', render: renderTerminy },
  volno:        { title: 'Dovolená a nemoc', render: renderVolno },
  web:          { title: 'Web', render: () => cs('Fáze 1','🌐','Web','Sledování výkonu webu, návštěvnosti a získaných poptávek.',['Návštěvnost','Odeslané poptávky','Konverzní míra','Zdroj návštěvníků']) },
  google:       { title: 'Google', render: () => cs('Fáze 1','🔍','Google','Přehled Google Business Profile, Ads kampaní a Search Console.',['Zobrazení v mapách','Recenze','Google Ads výkon','Search Console pozice']) },
  seznam:       { title: 'Seznam / Sklik', render: () => cs('Fáze 1','📍','Seznam / Sklik','Přehled Firmy.cz, Mapy.cz a Sklik kampaní.',['Zobrazení na Firmy.cz','Kliknutí z map','Sklik výkon','Rozpočet a náklady']) },
  nabor:        { title: 'Nábor řidičů', render: () => cs('Fáze 1','🎯','Nábor řidičů','Přehled inzerátů a kandidátů na pozici řidiče skupiny C.',['Aktivní inzeráty','Kandidáti','FB Ads na nábor','Jobs.cz / Práce.cz']) },
  'ai-poptavky':{ title: 'AI správce poptávek', render: () => cs('Fáze 2 · 2026','📥','AI správce poptávek','Automatické zpracování příchozích poptávek.',['Automatická extrakce dat','Notifikace na e-mail','Zápis do přehledu','Statistika poptávek']) },
  'ai-chatbot': { title: 'Náborový chatbot', render: () => cs('Fáze 2 · 2026','💬','Náborový chatbot','Chatbot na webu, který odpovídá řidičům na typické dotazy.',['Rule-based logika','FAQ o mzdě a trasách','Sběr kontaktů','Předání náboráři']) },
  'ai-marketing':{ title: 'Marketing pomocník', render: () => cs('Fáze 2 · 2026','🤖','Marketing pomocník','Šablony příspěvků, inzerátů a měsíčních reportů.',['Šablony pro FB / LinkedIn','Šablony inzerátů','Měsíční report','Doporučení podle dat']) },
  dispecink:    { title: 'AI dispečink', render: () => cs('Fáze 3 · 2027','🧭','AI dispečink','Návrhy optimálního přiřazení vozidel a tras.',['Optimalizace tras','Přiřazení vozidel','Vytížení flotily','Snížení prázdných km']) },
  kalkulace:    { title: 'Kalkulace ceny', render: () => renderKalkulace(), after: () => bindKalkulace() },
  whatsapp:     { title: 'WhatsApp asistent', render: () => cs('Fáze 3 · 2027','📱','WhatsApp asistent','Komunikace s klienty a řidiči přes WhatsApp.',['Notifikace klientům','Komunikace s řidiči','Automatické odpovědi','Napojení na poptávky']) },
  hlas:         { title: 'Hlasový asistent', render: () => cs('Fáze 3 · 2027','🎙️','Hlasový asistent','Hlasové zadávání poptávek a dotazů.',['Hlasové ovládání','Přepis hovorů','Automatická evidence','Pro dispečink']) },
  integrace:    { title: 'Napojení na systémy', render: () => cs('Fáze 3 · 2027','🔗','Napojení na systémy','Propojení s účetnictvím, GPS a burzami nákladů.',['Účetní systémy','GPS jednotky','Tankovací karty','Burzy nákladů']) },
  'reporty-ai': { title: 'Prediktivní reporty', render: () => cs('Fáze 3 · 2027','📈','Prediktivní reporty','Předpovědi vytíženosti a doporučení pro růst.',['Predikce sezónnosti','Vytížení flotily','Doporučení pro růst','Analýza trendů']) },
  reporty:      { title: 'Reporty', render: renderReporty },
  historie:     { title: 'Historie změn', render: () => renderHistorie(), after: () => bindHistorie() },
  fakturace:    { title: 'Podklady k fakturaci', render: renderFakturace }
};

// ==========================================================
// DASHBOARD
// ==========================================================
// ☀️ Dnes v kostce — uvítací karta majitele: co se dnes jede, kolik se tento měsíc najelo, řidič měsíce, nejúspornější auto, milník v km
function renderDnesKostce() {
  const dnes = new Date(), iso = toISO(dnes), mesic = iso.slice(0, 7);
  const hod = dnes.getHours();
  const pozdrav = hod < 10 ? 'Dobré ráno' : hod < 18 ? 'Dobrý den' : 'Dobrý večer';
  const dny = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
  const kmRidic = {};
  let kmMesic = 0, kmCelkem = 0, jizdDnes = 0, kmDnes = 0;
  state.jizdy.forEach(j => {
    const km = +j.km || 0; kmCelkem += km;
    if (String(j.datum).startsWith(mesic)) { kmMesic += km; kmRidic[j.driverId] = (kmRidic[j.driverId] || 0) + km; }
    if (j.datum === iso) { jizdDnes++; kmDnes += km; }
  });
  state.hlaseniObjizdek.forEach(h => {
    const km = +h.kmDen || 0; kmCelkem += km;
    if (String(h.datum).startsWith(mesic)) { kmMesic += km; kmRidic[h.driverId] = (kmRidic[h.driverId] || 0) + km; }
    if (h.datum === iso) kmDnes += km;
  });
  const top = Object.entries(kmRidic).sort((a, b) => b[1] - a[1])[0];
  const topJmeno = top ? jmenoRidiceId(top[0]) : '';
  const litryMesic = state.tankovani.filter(t => String(t.datum).startsWith(mesic)).reduce((s, t) => s + (+t.litry || 0), 0);
  const uspornost = state.vozidla.map(v => ({ v, s: vozidloStatistika(v, mesic).skutecnaSpotreba })).filter(x => x.s > 0).sort((a, b) => a.s - b.s)[0];
  const jede = isDrivingDay(iso);
  const tras = PNS_ROUTES.filter(r => !efektivniTrasaDen(r, iso).nejelo).length;
  const volnoDnes = (state.nepritomnosti || []).filter(n => n.od <= iso && iso <= n.do);
  const termin = (state.terminy || []).map(t => ({ t, ...terminStav(t) })).filter(x => x.due).sort((a, b) => a.dny - b.dny)[0];
  const milnik = (Math.floor(kmCelkem / 10000) + 1) * 10000, predchozi = milnik - 10000;
  const procento = Math.min(100, Math.max(0, (kmCelkem - predchozi) / 10000 * 100));
  const kolemZeme = kmCelkem / 40075;
  const chip = (ikona, text) => `<div style="flex:1 1 210px; background:var(--card); border:1px solid var(--border-c); border-radius:12px; padding:10px 14px; font-size:13px; line-height:1.45;"><div style="font-size:20px; margin-bottom:2px;">${ikona}</div>${text}</div>`;
  return `
    <div class="card-panel dnes-kostka" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-end; gap:10px; flex-wrap:wrap; margin-bottom:12px;">
        <div><div style="font-size:22px; font-weight:800;">${pozdrav}, Jardo! ☀️</div>
          <div style="font-size:13px; color:var(--muted);">${dny[dnes.getDay()]} ${dnes.getDate()}. ${dnes.getMonth() + 1}. ${dnes.getFullYear()} · ${jede ? `dnes se jede, ${tras} z ${PNS_ROUTES.length} tras PNS` : `dnes se PNS nejede (${dnyNejedeDuvod(iso)})`}</div></div>
        ${jizdDnes || kmDnes ? `<div style="font-size:13px;">Dnes zapsáno: <b>${kmDnes.toLocaleString('cs-CZ')} km</b>${jizdDnes ? ` · ${jizdDnes} ${jizdDnes === 1 ? 'jízda' : jizdDnes < 5 ? 'jízdy' : 'jízd'}` : ''} 👍</div>` : ''}
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        ${chip('🚚', `Tento měsíc najeto <b style="font-size:17px;">${Math.round(kmMesic).toLocaleString('cs-CZ')} km</b>${litryMesic ? `<br>natankováno ${Math.round(litryMesic).toLocaleString('cs-CZ')} l` : ''}`)}
        ${top ? chip('🏆', `Řidič měsíce: <b>${escH(topJmeno)}</b><br>${Math.round(top[1]).toLocaleString('cs-CZ')} km`) : ''}
        ${uspornost ? chip('🌿', `Nejúspornější auto: <b>${escH(uspornost.v.spz)}</b><br>${uspornost.s.toFixed(1)} l/100 km`) : ''}
        ${volnoDnes.length ? chip('🌴', `Dnes má volno:<br><b>${volnoDnes.map(n => escH(n.ridic)).join(', ')}</b>`) : ''}
        ${termin ? chip('⏰', `Nejbližší termín:<br><b>${escH(termin.t.nazev)}</b><br>${termin.dny < 0 ? `po termínu o ${-termin.dny} dní` : termin.dny === 0 ? 'dnes' : `za ${termin.dny} dní`}`) : ''}
      </div>
      <div style="margin-top:14px; font-size:12.5px; color:var(--muted);">🌍 Celkem zapsáno <b style="color:var(--white);">${Math.round(kmCelkem).toLocaleString('cs-CZ')} km</b> — to je ${kolemZeme.toFixed(2).replace('.', ',')}× kolem Země. Do milníku ${milnik.toLocaleString('cs-CZ')} km zbývá ${Math.round(milnik - kmCelkem).toLocaleString('cs-CZ')} km.</div>
      <div style="margin-top:6px; height:8px; border-radius:99px; background:var(--border-c); overflow:hidden;"><div style="width:${procento.toFixed(1)}%; height:100%; background:var(--purple);"></div></div>
    </div>`;
}

// 📝 Kdo ještě nezapsal km — posledních 7 jízdních dnů PNS (bez dneška): které trasy nemají hlášení a komu to připomenout přes WhatsApp
function chybejiciZapisy() {
  const dny = [];
  const d = new Date();
  for (let i = 1; i <= 21 && dny.length < 7; i++) {
    const iso = toISO(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i));
    if (iso >= PROVOZ_OD && isDrivingDay(iso)) dny.push(iso);
  }
  const podle = {};
  let ocekavano = 0, zapsano = 0;
  dny.forEach(iso => PNS_ROUTES.forEach(route => {
    const eff = efektivniTrasaDen(route, iso);
    if (eff.nejelo || !eff.ridic) return;
    ocekavano++;
    if (eff.kmSkutecne || state.hlaseniObjizdek.some(h => h.datum === iso && String(h.trasa) === route)) { zapsano++; return; }
    const o = podle[eff.ridic] || (podle[eff.ridic] = { jmeno: eff.ridic, trasy: new Set(), dny: new Set() });
    o.trasy.add(route); o.dny.add(iso);
  }));
  const seznam = Object.values(podle).sort((a, b) => b.dny.size - a.dny.size || a.jmeno.localeCompare(b.jmeno, 'cs'));
  return { dny, seznam, ocekavano, zapsano };
}
const datumKratce = (iso) => { const [, m, d] = iso.split('-'); return `${+d}. ${+m}.`; };
function textPripominky(o) {
  return `Ahoj ${o.jmeno.split(' ')[0]}, prosím doplň v aplikaci najeté km (trasa ${[...o.trasy].join(', ')}) za dny: ${[...o.dny].sort().map(datumKratce).join(', ')} Otevři app.autodoprava-vondrasek.eu a klikni na „Km / objížďka". Díky!`;
}
// číslo pro wa.me: jen číslice, české devítimístné doplní o 420
function telefonProWa(jmeno) {
  const r = state.ridici.find(x => x.jmeno === jmeno);
  let t = String((r && r.telefon) || '').replace(/\D/g, '').replace(/^00/, '');
  if (t.length === 9) t = '420' + t;
  return t.length >= 11 && t.length <= 15 ? t : '';
}
window.kopirovatPripominku = function(i) {
  const o = chybejiciZapisy().seznam[i]; if (!o) return;
  const text = textPripominky(o);
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => alert('Text připomínky je zkopírovaný — vlož ho do zprávy řidiči.')).catch(() => prompt('Zkopíruj text připomínky:', text));
};
function renderChybejiciZapisy() {
  const { dny, seznam, ocekavano, zapsano } = chybejiciZapisy();
  if (!dny.length || !ocekavano) return '';
  const pct = Math.round(zapsano / ocekavano * 100);
  const radky = seznam.map((o, i) => {
    const tel = telefonProWa(o.jmeno), text = textPripominky(o);
    return `<tr><td><b>${escH(o.jmeno)}</b><div style="font-size:11.5px; color:var(--dim);">trasa ${[...o.trasy].join(', ')}</div></td>
      <td style="text-align:right"><b style="color:var(--amber);">${o.dny.size}</b></td><td style="font-size:12.5px; color:var(--muted);">${[...o.dny].sort().map(datumKratce).join(', ')}</td>
      <td style="text-align:right; white-space:nowrap;">${tel ? `<a class="btn btn-ghost btn-sm" href="https://wa.me/${tel}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">📱 Připomenout</a>` : `<button class="btn btn-ghost btn-sm" title="U řidiče chybí telefon" onclick="kopirovatPripominku(${i})">📋 Kopírovat text</button>`}</td></tr>`;
  }).join('');
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <h3>📝 Kdo ještě nezapsal km</h3>
      <p class="csub">Posledních ${dny.length} jízdních dnů PNS (bez dneška): zapsáno <b style="color:var(--white);">${zapsano} z ${ocekavano}</b> (${pct} %). Tlačítko „Připomenout" otevře WhatsApp s hotovou zprávou — odešleš ji sám.</p>
      <div style="height:8px; border-radius:99px; background:var(--border-c); overflow:hidden; margin-bottom:12px;"><div style="width:${pct}%; height:100%; background:var(--green);"></div></div>
      ${seznam.length ? `<div style="overflow-x:auto;"><table class="data-table"><thead><tr><th>Řidič</th><th style="text-align:right">Chybí dnů</th><th>Které dny</th><th></th></tr></thead><tbody>${radky}</tbody></table></div>` : '<div class="empty-state"><div class="empty-ic">🎉</div>Všichni mají zapsáno. Paráda!</div>'}
    </div>`;
}

function renderDashboard() {
  const isOwner = state.role === 'owner';
  const isDispecer = state.role === 'dispecer';
  const myJizdy = mojeJizdy();
  const eonRidic = !!(sync.me && sync.me.eonRidic);          // přiřazená k trase 20001+ (Eon)
  const mojeTrasy = (sync.me && sync.me.mojeTrasy) || [];   // jen řidičova vlastní trasa/trasy PNS, nikdy cizí (viz api/sync.js → zjistiMojeTrasy)
  const kmCelkem = myJizdy.reduce((s,j) => s + (+j.km||0), 0)
    + (state.role === 'driver' ? state.hlaseniObjizdek.filter(h => String(h.driverId) === String(state.driverId)).reduce((s, h) => s + (+h.kmDen || 0), 0) : 0);
  const litryCelkem = state.tankovani.reduce((s,t) => s + (+t.litry||0), 0);
  const nakladyPHM = state.tankovani.reduce((s,t) => s + (+t.cenaCelkem||0), 0);

  // Graf — km za posledních 6 měsíců
  const grafData = kmPoslednich6Mesicu(myJizdy);
  const maxKm = Math.max(...grafData.map(d => d.km), 1);

  return `
    ${isOwner ? renderNovinkaKarta() : ''}

    <div class="page-head">
      <div>
        <h1>Vítej${escH(isOwner ? ', Jardo' : ', ' + (state.driverName||''))}</h1>
        <p>Přehled provozu — aktuální stav systému.</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-ghost btn-sm" id="btnDashAddJizda">+ Jízda</button>
        <button class="btn btn-ghost btn-sm" id="btnDashAddTank">+ Tankování</button>
        ${isOwner || isDispecer ? '<button class="btn btn-primary btn-sm" onclick="openDenniList()">📋 Denní list objížděk</button>' : ''}
        ${!isOwner && !(eonRidic && !mojeTrasy.length && !isDispecer && !((sync.me && sync.me.zastupy) || []).length) ? `<button class="btn btn-ghost btn-sm" id="btnDashAddObjizdka">📣 Km / objížďka</button>` : ''}
        ${isDispecer ? `
        <button class="btn btn-primary btn-sm" id="btnDashAddJizdaZaRidice">🚚 Jízda za řidiče</button>
        <button class="btn btn-primary btn-sm" id="btnDashAddTankZaRidice">⛽ Tankování za řidiče</button>
        <button class="btn btn-ghost btn-sm" id="btnDashAddIncident">⚠️ Nahlásit incident</button>
        ` : ''}
      </div>
    </div>

    ${isDispecer ? `
    <div class="card-panel" style="margin-bottom:20px; border-color:var(--purple-light);">
      <h3>🧭 Zadáváš data za řidiče</h3>
      <p class="csub">Přes „+ Jízda", „+ Tankování" a „📣 Km / objížďka" (nahoře) i přes stránky Evidence jízd a Tankování zapisuješ záznam vždy za konkrétního řidiče — vyber ho v poli <b>Řidič</b> ve formuláři (nabízí všechny, ne jen tebe). Finance, ceny a náklady nevidíš ani nezadáváš — to zůstává jen pro majitele.</p>
    </div>` : ''}

    ${isOwner ? renderDnesKostce() : ''}

    ${isOwner ? renderVolnoKarta() : ''}

    ${!isOwner ? renderMojeVolnoKarta() : ''}

    ${isOwner ? renderUzaverkaKarta() : ''}

    ${isOwner ? renderTerminyKarta() : ''}

    ${isOwner ? renderBusinessKarta() : ''}

    <div class="metrics">
      <div class="metric"><div class="m-label">Najeté km</div><div class="m-value">${kmCelkem.toLocaleString('cs-CZ')}</div><div class="m-delta">${isOwner || !eonRidic ? '▲ celkem' : ''}</div></div>
      ${renderTileJizd()}
      ${!isOwner ? `
      <div class="metric"><div class="m-label">${mojeTrasy.length + (eonRidic ? 1 : 0) > 1 ? 'Tvoje trasy' : 'Tvoje trasa'}</div><div class="m-value">${escH(mojeTrasy.length || eonRidic ? mojeTrasy.concat(eonRidic ? ['20001+ (Eon)'] : []).join(', ') : '—')}</div><div class="m-delta neutral">${mojeTrasy.length || eonRidic ? 'Malá doprava' : 'zatím nepřiřazena'}</div></div>
      ` : ''}
      ${isOwner ? `
      <div class="metric"><div class="m-label">Vozidla</div><div class="m-value">${state.vozidla.length}</div><div class="m-delta neutral">v systému</div></div>
      <div class="metric"><div class="m-label">Řidiči</div><div class="m-value">${state.ridici.length}</div><div class="m-delta neutral">v systému</div></div>
      ` : ''}
      <div class="metric"><div class="m-label">Natankováno litrů</div><div class="m-value">${litryCelkem.toLocaleString('cs-CZ')}</div><div class="m-delta neutral">${isOwner || !eonRidic ? 'celkem' : ''}</div></div>
      ${isOwner ? `<div class="metric"><div class="m-label">Náklady PHM</div><div class="m-value">${nakladyPHM.toLocaleString('cs-CZ')} Kč</div><div class="m-delta neutral">celkem</div></div>` : ''}
    </div>

    ${!isOwner ? renderMojeZarazeni() : ''}
    ${!isOwner && eonRidic ? renderEonKarta(eonDashMesic().year, eonDashMesic().month, 'dash') : ''}
    ${!isOwner ? renderMojeKmKarta() : ''}

    ${isOwner ? renderPrehledProvozu() : ''}

    ${isOwner ? renderPnsPrijmyTrasy(prehledMesic(), true) : ''}

    ${renderMapaKarta('vse')}

    ${isOwner || isDispecer ? renderDnesekMalaDoprava() : ''}
    ${isOwner || isDispecer ? renderHlaseniObjizdekOwnerCard() : renderHlaseniObjizdekDriverCard()}
    ${isOwner ? renderChybejiciZapisy() : ''}

    ${isOwner || isDispecer ? renderIncidentyKarta() : ''}

    ${renderJizdyPoMesicich(isOwner || isDispecer)}

    <!-- GRAF -->
    <div class="card-panel" style="margin-bottom:20px;">
      <h3>📊 Najeté km — posledních 6 měsíců</h3>
      <p class="csub">Součet km za každý měsíc.</p>
      <div style="display:flex; align-items:flex-end; gap:10px; height:140px; margin-top:16px; padding:0 4px;">
        ${grafData.map(d => `
          <div style="flex:1; display:flex; flex-direction:column; align-items:center; gap:6px;">
            <span style="font-size:11px; color:var(--muted);">${d.km > 0 ? d.km.toLocaleString('cs-CZ') : ''}</span>
            <div style="
              width:100%; border-radius:6px 6px 0 0;
              height:${d.km > 0 ? Math.max(Math.round((d.km/maxKm)*100), 6) : 3}px;
              background:${d.km > 0 ? 'var(--purple)' : 'var(--card)'};
              transition: height 0.4s ease;
            "></div>
            <span style="font-size:11px; color:var(--dim); white-space:nowrap;">${d.label}</span>
          </div>
        `).join('')}
      </div>
    </div>

    <div class="grid-2">
      <div class="card-panel">
        <h3>🛣️ Poslední jízdy</h3>
        <p class="csub">Nejnovější zápisy z evidence.</p>
        <table class="data-table">
          <thead><tr><th>Datum</th><th>Řidič</th><th>Trasa</th><th style="text-align:right">km</th></tr></thead>
          <tbody>
            ${myJizdy.slice(0,5).map(j => `
              <tr>
                <td>${formatDate(j.datum)}</td>
                <td>${escH(j.ridic)}</td>
                <td>${escH(jizdaTrasaText(j))}</td>
                <td style="text-align:right">${escH(j.km)}</td>
              </tr>
            `).join('') || '<tr><td colspan="4" class="empty-state">Žádné jízdy</td></tr>'}
          </tbody>
        </table>
      </div>
      ${state.role !== 'driver' ? `<div class="card-panel">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
          <h3 style="margin-bottom:0;">⚠️ Upozornění</h3>
          ${renderNotifikaceOvladani()}
        </div>
        <p class="csub">Blížící se termíny.</p>
        ${renderUpozorneni()}
      </div>` : ''}
    </div>

    ${isOwner ? `
    <div class="card-panel" style="margin-top:20px;">
      <h3>💾 Záloha dat</h3>
      <p class="csub">Data jsou uložená na serveru a vidí je majitel i řidiči (každý své). Záloha do souboru je jen pojistka navíc — bez fotek účtenek.</p>
      ${renderZalohaStatus()}
      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:12px;">
        <button class="btn btn-primary btn-sm" id="btnStahnoutZalohu">⬇️ Stáhnout zálohu</button>
        <button class="btn btn-ghost btn-sm" id="btnObnovitZalohu">⬆️ Obnovit ze zálohy</button>
        <input type="file" id="obnovaZalohyInput" accept=".json" hidden>
      </div>
    </div>
    <div class="card-panel" style="margin-top:20px;">
      <h3>📋 Aktivní zakázky</h3>
      <p class="csub">Naplánované a probíhající zakázky.</p>
      <div style="display:flex; flex-wrap:wrap; gap:12px; margin-top:8px;">
        ${state.zakazky.filter(z => z.stav !== 'Dokončeno' && z.stav !== 'Zrušeno').map(z => zakazkaKarta(z)).join('') || '<p style="color:var(--muted);font-size:13px;">Žádné aktivní zakázky.</p>'}
      </div>
    </div>
    ` : ''}
  `;
}

// Vrátí HTML se stavem poslední zálohy — žlutě upozorní, když je stará přes 30 dní nebo žádná neproběhla
function renderZalohaStatus() {
  if (!state.posledniZaloha) {
    return `<div class="badge warn">⚠️ Zatím žádná záloha</div>`;
  }
  const dny = Math.floor((new Date() - new Date(state.posledniZaloha)) / 86400000);
  const datumText = new Date(state.posledniZaloha).toLocaleString('cs-CZ');
  const predText = dny === 0 ? 'dnes' : dny === 1 ? 'před 1 dnem' : `před ${dny} dny`;
  if (dny > 30) {
    return `<div class="badge warn">⚠️ Poslední záloha ${datumText} (${predText}) — je čas na novou</div>`;
  }
  return `<p style="font-size:12.5px; color:var(--muted);">Poslední záloha: ${datumText} (${predText})</p>`;
}

// Počet jízd za každý kalendářní měsíc, rozdělený na velkou dopravu vnitro (ČR), velkou dopravu mimo ČR, malou dopravu PNS a Eon
// (od prvního měsíce s daty po aktuální, nejnovější nahoře). Řidič vidí svoje, majitel a vedoucí dopravy všechny a mohou filtrovat.
const PROVOZ_OD = '2026-10-20';   // ostrý provoz — dřívější dny se do odjetých dní PNS nepočítají

// Odjeté dny PNS za měsíc 'RRRR-MM' (do dneška včetně). fid = id řidiče, nebo null = všichni.
// Vrací { dny, jizdy } (jizdy = počet jízd tras), nebo null, když to tahle role nezjistí (trasy a výjimky vidí jen majitel).
function pnsDnyMesice(k, fid) {
  const dnes = toISO(new Date());
  const dny = prehledJizdniDny(k).filter(iso => iso <= dnes && iso >= PROVOZ_OD);
  if (state.role === 'owner') {
    const jm = fid ? (state.ridici.find(r => String(r.id) === fid) || {}).jmeno : null;
    if (fid && !jm) return { dny: 0, jizdy: 0 };
    let d = 0, j = 0;
    dny.forEach(iso => {
      let jel = 0;
      PNS_ROUTES.forEach(route => { const eff = efektivniTrasaDen(route, iso); if (!eff.nejelo && (!jm || eff.ridic === jm)) jel++; });
      if (jel) { d++; j += jel; }
    });
    return { dny: d, jizdy: j };
  }
  // řidič a vedoucí dopravy: vlastní trasa a zástupy, mínus volno (objížďky a nejetí neznají)
  if (fid && fid !== String(state.driverId)) return null;
  if (state.role === 'dispecer' && !fid) return null;
  const pocty = dny.map(iso => mojeTrasyDen(iso).length);
  return { dny: pocty.filter(Boolean).length, jizdy: pocty.reduce((a, b) => a + b, 0) };
}

// Mapa 'RRRR-MM' -> { cz, eu, km, eon } pro viditelné jízdy (a dny Eonu), volitelně jen jeden řidič
function jizdyMesiceMapa(fid) {
  let list = mojeJizdy();
  if (fid) list = list.filter(j => String(j.driverId) === fid);
  const map = {};
  const mesic = (k) => map[k] || (map[k] = { cz: 0, eu: 0, km: 0, eon: 0 });
  list.forEach(j => {
    const k = String(j.datum || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(k)) return;
    const m = mesic(k);
    if ((j.typ || 'cz') === 'eu') m.eu++; else m.cz++;
    m.km += +j.km || 0;
  });
  // dny trasy 20001+ (Eon) — řidička je zaškrtává v kalendáři, ne v Evidenci jízd
  const zahrnoutEon = state.role === 'owner'
    ? (!fid || !!(state.ridici.find(r => String(r.id) === fid) || {}).eon)
    : !!(sync.me && sync.me.eonRidic) && (!fid || fid === String(state.driverId));
  if (zahrnoutEon) {
    Object.entries(state.eonDny || {}).forEach(([k, rec]) => {
      const n = Object.keys((rec && rec.dny) || {}).length;
      if (n && /^\d{4}-\d{2}$/.test(k)) mesic(k).eon = n;
    });
  }
  return map;
}

function jizdyMesiceRadky() {
  const f = window._jizdyMesiceRidic;
  const fid = f && f !== 'vse' ? f : null;
  const map = jizdyMesiceMapa(fid);
  const now = new Date();
  const aktualni = toISO(now).slice(0, 7);
  const prvni = [Object.keys(map).sort()[0] || aktualni, PROVOZ_OD.slice(0, 7)].sort()[0];
  const mesice = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
  const bunka = (n) => n ? `<b>${n}</b>` : '<span style="color:var(--dim);">—</span>';
  let html = '', d = new Date(now.getFullYear(), now.getMonth(), 1);
  for (let i = 0; i < 36; i++) {
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (k < prvni) break;
    const m = map[k] || { cz: 0, eu: 0, km: 0, eon: 0 };
    const p = pnsDnyMesice(k, fid);
    const pns = !p ? '<span style="color:var(--dim);" title="Trasy a výjimky vidí jen majitel">—</span>'
      : !p.jizdy ? '<span style="color:var(--dim);">—</span>'
      : `<b>${p.jizdy}</b> jízd <span style="color:var(--muted); font-size:11.5px;">(${p.dny} dní)</span>`;
    html += `<tr><td>${mesice[d.getMonth()]} ${d.getFullYear()}${k === aktualni ? ' <span style="color:var(--muted); font-size:11px;">(do dneška)</span>' : ''}</td>
      <td style="text-align:right">${bunka(m.cz)}</td><td style="text-align:right">${bunka(m.eu)}</td>
      <td style="text-align:right">${pns}</td><td style="text-align:right">${m.eon ? `<b>${m.eon}</b> dní` : '<span style="color:var(--dim);">—</span>'}</td>
      <td style="text-align:right">${m.km ? m.km.toLocaleString('cs-CZ') + ' km' : '<span style="color:var(--dim);">—</span>'}</td></tr>`;
    d = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  }
  return html;
}
function renderJizdyPoMesicich(vidiVsechny) {
  const f = window._jizdyMesiceRidic || 'vse';
  return `
    <div class="card-panel" style="margin-bottom:20px;" id="jizdyMesiceKarta">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div>
          <h3 style="margin-bottom:4px;">📅 Počet jízd po měsících</h3>
          <p class="csub" style="margin-bottom:0;">Velká doprava z Evidence jízd; malá doprava PNS (jízdy tras a odjeté dny) a Eon (dny) do dneška${vidiVsechny ? '' : ' — tvoje'}.</p>
        </div>
        ${vidiVsechny ? `<select id="jizdyMesiceRidic" style="max-width:240px;">
          <option value="vse">Všichni řidiči</option>
          ${state.ridici.map(r => `<option value="${escH(r.id)}" ${String(r.id) === f ? 'selected' : ''}>${escH(r.jmeno)}</option>`).join('')}
        </select>` : ''}
      </div>
      <div style="max-height:320px; overflow:auto; margin-top:10px;">
        <table class="data-table" style="white-space:nowrap;">
          <thead><tr><th>Měsíc</th><th style="text-align:right">🚚 Velká doprava vnitro (ČR)</th><th style="text-align:right">🌍 Velká doprava mimo ČR</th><th style="text-align:right">📰 Malá doprava PNS</th><th style="text-align:right">🚐 Eon</th><th style="text-align:right">Najeto (velká)</th></tr></thead>
          <tbody id="jizdyMesiceBody">${jizdyMesiceRadky()}</tbody>
        </table>
      </div>
    </div>`;
}
function bindJizdyMesice() {
  document.getElementById('jizdyMesiceRidic')?.addEventListener('change', (e) => {
    window._jizdyMesiceRidic = e.target.value;
    document.getElementById('jizdyMesiceBody').innerHTML = jizdyMesiceRadky();
  });
}

// Čtyři dlaždice nahoře na dashboardu: počet jízd tento měsíc (a celkem) podle druhu dopravy
function renderTileJizd() {
  const aktualni = toISO(new Date()).slice(0, 7);
  const mapa = jizdyMesiceMapa(null);
  const celkem = (k) => Object.values(mapa).reduce((s, m) => s + m[k], 0);
  const cur = mapa[aktualni] || { cz: 0, eu: 0, eon: 0 };
  const jenMesic = state.role !== 'owner' && !!(sync.me && sync.me.eonRidic);   // řidička Eon vidí jen aktuální měsíc, ne součty za celé období
  const celk = (t) => jenMesic ? '' : ' · celkem ' + t;
  const dlazdice = (nazev, hodnota, delta) => `<div class="metric"><div class="m-label">${nazev}</div><div class="m-value">${hodnota}</div><div class="m-delta neutral">${delta}</div></div>`;
  let html = dlazdice('🚚 Velká doprava vnitro (ČR)', cur.cz, `tento měsíc${celk(celkem('cz'))}`)
    + dlazdice('🌍 Velká doprava mimo ČR', cur.eu, `tento měsíc${celk(celkem('eu'))}`);
  // PNS: jízdy tras (a odjeté dny) od spuštění provozu
  const pnsAkt = pnsDnyMesice(aktualni, null);
  if (pnsAkt) {
    let celkemPns = 0;
    for (let d = new Date(+PROVOZ_OD.slice(0, 4), +PROVOZ_OD.slice(5, 7) - 1, 1), konec = new Date(); d <= konec; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      const p = pnsDnyMesice(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, null);
      celkemPns += p ? p.jizdy : 0;
    }
    html += dlazdice('📰 Malá doprava PNS', pnsAkt.jizdy, `${pnsAkt.dny} dní tento měsíc${celk(celkemPns + ' jízd')}`);
  }
  if (state.role === 'owner' || (sync.me && sync.me.eonRidic)) html += dlazdice('🚐 Trasa Eon', cur.eon, `dní tento měsíc${celk(celkem('eon'))}`);
  return html;
}

// Řádky "jízd" malé dopravy PNS a Eonu pro Evidenci jízd (nejsou v kolekci jízd, skládají se z tras a kalendáře Eonu)
function jizdyVirtualni(typ, mesicFiltr) {
  const dnes = toISO(new Date());
  const rows = [];
  if (typ === 'eon') {
    const ridic = state.role === 'owner' ? (eonRidiciJmena().join(', ') || '—') : state.driverName;
    Object.entries(state.eonDny || {}).forEach(([k, rec]) => {
      if (mesicFiltr && k !== mesicFiltr) return;
      Object.keys((rec && rec.dny) || {}).forEach(iso => rows.push({ datum: iso, ridic, vozidlo: '—', trasa: 'Eon 20001+', km: '', pozn: state.role === 'owner' ? `paušál: příjem ${EON_PRIJEM_ZA_DEN} Kč, výplata ${EON_KC_ZA_DEN} Kč` : `výdělek ${EON_KC_ZA_DEN} Kč` }));
    });
  } else {
    const mesic = mesicFiltr || dnes.slice(0, 7);   // bez filtru měsíce se ukáže aktuální měsíc (řádků je hodně)
    const dny = prehledJizdniDny(mesic).filter(iso => iso <= dnes && iso >= PROVOZ_OD);
    const vozidloRidice = (id) => { const v = state.vozidla.find(x => id != null && String(x.ridicId) === String(id)); return v ? v.spz : '—'; };
    if (state.role === 'owner') {
      dny.forEach(iso => PNS_ROUTES.forEach(route => {
        const eff = efektivniTrasaDen(route, iso), cfg = state.pnsRouteConfig[route] || {};
        if (eff.nejelo) return;
        const r = state.ridici.find(x => x.jmeno === eff.ridic);
        const pozn = [eff.objizdkaKm ? `objížďka +${eff.objizdkaKm} km` : '', eff.ridic && cfg.stalyRidic && eff.ridic !== cfg.stalyRidic ? `zástup za ${cfg.stalyRidic}` : '', !eff.ridic && eff.zastupZa ? `${eff.zastupZa} má volno, bez zástupu` : ''].filter(Boolean).join(', ');
        rows.push({ datum: iso, ridic: eff.ridic || '— bez řidiče', vozidlo: vozidloRidice(r && r.id), trasa: 'PNS ' + route, km: (+cfg.kmZaDen || 0) + eff.objizdkaKm || '', pozn });
      }));
    } else if (state.role === 'driver') {
      dny.forEach(iso => {
        const moje = new Set(mojeTrasyDen(iso));   // vlastní trasy (mimo volno) a zástupy, plus cokoli, co ten den sám nahlásil
        state.hlaseniObjizdek.filter(x => x.datum === iso && String(x.driverId) === String(state.driverId)).forEach(x => moje.add(String(x.trasa)));
        moje.forEach(route => {
          const h = state.hlaseniObjizdek.filter(x => x.datum === iso && String(x.trasa) === String(route) && String(x.driverId) === String(state.driverId)).sort((a, b) => b.id - a.id)[0];
          const z = zastupPro(route, iso);
          const pozn = (h ? ((h.kmDen ? `tachometr ${h.tachOd} → ${h.tachDo}` : '') + (+h.km > 0 ? ` +${h.km} km objížďka` : '') + (sync.snapshot.hlaseniObjizdek && sync.snapshot.hlaseniObjizdek[String(h.id)] ? ' · ✓ uloženo' : ' · ⏳ odesílá se')).trim() : 'nezapsáno') + (z && z.za ? ` · zástup za ${z.za}` : '');
          rows.push({ datum: iso, ridic: state.driverName, vozidlo: vozidloRidice(state.driverId), trasa: 'PNS ' + route, km: h && h.kmDen ? h.kmDen : '', pozn });
        });
      });
    }
  }
  return rows.sort((a, b) => b.datum.localeCompare(a.datum) || a.trasa.localeCompare(b.trasa));
}
function renderVirtualniRadky(rows, isOwner, typ) {
  if (!rows.length) {
    const info = typ === 'mala' && state.role === 'dispecer' ? 'Trasy malé dopravy vidí jen majitel a řidič své.' : typ === 'eon' ? 'Žádné zaškrtnuté dny Eonu.' : 'Žádné jízdy malé dopravy v tomto měsíci.';
    return `<tr><td colspan="${isOwner ? 8 : 6}"><div class="empty-state"><div class="empty-ic">📰</div>${info}</div></td></tr>`;
  }
  return rows.slice(0, 800).map(r => `<tr><td>${formatDate(r.datum)}</td><td>${escH(r.ridic)}</td><td>${escH(r.vozidlo)}</td><td>${escH(r.trasa)}</td><td style="text-align:right">${escH(r.km === '' ? '—' : r.km)}</td><td style="color:var(--muted);font-size:12.5px;">${escH(r.pozn || '—')}</td>${isOwner ? '<td style="text-align:right">—</td><td></td>' : ''}</tr>`).join('');
}

// ==========================================================
// PŘEHLED PROVOZU (dashboard majitele) — řidiči, trasy a vozidla za zvolený měsíc, průběžně se aktualizuje
// ==========================================================
window._prehledTab = window._prehledTab || 'ridici';
function prehledMesic() { return window._prehledMesic || toISO(new Date()).slice(0, 7); }
window.prehledNastav = function(co, hodnota) {
  window['_prehled' + co] = hodnota;
  const el = document.getElementById('prehledKarta');
  if (el) el.outerHTML = renderPrehledProvozu();
};
window.prehledOtevri = function(sekce, fn, arg) {
  document.querySelector(`.nav-item[data-section="${sekce}"]`).click();
  if (typeof window[fn] === 'function') window[fn](arg);
};

// Dny měsíce, kdy se jede (bez nedělí a svátků)
function prehledJizdniDny(mesic) {
  const [y, m] = mesic.split('-').map(Number);
  const n = new Date(y, m, 0).getDate(), out = [];
  for (let d = 1; d <= n; d++) { const iso = toISO(new Date(y, m - 1, d)); if (isDrivingDay(iso)) out.push(iso); }
  return out;
}

function prehledRidic(r, mesic, dny) {
  const jizdy = state.jizdy.filter(j => String(j.driverId) === String(r.id) && String(j.datum || '').startsWith(mesic));
  const tank = state.tankovani.filter(t => String(t.driverId) === String(r.id) && String(t.datum || '').startsWith(mesic));
  const sFin = jizdy.filter(j => j.financni);
  const trzby = sFin.reduce((s, j) => s + (+j.financni.fakturovano || 0), 0);
  const naklJizd = sFin.reduce((s, j) => s + nakladyJizdy(j.financni), 0);
  let pnsDny = 0, pnsKm = 0, zastupy = 0, odmenaPns = 0;
  dny.forEach(iso => PNS_ROUTES.forEach(route => {
    const eff = efektivniTrasaDen(route, iso);
    if (eff.nejelo || eff.ridic !== r.jmeno) return;
    const cfg = state.pnsRouteConfig[route] || {};
    pnsDny++; pnsKm += eff.kmSkutecne || ((+cfg.kmZaDen || 0) + eff.objizdkaKm); odmenaPns += (+cfg.odmenaRidiceZaDen || 0);
    if (cfg.stalyRidic !== r.jmeno) zastupy++;
  }));
  const [y, m] = mesic.split('-').map(Number);
  const eonDny = r.eon ? eonPocetDnuMesice(y, m - 1) : 0;
  const odmenaEon = eonDny * EON_KC_ZA_DEN;
  const odmenaVelka = sFin.reduce((s, j) => s + (+j.financni.ridicNaklad || 0), 0);
  return {
    r, jizdy: jizdy.length, minut: jizdy.reduce((s, j) => s + (+j.dobaMin || 0), 0), km: jizdy.reduce((s, j) => s + (+j.km || 0), 0), bezFinanci: jizdy.length - sFin.length,
    zisk: trzby - naklJizd, pnsDny, pnsKm, zastupy, eonDny,
    litry: tank.reduce((s, t) => s + (+t.litry || 0), 0), kcTank: tank.reduce((s, t) => s + (+t.cenaCelkem || 0), 0),
    odmena: odmenaPns + odmenaEon + odmenaVelka
  };
}

function prehledTrasa(route, dny) {
  const cfg = state.pnsRouteConfig[route] || {};
  let odjeto = 0, nejelo = 0, km = 0, prijem = 0, vyjimek = 0;
  const jezdili = {};
  dny.forEach(iso => {
    const eff = efektivniTrasaDen(route, iso);
    if (eff.maVyjimku) vyjimek++;
    if (eff.nejelo) { nejelo++; return; }
    odjeto++;
    km += (+cfg.kmZaDen || 0) + eff.objizdkaKm;
    prijem += cfg.cenovyModel === 'pausal' ? (+cfg.pausalZaDen || 0) : (((+cfg.kmZaDen || 0) + eff.objizdkaKm) * (+cfg.cenaZaKm || 0));
    if (eff.ridic) jezdili[eff.ridic] = (jezdili[eff.ridic] || 0) + 1;
  });
  const naklady = odjeto * ((+cfg.odhadNakladuZaDen || 0) + (+cfg.odmenaRidiceZaDen || 0));
  return { route, cfg, odjeto, nejelo, km, prijem, naklady, zisk: prijem - naklady, vyjimek: vyjimek, jezdili };
}

function renderPrehledProvozu() {
  const mesic = prehledMesic(), tab = window._prehledTab;
  const dny = prehledJizdniDny(mesic).filter(iso => iso <= toISO(new Date()));   // skutečně odjeté dny (do dneška)
  const kc = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
  const zbarvi = (n) => `<b style="color:${n >= 0 ? 'var(--green)' : 'var(--red)'};">${kc(n)}</b>`;
  const th = (t, p) => `<th${p ? ' style="text-align:right"' : ''}>${t}</th>`;
  const td = (t) => `<td style="text-align:right">${t}</td>`;
  let tabulka = '';

  if (tab === 'ridici') {
    const radky = state.ridici.map(r => prehledRidic(r, mesic, dny));
    const suma = radky.reduce((a, x) => ({ odmena: a.odmena + x.odmena, km: a.km + x.km + x.pnsKm }), { odmena: 0, km: 0 });
    tabulka = `<table class="data-table"><thead><tr><th>Řidič</th>${th('Jízdy (velká)', 1)}${th('Trasy PNS', 1)}${th('Eon', 1)}${th('Tankování', 1)}${th('Zisk z jízd', 1)}${th('Odměna / náklad na řidiče', 1)}</tr></thead><tbody>
      ${radky.map(x => `<tr style="cursor:pointer;" onclick="prehledOtevri('ridici','openRidicDetail',${+x.r.id})" title="Otevřít detail řidiče">
        <td><b>${escH(x.r.jmeno)}</b><div style="font-size:11.5px; color:var(--muted);">${x.r.malaDoprava ? '📰 Malá ' : ''}${x.r.velkaDoprava ? '🚛 Velká ' : ''}${x.r.eon ? '🚐 Eon ' : ''}${x.r.vedouciDopravy ? '🧭 vedoucí' : ''}${!x.r.malaDoprava && !x.r.velkaDoprava && !x.r.eon ? 'nezařazen' : ''}</div></td>
        ${td(x.jizdy ? `<b>${x.jizdy}</b> · ${x.km.toLocaleString('cs-CZ')} km${x.minut ? ` · ⏱ ${formatDoba(x.minut)}` : ''}${x.bezFinanci ? ` <span title="bez financí" style="color:var(--amber);">⚠${x.bezFinanci}</span>` : ''}` : '—')}
        ${td(x.pnsDny ? `<b>${x.pnsDny}</b> dní · ${x.pnsKm.toLocaleString('cs-CZ')} km${x.zastupy ? ` <span style="color:var(--muted); font-size:11.5px;">(${x.zastupy}× zástup)</span>` : ''}` : '—')}
        ${td(x.eonDny ? `<b>${x.eonDny}</b> dní` : '—')}
        ${td(x.litry ? `${Math.round(x.litry).toLocaleString('cs-CZ')} l · ${kc(x.kcTank)}` : '—')}
        ${td(x.jizdy - x.bezFinanci ? zbarvi(x.zisk) : '—')}
        ${td(x.odmena ? `<b>${kc(x.odmena)}</b>${x.r.mesicniMzda ? `<div style="font-size:11.5px; color:var(--muted);">mzda ${kc(x.r.mesicniMzda)}</div>` : ''}` : (x.r.mesicniMzda ? `<span style="color:var(--muted);">mzda ${kc(x.r.mesicniMzda)}</span>` : '—'))}
      </tr>`).join('') || '<tr><td colspan="7" class="empty-state">Žádní řidiči.</td></tr>'}
      <tr style="font-weight:700;"><td>CELKEM</td><td></td><td></td><td></td><td></td><td></td>${td(kc(suma.odmena))}</tr>
    </tbody></table>
    <p class="csub" style="margin:10px 0 0;">Odměna / náklad = odměny na trasách PNS (podle nastavení trasy) + Eon (${EON_KC_ZA_DEN} Kč/den) + náklad na řidiče z financí jízd velké dopravy.</p>`;
  } else if (tab === 'trasy') {
    const radky = PNS_ROUTES.map(r => prehledTrasa(r, dny));
    const s = radky.reduce((a, x) => ({ prijem: a.prijem + x.prijem, naklady: a.naklady + x.naklady, km: a.km + x.km }), { prijem: 0, naklady: 0, km: 0 });
    const [y, m] = mesic.split('-').map(Number);
    const eonN = eonPocetDnuMesice(y, m - 1);
    tabulka = `<table class="data-table"><thead><tr><th>Trasa</th><th>Stálý řidič</th>${th('Dní odjeto', 1)}${th('Km', 1)}${th('Příjem', 1)}${th('Náklady', 1)}${th('Zisk', 1)}${th('Výjimky', 1)}</tr></thead><tbody>
      ${radky.map(x => `<tr style="cursor:pointer;" onclick="prehledOtevri('mala-doprava','openTrasaDetail','${x.route}')" title="Otevřít detail trasy">
        <td><b>${x.route}</b>${!x.cfg.cenovyModel || (x.prijem === 0 && x.odjeto) ? ' <span title="Chybí cena" style="color:var(--amber);">⚠</span>' : ''}</td>
        <td>${x.cfg.stalyRidic ? escH(x.cfg.stalyRidic) : '<span style="color:var(--amber);">bez řidiče</span>'}</td>
        ${td(`<b>${x.odjeto}</b>${x.nejelo ? ` <span style="color:var(--red); font-size:11.5px;">(${x.nejelo}× nejelo)</span>` : ''}`)}
        ${td(x.km.toLocaleString('cs-CZ'))}${td(kc(x.prijem))}${td(kc(x.naklady))}${td(zbarvi(x.zisk))}${td(x.vyjimek || '—')}
      </tr>`).join('')}
      <tr><td><b>20001+ (Eon)</b></td><td>${escH(eonRidiciJmena().join(', ') || '—')}</td>${td(`<b>${eonN}</b>`)}${td('—')}${td(kc(eonN * EON_PRIJEM_ZA_DEN))}${td(kc(eonN * EON_KC_ZA_DEN))}${td(zbarvi(eonN * (EON_PRIJEM_ZA_DEN - EON_KC_ZA_DEN)))}${td('—')}</tr>
      <tr style="font-weight:700;"><td>CELKEM PNS</td><td></td><td></td>${td(s.km.toLocaleString('cs-CZ'))}${td(kc(s.prijem))}${td(kc(s.naklady))}${td(zbarvi(s.prijem - s.naklady))}<td></td></tr>
    </tbody></table>`;
  } else {
    const radky = state.vozidla.map(v => vozidloStatistika(v, mesic));
    tabulka = `<table class="data-table"><thead><tr><th>Vozidlo</th><th>STK / pojistka</th>${th('Km', 1)}${th('Jízd', 1)}${th('Tržby', 1)}${th('Náklady', 1)}${th('Zisk', 1)}<th>Spotřeba</th></tr></thead><tbody>
      ${radky.map(r => {
        const v = r.v, norma = +v.prumernaSpotreba || 0;
        const spotr = r.skutecnaSpotreba ? `<b>${r.skutecnaSpotreba.toFixed(1)}</b> l/100${norma ? ` <span style="font-size:11.5px; color:${r.skutecnaSpotreba > norma * 1.1 ? 'var(--red)' : r.skutecnaSpotreba > norma * 1.03 ? 'var(--amber)' : 'var(--green)'};">(norma ${norma})</span>` : ''}` : (norma ? `<span style="color:var(--dim);">norma ${norma}</span>` : '—');
        return `<tr style="cursor:pointer;" onclick="prehledOtevri('vozidla')" title="Otevřít vozidla">
          <td><b>${escH(v.spz)}</b><div style="font-size:11.5px; color:var(--muted);">${escH(v.znacka || v.typ || '')}${v.objemNadrze ? ` · nádrž ${escH(v.objemNadrze)} l` : ''}</div></td>
          <td style="font-size:12px;">STK ${formatDate(v.stk)} ${termBadge(v.stk) || ''}<br>Poj. ${formatDate(v.pojistka)} ${termBadge(v.pojistka) || ''}</td>
          ${td(r.km.toLocaleString('cs-CZ'))}${td(r.pocet + (r.bezFinanci ? ` <span style="color:var(--amber);">⚠${r.bezFinanci}</span>` : ''))}${td(kc(r.trzby))}${td(kc(r.naklady))}${td(zbarvi(r.zisk))}<td style="white-space:nowrap;">${spotr}</td>
        </tr>`;
      }).join('') || '<tr><td colspan="8" class="empty-state">Žádná vozidla.</td></tr>'}
    </tbody></table>`;
  }

  const zalozky = [['ridici', '👷 Řidiči'], ['trasy', '📰 Trasy'], ['vozidla', '🚛 Vozidla']];
  return `
    <div class="card-panel" style="margin-bottom:20px;" id="prehledKarta">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px;">
        <div>
          <h3 style="margin-bottom:4px;">📊 Přehled provozu</h3>
          <p class="csub" style="margin-bottom:0;">Řidiči, trasy a vozidla za zvolený měsíc — čísla se průběžně aktualizují, jak řidiči zapisují. Klik na řádek otevře detail.</p>
        </div>
        <select onchange="prehledNastav('Mesic', this.value)" style="max-width:200px;">
          ${mesiceOptions(mesic)}
        </select>
      </div>
      <div style="display:flex; gap:8px; margin-bottom:12px; flex-wrap:wrap;">
        ${zalozky.map(([k, n]) => `<button class="btn ${tab === k ? 'btn-primary' : 'btn-ghost'} btn-sm" onclick="prehledNastav('Tab', '${k}')">${n}</button>`).join('')}
      </div>
      <div style="overflow-x:auto;">${tabulka}</div>
    </div>`;
}

// ==========================================================
// NOVINKY V SYSTÉMU (zvoneček v horní liště majitele + karta nahoře na hlavní stránce)
// Při každé nové funkci přidej nahoru nový záznam: vyšší id, datum RRRR-MM-DD, jedna krátká věta.
// Nejnovější záznam se ukazuje majiteli nahoře na hlavní stránce; volitelné `sekce` k němu přidá tlačítko „Vyzkoušet".
// ==========================================================
const UPDATES = [
  { id: 55, datum: '2026-12-23', text: '📋 Denní list objížděk: vytiskni arch s QR kódem, řidiči do něj napíšou objížďky, po naskenování se otevře zápis za ten den.' },
  { id: 54, datum: '2026-12-23', text: '📊 V zisku po trasách jsou vlevo vidět všechny jízdy velké dopravy. Otazník = u jízdy chybí fakturace.' },
  { id: 53, datum: '2026-12-23', text: '📊 Grafy jsou v jedné řadě a v zisku po trasách je nově i velká doprava.' },
  { id: 52, datum: '2026-12-23', text: '📊 Nový graf „Které trasy PNS vydělávají“: u každé trasy příjem, náklady a zisk, od nejlepší po nejslabší.' },
  { id: 51, datum: '2026-12-23', text: '📊 Nad měsíční uzávěrkou jsou grafy: z čeho jsou příjmy (koláč) a kolik vyšlo na kterého řidiče (sloupce).' },
  { id: 50, datum: '2026-12-23', text: '📅 V nabídkách měsíců je předvybraný aktuální měsíc. Starší najdeš v nabídce (u seznamů i „Všechny měsíce“).' },
  { id: 49, datum: '2026-12-23', text: '🌓 Vzhled si přepneš dole v menu (světlý / tmavý). V nabídkách měsíců je nově i celý rok 2027.' },
  { id: 48, datum: '2026-12-23', sekce: 'historie', text: '🕘 Historie změn: vidíš, kdo, kdy a co upravil nebo smazal, i s původní hodnotou. Počítá se ode dneška.' },
  { id: 47, datum: '2026-12-23', sekce: 'kalkulace', text: '🧮 Kalkulace ceny: zadej odkud, kam a auto — appka spočítá kilometry, náklady a doporučenou cenu. Najdeš ji v menu pod Zakázkami.' },
  { id: 46, datum: '2026-12-17', sekce: 'volno', text: '🌴 Dovolená a nemoc: volno řidiče a zástup zapíšeš jednou za celé období a appka zástup sama dosadí do přehledu dne, kalendáře i uzávěrky; zástup to vidí v mobilu. A poslední novinku teď najdeš vždy tady nahoře. Vedoucí dopravy už vidí v „Malá doprava dnes" správné řidiče.' },
  { id: 45, datum: '2026-12-04', text: 'Měsíční uzávěrka: u každého řidiče jsou teď trasy a příjem (co Jarda za něj fakturuje) a pod tabulkou řidičů je přehled příjmů po trasách PNS.' },
  { id: 44, datum: '2026-12-04', text: 'Příjmy podle tras PNS: nová tabulka v Malé dopravě i v Kompletním přehledu — u každé trasy stálý řidič, cena (paušál nebo Kč/km × km), odjeté dny, příjem do dneška, plán k fakturaci za měsíc a zisk; plus Eon a celkem.' },
  { id: 43, datum: '2026-12-04', text: 'Malá doprava PNS: u všech 15 tras jsou nastavené ceny, které Jarda fakturuje (Kč za km, nebo denní paušál), a km trasy za den. Příjmy, zisk a uzávěrka se tak počítají podle skutečných sazeb.' },
  { id: 42, datum: '2026-12-01', text: 'Kompletní přehled: nová karta „Měsíční uzávěrka“ — za zvolený měsíc (výchozí minulý) příjmy k fakturaci, zisk a podklad pro odměny řidičů; tisk / PDF, CSV, výkaz Eon a export objížděk.' },
  { id: 41, datum: '2026-11-25', text: 'Kompletní přehled: nová karta „Kdo ještě nezapsal km" — za posledních 7 jízdních dnů PNS ukáže, komu chybí zápis a které dny, a tlačítkem „Připomenout" otevře WhatsApp s hotovou zprávou řidiči.' },
  { id: 40, datum: '2026-11-23', text: 'Řidička Eon vidí v profilu už jen aktuální měsíc: odjeté jízdy a výdělek za měsíc po dnech; součty za celé období jí zmizely.' },
  { id: 39, datum: '2026-11-23', text: 'Nápověda v menu: když najedeš myší na položku vlevo, ukáže se bublina, o čem stránka je a jak na ni.' },
  { id: 38, datum: '2026-11-20', text: 'Kompletní přehled: nahoře nová karta „Dnes v kostce" — pozdrav, jede se dnes PNS, kolik se tento měsíc najelo, řidič měsíce 🏆, nejúspornější auto, nejbližší termín a celkové km (kolikrát kolem Země) s milníkem.' },
  { id: 37, datum: '2026-11-19', text: 'Appka sama pozná, že je nasazená nová verze, a ukáže lištu „Načíst novou verzi". Do té doby stačí stránku obnovit (Ctrl+F5, v mobilu zavřít a znovu otevřít aplikaci).' },
  { id: 36, datum: '2026-11-17', text: 'Jízdní dny PNS doladěny podle svátků: jede se i neděle hned po státním svátku (27. 12. 2026 po svátcích 24.–26. 12.). Kontrola: 17. 11. se nejede, 18. 11. ano; v prosinci se naposledy jede 23. 12. a pak 27. 12.; v lednu 2027 se jede 2. 1.' },
  { id: 35, datum: '2026-11-17', text: 'Jízdy (vnitro i zahraničí): místo výjezdu, vykládka (volitelně víc, tlačítko „+ Další vykládka") a cíl příjezdu; k jízdě jde přidat vlek z nabídky. Linky jdou nastavit i u zahraničních přeprav (platí pro vnitro / mimo ČR / obojí) a pevně přiřadit řidiči nebo nechat volitelné. Ve Vozidlech klik na vozidlo ukáže historii tankování a spotřeby (graf, měsíce). Nový druh vozidla Sólo.' },
  { id: 34, datum: '2026-11-17', text: 'Opraveny jízdní dny malé dopravy PNS: jezdí se vždy až po půlnoci daného dne, tedy každý den kromě neděle a státních svátků (sobota se jede). Řidiči už nevidí STK, pojistky ani upozornění k vozidlům a řidičům.' },
  { id: 33, datum: '2026-11-14', text: 'Tankování: zápis stavu tachometru a „natankováno do plné nádrže"; appka dopočítá spotřebu (l/100 km) z ujetých km od posledního plného tankování, ukáže ji hned ve formuláři i v seznamu s porovnáním s normou. Reporty počítají spotřebu vozidel z tachometru, když je k dispozici.' },
  { id: 32, datum: '2026-11-14', text: 'Hlášení o řidičích: vedoucí dopravy (Romana) zapíše nehodu, srážku se zvěří, poškození vozidla, pozdní příchod, pokutu od policie nebo celního úřadu, porušení pravidel nebo stížnost; majitel je vidí v kartě Hlášení o řidičích v Kompletním přehledu (nová, přečtená, filtr podle řidiče a měsíce, export). Řidič je nevidí.' },
  { id: 31, datum: '2026-11-14', text: 'Trasa Eon: řidička Renata Lišková opět vidí svůj výdělek (čistých 200 Kč za den) po dnech v měsíci i celkem za všechny měsíce; příjem od klienta (250 Kč) a cokoli dalšího z financí vidí dál jen majitel.' },
  { id: 30, datum: '2026-11-14', text: 'Řidič (i vedoucí dopravy za svou trasu) má na hlavní stránce přehled „Moje najeté km": každý den, kolik najel, a jestli se záznam opravdu uložil na server; chybějící dny s tlačítkem Zapsat km. Řidiči nikde nevidí ceny, náklady ani příjmy (odebrány náklady PHM, ceny tankování a částka paušálu Eon).' },
  { id: 29, datum: '2026-11-13', text: 'Mapy tras (zdarma, bez klíče): v Kompletním přehledu a v Malé dopravě mapa se všemi trasami, každá jinou barvou s popisem, kudy jede; mapa dne v kalendáři; u linek mapa a u každé jízdy tlačítko 🗺️. Zastávky se zadávají u trasy (klik na číslo trasy) nebo u linky.' },
  { id: 28, datum: '2026-11-13', text: 'Jízdy: stav tachometru při výjezdu a příjezdu (km se spočítají samy, výjezd se předvyplní podle vozidla), časy výjezdu a příjezdu s dobou jízdy a linky (např. GW Jihotrans) s výběrem směru tam / zpět. PNS: řidič v hlášení zadá tachometr a appka spočítá najeté km za den i objížďku. Vozidla: aktuální stav tachometru a upozornění na servis podle najetých km.' },
  { id: 27, datum: '2026-11-12', text: 'Asistentka mluví ženským českým hlasem (Vlasta) ze serveru, takže stejně v každém prohlížeči.' },
  { id: 26, datum: '2026-11-12', text: 'Asistentka dostala tvář (video) a ženský hlas: při otevření pozdraví a odpovědi čte nahlas (zvuk jde vypnout 🔊).' },
  { id: 25, datum: '2026-11-12', text: 'Horní lišta: digitální čas, datum a počasí v Dolním Třeboníně; zvoneček s popiskem; upozornění z Hlídače termínů s červeným připínáčkem a vykřičníkem.' },
  { id: 24, datum: '2026-11-12', text: 'AI asistentka (💬 vpravo dole): radí se systémem a ví, co kde je a jak se co počítá. Zapne se po vložení klíče GROQ_API_KEY do Vercelu.' },
  { id: 23, datum: '2026-11-12', text: 'Kompletní přehled: místo upozornění na PIN je Hlídač termínů. Přibyl měsíční termín Zaslání faktury PNS a.s. (jízdy a Eon svozy) s extra poznámkou k listopadu.' },
  { id: 22, datum: '2026-11-12', text: 'Výkaz trasy 20001+ k tisku / PDF je podklad pro plátce: cena 250 Kč za den, celkem k úhradě, bez jména řidiče.' },
  { id: 21, datum: '2026-11-12', text: 'Export objížděk i jako přehledný PDF výkaz (souhrn po trasách a seznam objížděk za měsíc).' },
  { id: 20, datum: '2026-11-12', text: 'Dashboard přejmenován na Kompletní přehled. Malá doprava: tlačítko Export objížděk (výběr měsíce, jen trasy PNS). Z tisku a exportů je pryč vše mimo samotná data.' },
  { id: 19, datum: '2026-11-12', text: 'Dashboard a Evidence jízd: počet jízd po měsících (dlaždice nahoře i tabulka) rozdělený na velkou dopravu vnitro (ČR), mimo ČR, malou dopravu PNS (odjeté dny) a Eon; v Evidenci jízd filtr druhu dopravy včetně malé dopravy a Eonu.' },
  { id: 18, datum: '2026-11-12', text: 'Malá doprava: počty odjetých dní se počítají do dneška (listopad: odjeto X z 25), plán měsíce zůstává vedle.' },
  { id: 17, datum: '2026-11-12', text: 'Business karta zkompaktněna a doplněna o sloupcové grafy (podle částí provozu a posledních 6 měsíců).' },
  { id: 16, datum: '2026-11-12', text: 'Dashboard: Business karta — cashflow, náklady a ziskovost za kalendářní měsíc průběžně (velká doprava, PNS, Eon, fixní náklady).' },
  { id: 15, datum: '2026-11-12', text: 'Přibyla vozidla (dodávky pro malou dopravu, DAF LF a přípojný vlek pro velkou); u vozidla jde nastavit dopravu a řidiče.' },
  { id: 14, datum: '2026-11-12', text: 'Opraveny jízdní dny: PNS se jede vše kromě soboty a dne před svátkem (svátek se jede), Eon jen po–pá bez svátků. Eon: příjem 250 Kč/den.' },
  { id: 13, datum: '2026-11-12', text: 'Zvoneček s novinkami a Hlídač termínů (fakturace PNS, GW Jihotrans…) v menu.' },
  { id: 12, datum: '2026-11-12', text: 'Dashboard: Přehled provozu — řidiči, trasy a vozidla po měsících.' },
  { id: 11, datum: '2026-11-12', text: 'Reporty: nákladovost a ziskovost vozidel, skutečná vs. normová spotřeba.' },
  { id: 10, datum: '2026-11-12', text: 'Náklady: odměna řidiče a denní paušál na trasách PNS, denní náklad nebo mzda řidiče, dopočet nákladů jízdy.' },
  { id: 9, datum: '2026-11-12', text: 'Počet jízd po měsících na dashboardu (u řidičky Eon i její dny).' },
  { id: 8, datum: '2026-11-12', text: 'Vozidla: mýto, amortizace, průměrná spotřeba, velikost nádrže, servis a fixní náklady.' },
  { id: 7, datum: '2026-11-12', text: 'Nová řidička Renata Lišková — trasa Eon, paušál 200 Kč/den, výkaz za měsíc k tisku / PDF.' },
  { id: 6, datum: '2026-11-12', text: 'Řidiči: zařazení do malé / velké dopravy (přepíná si i řidič sám), filtr a štítky.' },
  { id: 5, datum: '2026-11-05', text: 'Trasa 20001+ (Eon): kalendář zaškrtnutých dnů v Malé dopravě.' },
  { id: 4, datum: '2026-10-26', text: 'Nové PINy řidičů, obnovení řidičů tras 20013 a 20018.' },
  { id: 3, datum: '2026-10-26', text: 'Vedoucí dopravy (Romana Jakubcová): zapisuje jízdy, tankování a objížďky za ostatní řidiče, bez financí.' },
  { id: 2, datum: '2026-10-21', text: 'Řidiči: skutečná jména a telefony, nové trasy 20013 a 20018.' },
  { id: 1, datum: '2026-10-20', text: 'Ostrý provoz: jízdy, tankování, vozidla, řidiči, zakázky a malá doprava na společném serveru, přihlášení PINem.' }
];
// Nejnovější novinka nahoře na hlavní stránce majitele, ať ji nepřehlédne (starší jsou ve zvonečku)
function renderNovinkaKarta() {
  const u = UPDATES.reduce((a, b) => (b.id > a.id ? b : a));
  return `
    <div class="card-panel" id="novinkaKarta" style="margin-bottom:20px; border-color:var(--purple); background:var(--tint);">
      <div style="display:flex; gap:14px; align-items:center; flex-wrap:wrap;">
        <span style="font-size:24px;">🆕</span>
        <div style="flex:1; min-width:220px;">
          <div style="font-size:11.5px; color:var(--muted); text-transform:uppercase; letter-spacing:.7px; font-weight:700;">Novinka v systému · ${formatDate(u.datum)}</div>
          <div style="font-size:14px; line-height:1.5; margin-top:3px;">${u.text}</div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          ${u.sekce ? `<button class="btn btn-primary btn-sm" onclick="document.querySelector('.nav-item[data-section=${u.sekce}]').click()">Vyzkoušet</button>` : ''}
          <button class="btn btn-ghost btn-sm" onclick="event.stopPropagation(); document.getElementById('bellBtn').click()">Všechny novinky 🔔</button>
        </div>
      </div>
    </div>`;
}

const UPDATES_KLIC = 'vondrasek_updates_seen';
function updatesVideno() {
  try { const v = localStorage.getItem(UPDATES_KLIC); if (v !== null) return +v || 0; } catch (e) {}
  return Math.max(...UPDATES.map(u => u.id)) - 1;   // poprvé: jako nová se ukáže jen nejnovější
}
function updatesNepectenych() { const v = updatesVideno(); return UPDATES.filter(u => u.id > v).length; }
function inicializujZvonek() {
  const wrap = document.getElementById('bellWrap');
  if (!wrap) return;
  wrap.hidden = state.role !== 'owner';
  if (state.role !== 'owner') return;
  const dot = document.getElementById('bellDot'), panel = document.getElementById('bellPanel'), btn = document.getElementById('bellBtn');
  const obnovTecku = () => { const n = updatesNepectenych(); dot.hidden = n === 0; dot.textContent = n; };
  obnovTecku();
  if (btn.dataset.bound) return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!panel.hidden) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); return; }
    const videno = updatesVideno();
    panel.innerHTML = `<h4>🔔 Co je nového v systému</h4>` + UPDATES.map(u => `
      <div class="bell-item ${u.id > videno ? 'nove' : ''}"><span class="bd">${formatDate(u.datum)}</span><span class="bt">${u.text}</span></div>`).join('');
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true');
    try { localStorage.setItem(UPDATES_KLIC, String(Math.max(...UPDATES.map(u => u.id)))); } catch (err) {}
    dot.hidden = true;   // označeno za přečtené; zvýrazněné řádky v otevřeném okně zůstanou, dokud ho nezavřeš
  });
  document.addEventListener('click', (e) => { if (!panel.hidden && !wrap.contains(e.target)) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); } });
}

// ==========================================================
// AI ASISTENTKA — chat vpravo dole (jen majitel); radí se systémem, odpovídá server (api/asistentka.js)
// ==========================================================
const ASISTENTKA_NAVRHY = ['Jak přidám nového řidiče?', 'Jak se počítají jízdní dny PNS?', 'Jak vystavím výkaz za Eon?', 'Kde najdu ziskovost vozidel?'];
let asistentkaZpravy = [];
function asistentkaHtml(text) {
  return String(text).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
}
// Čas, datum a počasí (Dolní Třebonín, jižní Čechy) v horní liště; počasí z Open-Meteo bez klíče, obnova po 15 minutách
const POCASI_KODY = { 0: ['☀️', 'jasno'], 1: ['🌤️', 'skoro jasno'], 2: ['⛅', 'polojasno'], 3: ['☁️', 'zataženo'], 45: ['🌫️', 'mlha'], 48: ['🌫️', 'mrznoucí mlha'], 51: ['🌦️', 'mrholení'], 53: ['🌦️', 'mrholení'], 55: ['🌦️', 'silné mrholení'], 56: ['🌧️', 'mrznoucí mrholení'], 57: ['🌧️', 'mrznoucí mrholení'], 61: ['🌧️', 'slabý déšť'], 63: ['🌧️', 'déšť'], 65: ['🌧️', 'silný déšť'], 66: ['🌧️', 'mrznoucí déšť'], 67: ['🌧️', 'mrznoucí déšť'], 71: ['🌨️', 'slabé sněžení'], 73: ['🌨️', 'sněžení'], 75: ['❄️', 'silné sněžení'], 77: ['🌨️', 'sněhová zrna'], 80: ['🌦️', 'přeháňky'], 81: ['🌦️', 'přeháňky'], 82: ['⛈️', 'silné přeháňky'], 85: ['🌨️', 'sněhové přeháňky'], 86: ['🌨️', 'sněhové přeháňky'], 95: ['⛈️', 'bouřka'], 96: ['⛈️', 'bouřka s kroupami'], 99: ['⛈️', 'bouřka s kroupami'] };
function spustCasPocasi() {
  if (window._casSpusten) return;
  window._casSpusten = true;
  const tik = () => {
    const d = new Date();
    document.getElementById('casDigi').textContent = d.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    document.getElementById('casDatum').textContent = d.toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' });
  };
  tik(); setInterval(tik, 1000);
  const pocasi = async () => {
    try {
      const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=48.82&longitude=14.39&current=temperature_2m,weather_code&timezone=Europe%2FPrague');
      const j = (await r.json()).current;
      const [ikona, popis] = POCASI_KODY[j.weather_code] || ['🌡️', ''];
      document.getElementById('casPocasi').textContent = `${ikona} ${Math.round(j.temperature_2m)} °C ${popis} · Dolní Třebonín`;
    } catch (e) { document.getElementById('casPocasi').textContent = ''; }
  };
  pocasi(); setInterval(pocasi, 15 * 60 * 1000);
}

// Hlas asistentky: ženský český hlas prohlížeče (Web Speech), text se čte po větách; video se přehrává jen, když mluví
let asistentkaHlasZapnut = (() => { try { return localStorage.getItem('vondrasek_asist_hlas') !== '0'; } catch (e) { return true; } })();
function asistentkaVyberHlas() {
  const hlasy = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
  const cs = hlasy.filter(v => /^cs([-_]|$)/i.test(v.lang));
  return cs.find(v => /vlasta|zuzana|iveta|jana|eliška|female|žena/i.test(v.name)) || cs[0] || null;
}
function asistentkaTextKRecitaci(text) {
  return String(text).replace(/\*\*/g, '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}✅❌️]/gu, '').replace(/^\s*[-•]\s+/gm, '').replace(/([:;,.!?])[ \t]*\n+/g, '$1 ').replace(/\n+/g, '. ').replace(/\s{2,}/g, ' ').trim();
}
// Čtení ženským hlasem ze serveru (api/hlas.js, Microsoft Vlasta) — funguje v každém prohlížeči; při chybě záložní hlas prohlížeče
let asistentkaAudio = null;
function asistentkaStop() {
  if (asistentkaAudio) { asistentkaAudio.pause(); asistentkaAudio = null; }
  if (window.speechSynthesis) speechSynthesis.cancel();
}
async function asistentkaMluv(text, video) {
  if (!asistentkaHlasZapnut) return;
  asistentkaStop();
  const recitace = asistentkaTextKRecitaci(text);
  if (!recitace) return;
  const moje = (asistentkaMluv._n = (asistentkaMluv._n || 0) + 1);
  try {
    const rel = nactiRelaci();
    const r = await fetch('/api/hlas', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + rel.token }, body: JSON.stringify({ text: recitace }) });
    if (!r.ok) throw new Error('hlas ' + r.status);
    const blob = await r.blob();
    if (moje !== asistentkaMluv._n || !asistentkaHlasZapnut) return;   // mezitím jiná řeč nebo vypnuto
    const audio = new Audio(URL.createObjectURL(blob));
    asistentkaAudio = audio;
    audio.onplay = () => { video.loop = true; video.play().catch(() => {}); };
    const konec = () => { video.pause(); video.currentTime = 0; URL.revokeObjectURL(audio.src); };
    audio.onended = konec; audio.onerror = konec;
    await audio.play();
  } catch (e) {
    if (moje === asistentkaMluv._n) asistentkaMluvPrehlizec(text, video);
  }
}
function asistentkaMluvPrehlizec(text, video) {
  if (!asistentkaHlasZapnut || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  const vety = (asistentkaTextKRecitaci(text).match(/[^.!?]+[.!?]*/g) || []).map(v => v.trim()).filter(Boolean);
  if (!vety.length) return;
  const hlas = asistentkaVyberHlas();
  let zbyva = vety.length;
  const hotovo = () => { if (--zbyva <= 0) { video.pause(); video.currentTime = 0; } };
  vety.forEach((v, i) => {
    const u = new SpeechSynthesisUtterance(v);
    u.lang = 'cs-CZ'; if (hlas) u.voice = hlas; u.rate = 1; u.pitch = hlas && /jakub/i.test(hlas.name) ? 1.4 : 1.1;   // mužský hlas (Jakub) posunutý výš, ženský (např. Vlasta v Edge) beze změny
    if (i === 0) u.onstart = () => { video.loop = true; video.play().catch(() => {}); };
    u.onend = hotovo; u.onerror = hotovo;
    speechSynthesis.speak(u);
  });
}
function asistentkaPozdrav() {
  return 'Ahoj, Jardo! Jsem Tvoje asistentka systému. Zeptej se mě, kde co najdeš nebo jak se co dělá. Ráda Ti pomohu se vším!';
}

function inicializujAsistentku() {
  const stare = document.getElementById('asistentkaWrap');
  if (state.role !== 'owner') { if (stare) stare.remove(); return; }
  if (stare) return;
  document.body.insertAdjacentHTML('beforeend', `
    <div id="asistentkaWrap">
      <button class="asist-btn" id="asistentkaBtn" aria-label="Asistentka"><img src="asistentka.jpg" alt=""><span>Asistentka</span></button>
      <div class="asist-panel" id="asistentkaPanel" hidden>
        <div class="asist-video"><video id="asistentkaVideo" src="asistentka.mp4" poster="asistentka.jpg" muted playsinline preload="auto"></video>
          <div class="asist-lista"><b>Asistentka</b><span>poradí se systémem</span>
            <button id="asistentkaHlas" aria-label="Hlas zapnout/vypnout" title="Hlas">${asistentkaHlasZapnut ? '🔊' : '🔇'}</button>
            <button id="asistentkaZavrit" aria-label="Zavřít">✕</button></div></div>
        <div class="asist-log" id="asistentkaLog"></div>
        <div class="asist-navrhy" id="asistentkaNavrhy">${ASISTENTKA_NAVRHY.map(n => `<button type="button">${n}</button>`).join('')}</div>
        <form class="asist-form" id="asistentkaForm"><input type="text" id="asistentkaInput" placeholder="Zeptej se na cokoli kolem systému…" autocomplete="off" maxlength="500"><button type="submit">Poslat</button></form>
      </div>
    </div>`);
  const panel = document.getElementById('asistentkaPanel'), log = document.getElementById('asistentkaLog'), input = document.getElementById('asistentkaInput');
  const video = document.getElementById('asistentkaVideo');
  video.muted = true;   // video je jen animace, zvuk je vypnutý (soubor ho ani neobsahuje)
  const pridej = (role, text) => { const d = document.createElement('div'); d.className = 'asist-msg ' + role; d.innerHTML = asistentkaHtml(text); log.appendChild(d); log.scrollTop = log.scrollHeight; return d; };
  let pozdraveno = false;
  const posli = async (dotaz) => {
    dotaz = dotaz.trim(); if (!dotaz) return;
    document.getElementById('asistentkaNavrhy').hidden = true;
    pridej('user', dotaz); input.value = '';
    asistentkaZpravy.push({ role: 'user', content: dotaz });
    const ceka = pridej('bot', 'Přemýšlím…'); ceka.classList.add('ceka');
    try {
      const odp = await api('/api/asistentka', { method: 'POST', body: { messages: asistentkaZpravy, novinky: UPDATES.slice(0, 25).map(u => formatDate(u.datum) + ': ' + u.text) } });
      ceka.classList.remove('ceka'); ceka.innerHTML = asistentkaHtml(odp.reply);
      asistentkaZpravy.push({ role: 'assistant', content: odp.reply });
      asistentkaMluv(odp.reply, video);
    } catch (e) {
      ceka.classList.remove('ceka'); ceka.classList.add('chyba'); ceka.textContent = e.message || 'Asistentka se teď nemůže ozvat.';
      asistentkaZpravy.pop();
    }
    log.scrollTop = log.scrollHeight;
  };
  document.getElementById('asistentkaBtn').addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (panel.hidden) { asistentkaStop(); video.pause(); return; }
    input.focus();
    if (!pozdraveno) { pozdraveno = true; const t = asistentkaPozdrav(); pridej('bot', t); asistentkaMluv(t, video); }
  });
  document.getElementById('asistentkaZavrit').addEventListener('click', () => { panel.hidden = true; asistentkaStop(); video.pause(); });
  document.getElementById('asistentkaHlas').addEventListener('click', (e) => {
    asistentkaHlasZapnut = !asistentkaHlasZapnut;
    try { localStorage.setItem('vondrasek_asist_hlas', asistentkaHlasZapnut ? '1' : '0'); } catch (err) {}
    e.target.textContent = asistentkaHlasZapnut ? '🔊' : '🔇';
    if (!asistentkaHlasZapnut) { asistentkaStop(); video.pause(); }
  });
  document.getElementById('asistentkaForm').addEventListener('submit', (e) => { e.preventDefault(); posli(input.value); });
  document.getElementById('asistentkaNavrhy').addEventListener('click', (e) => { if (e.target.tagName === 'BUTTON') posli(e.target.textContent); });
  if (window.speechSynthesis) speechSynthesis.getVoices();   // načtení seznamu hlasů
}


// ==========================================================
// HLÍDAČ TERMÍNŮ — opakované (každý měsíc k určitému dni) i jednorázové termíny, např. fakturace
// termín: { id, nazev, typ: 'mesicni' | 'jednorazovy', den, datum, predem, poznamka, splneno: { 'RRRR-MM': true }, hotovo }
// ==========================================================
const TERMINY_NAVRHY = ['Fakturace PNS', 'Fakturace GW Jihotrans'];
function dnyDoData(iso) {
  const dnes = new Date(); dnes.setHours(0, 0, 0, 0);
  return Math.round((new Date(iso + 'T00:00:00') - dnes) / 86400000);
}
function dneMesice(y, m, den) { return Math.min(Math.max(+den || 1, 1), new Date(y, m + 1, 0).getDate()); }
// Nejbližší nesplněný termín (datum RRRR-MM-DD) nebo null, když je jednorázový splněný
function terminDalsi(t) {
  if (t.typ === 'jednorazovy') return t.hotovo || !t.datum ? null : t.datum;
  const now = new Date();
  for (let i = 0; i < 24; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    if (t.splneno && t.splneno[ym]) continue;
    return `${ym}-${String(dneMesice(d.getFullYear(), d.getMonth(), t.den)).padStart(2, '0')}`;
  }
  return null;
}
function terminStav(t) {
  const due = terminDalsi(t);
  if (!due) return { due: null, dny: null, urgent: false };
  const dny = dnyDoData(due);
  return { due, dny, urgent: dny <= (t.predem === undefined || t.predem === '' ? 3 : +t.predem) };
}
function terminyKUrgenci() { return (state.terminy || []).map(t => ({ t, ...terminStav(t) })).filter(x => x.urgent); }
function aktualizujTerminyBadge() {
  const b = document.getElementById('terminyBadge');
  if (!b) return;
  const n = state.role === 'owner' ? terminyKUrgenci().length : 0;
  b.hidden = n === 0; b.textContent = n;
}

// Štítek stavu termínu (po termínu / dnes / brzy / později / splněno)
function terminBadge(x) {
  if (!x.due) return '<span class="badge ok">Splněno</span>';
  if (x.dny < 0) return `<span class="badge err">Po termínu o ${-x.dny} ${-x.dny === 1 ? 'den' : 'dní'}</span>`;
  if (x.dny === 0) return '<span class="badge err">Dnes</span>';
  if (x.urgent) return `<span class="badge warn">Za ${x.dny} ${x.dny === 1 ? 'den' : x.dny < 5 ? 'dny' : 'dní'}</span>`;
  return `<span class="badge info">Za ${x.dny} dní</span>`;
}
// Extra poznámka jen k měsíci nejbližšího termínu (např. "u listopadové faktury ještě…")
function terminExtraPoznamka(t, due) { return due && t.poznamky && t.poznamky[due.slice(0, 7)] ? t.poznamky[due.slice(0, 7)] : ''; }

// Karta Hlídače termínů na hlavní stránce majitele (Kompletní přehled)
function renderTerminyKarta() {
  const radky = (state.terminy || []).map(t => ({ t, ...terminStav(t) })).filter(x => x.due);
  radky.sort((a, b) => a.due.localeCompare(b.due));
  const nejblizsi = radky.slice(0, 6);
  return `
    <div class="card-panel" style="margin-bottom:16px; border-color:${radky.some(x => x.urgent) ? 'var(--amber)' : 'var(--border-c)'};" id="terminyKarta">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
        <h3 style="margin:0; font-size:15px;">⏰ Hlídač termínů</h3>
        <button class="btn btn-ghost btn-sm" onclick="document.querySelector('.nav-item[data-section=terminy]').click()">Otevřít Hlídač termínů</button>
      </div>
      ${nejblizsi.length ? nejblizsi.map(x => {
        const extra = terminExtraPoznamka(x.t, x.due);
        return `<div style="display:flex; align-items:center; gap:12px; padding:9px 12px; background:var(--card); border-radius:var(--radius-sm); margin-bottom:6px; border-left:3px solid ${x.dny < 0 ? 'var(--red)' : x.urgent ? 'var(--amber)' : 'var(--border-c)'};">
          <div style="flex:1; min-width:0; font-size:13px;"><span title="Upozornění">📍❗</span> <b>${escH(x.t.nazev)}</b> <span style="color:var(--muted);">· ${formatDate(x.due)}</span>
            ${x.t.poznamka ? `<div style="color:var(--muted); font-size:12px; margin-top:2px;">${escH(x.t.poznamka)}</div>` : ''}
            ${extra ? `<div style="color:var(--amber); font-size:12.5px; margin-top:3px;">📍 ${escH(extra)}</div>` : ''}
          </div>
          ${terminBadge(x)}
          <button class="btn btn-primary btn-sm" onclick="terminSplnen(${+x.t.id})">✓ Splněno</button>
        </div>`;
      }).join('') : `<div class="empty-state" style="padding:10px;">Zatím žádné termíny — přidej je v Hlídači termínů.</div>`}
    </div>`;
}

function terminPopis(t) {
  return t.typ === 'jednorazovy' ? 'jednorázově' : `každý měsíc k ${t.den}.`;
}
function renderTerminy() {
  const radky = (state.terminy || []).map(t => ({ t, ...terminStav(t) }));
  radky.sort((a, b) => (a.due === null) - (b.due === null) || String(a.due).localeCompare(String(b.due)));
  const badge = terminBadge;
  return `
    <div class="page-head">
      <div><h1>⏰ Hlídač termínů</h1><p>Opakované i jednorázové termíny (fakturace a podobně). Blížící se a prošlé se ukazují v Upozornění na dashboardu.</p></div>
      <div class="page-actions"><button class="btn btn-primary" onclick="openTerminModal()">+ Nový termín</button></div>
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>Termín</th><th>Opakování</th><th>Nejbližší</th><th>Stav</th><th></th></tr></thead>
        <tbody>
          ${radky.length ? radky.map(x => `<tr style="${!x.due ? 'opacity:0.6;' : ''}">
            <td><span title="Upozornění">📍❗</span> <b>${escH(x.t.nazev)}</b>${x.t.poznamka ? `<div style="font-size:12px; color:var(--muted);">${escH(x.t.poznamka)}</div>` : ''}${terminExtraPoznamka(x.t, x.due) ? `<div style="font-size:12.5px; color:var(--amber); margin-top:3px;">📍 ${escH(terminExtraPoznamka(x.t, x.due))}</div>` : ''}</td>
            <td>${escH(terminPopis(x.t))}${x.t.predem !== undefined && x.t.predem !== '' ? `<div style="font-size:11.5px; color:var(--muted);">upozornit ${escH(x.t.predem)} dní předem</div>` : ''}</td>
            <td>${x.due ? formatDate(x.due) : '—'}</td>
            <td>${badge(x)}</td>
            <td style="display:flex; gap:6px; flex-wrap:wrap;">
              ${x.due ? `<button class="btn btn-primary btn-sm" onclick="terminSplnen(${+x.t.id})">✓ Splněno</button>` : ''}
              <button class="btn btn-ghost btn-sm" onclick="openTerminModal(${+x.t.id})">Upravit</button>
              <button class="btn btn-danger btn-sm" onclick="terminSmazat(${+x.t.id})">Smazat</button>
            </td>
          </tr>`).join('') : `<tr><td colspan="5"><div class="empty-state"><div class="empty-ic">⏰</div>Zatím žádné termíny. Přidej třeba „Fakturace PNS" každý měsíc k určitému dni.</div></td></tr>`}
        </tbody>
      </table>
    </div>
    <div id="terminModalHost"></div>`;
}
window.terminSplnen = function(id) {
  const t = state.terminy.find(x => x.id === id); if (!t) return;
  const due = terminDalsi(t); if (!due) return;
  if (t.typ === 'jednorazovy') t.hotovo = true; else { t.splneno = t.splneno || {}; t.splneno[due.slice(0, 7)] = true; }
  saveState(); renderSection(aktualniSekceNazev('terminy'));
};
window.terminSmazat = function(id) {
  const t = state.terminy.find(x => x.id === id); if (!t) return;
  if (!confirm(`Smazat termín „${t.nazev}"?`)) return;
  state.terminy = state.terminy.filter(x => x.id !== id);
  saveState(); renderSection('terminy');
};
window.openTerminModal = function(id) {
  const t = state.terminy.find(x => x.id === id) || {};
  const host = document.getElementById('terminModalHost');
  host.innerHTML = `
    <div class="modal-overlay open" id="terminModal"><div class="modal">
      <h2>${t.id ? 'Upravit termín' : 'Nový termín'}</h2>
      <p class="modal-sub">Opakovaný termín se po splnění sám posune na další měsíc.</p>
      <form id="terminForm">
        <div class="form-row"><label>Název *</label><input type="text" name="nazev" required value="${hAttr(t.nazev)}" placeholder="např. Fakturace PNS">
          ${t.id ? '' : `<div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:6px;">${TERMINY_NAVRHY.map(n => `<button type="button" class="btn btn-ghost btn-sm" onclick="this.closest('form').nazev.value='${n}'">${n}</button>`).join('')}</div>`}
        </div>
        <div class="form-row"><label>Opakování *</label>
          <select name="typ" id="terminTyp">
            <option value="mesicni" ${t.typ !== 'jednorazovy' ? 'selected' : ''}>Každý měsíc</option>
            <option value="jednorazovy" ${t.typ === 'jednorazovy' ? 'selected' : ''}>Jednorázově</option>
          </select>
        </div>
        <div class="form-cols-2">
          <div class="form-row" id="terminDenWrap"><label>Den v měsíci *</label><input type="number" name="den" min="1" max="31" value="${escH(t.den || '')}" placeholder="např. 5"></div>
          <div class="form-row" id="terminDatumWrap"><label>Datum *</label><input type="date" name="datum" value="${escH(t.datum || '')}"></div>
          <div class="form-row"><label>Upozornit předem (dní)</label><input type="number" name="predem" min="0" max="60" value="${escH(t.predem === undefined ? 3 : t.predem)}"></div>
        </div>
        <div class="form-row"><label>Poznámka</label><input type="text" name="poznamka" value="${hAttr(t.poznamka)}" placeholder="nepovinné"></div>
        <div class="form-row"><label>Extra poznámka jen k nejbližšímu termínu</label><input type="text" name="extra" value="${hAttr(terminExtraPoznamka(t, terminDalsi(t)))}" placeholder="např. u této faktury ještě…"></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" onclick="document.getElementById('terminModal').remove()">Zrušit</button>
          <button type="submit" class="btn btn-primary">${t.id ? 'Uložit' : 'Přidat termín'}</button>
        </div>
      </form>
    </div></div>`;
  const f = document.getElementById('terminForm');
  const prepni = () => {
    const mes = f.typ.value === 'mesicni';
    document.getElementById('terminDenWrap').style.display = mes ? '' : 'none';
    document.getElementById('terminDatumWrap').style.display = mes ? 'none' : '';
    f.den.required = mes; f.datum.required = !mes;
  };
  f.typ.addEventListener('change', prepni); prepni();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = {
      nazev: f.nazev.value.trim(), typ: f.typ.value, predem: f.predem.value === '' ? 3 : +f.predem.value, poznamka: f.poznamka.value.trim(),
      den: f.typ.value === 'mesicni' ? Math.min(31, Math.max(1, +f.den.value || 1)) : undefined,
      datum: f.typ.value === 'jednorazovy' ? f.datum.value : undefined
    };
    const extra = f.extra.value.trim();
    const sPoznamkou = (zaznam) => {
      const due = terminDalsi(zaznam), poznamky = { ...(zaznam.poznamky || {}) };
      if (due) { if (extra) poznamky[due.slice(0, 7)] = extra; else delete poznamky[due.slice(0, 7)]; }
      return { ...zaznam, poznamky };
    };
    if (t.id) {
      const i = state.terminy.findIndex(x => x.id === t.id);
      if (i >= 0) { const stary = state.terminy[i]; state.terminy[i] = sPoznamkou({ ...stary, ...data, splneno: stary.splneno, hotovo: data.typ === 'jednorazovy' && data.datum === stary.datum ? stary.hotovo : false }); }
    } else state.terminy.push(sPoznamkou({ id: Date.now(), ...data, splneno: {} }));
    saveState(); renderSection('terminy');
  });
};

// ==========================================================
// DOVOLENÁ A NEMOC — volno se zapíše jednou za celé období, zástup si appka dosadí sama (viz ridicTrasyDen)
// ==========================================================
const VOLNO_DUVODY = {
  dovolena: { ik: '🌴', nazev: 'Dovolená', barva: '#10B981' },
  nemoc: { ik: '🤒', nazev: 'Nemoc', barva: '#EF4444' },
  jine: { ik: '📌', nazev: 'Jiné volno', barva: '#3B82F6' }
};
const volnoDruh = (n) => (VOLNO_DUVODY[n.duvod] ? n.duvod : 'jine');
const volnoDuvod = (n) => VOLNO_DUVODY[volnoDruh(n)];
const volnoRozsah = (n) => n.od === n.do ? formatDate(n.od) : `${datumKratce(n.od)} – ${formatDate(n.do)}`;
const dniText = (n) => `${n} ${czechDny(n)}`;
const jizdnichDnuText = (n) => `${n} ${n === 1 ? 'jízdní den' : n >= 2 && n <= 4 ? 'jízdní dny' : 'jízdních dnů'}`;
const trasyRidice = (jmeno) => PNS_ROUTES.filter(r => (state.pnsRouteConfig[r] || {}).stalyRidic === jmeno);

// Jízdní dny PNS v období od–do (včetně)
function jizdniDnyMezi(od, doo) {
  const out = [];
  for (let d = new Date(od + 'T00:00:00'), i = 0; i < 800; d = addDays(d, 1), i++) {
    const iso = toISO(d);
    if (!(iso <= doo)) break;
    if (isDrivingDay(iso)) out.push(iso);
  }
  return out;
}

// Dny, kdy kvůli tomuto volnu nemá trasa žádného řidiče: [{ route, dny: [...] }] (v rozmezí odIso–doIso)
function volnoBezRidice(n, odIso, doIso) {
  const dny = jizdniDnyMezi(n.od > odIso ? n.od : odIso, doIso && doIso < n.do ? doIso : n.do);
  return PNS_ROUTES.map(route => ({
    route,
    dny: dny.filter(iso => { const e = efektivniTrasaDen(route, iso); return !e.nejelo && !e.ridic && e.zastupZa === n.ridic; })
  })).filter(x => x.dny.length);
}

// Dny, kdy je v kalendáři Malé dopravy ručně zapsaný řidič, který má přitom volno
function volnoKolize(n, odIso) {
  return jizdniDnyMezi(n.od > odIso ? n.od : odIso, n.do).flatMap(iso =>
    Object.entries(denniVyjimky(iso)).filter(([, v]) => v && v.ridic === n.ridic && !v.nejelo).map(([route]) => ({ route, iso })));
}

// Co je potřeba dořešit v příštích dnech: trasy bez řidiče a ruční zápisy v kalendáři, které se tlučou s volnem
function volnoProblemy(dniDopredu) {
  const dnes = toISO(new Date()), konec = toISO(addDays(new Date(), dniDopredu));
  const out = [];
  (state.nepritomnosti || []).forEach(n => {
    if (n.do < dnes || n.od > konec) return;
    volnoBezRidice(n, dnes, konec).forEach(x => out.push({ n, route: x.route, iso: x.dny[0], pocet: x.dny.length, typ: 'bez' }));
    volnoKolize(n, dnes).filter(k => k.iso <= konec).forEach(k => out.push({ n, route: k.route, iso: k.iso, pocet: 1, typ: 'kolize' }));
  });
  return out.sort((a, b) => a.iso.localeCompare(b.iso) || a.route.localeCompare(b.route));
}

function aktualizujVolnoBadge() {
  const b = document.getElementById('volnoBadge');
  if (!b) return;
  const n = state.role === 'owner' ? new Set(volnoProblemy(14).map(p => p.n.id)).size : 0;
  b.hidden = n === 0; b.textContent = n;
}

// Štítky "trasa → zástup" u jednoho volna
function volnoStitky(n) {
  const dnes = toISO(new Date()), trasy = trasyRidice(n.ridic);
  if (!trasy.length) return '<span style="font-size:12px; color:var(--dim);">nemá stálou trasu PNS</span>';
  const bez = n.do >= dnes ? volnoBezRidice(n, dnes) : [];
  return trasy.map(route => {
    const z = (n.zastupy || {})[route] || '';
    const b = bez.find(x => x.route === route);
    if (b) return `<span class="badge warn" title="Dny bez řidiče: ${b.dny.map(datumKratce).join(' ')}">⚠ ${z ? `${route} → ${escH(z)} · ${dniText(b.dny.length)} bez řidiče` : `${route} bez zástupu`}</span>`;
    return z ? `<span class="badge info">${route} → ${escH(z)}</span>` : `<span style="font-size:12px; color:var(--dim);">trasa ${route}</span>`;
  }).join(' ');
}

// Jeden řádek volna (karta na hlavní stránce i seznam na stránce Dovolená a nemoc)
function volnoRadek(n) {
  const dnes = toISO(new Date()), d = volnoDuvod(n), zaDni = dnyDoData(n.od);
  const kdy = n.do < dnes ? '' : n.od <= dnes ? 'právě teď' : zaDni === 1 ? 'od zítřka' : `za ${dniText(zaDni)}`;
  return `
    <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap; padding:10px 12px; background:var(--card); border-radius:var(--radius-sm); margin-bottom:6px; border-left:3px solid ${d.barva};">
      <span style="font-size:18px;" title="${d.nazev}">${d.ik}</span>
      <div style="flex:1; min-width:200px; font-size:13px;">
        <b>${escH(n.ridic)}</b> <span style="color:var(--muted);">· ${d.nazev.toLowerCase()} · ${volnoRozsah(n)} · ${jizdnichDnuText(jizdniDnyMezi(n.od, n.do).length)}${kdy ? ' · ' + kdy : ''}</span>
        <div style="margin-top:5px; display:flex; gap:6px; flex-wrap:wrap;">${volnoStitky(n)}</div>
        ${n.poznamka ? `<div style="color:var(--dim); font-size:12px; margin-top:4px;">${escH(n.poznamka)}</div>` : ''}
      </div>
      <button class="btn btn-ghost btn-sm" onclick="openVolnoModal(${+n.id})">Upravit</button>
    </div>`;
}

// Karta na hlavní stránce majitele: kdo má volno teď a v příštích 14 dnech (jinak se neukazuje)
function renderVolnoKarta() {
  const dnes = toISO(new Date()), za14 = toISO(addDays(new Date(), 14));
  const seznam = (state.nepritomnosti || []).filter(n => n.do >= dnes && n.od <= za14).sort((a, b) => a.od.localeCompare(b.od) || a.ridic.localeCompare(b.ridic, 'cs'));
  if (!seznam.length) return '';
  return `
    <div class="card-panel" style="margin-bottom:20px; border-color:${volnoProblemy(14).length ? 'var(--amber)' : 'var(--border-c)'};" id="volnoKarta">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px;">
        <h3 style="margin:0;">🌴 Kdo má volno</h3>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-ghost btn-sm" onclick="document.querySelector('.nav-item[data-section=volno]').click()">Všechno volno</button>
          <button class="btn btn-primary btn-sm" onclick="openVolnoModal()">+ Zapsat volno</button>
        </div>
      </div>
      ${seznam.map(volnoRadek).join('')}
    </div>`;
}

// ---- stránka Dovolená a nemoc ----
function volnoMesicIso() { const d = new Date(); return toISO(new Date(d.getFullYear(), d.getMonth() + (window._volnoMesic || 0), 1)).slice(0, 7); }
window.volnoPosun = function (k) { window._volnoMesic = (window._volnoMesic || 0) + k; renderSection('volno'); };

// Kalendář volna za měsíc: řádek = řidič, sloupec = den
function renderVolnoKalendar() {
  const mesic = volnoMesicIso(), [y, m] = mesic.split('-').map(Number), pocet = new Date(y, m, 0).getDate(), dnes = toISO(new Date());
  const dny = Array.from({ length: pocet }, (_, i) => `${mesic}-${String(i + 1).padStart(2, '0')}`);
  const vMesici = (state.nepritomnosti || []).filter(n => n.od <= dny[pocet - 1] && n.do >= dny[0]);
  const jmena = [...new Set(vMesici.map(n => n.ridic))].sort((a, b) => a.localeCompare(b, 'cs'));
  const bunka = (jmeno, iso) => {
    const n = nepritomnost(jmeno, iso), jede = isDrivingDay(iso);
    const okraj = iso === dnes ? 'outline:2px solid var(--purple);' : '';
    if (!n) return `<td style="width:22px; height:22px; border-radius:4px; background:${jede ? 'var(--card-hover)' : 'var(--card)'}; ${okraj}"></td>`;
    const zast = Object.entries(n.zastupy || {}).filter(([, z]) => z).map(([t, z]) => `${t} → ${z}`).join(', ');
    return `<td onclick="openVolnoModal(${+n.id})" title="${hAttr(`${datumKratce(iso)} ${jmeno}: ${volnoDuvod(n).nazev.toLowerCase()}${zast ? ' (' + zast + ')' : ''}`)}" style="width:22px; height:22px; border-radius:4px; cursor:pointer; background:${volnoDuvod(n).barva}; opacity:${jede ? '1' : '0.35'}; ${okraj}"></td>`;
  };
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
        <button class="btn btn-ghost btn-sm" onclick="volnoPosun(-1)">← Předchozí</button>
        <h3 style="margin:0;">Kalendář volna — ${EON_MESICE[m - 1]} ${y}</h3>
        <button class="btn btn-ghost btn-sm" onclick="volnoPosun(1)">Další →</button>
      </div>
      ${jmena.length ? `
      <div style="overflow-x:auto;">
        <table style="border-collapse:separate; border-spacing:2px; font-size:11px;">
          <thead><tr><th style="text-align:left; padding-right:8px;">Řidič</th>${dny.map(iso => `<th style="font-weight:600; color:${isDrivingDay(iso) ? 'var(--muted)' : 'var(--dim)'}; text-align:center;">${+iso.slice(8)}</th>`).join('')}</tr></thead>
          <tbody>${jmena.map(j => `<tr><td style="white-space:nowrap; padding-right:8px; font-size:12.5px;">${escH(j)}</td>${dny.map(iso => bunka(j, iso)).join('')}</tr>`).join('')}</tbody>
        </table>
      </div>
      <div style="display:flex; gap:16px; flex-wrap:wrap; margin-top:10px; font-size:11.5px; color:var(--muted);">
        ${Object.values(VOLNO_DUVODY).map(d => `<span><span style="display:inline-block; width:10px; height:10px; border-radius:3px; background:${d.barva}; margin-right:5px;"></span>${d.nazev}</span>`).join('')}
        <span>Světlejší pole = den, kdy se PNS nejede. Klikem na barevné pole volno upravíš.</span>
      </div>` : '<div class="empty-state"><div class="empty-ic">🗓️</div>V tomto měsíci nemá nikdo zapsané volno.</div>'}
    </div>`;
}

// Kolik jízdních dnů má kdo za rok (dovolená / nemoc / jiné), včetně naplánovaných
function renderVolnoSouhrn(rok) {
  const od = `${rok}-01-01`, doo = `${rok}-12-31`, podle = {};
  (state.nepritomnosti || []).forEach(n => {
    if (n.do < od || n.od > doo) return;
    const o = podle[n.ridic] || (podle[n.ridic] = { dovolena: 0, nemoc: 0, jine: 0 });
    o[volnoDruh(n)] += jizdniDnyMezi(n.od > od ? n.od : od, n.do < doo ? n.do : doo).length;
  });
  const radky = Object.entries(podle).sort((a, b) => a[0].localeCompare(b[0], 'cs'));
  if (!radky.length) return '';
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <h3>Souhrn za rok ${rok}</h3>
      <p class="csub">Počet jízdních dnů PNS, včetně naplánovaných.</p>
      <table class="data-table">
        <thead><tr><th>Řidič</th>${Object.values(VOLNO_DUVODY).map(d => `<th style="text-align:right">${d.ik} ${d.nazev}</th>`).join('')}</tr></thead>
        <tbody>${radky.map(([j, o]) => `<tr><td><b>${escH(j)}</b></td>${Object.keys(VOLNO_DUVODY).map(k => `<td style="text-align:right">${o[k] || '—'}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;
}

function renderVolno() {
  const dnes = toISO(new Date());
  const vse = (state.nepritomnosti || []).slice().sort((a, b) => a.od.localeCompare(b.od) || a.ridic.localeCompare(b.ridic, 'cs'));
  const ted = vse.filter(n => n.do >= dnes), minule = vse.filter(n => n.do < dnes).reverse();
  const problemy = volnoProblemy(60);
  return `
    <div class="page-head">
      <div><h1>🌴 Dovolená a nemoc</h1><p>Zapiš volno jednou za celé období a vyber zástup. Appka ho na trasách dosadí sama — v přehledu dne, kalendáři Malé dopravy, uzávěrce i připomínkách.</p></div>
      <div class="page-actions"><button class="btn btn-primary" onclick="openVolnoModal()">+ Zapsat volno</button></div>
    </div>
    ${problemy.length ? `
    <div class="card-panel" style="margin-bottom:20px; border-color:var(--amber);">
      <h3>⚠️ Je potřeba dořešit</h3>
      <p class="csub">V příštích 60 dnech.</p>
      ${problemy.slice(0, 12).map(p => `
        <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap; padding:9px 12px; background:var(--card); border-radius:var(--radius-sm); margin-bottom:6px; font-size:13px;">
          <div style="flex:1; min-width:200px;">${p.typ === 'bez'
            ? `Trasa <b>${p.route}</b> od ${formatDate(p.iso)} nemá řidiče (${jizdnichDnuText(p.pocet)}) — ${escH(p.n.ridic)} má volno.`
            : `${formatDate(p.iso)}, trasa <b>${p.route}</b>: v kalendáři je ručně zapsáno ${escH(p.n.ridic)}, ale má volno.`}</div>
          ${p.typ === 'bez'
            ? `<button class="btn btn-primary btn-sm" onclick="openVolnoModal(${+p.n.id})">Doplnit zástup</button>`
            : `<button class="btn btn-ghost btn-sm" onclick="otevritDenMaleDopravy('${p.iso}')">Otevřít den</button>`}
        </div>`).join('')}
      ${problemy.length > 12 ? `<p class="csub" style="margin:0;">… a další (${problemy.length - 12}).</p>` : ''}
    </div>` : ''}
    <div class="card-panel" style="margin-bottom:20px;">
      <h3>Teď a nadcházející</h3>
      ${ted.length ? ted.map(volnoRadek).join('') : '<div class="empty-state"><div class="empty-ic">🌴</div>Nikdo nemá zapsané volno. Přidej ho tlačítkem „+ Zapsat volno".</div>'}
    </div>
    ${renderVolnoKalendar()}
    ${renderVolnoSouhrn(+volnoMesicIso().slice(0, 4))}
    ${minule.length ? `
    <details class="card-panel" style="margin-bottom:20px;">
      <summary style="cursor:pointer; font-weight:700;">Proběhlé volno (${minule.length})</summary>
      <div style="margin-top:12px;">${minule.slice(0, 30).map(volnoRadek).join('')}</div>
    </details>` : ''}`;
}
window.otevritDenMaleDopravy = function (iso) {
  document.querySelector('.nav-item[data-section="mala-doprava"]').click();
  openMalaDopravaDen(iso);
};

// ---- zadání a úprava volna ----
// Kontrola zadávaného volna: chyba (nedá se uložit) a upozornění do náhledu
function volnoKontrola(z, id) {
  const zpravy = [];
  if (!z.ridic || !z.od || !z.do) return { chyba: 'Vyber řidiče a termín.', dny: [], zpravy };
  if (z.do < z.od) return { chyba: 'Datum „Do" je dřív než „Od".', dny: [], zpravy };
  if (Math.round((new Date(z.do) - new Date(z.od)) / 86400000) >= 366) return { chyba: 'Nejvýš rok najednou — delší volno zapiš po částech.', dny: [], zpravy };
  const jine = (state.nepritomnosti || []).filter(x => x.id !== id);
  const prekryv = jine.find(x => x.ridic === z.ridic && x.od <= z.do && x.do >= z.od);
  if (prekryv) return { chyba: `${z.ridic} už má v tomhle termínu zapsáno: ${volnoDuvod(prekryv).nazev.toLowerCase()} ${volnoRozsah(prekryv)}. Uprav ten záznam.`, dny: [], zpravy };
  const dny = jizdniDnyMezi(z.od, z.do);
  trasyRidice(z.ridic).forEach(route => {
    const zastup = z.zastupy[route] || '';
    if (!zastup) { zpravy.push(['pozor', `Trasa ${route} je zatím bez zástupu (${jizdnichDnuText(dny.length)} bez řidiče). Zástup můžeš doplnit později.`]); return; }
    const volnych = dny.filter(iso => jine.some(x => x.ridic === zastup && x.od <= iso && iso <= x.do)).length;
    if (volnych) zpravy.push(['pozor', `${zastup} má z toho ${dniText(volnych)} taky volno — tehdy bude trasa ${route} bez řidiče.`]);
    const vlastni = trasyRidice(zastup);
    if (vlastni.length) zpravy.push(['info', `${zastup} má vlastní trasu ${vlastni.join(', ')}, v těch dnech pojede i ${route}.`]);
    const dalsi = [...new Set(jine.filter(x => x.od <= z.do && x.do >= z.od).flatMap(x => Object.entries(x.zastupy || {}).filter(([, kdo]) => kdo === zastup).map(([t]) => t)))];
    if (dalsi.length) zpravy.push(['info', `${zastup} v tom termínu zastupuje i na trase ${dalsi.join(', ')}.`]);
  });
  const rucne = dny.filter(iso => trasyRidice(z.ridic).some(route => { const kdo = (denniVyjimky(iso)[route] || {}).ridic; return kdo && kdo !== z.zastupy[route]; })).length;
  if (rucne) zpravy.push(['info', `V kalendáři Malé dopravy je na ${dniText(rucne)} ručně vybraný jiný řidič — ruční zápis má přednost.`]);
  const kolize = dny.flatMap(iso => Object.entries(denniVyjimky(iso)).filter(([, v]) => v && v.ridic === z.ridic).map(([t]) => `${t} (${datumKratce(iso)})`));
  if (kolize.length) zpravy.push(['pozor', `V kalendáři má ${z.ridic} ruční zápis na trase ${kolize.slice(0, 4).join(', ')}${kolize.length > 4 ? ' a dalších' : ''} — tam zůstane, dokud to neupravíš.`]);
  return { chyba: '', dny, zpravy };
}

window.openVolnoModal = function (id) {
  const stare = document.getElementById('volnoModal'); if (stare) stare.remove();
  const dnes = toISO(new Date());
  const puvodni = (state.nepritomnosti || []).find(x => x.id === id);
  const n = puvodni || { ridic: '', od: dnes, do: dnes, duvod: 'dovolena', zastupy: {}, poznamka: '' };
  const jmena = state.ridici.map(r => r.jmeno);
  if (n.ridic && !jmena.includes(n.ridic)) jmena.push(n.ridic);
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay open" id="volnoModal"><div class="modal" style="max-width:560px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
        <h2 style="margin-bottom:2px;">${puvodni ? 'Upravit volno' : '🌴 Zapsat volno'}</h2>
        <button type="button" class="btn btn-ghost btn-sm" data-zavrit>✕</button>
      </div>
      <p class="modal-sub">Jednou za celé období — zástup appka dosadí na trasy sama.</p>
      <form id="volnoForm">
        <div class="form-cols-2">
          <div class="form-row"><label>Řidič *</label><select name="ridic" required><option value="">— vyber —</option>${jmena.map(j => `<option value="${hAttr(j)}" ${j === n.ridic ? 'selected' : ''}>${escH(j)}</option>`).join('')}</select></div>
          <div class="form-row"><label>Druh *</label><select name="duvod">${Object.entries(VOLNO_DUVODY).map(([k, d]) => `<option value="${k}" ${k === volnoDruh(n) ? 'selected' : ''}>${d.ik} ${d.nazev}</option>`).join('')}</select></div>
        </div>
        <div class="form-cols-2">
          <div class="form-row"><label>Od *</label><input type="date" name="od" value="${escH(n.od)}" required></div>
          <div class="form-row"><label>Do (včetně) *</label><input type="date" name="do" value="${escH(n.do)}" required></div>
        </div>
        <div id="volnoZastupy"></div>
        <div class="form-row"><label>Poznámka (vidíš jen ty)</label><input type="text" name="poznamka" value="${hAttr(n.poznamka)}" placeholder="nepovinné"></div>
        <div id="volnoNahled" style="margin:12px 0 4px; padding:12px 14px; background:var(--card); border-radius:var(--radius-sm); border:1px solid var(--border-c); font-size:12.5px; color:var(--muted);"></div>
        <div class="modal-actions">
          ${puvodni ? '<button type="button" class="btn btn-danger" data-smazat style="margin-right:auto;">Smazat</button>' : ''}
          <button type="button" class="btn btn-ghost" data-zavrit>Zrušit</button>
          <button type="submit" class="btn btn-primary">${puvodni ? 'Uložit' : 'Zapsat volno'}</button>
        </div>
      </form>
    </div></div>`);
  const overlay = document.getElementById('volnoModal'), f = document.getElementById('volnoForm');
  const pole = (jmeno) => f.elements[jmeno];
  const vybrane = { ...(n.zastupy || {}) };   // zástupy zvolené ve formuláři (drží se i při změně termínu)

  const zaznamZFormulare = () => {
    const zastupy = puvodni && puvodni.ridic === pole('ridic').value ? { ...(puvodni.zastupy || {}) } : {};
    trasyRidice(pole('ridic').value).forEach(t => { zastupy[t] = vybrane[t] || ''; });
    return { ridic: pole('ridic').value, od: pole('od').value, do: pole('do').value, duvod: pole('duvod').value, zastupy, poznamka: pole('poznamka').value.trim() };
  };
  const vykresliNahled = () => {
    const z = zaznamZFormulare(), box = document.getElementById('volnoNahled'), k = volnoKontrola(z, id);
    if (k.chyba) { box.innerHTML = `<span style="color:${z.ridic ? 'var(--red)' : 'var(--muted)'};">${escH(k.chyba)}</span>`; return; }
    box.innerHTML = `<div style="color:var(--ice);">📅 <b>${jizdnichDnuText(k.dny.length)}</b> (${volnoRozsah(z)})</div>`
      + k.zpravy.map(([typ, text]) => `<div style="margin-top:5px; color:${typ === 'pozor' ? 'var(--amber)' : 'var(--muted)'};">${typ === 'pozor' ? '⚠' : 'ℹ️'} ${escH(text)}</div>`).join('');
  };
  const vykresliZastupy = () => {
    const ridic = pole('ridic').value, box = document.getElementById('volnoZastupy'), trasy = ridic ? trasyRidice(ridic) : [];
    if (!ridic) box.innerHTML = '';
    else if (!trasy.length) box.innerHTML = `<p style="font-size:12.5px; color:var(--muted); margin-bottom:12px;">${escH(ridic)} nemá stálou trasu PNS — zástup se nevybírá.</p>`;
    else {
      const dny = jizdniDnyMezi(pole('od').value, pole('do').value);
      box.innerHTML = trasy.map(route => `
        <div class="form-row"><label>Zástup na trase ${route}</label>
          <select data-trasa="${route}">
            <option value="">— bez zástupu (zatím) —</option>
            ${state.ridici.filter(r => r.jmeno !== ridic).map(r => {
              const vlastni = trasyRidice(r.jmeno), maVolno = dny.some(iso => (state.nepritomnosti || []).some(x => x.id !== id && x.ridic === r.jmeno && x.od <= iso && iso <= x.do));
              return `<option value="${hAttr(r.jmeno)}" ${vybrane[route] === r.jmeno ? 'selected' : ''}>${escH(r.jmeno)}${vlastni.length ? ` (trasa ${vlastni.join(', ')})` : ''}${maVolno ? ' — má volno' : ''}</option>`;
            }).join('')}
          </select>
        </div>`).join('');
      box.querySelectorAll('select[data-trasa]').forEach(s => s.addEventListener('change', () => { vybrane[s.dataset.trasa] = s.value; vykresliNahled(); }));
    }
    vykresliNahled();
  };

  overlay.querySelectorAll('[data-zavrit]').forEach(b => b.addEventListener('click', () => overlay.remove()));
  pole('ridic').addEventListener('change', vykresliZastupy);
  pole('od').addEventListener('change', () => { if (pole('do').value < pole('od').value) pole('do').value = pole('od').value; vykresliZastupy(); });
  pole('do').addEventListener('change', vykresliZastupy);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const z = zaznamZFormulare(), k = volnoKontrola(z, id);
    if (k.chyba) { alert(k.chyba); return; }
    const zaznam = { id: puvodni ? puvodni.id : Date.now(), ...z };
    if (puvodni) state.nepritomnosti = state.nepritomnosti.map(x => x.id === puvodni.id ? zaznam : x);
    else state.nepritomnosti.push(zaznam);
    saveState(); overlay.remove(); renderSection(aktualniSekceNazev('volno'));
  });
  const smazat = overlay.querySelector('[data-smazat]');
  if (smazat) smazat.addEventListener('click', () => {
    if (!confirm(`Smazat volno — ${puvodni.ridic} (${volnoRozsah(puvodni)})? Na trasách pak zase pojede stálý řidič.`)) return;
    state.nepritomnosti = state.nepritomnosti.filter(x => x.id !== puvodni.id);
    saveState(); overlay.remove(); renderSection(aktualniSekceNazev('volno'));
  });
  vykresliZastupy();
};

// ---- řidič a vedoucí dopravy: vlastní volno a zástupy posílá server (sync.me.volno / sync.me.zastupy, bez důvodu a poznámky) ----
const mojeVolno = () => (sync.me && sync.me.volno) || [];
const mojeZastupy = () => (sync.me && sync.me.zastupy) || [];
const zastupPro = (route, iso) => mojeZastupy().find(z => String(z.trasa) === String(route) && z.od <= iso && iso <= z.do);
// Trasy, které má přihlášený řidič v daný den na starost: vlastní (když nemá volno) a ty, na kterých zastupuje
function mojeTrasyDen(iso) {
  const vlastni = ((sync.me && sync.me.mojeTrasy) || []).map(String);
  const volno = mojeVolno().some(v => v.od <= iso && iso <= v.do);
  const zastup = mojeZastupy().filter(z => z.od <= iso && iso <= z.do && (!volno || z.rucne)).map(z => String(z.trasa));
  return [...new Set([...(volno ? [] : vlastni), ...zastup])];
}
// Zástupy zapsané po dnech (z kalendáře) spojí v souvislé období
function spojZastupy(seznam) {
  const out = [];
  seznam.slice().sort((a, b) => String(a.trasa).localeCompare(String(b.trasa)) || a.od.localeCompare(b.od)).forEach(z => {
    const p = out[out.length - 1];
    if (p && p.trasa === z.trasa && p.za === z.za && jizdniDnyMezi(toISO(addDays(new Date(p.do + 'T00:00:00'), 1)), z.od).length <= 1) { if (z.do > p.do) p.do = z.do; return; }
    out.push({ ...z });
  });
  return out.sort((a, b) => a.od.localeCompare(b.od));
}
function renderMojeVolnoKarta() {
  const dnes = toISO(new Date());
  const zastupy = spojZastupy(mojeZastupy().filter(z => z.do >= dnes));
  const volno = mojeVolno().filter(v => v.do >= dnes).sort((a, b) => a.od.localeCompare(b.od));
  if (!zastupy.length && !volno.length) return '';
  const radek = (html) => `<div style="padding:9px 12px; background:var(--card); border-radius:var(--radius-sm); margin-bottom:6px; font-size:13.5px;">${html}</div>`;
  return `
    <div class="card-panel" style="margin-bottom:20px; border-color:var(--purple-light);">
      <h3>🤝 Zástupy a volno</h3>
      ${zastupy.map(z => radek(`🤝 Zastupuješ na trase <b>${escH(z.trasa)}</b>${z.za ? ` (za ${escH(z.za)})` : ''} · ${volnoRozsah(z)}`)).join('')}
      ${volno.map(v => radek(`🌴 Máš zapsané volno ${volnoRozsah(v)}`)).join('')}
      ${zastupy.length ? '<p class="csub" style="margin:8px 0 0;">Km za zástup zapiš přes „📣 Km / objížďka" a vyber tu trasu.</p>' : ''}
    </div>`;
}

// ==========================================================
// BUSINESS KARTA (dashboard majitele) — cashflow a ziskovost za kalendářní měsíc, průběžně
// Příjmy a náklady po částech byznysu: velká doprava CZ / EU (z financí jízd), malá doprava PNS (z nastavení tras),
// Eon (dny × sazba) a fixní náklady vozidel. Mzdy se nepřičítají zvlášť (jsou v odměnách tras a v nákladech jízd).
// ==========================================================
window._bizMode = window._bizMode || 'todate';
function bizMesic() { return window._bizMesic || toISO(new Date()).slice(0, 7); }
window.bizNastav = function(co, hodnota) {
  window['_biz' + co] = hodnota;
  const el = document.getElementById('bizKarta');
  if (el) el.outerHTML = renderBusinessKarta();
};

function businessData(mesic, doDneska) {
  const [y, m] = mesic.split('-').map(Number);
  const dnesIso = toISO(new Date());
  const orez = doDneska && mesic === dnesIso.slice(0, 7);
  const cut = orez ? dnesIso : '9999-12-31';
  const dniVMesici = new Date(y, m, 0).getDate();

  // malá doprava PNS
  let pnsP = 0, pnsN = 0;
  prehledJizdniDny(mesic).filter(iso => iso <= cut).forEach(iso => {
    pnsP += vypocetPrijemDne(iso);
    pnsN += vypocetOdhadNakladuDne(iso);
    const rec = state.malaDoprava[iso];
    if (rec) pnsN += (+rec.nakladyRidic || 0) + (+rec.nakladyAuto || 0) + (+rec.nakladyOstatni || 0);
  });
  const trasBezCeny = PNS_ROUTES.filter(r => {
    const c = state.pnsRouteConfig[r] || {};
    return (c.cenovyModel === 'pausal' ? +c.pausalZaDen : (+c.cenaZaKm) * (+c.kmZaDen)) <= 0;
  }).length;

  // Eon
  const eonDnu = Object.keys(eonDnyMesice(y, m - 1)).filter(k => k <= cut).length;

  // velká doprava (jízdy s financemi)
  const velka = { cz: { p: 0, n: 0 }, eu: { p: 0, n: 0 } };
  let bezFinanci = 0;
  state.jizdy.filter(j => String(j.datum || '').startsWith(mesic) && j.datum <= cut).forEach(j => {
    const t = (j.typ || 'cz') === 'eu' ? 'eu' : 'cz';
    if (!j.financni) { bezFinanci++; return; }
    velka[t].p += +j.financni.fakturovano || 0;
    velka[t].n += nakladyJizdy(j.financni);
  });

  // fixní náklady vozidel (u běžícího měsíce poměrně podle uplynulých dní)
  const podil = orez ? (+dnesIso.slice(8)) / dniVMesici : 1;
  const fixni = state.vozidla.reduce((s, v) => s + (+v.fixniMesicne || 0), 0) * podil;

  const tank = state.tankovani.filter(t => String(t.datum || '').startsWith(mesic) && t.datum <= cut);
  const radky = [
    { n: '🚚 Velká doprava CZ', p: velka.cz.p, c: velka.cz.n },
    { n: '🌍 Velká doprava EU', p: velka.eu.p, c: velka.eu.n },
    { n: '📰 Malá doprava PNS', p: pnsP, c: pnsN },
    { n: '🚐 Trasa Eon', p: eonDnu * EON_PRIJEM_ZA_DEN, c: eonDnu * EON_KC_ZA_DEN },
    { n: '🔧 Fixní náklady vozidel', p: 0, c: fixni }
  ];
  const prijmy = radky.reduce((s, r) => s + r.p, 0), naklady = radky.reduce((s, r) => s + r.c, 0);
  return { radky, prijmy, naklady, zisk: prijmy - naklady, orez, bezFinanci, trasBezCeny, phmLitry: tank.reduce((s, t) => s + (+t.litry || 0), 0), phmKc: tank.reduce((s, t) => s + (+t.cenaCelkem || 0), 0) };
}

// Sloupcový graf v SVG: kategorie na ose X, víc sérií vedle sebe, osa Y s "hezkými" hodnotami, základna u nuly (záporné sloupce jdou dolů)
function svgSloupce({ kategorie, serie, w = 360, h = 190 }) {
  const lev = 38, pra = 8, hor = 22, dol = 22;
  const vsechny = serie.flatMap(s => s.hodnoty);
  let max = Math.max(0, ...vsechny), min = Math.min(0, ...vsechny);
  if (max === 0 && min === 0) max = 1;
  const krok = (() => { const hrub = (max - min) / 4, p = Math.pow(10, Math.floor(Math.log10(hrub))), n = hrub / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; })();
  const horni = Math.ceil(max / krok) * krok, spodni = Math.floor(min / krok) * krok;
  const rozsah = horni - spodni || 1;
  const y = (v) => hor + (horni - v) / rozsah * (h - hor - dol);
  const fmt = (v) => Math.abs(v) >= 1000000 ? (v / 1000000).toLocaleString('cs-CZ', { maximumFractionDigits: 1 }) + ' mil.' : Math.abs(v) >= 1000 ? Math.round(v / 1000).toLocaleString('cs-CZ') + ' tis.' : String(Math.round(v));
  let mrizka = '';
  for (let v = spodni; v <= horni + krok / 2; v += krok) {
    mrizka += `<line x1="${lev}" x2="${w - pra}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--border-c);" stroke-width="${v === 0 ? 1.4 : 0.6}" ${v === 0 ? '' : 'stroke-dasharray="3 3"'}/>
      <text x="${lev - 5}" y="${y(v) + 3.5}" text-anchor="end" font-size="9.5" style="fill:var(--muted);">${fmt(v)}</text>`;
  }
  const sirkaSkup = (w - lev - pra) / kategorie.length, mezera = Math.min(14, sirkaSkup * 0.22);
  const sirkaBar = Math.min(26, (sirkaSkup - mezera) / serie.length);
  let sloupce = '', popisky = '';
  kategorie.forEach((k, i) => {
    const x0 = lev + i * sirkaSkup + (sirkaSkup - sirkaBar * serie.length) / 2;
    serie.forEach((s, j) => {
      const v = s.hodnoty[i] || 0, yy = y(Math.max(v, 0)), hh = Math.max(Math.abs(y(v) - y(0)), v ? 1 : 0);
      sloupce += `<rect x="${x0 + j * sirkaBar + 1}" y="${v >= 0 ? yy : y(0)}" width="${sirkaBar - 2}" height="${hh}" rx="2.5" style="fill:${s.barva};"><title>${k} — ${s.nazev}: ${Math.round(v).toLocaleString('cs-CZ')} Kč</title></rect>`;
    });
    popisky += `<text x="${lev + i * sirkaSkup + sirkaSkup / 2}" y="${h - 7}" text-anchor="middle" font-size="9.5" style="fill:var(--muted);">${k}</text>`;
  });
  const legenda = serie.map((s, j) => `<g transform="translate(${lev + j * 74}, 4)"><rect width="9" height="9" rx="2" style="fill:${s.barva};"/><text x="13" y="8.5" font-size="9.5" style="fill:var(--muted);">${s.nazev}</text></g>`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%; height:auto; display:block;" role="img">${legenda}${mrizka}${sloupce}${popisky}</svg>`;
}

function bizTrend(doDneska) {
  const now = new Date(), kat = [], p = [], n = [], z = [];
  const nazvy = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const b = businessData(ym, doDneska);
    kat.push(nazvy[d.getMonth()]); p.push(b.prijmy); n.push(b.naklady); z.push(b.zisk);
  }
  return { kat, p, n, z };
}

function renderBusinessKarta() {
  const mesic = bizMesic();
  const jeAktualni = mesic === toISO(new Date()).slice(0, 7);
  const doDneska = window._bizMode === 'todate';
  const d = businessData(mesic, doDneska);
  const kc = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
  const bar = (n) => `<b style="color:${n >= 0 ? 'var(--green)' : 'var(--red)'};">${kc(n)}</b>`;
  const marze = d.prijmy > 0 ? (d.zisk / d.prijmy * 100).toFixed(1) : '0.0';
  const tlacitko = (k, t) => `<button class="btn ${window._bizMode === k ? 'btn-primary' : 'btn-ghost'} btn-sm" style="padding:3px 10px;" onclick="bizNastav('Mode', '${k}')">${t}</button>`;
  const kratke = ['Velká CZ', 'Velká EU', 'PNS', 'Eon', 'Fixní'];
  const cPrijmy = '#0E9468', cNaklady = '#D9534F', cZisk = '#5B52D6';
  const graf1 = svgSloupce({ kategorie: kratke, serie: [{ nazev: 'Příjmy', barva: cPrijmy, hodnoty: d.radky.map(r => r.p) }, { nazev: 'Náklady', barva: cNaklady, hodnoty: d.radky.map(r => r.c) }] });
  const t = bizTrend(doDneska);
  const graf2 = svgSloupce({ kategorie: t.kat, serie: [{ nazev: 'Příjmy', barva: cPrijmy, hodnoty: t.p }, { nazev: 'Náklady', barva: cNaklady, hodnoty: t.n }, { nazev: 'Zisk', barva: cZisk, hodnoty: t.z }] });
  const mini = (l, v, barva) => `<div style="flex:1; min-width:0;"><div style="font-size:10.5px; color:var(--muted); text-transform:uppercase; letter-spacing:.6px; white-space:nowrap;">${l}</div><div style="font-size:18px; font-weight:800; color:${barva || 'var(--white)'}; white-space:nowrap;">${v}</div></div>`;
  const nadpisGrafu = (x) => `<div style="font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:.6px; margin-bottom:2px;">${x}</div>`;
  const varovani = [
    d.bezFinanci ? `⚠ ${d.bezFinanci} jízd velké dopravy bez financí` : '',
    d.trasBezCeny ? `⚠ ${d.trasBezCeny} tras PNS bez ceny` : '',
    d.phmKc ? `⛽ natankováno ${Math.round(d.phmLitry).toLocaleString('cs-CZ')} l / ${kc(d.phmKc)} (informativně)` : ''
  ].filter(Boolean).join(' · ');
  return `
    <div class="card-panel" style="margin-bottom:16px; border-color:var(--purple-light); padding:14px 18px;" id="bizKarta">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
        <h3 style="margin:0; font-size:15px;" title="${jeAktualni && doDneska ? 'Stav k dnešku' : jeAktualni ? 'Odhad za celý měsíc' : 'Celý uplynulý měsíc'}">💼 Business — cashflow a ziskovost</h3>
        <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
          ${jeAktualni ? tlacitko('todate', 'Do dneška') + tlacitko('full', 'Celý měsíc') : ''}
          <select onchange="bizNastav('Mesic', this.value)" style="max-width:170px; padding:3px 8px; font-size:12.5px;">
            ${mesiceOptions(mesic)}
          </select>
        </div>
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:18px; align-items:start;">
        <div>
          <div style="display:flex; gap:12px; margin-bottom:8px;">
            ${mini('Příjmy', kc(d.prijmy), 'var(--green)')}${mini('Náklady', kc(d.naklady))}${mini('Zisk · ' + marze.replace('.', ',') + ' %', kc(d.zisk), d.zisk >= 0 ? 'var(--green)' : 'var(--red)')}
          </div>
          <div style="overflow-x:auto;"><table class="data-table" style="font-size:12.5px; white-space:nowrap;">
            <thead><tr><th style="padding:5px 8px;">Část provozu</th><th style="text-align:right; padding:5px 8px;">Příjmy</th><th style="text-align:right; padding:5px 8px;">Náklady</th><th style="text-align:right; padding:5px 8px;">Zisk</th></tr></thead>
            <tbody>
              ${d.radky.map((r, i) => `<tr><td style="padding:4px 8px;">${['🚚 Velká CZ', '🌍 Velká EU', '📰 PNS', '🚐 Eon', '🔧 Fixní'][i]}</td><td style="text-align:right; padding:4px 8px;">${r.p ? kc(r.p) : '—'}</td><td style="text-align:right; padding:4px 8px;">${r.c ? kc(r.c) : '—'}</td><td style="text-align:right; padding:4px 8px;">${r.p || r.c ? bar(r.p - r.c) : '—'}</td></tr>`).join('')}
            </tbody>
          </table></div>
        </div>
        <div>${nadpisGrafu('Příjmy a náklady podle části')}${graf1}</div>
        <div>${nadpisGrafu('Posledních 6 měsíců')}${graf2}</div>
      </div>
      ${varovani ? `<div style="font-size:11.5px; color:var(--muted); margin-top:8px;">${varovani}</div>` : ''}
    </div>`;
}

function kmPoslednich6Mesicu(jizdy) {
  const mesice = ['Led','Úno','Bře','Dub','Kvě','Čvn','Čvc','Srp','Zář','Říj','Lis','Pro'];
  const now = new Date();
  const result = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear(), m = d.getMonth();
    const km = jizdy.filter(j => {
      const jd = new Date(j.datum);
      return jd.getFullYear() === y && jd.getMonth() === m;
    }).reduce((s,j) => s + (+j.km||0), 0);
    result.push({ label: mesice[m], km });
  }
  return result;
}

function zakazkaKarta(z) {
  const colors = { 'Naplánováno': 'var(--amber)', 'Probíhá': 'var(--cyan)', 'Dokončeno': 'var(--green)', 'Zrušeno': 'var(--red)' };
  const bgs = { 'Naplánováno': 'rgba(245,158,11,0.1)', 'Probíhá': 'rgba(34,211,238,0.1)', 'Dokončeno': 'rgba(16,185,129,0.1)', 'Zrušeno': 'rgba(239,68,68,0.1)' };
  const col = colors[z.stav] || 'var(--muted)';
  const bg = bgs[z.stav] || 'var(--card)';
  return `
    <div style="background:${bg}; border:1px solid ${col}; border-radius:12px; padding:16px 18px; min-width:220px; flex:1;">
      <div style="font-size:11px; font-weight:700; color:${col}; letter-spacing:1px; margin-bottom:6px;">${escH(z.stav.toUpperCase())}</div>
      <div style="font-weight:700; font-size:15px; color:var(--white); margin-bottom:4px;">${escH(z.klient)}</div>
      <div style="font-size:12.5px; color:var(--muted); margin-bottom:8px;">${escH(z.trasa)}</div>
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <span style="font-size:12px; color:var(--dim);">${formatDate(z.datum)}</span>
        <span style="font-size:14px; font-weight:700; color:var(--white);">${(+z.cena||0).toLocaleString('cs-CZ')} Kč</span>
      </div>
    </div>
  `;
}

// Zařazení řidiče: kde teď jezdí (malá a/nebo velká doprava). Řidiči se na autech střídají a různé dny jezdí
// různé dopravy, proto si to řidič (vedoucí dopravy) přepíná sám; majitel to mění v Řidičích.
function renderMojeZarazeni() {
  const ja = state.ridici.find(r => String(r.id) === String(state.driverId)) || {};
  const stylL = 'display:flex; align-items:center; gap:8px; font-size:14px; cursor:pointer;';
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <h3>🔀 Moje zařazení</h3>
      <p class="csub">Zaškrtni, kde teď jezdíš. Jarda to vidí v přehledu řidičů. Změnit to můžeš kdykoli, třeba když se vystřídáš na jiném autě.</p>
      <div style="display:flex; gap:26px; flex-wrap:wrap; align-items:center;">
        <label style="${stylL}"><input type="checkbox" id="zarMala" ${ja.malaDoprava ? 'checked' : ''} style="width:18px;height:18px;"> 📰 Malá doprava (PNS)</label>
        <label style="${stylL}"><input type="checkbox" id="zarVelka" ${ja.velkaDoprava ? 'checked' : ''} style="width:18px;height:18px;"> 🚛 Velká doprava</label>
        <span id="zarStav" style="font-size:12px; color:var(--muted);"></span>
      </div>
    </div>`;
}
function bindMojeZarazeni() {
  const mala = document.getElementById('zarMala'), velka = document.getElementById('zarVelka');
  if (!mala || !velka) return;
  const stav = document.getElementById('zarStav');
  const uloz = async () => {
    stav.textContent = 'Ukládám…';
    try {
      await api('/api/profil', { method: 'POST', body: { malaDoprava: mala.checked, velkaDoprava: velka.checked } });
      stav.textContent = 'Uloženo ✓';
      synchronizuj();   // stáhne upravený záznam; lokálně ho neměníme, ať se nerozejde se serverem
    } catch (e) {
      const ja = state.ridici.find(r => String(r.id) === String(state.driverId)) || {};
      mala.checked = !!ja.malaDoprava; velka.checked = !!ja.velkaDoprava;
      stav.textContent = 'Nepodařilo se uložit: ' + (e.message || 'zkus to znovu');
    }
  };
  mala.addEventListener('change', uloz);
  velka.addEventListener('change', uloz);
}

// Karta "Malá doprava dnes" — kdo dnes jede kterou trasu (podle stálého řidiče a výjimek)
function renderDnesekMalaDoprava() {
  const todayIso = toISO(new Date());
  let body;
  if (!isDrivingDay(todayIso)) {
    const duvod = dnyNejedeDuvod(todayIso);
    body = `<p class="csub" style="margin-bottom:0;">Dnes se nejede — ${duvod}.</p>`;
  } else {
    const podleRidice = {};
    const bezRidice = [];
    PNS_ROUTES.forEach(route => {
      const eff = efektivniTrasaDen(route, todayIso);
      if (eff.nejelo) return;
      if (eff.ridic) podleRidice[eff.ridic] = (podleRidice[eff.ridic]||0) + 1;
      else bezRidice.push(route);
    });
    const radky = Object.entries(podleRidice).map(([r,c]) => `
      <div style="display:flex; justify-content:space-between; padding:4px 0; font-size:13px;">
        <span>👷 ${escH(r)}</span><span style="color:var(--muted);">${c} ${czechTras(c)}</span>
      </div>`).join('') || `<p style="font-size:12.5px; color:var(--dim); font-style:italic;">Žádné trase není přiřazen stálý řidič.</p>`;
    const bezRidiceHtml = bezRidice.length ? `
      <div style="margin-top:10px; padding:8px 10px; background:rgba(245,158,11,0.12); border-radius:8px; color:var(--amber); font-size:12.5px;">
        ⚠️ Bez řidiče: ${bezRidice.join(', ')}
      </div>` : '';
    body = `<p class="csub">Dnes se jede, ${PNS_ROUTES.length} tras.</p>${radky}${bezRidiceHtml}`;
  }
  return `
    <div class="card-panel" style="margin-bottom:20px; cursor:pointer;" id="dnesMalaDopravaCard">
      <h3>📰 Malá doprava dnes</h3>
      ${body}
    </div>
  `;
}

// ==========================================================
// HLÁŠENÍ OBJÍŽĎEK — řidič nahlásí km navíc na své trase, appka je rovnou
// zapíše majiteli do Malé dopravy (viz api/sync.js → aplikujHlaseniObjizdky)
// ==========================================================

// Karta pro majitele: poslední hlášení od řidičů, klikem se otevře ten den v Malé dopravě
function renderHlaseniObjizdekOwnerCard() {
  const seznam = state.hlaseniObjizdek.slice(0, 8);
  const nepectenych = state.hlaseniObjizdek.filter(h => h.stav !== 'precteno').length;
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <h3 style="margin-bottom:0;">📣 Hlášení objížděk od řidičů</h3>
        ${nepectenych > 0 ? `<span class="badge warn">${nepectenych} ${nepectenych===1?'nové':'nových'}</span>` : ''}
      </div>
      <p class="csub">Km navíc, které řidič nahlásí, se rovnou zapíšou do Malé dopravy u dané trasy a dne.</p>
      ${seznam.length ? seznam.map(h => `
        <div style="display:flex; align-items:center; gap:12px; padding:10px 12px; background:var(--card); border-radius:var(--radius-sm); margin-bottom:8px; border-left:3px solid ${h.stav!=='precteno'?'var(--amber)':'var(--border-c)'}; cursor:pointer;" onclick="otevritHlaseniVMaleDoprave(${+h.id})">
          <span style="font-size:18px;">🛣️</span>
          <div style="flex:1; font-size:13px;">
            <b>${escH(h.driverName)}</b> — trasa ${escH(h.trasa)}, ${hlaseniKmText(h)} · ${formatDate(h.datum)}
            ${h.poznamka ? `<div style="color:var(--muted); font-size:12px; margin-top:2px;">${escH(h.poznamka)}</div>` : ''}
          </div>
          <span class="badge ${h.stav==='precteno'?'ok':'warn'}">${h.stav==='precteno'?'Přečteno':'Nové'}</span>
        </div>
      `).join('') : `<div class="empty-state"><div class="empty-ic">📣</div>Zatím žádná hlášení.</div>`}
    </div>
  `;
}

// Karta pro řidiče: co sám nahlásil a jestli to majitel už viděl
function renderHlaseniObjizdekDriverCard() {
  const seznam = state.hlaseniObjizdek.slice(0, 8);
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <h3>🛣️ Moje hlášení objížděk</h3>
      <p class="csub">Km navíc na tvé trase se po odeslání hned zapíšou majiteli do Malé dopravy.</p>
      ${seznam.length ? `
      <table class="data-table">
        <thead><tr><th>Datum</th><th>Trasa</th><th style="text-align:right">Km</th><th>Poznámka</th><th></th></tr></thead>
        <tbody>
          ${seznam.map(h => `
            <tr>
              <td>${formatDate(h.datum)}</td><td>${escH(h.trasa)}</td>
              <td style="text-align:right">${hlaseniKmText(h)}</td>
              <td style="color:var(--muted); font-size:12.5px;">${escH(h.poznamka||'—')}</td>
              <td><span class="badge ${h.stav==='precteno'?'ok':'warn'}">${h.stav==='precteno'?'Majitel viděl':'Odesláno'}</span></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      ` : `<div class="empty-state"><div class="empty-ic">🛣️</div>Zatím jsi nic nenahlásil.</div>`}
    </div>
  `;
}

// Klik na hlášení v dashboardu majitele: otevře ten den v Malé dopravě a hlášení označí za přečtené
window.otevritHlaseniVMaleDoprave = function(id) {
  const h = state.hlaseniObjizdek.find(x => x.id === id);
  if (!h) return;
  if (h.stav !== 'precteno') { h.stav = 'precteno'; saveState(); }
  if (state.role !== 'owner') { renderSection('dashboard'); return; }   // Malou dopravu (ceny, náklady) otevírá jen majitel
  document.querySelector('.nav-item[data-section="mala-doprava"]').click();
  openMalaDopravaDen(h.datum);
};

// Formulář pro řidiče — nahlásit km navíc na jeho trase. Vkládá se dynamicky (ne jako součást
// vykresleného dashboardu), ať má vždy čerstvý seznam tras ze serveru (sync.me.mojeTrasy).
window.openObjizdkaHlaseniModal = function(predvyplneneDatum) {
  const stare = document.getElementById('objizdkaHlaseniModal'); if (stare) stare.remove();
  const jeDispecer = state.role === 'dispecer';
  const trasy = (sync.me && sync.me.mojeTrasy) || [];
  const dnes = (typeof predvyplneneDatum === 'string' && predvyplneneDatum) || toISO(new Date());
  // Vedoucí dopravy může nahlásit objížďku i za jiného řidiče — pak si vybere trasu ze všech tras PNS,
  // ne jen ze svých vlastních (appka stejně ověří na serveru, že se trasa s vybraným řidičem shoduje).
  const zastupy = jeDispecer ? [] : mojeZastupy();
  // Řidič, který zastupuje: trasy pro zvolený den (co má ten den na starost), pak jeho vlastní
  const nabidkaTras = (iso) => {
    let seznam = [...new Set([...mojeTrasyDen(iso), ...trasy.map(String)])];
    if (!seznam.length) seznam = [...new Set(zastupy.map(z => String(z.trasa)))];
    return seznam.map(t => { const z = zastupPro(t, iso); return `<option value="${escH(t)}">${escH(t)}${z && z.za ? ` — zástup za ${escH(z.za)}` : ''}</option>`; }).join('');
  };
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay open" id="objizdkaHlaseniModal"><div class="modal">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px;">
        <h2 style="margin-bottom:2px;">🛣️ Nahlásit km / objížďku</h2>
        <button class="btn btn-ghost btn-sm" onclick="document.getElementById('objizdkaHlaseniModal').remove()">✕</button>
      </div>
      <p class="modal-sub">Zadej stav tachometru při výjezdu a příjezdu — appka spočítá najeté km za den a případnou objížďku oproti plánu trasy. Nebo jen zapiš km navíc. Vše se rovnou zapíše majiteli do Malé dopravy.</p>
      ${!jeDispecer && trasy.length === 0 && !zastupy.length ? `
        <p style="font-size:13px; color:var(--amber);">Zatím ti nevidím žádnou přiřazenou trasu PNS — zkus to za chvíli znovu, nebo to řekni majiteli.</p>
        <div class="modal-actions"><button type="button" class="btn btn-ghost" onclick="document.getElementById('objizdkaHlaseniModal').remove()">Zavřít</button></div>
      ` : `
      <form id="objizdkaHlaseniForm">
        ${jeDispecer ? `
        <div class="form-row"><label>Řidič *</label>
          <select name="ridic" required>${ridiciProVyber().map(r => `<option value="${escH(r.id)}" ${String(r.id)===String(state.driverId)?'selected':''}>${escH(r.jmeno)}</option>`).join('')}</select>
        </div>
        <div class="form-row"><label>Trasa *</label>
          <select name="trasa" required>${PNS_ROUTES.map(t => `<option value="${t}" ${trasy[0]===t?'selected':''}>${t}</option>`).join('')}</select>
        </div>` : zastupy.length ? `
        <div class="form-row"><label>Trasa *</label>
          <select name="trasa" required>${nabidkaTras(dnes)}</select>
        </div>` : trasy.length > 1 ? `
        <div class="form-row"><label>Trasa *</label>
          <select name="trasa" required>${trasy.map(t => `<option value="${escH(t)}">${escH(t)}</option>`).join('')}</select>
        </div>` : `
        <input type="hidden" name="trasa" value="${escH(trasy[0])}">
        <p style="font-size:12.5px; color:var(--muted); margin-bottom:10px;">Trasa: <b>${escH(trasy[0])}</b></p>`}
        <div class="form-row"><label>Vozidlo</label>
          <select name="vozidlo">${(() => {
            const mot = state.vozidla.filter(v => !jeNemotorove(v.typ));
            const vychozi = mot.find(v => String(v.ridicId) === String(state.driverId));
            return '<option value="">— nevím / jiné —</option>' + mot.map(v => `<option value="${escH(v.spz)}" ${vychozi && vychozi.id === v.id ? 'selected' : ''}>${escH(v.spz)} — ${escH(v.znacka)}</option>`).join('');
          })()}</select>
        </div>
        <div class="form-cols-2">
          <div class="form-row"><label>Tachometr — výjezd (km)</label><input type="number" name="tachOd" min="0" step="1" placeholder="stav ráno"></div>
          <div class="form-row"><label>Tachometr — příjezd (km)</label><input type="number" name="tachDo" min="0" step="1" placeholder="stav večer"></div>
        </div>
        <div id="hlaseniTachInfo" style="font-size:12px; color:var(--muted); margin:-4px 0 12px;"></div>
        <div class="form-cols-2">
          <div class="form-row"><label>Datum *</label><input type="date" name="datum" value="${escH(dnes)}" required></div>
          <div class="form-row"><label>Km navíc (objížďka)</label><input type="number" name="km" min="1" step="1" placeholder="nepovinné s tachometrem"></div>
        </div>
        <div class="form-row"><label>Poznámka</label><textarea name="poznamka" rows="2" placeholder="např. uzavírka, objížďka přes..."></textarea></div>
        <p style="font-size:11.5px; color:var(--dim); margin-bottom:10px;">Pošleš-li hlášení znovu pro stejný den a trasu, poslední km přepíší ty předchozí (nesčítají se).</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" onclick="document.getElementById('objizdkaHlaseniModal').remove()">Zrušit</button>
          <button type="submit" class="btn btn-primary">Odeslat hlášení</button>
        </div>
      </form>
      `}
    </div></div>
  `);
  const form = document.getElementById('objizdkaHlaseniForm');
  wireHlaseniTach(form);
  if (form && zastupy.length) form.elements['datum'].addEventListener('change', () => {
    const den = form.elements['datum'].value, vyber = form.elements['trasa'], puvodni = vyber.value;
    vyber.innerHTML = nabidkaTras(den);
    if (mojeTrasyDen(den).includes(puvodni)) vyber.value = puvodni;
  });
  if (form) form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const cilovyRidic = jeDispecer ? state.ridici.find(r => String(r.id) === String(fd.get('ridic'))) : null;
    const tOd = fd.get('tachOd'), tDo = fd.get('tachDo');
    const maTach = tOd !== '' && tDo !== '' && tOd !== null && tDo !== null;
    if ((tOd !== '' && tOd !== null) !== (tDo !== '' && tDo !== null) || (maTach && !(+tDo > +tOd))) { alert('Vyplň stav tachometru při výjezdu i příjezdu a příjezd musí být vyšší než výjezd.'); return; }
    if (!maTach && !(+fd.get('km') > 0)) { alert('Zadej buď stav tachometru, nebo km navíc.'); return; }
    state.hlaseniObjizdek.unshift({
      id: Date.now(),
      driverId: cilovyRidic ? cilovyRidic.id : state.driverId,
      driverName: cilovyRidic ? cilovyRidic.jmeno : state.driverName,
      trasa: fd.get('trasa'), datum: fd.get('datum'), km: +fd.get('km') || 0,
      ...(maTach ? { tachOd: +tOd, tachDo: +tDo, kmDen: Math.round(+tDo - +tOd), vozidlo: fd.get('vozidlo') || '' } : {}),
      poznamka: (fd.get('poznamka') || '').trim(), vytvoreno: new Date().toISOString(), stav: 'nove'
    });
    saveState();
    document.getElementById('objizdkaHlaseniModal').remove();
    renderSection('dashboard');
    alert('Uloženo ✓ Majitel to uvidí u objížděk a ty to najdeš v přehledu „Moje najeté km" na hlavní stránce.');
  });
};

// Dvě dedikovaná tlačítka na dashboardu vedoucí dopravy — na rozdíl od "+ Jízda"/"+ Tankování"
// (vlastní záznam, předvyplněný jí) tahle schválně NEpředvyplní řidiče, ať je jasné, že se zapisuje
// za NĚKOHO JINÉHO z tras, které jako vedoucí dopravy dozoruje.
window.openJizdaZaRidiceModal = function() {
  document.querySelector('.nav-item[data-section="jizdy"]').click();
  document.getElementById('content').querySelector('.modal-overlay#jizdaModal').outerHTML = renderJizdaModal(undefined, true);
  bindJizdaForm('jizdy');
  openModal('jizdaModal');
};
window.openTankovaniZaRidiceModal = function() {
  document.querySelector('.nav-item[data-section="tankovani"]').click();
  document.getElementById('content').querySelector('.modal-overlay#tankModal').outerHTML = renderTankModal({}, true);
  wireTankModal();
  openModal('tankModal');
};

// Volá sync.js, když přibude hlášení objížďky od řidiče — pošle majiteli upozornění
// (jen na tomhle zařízení a jen když má povolená oznámení; viz sync.initialLoadDone).
function oznamNoveHlaseniObjizdek(noveZaznamy) {
  if (state.role !== 'owner' || !('Notification' in window) || Notification.permission !== 'granted') return;
  noveZaznamy.forEach(h => {
    try { new Notification('Vondrášek — nová objížďka', { body: `${h.driverName}: trasa ${h.trasa}, +${h.km} km (${formatDate(h.datum)})`, icon: 'icon-192.png' }); } catch (e) {}
  });
}

// ==========================================================
// HLÁŠENÍ O ŘIDIČÍCH — vedoucí dopravy (nebo majitel) zapíše nehodu, srážku se zvěří, pozdní příchod…;
// majitel je vidí v Kompletním přehledu. Řidič je nevidí ani nepíše (viz api/sync.js, kolekce incidenty).
// ==========================================================
const INCIDENT_TYPY = [
  ['zver', '🦌', 'Srážka se zvěří'], ['nehoda', '💥', 'Nehoda'], ['skoda', '🔧', 'Poškození vozidla'], ['pozdni', '⏰', 'Pozdní příchod'],
  ['pokuta_policie', '🚔', 'Pokuta od policie (rychlost apod.)'], ['pokuta_celni', '🛃', 'Pokuta od celního úřadu'],
  ['predpisy', '🚫', 'Porušení pravidel / předpisů'], ['stiznost', '📣', 'Stížnost / reklamace'], ['jine', '📝', 'Jiné']
];
const INCIDENT_ZAVAZNOST = [['drobne', 'Drobné'], ['stredni', 'Střední'], ['zavazne', 'Závažné']];
const incidentTyp = (k) => INCIDENT_TYPY.find(t => t[0] === k) || INCIDENT_TYPY[INCIDENT_TYPY.length - 1];
const incidentBarva = (z) => z === 'zavazne' ? 'var(--red)' : z === 'stredni' ? 'var(--amber)' : 'var(--border-c)';

function incidentRadekHtml(i, klik, mazat) {
  const t = incidentTyp(i.typ), z = (INCIDENT_ZAVAZNOST.find(x => x[0] === i.zavaznost) || ['', ''])[1];
  const jeMajitel = state.role === 'owner', precteno = i.stav === 'precteno';
  return `<div style="display:flex; align-items:center; gap:12px; padding:10px 12px; background:var(--card); border-radius:var(--radius-sm); margin-bottom:8px; border-left:3px solid ${incidentBarva(i.zavaznost)}; ${klik ? 'cursor:pointer;' : ''}" ${klik ? `onclick="incidentPrecteno(${+i.id})"` : ''}>
    <span style="font-size:18px;">${t[1]}</span>
    <div style="flex:1; font-size:13px;">
      <b>${escH(i.driverName)}</b> — ${t[2]}${z ? ` (${z.toLowerCase()})` : ''}${i.typ === 'pozdni' && +i.minut > 0 ? `, o ${+i.minut} min` : ''} · ${formatDate(i.datum)}${i.vozidlo ? ` · ${escH(i.vozidlo)}` : ''}${jeMajitel && +i.castka > 0 ? ` · <b>${(+i.castka).toLocaleString('cs-CZ')} Kč</b>` : ''}
      <div style="color:var(--muted); font-size:12px; margin-top:2px; white-space:pre-line;">${escH(i.popis)}</div>
      <div style="color:var(--dim); font-size:11.5px; margin-top:2px;">zapsal(a): ${escH(i.zapsalJmeno || '—')}</div>
    </div>
    <span class="badge ${precteno ? 'ok' : 'warn'}">${jeMajitel ? (precteno ? 'Přečteno' : 'Nové') : (precteno ? 'Majitel viděl' : 'Odesláno')}</span>
    ${mazat ? `<button class="btn btn-ghost btn-sm" title="Smazat hlášení" onclick="event.stopPropagation(); smazIncident(${+i.id})">🗑️</button>` : ''}
  </div>`;
}

function renderIncidentyKarta() {
  const jeMajitel = state.role === 'owner';
  const seznam = state.incidenty.slice(0, 8);
  const nove = state.incidenty.filter(i => i.stav !== 'precteno').length;
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <h3 style="margin-bottom:0;">⚠️ Hlášení o řidičích</h3>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          ${jeMajitel && nove > 0 ? `<span class="badge warn">${nove} ${nove === 1 ? 'nové' : 'nových'}</span>` : ''}
          <button class="btn btn-ghost btn-sm" onclick="openIncidentModal()">+ Nové hlášení</button>
          ${state.incidenty.length ? `<button class="btn btn-ghost btn-sm" onclick="openIncidentySeznam()">Zobrazit vše (${state.incidenty.length})</button>` : ''}
        </div>
      </div>
      <p class="csub">${jeMajitel ? 'Nehody, srážky se zvěří, pozdní příchody a další, co zapíše vedoucí dopravy. Klikem na hlášení ho označíš za přečtené.' : 'Zapiš sem nehodu, srážku se zvěří, pozdní příchod apod. Hlášení vidí jen majitel a ty, řidič ne.'}</p>
      ${seznam.length ? seznam.map(i => incidentRadekHtml(i, jeMajitel && i.stav !== 'precteno', false)).join('') : '<div class="empty-state"><div class="empty-ic">⚠️</div>Zatím žádná hlášení.</div>'}
    </div>`;
}

window.incidentPrecteno = function(id) {
  const i = state.incidenty.find(x => x.id === id);
  if (!i || state.role !== 'owner' || i.stav === 'precteno') return;
  i.stav = 'precteno'; saveState(); renderSection('dashboard');
};
window.smazIncident = function(id) {
  if (!confirm('Smazat toto hlášení o řidiči? Nelze vrátit.')) return;
  state.incidenty = state.incidenty.filter(x => x.id !== id); saveState();
  if (document.getElementById('incidentSeznamModal')) incidentSeznamVykresli();
  renderSection('dashboard');
};

window.openIncidentModal = function() {
  const stare = document.getElementById('incidentModal'); if (stare) stare.remove();
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay open" id="incidentModal"><div class="modal">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px;">
        <h2 style="margin-bottom:2px;">⚠️ Nové hlášení o řidiči</h2>
        <button class="btn btn-ghost btn-sm" onclick="document.getElementById('incidentModal').remove()">✕</button>
      </div>
      <p class="modal-sub">Nehoda, srážka se zvěří, pozdní příchod… Hlášení uvidí majitel v Kompletním přehledu, řidič ne.</p>
      <form id="incidentForm">
        <div class="form-cols-2">
          <div class="form-row"><label>Řidič *</label><select name="ridic" required><option value="" disabled selected>— vyber řidiče —</option>${state.ridici.map(r => `<option value="${escH(r.id)}">${escH(r.jmeno)}</option>`).join('')}</select></div>
          <div class="form-row"><label>Datum *</label><input type="date" name="datum" value="${toISO(new Date())}" required></div>
        </div>
        <div class="form-cols-2">
          <div class="form-row"><label>Druh *</label><select name="typ" required>${INCIDENT_TYPY.map(t => `<option value="${t[0]}">${t[1]} ${t[2]}</option>`).join('')}</select></div>
          <div class="form-row"><label>Závažnost</label><select name="zavaznost">${INCIDENT_ZAVAZNOST.map(z => `<option value="${z[0]}">${z[1]}</option>`).join('')}</select></div>
        </div>
        <div class="form-cols-2">
          <div class="form-row" id="incidentMinutRow" style="display:none;"><label>Zpoždění (minut)</label><input type="number" name="minut" min="1" step="1" placeholder="např. 20"></div>
          <div class="form-row"><label>Vozidlo (nepovinné)</label><select name="vozidlo"><option value="">—</option>${state.vozidla.map(v => `<option value="${escH(v.spz)}">${escH(v.spz)} — ${escH(v.znacka)}</option>`).join('')}</select></div>
        </div>
        ${state.role === 'owner' ? '<div class="form-row" id="incidentCastkaRow" style="display:none;"><label>Výše pokuty (Kč, nepovinné)</label><input type="number" name="castka" min="0" step="1"></div>' : ''}
        <div class="form-row"><label>Popis *</label><textarea name="popis" rows="4" required placeholder="Co se stalo, kde a kdy; případná škoda nebo co bylo dohodnuto"></textarea></div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" onclick="document.getElementById('incidentModal').remove()">Zrušit</button>
          <button type="submit" class="btn btn-primary">Uložit hlášení</button>
        </div>
      </form>
    </div></div>`);
  const f = document.getElementById('incidentForm');
  f.elements['typ'].addEventListener('change', () => {
    document.getElementById('incidentMinutRow').style.display = f.elements['typ'].value === 'pozdni' ? '' : 'none';
    const c = document.getElementById('incidentCastkaRow'); if (c) c.style.display = /^pokuta/.test(f.elements['typ'].value) ? '' : 'none';
  });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(f);
    const r = state.ridici.find(x => String(x.id) === String(fd.get('ridic')));
    if (!r) return;
    const jeMajitel = state.role === 'owner';
    state.incidenty.unshift({
      id: Date.now(), datum: fd.get('datum'), driverId: r.id, driverName: r.jmeno, typ: fd.get('typ'), zavaznost: fd.get('zavaznost'),
      ...(fd.get('typ') === 'pozdni' && +fd.get('minut') > 0 ? { minut: +fd.get('minut') } : {}),
      ...(jeMajitel && /^pokuta/.test(fd.get('typ')) && +fd.get('castka') > 0 ? { castka: +fd.get('castka') } : {}),
      vozidlo: fd.get('vozidlo') || '', popis: String(fd.get('popis')).trim(),
      zapsalId: jeMajitel ? 'owner' : state.driverId, zapsalJmeno: jeMajitel ? 'Jarda' : state.driverName,
      vytvoreno: new Date().toISOString(), stav: jeMajitel ? 'precteno' : 'nove'
    });
    saveState(); document.getElementById('incidentModal').remove(); renderSection('dashboard');
    alert('Hlášení je uložené ✓ Majitel ho uvidí v Kompletním přehledu.');
  });
};

window._incFiltr = window._incFiltr || { ridic: '', mesic: new Date().toLocaleDateString('sv-SE').slice(0, 7) };
function incidentSeznamVykresli() {
  const f = window._incFiltr, misto = document.getElementById('incidentSeznamObsah'); if (!misto) return;
  const list = state.incidenty.filter(i => (!f.ridic || String(i.driverId) === f.ridic) && (!f.mesic || String(i.datum).startsWith(f.mesic)));
  const podleRidice = {};
  list.forEach(i => { podleRidice[i.driverName] = (podleRidice[i.driverName] || 0) + 1; });
  const ridici = [...new Map(state.incidenty.map(i => [String(i.driverId), i.driverName])).entries()];
  misto.innerHTML = `
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;">
      <select onchange="window._incFiltr.ridic = this.value; incidentSeznamVykresli()"><option value="">Všichni řidiči</option>${ridici.map(([id, jm]) => `<option value="${escH(id)}" ${f.ridic === id ? 'selected' : ''}>${escH(jm)}</option>`).join('')}</select>
      <select onchange="window._incFiltr.mesic = this.value; incidentSeznamVykresli()"><option value="">Všechny měsíce</option>${mesiceOptions(f.mesic)}</select>
      <button class="btn btn-ghost btn-sm" onclick="exportIncidentyCSV()">📥 Export CSV</button>
    </div>
    <p class="csub" style="margin-bottom:10px;">Počet hlášení: ${list.length}${Object.keys(podleRidice).length ? ': ' + Object.entries(podleRidice).sort((a, b) => b[1] - a[1]).map(([jm, n]) => `${escH(jm)} (${n}×)`).join(', ') : ''}</p>
    ${list.length ? list.map(i => incidentRadekHtml(i, false, true)).join('') : '<div class="empty-state"><div class="empty-ic">⚠️</div>Nic k zobrazení.</div>'}`;
}
window.openIncidentySeznam = function() {
  const stare = document.getElementById('incidentSeznamModal'); if (stare) stare.remove();
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay open" id="incidentSeznamModal"><div class="modal" style="max-width:760px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:8px;">
        <h2 style="margin-bottom:2px;">⚠️ Hlášení o řidičích</h2>
        <button class="btn btn-ghost btn-sm" onclick="document.getElementById('incidentSeznamModal').remove()">✕</button>
      </div>
      <div id="incidentSeznamObsah"></div>
    </div></div>`);
  incidentSeznamVykresli();
};
window.exportIncidentyCSV = function() {
  const f = window._incFiltr;
  const list = state.incidenty.filter(i => (!f.ridic || String(i.driverId) === f.ridic) && (!f.mesic || String(i.datum).startsWith(f.mesic)));
  const rows = [['Datum', 'Řidič', 'Druh', 'Závažnost', 'Zpoždění (min)', 'Vozidlo', 'Popis', 'Zapsal(a)', 'Pokuta Kč'], ...list.map(i => [i.datum, i.driverName, incidentTyp(i.typ)[2], (INCIDENT_ZAVAZNOST.find(z => z[0] === i.zavaznost) || ['', ''])[1], i.minut || '', i.vozidlo || '', i.popis, i.zapsalJmeno || '', i.castka || ''])];
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadFile('hlaseni-o-ridicich.csv', 'text/csv;charset=utf-8;', String.fromCharCode(0xFEFF) + csv);
};
function oznamNoveIncidenty(nove) {
  if (state.role !== 'owner' || !('Notification' in window) || Notification.permission !== 'granted') return;
  nove.forEach(i => { try { new Notification('Vondrášek — hlášení o řidiči', { body: `${i.driverName}: ${incidentTyp(i.typ)[2]} (${formatDate(i.datum)})`, icon: 'icon-192.png' }); } catch (e) {} });
}

// Přehled řidiče (a vedoucí dopravy za její vlastní trasu): kolik km najel každý den a jestli se záznam opravdu uložil na server. Bez jakýchkoli cen.
window._mojeKmOffset = window._mojeKmOffset || 0;
window.mojeKmPosun = function(d) { window._mojeKmOffset = Math.min(0, (window._mojeKmOffset || 0) + d); renderSection('dashboard'); };
function renderMojeKmKarta() {
  const trasy = ((sync.me && sync.me.mojeTrasy) || []).map(String);
  const mine = String(state.driverId);
  const nyni = new Date(), vd = new Date(nyni.getFullYear(), nyni.getMonth() + (window._mojeKmOffset || 0), 1);
  const rok = vd.getFullYear(), mes = vd.getMonth(), mesic = `${rok}-${String(mes + 1).padStart(2, '0')}`, dnesIso = toISO(nyni);
  const hl = state.hlaseniObjizdek.filter(h => String(h.driverId) === mine && String(h.datum || '').startsWith(mesic));
  const jz = state.jizdy.filter(j => String(j.driverId) === mine && String(j.datum || '').startsWith(mesic));
  const maTrasy = trasy.length || mojeZastupy().length;
  if (!maTrasy && !hl.length && !jz.length && !window._mojeKmOffset) return '';
  const naServeru = (coll, id) => !!(sync.snapshot[coll] && sync.snapshot[coll][String(id)]);
  const stav = (coll, rec) => naServeru(coll, rec.id) ? '<span style="color:var(--green);">✓ Uloženo na serveru</span>' : '<span style="color:var(--amber);">⏳ Odesílá se…</span>';
  const radky = [], zapsaneDny = new Set(), chybejiciDny = new Set();
  let kmSoucet = 0;
  if (maTrasy) {
    const pocetDnu = new Date(rok, mes + 1, 0).getDate();
    for (let d = 1; d <= pocetDnu; d++) {
      const iso = toISO(new Date(rok, mes, d));
      if (iso > dnesIso || iso < PROVOZ_OD || !isDrivingDay(iso)) continue;
      const dnesni = mojeTrasyDen(iso);   // vlastní trasy (mimo volno) a zástupy
      const hlDne = hl.filter(x => x.datum === iso).sort((a, b) => b.id - a.id);
      // se zástupem se sleduje každá trasa zvlášť, jinak stačí jeden záznam za den; ve volnu jen když přesto něco nahlásil
      const skupiny = dnesni.some(t => !trasy.includes(t)) ? dnesni.map(t => ({ popis: t, h: hlDne.find(x => String(x.trasa) === t) }))
        : dnesni.length ? [{ popis: dnesni.join(', '), h: hlDne.find(x => dnesni.includes(String(x.trasa))) }]
          : hlDne.slice(0, 1).map(h => ({ popis: h.trasa, h }));
      skupiny.forEach(({ popis, h }) => {
        if (h) {
          zapsaneDny.add(iso); kmSoucet += +h.kmDen || 0;
          const z = zastupPro(h.trasa, iso);
          radky.push({ iso, html: `<tr><td>${formatDate(iso)}</td><td>PNS ${escH(h.trasa)}${z ? ' <span style="color:var(--muted);">(zástup)</span>' : ''}${h.tachDo ? `<div style="font-size:11.5px; color:var(--dim);">tachometr ${(+h.tachOd).toLocaleString('cs-CZ')} → ${(+h.tachDo).toLocaleString('cs-CZ')}</div>` : ''}</td>
            <td style="text-align:right">${h.kmDen ? `<b>${escH(h.kmDen)} km</b>` : '—'}${+h.km > 0 ? `<div style="font-size:11.5px; color:var(--amber);">+${escH(h.km)} km objížďka</div>` : ''}</td>
            <td>${stav('hlaseniObjizdek', h)}${h.stav === 'precteno' ? ' · majitel viděl' : ''}</td></tr>` });
        } else {
          chybejiciDny.add(iso);
          radky.push({ iso, html: `<tr><td>${formatDate(iso)}</td><td>PNS ${escH(popis)}</td><td style="text-align:right;color:var(--amber);">nezapsáno</td>
            <td><button class="btn btn-ghost btn-sm" onclick="openObjizdkaHlaseniModal('${iso}')">Zapsat km</button></td></tr>` });
        }
      });
    }
  }
  const zapsano = zapsaneDny.size, chybi = chybejiciDny.size;
  jz.forEach(j => {
    kmSoucet += +j.km || 0;
    radky.push({ iso: j.datum, html: `<tr><td>${formatDate(j.datum)}</td><td>${escH(jizdaTrasaText(j))}${j.tachDo ? `<div style="font-size:11.5px; color:var(--dim);">tachometr ${(+j.tachOd).toLocaleString('cs-CZ')} → ${(+j.tachDo).toLocaleString('cs-CZ')}</div>` : ''}</td>
      <td style="text-align:right"><b>${escH(j.km)} km</b></td><td>${stav('jizdy', j)}</td></tr>` });
  });
  radky.sort((a, b) => b.iso.localeCompare(a.iso));
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:6px;">
        <h3 style="margin-bottom:0;">🧭 Moje najeté km</h3>
        <div style="display:flex; align-items:center; gap:8px;">
          <button class="btn btn-ghost btn-sm" onclick="mojeKmPosun(-1)">←</button><b>${EON_MESICE[mes]} ${rok}</b><button class="btn btn-ghost btn-sm" onclick="mojeKmPosun(1)" ${window._mojeKmOffset >= 0 ? 'disabled' : ''}>→</button>
        </div>
      </div>
      <p class="csub">Za tento měsíc najeto <b style="color:var(--white);">${kmSoucet.toLocaleString('cs-CZ')} km</b>${maTrasy ? ` · zapsáno ${zapsano} ${zapsano === 1 ? 'den' : 'dní'}` : ''}${chybi ?` · <span style="color:var(--amber);">nezapsáno ${chybi} ${chybi === 1 ? 'den' : 'dní'}</span>` : ''}. U každého záznamu vidíš, jestli se opravdu uložil.</p>
      ${radky.length ? `<table class="data-table"><thead><tr><th>Datum</th><th>Trasa</th><th style="text-align:right">Km</th><th>Stav</th></tr></thead><tbody>${radky.map(r => r.html).join('')}</tbody></table>` : '<div class="empty-state"><div class="empty-ic">🧭</div>V tomto měsíci zatím nic.</div>'}
    </div>`;
}

function renderMapaKarta(scope) {
  if (state.role !== 'owner' && !mapaVrstvy(scope).length) return '';
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <h3>🗺️ Mapa tras</h3>
      <p class="csub">Každá trasa má svoji barvu a pod názvem popis, kudy jede. Zaškrtnutím v seznamu trasu zobrazíš nebo skryješ, klik na čáru nebo číslo zastávky ukáže detail.</p>
      <div class="mapa-panel-misto" data-scope="${scope}"></div>
    </div>`;
}

function bindDashboard() {
  mapaPanelyInit(document.getElementById('content'));
  document.getElementById('btnDashAddIncident')?.addEventListener('click', () => openIncidentModal());
  bindJizdyMesice();
  document.getElementById('dnesMalaDopravaCard')?.addEventListener('click', () => {
    document.querySelector('.nav-item[data-section="mala-doprava"]').click();
  });
  document.getElementById('btnZapnoutNotifikace')?.addEventListener('click', () => {
    Notification.requestPermission().then(() => renderSection('dashboard'));
  });
  document.getElementById('btnDashAddJizda').addEventListener('click', () => {
    document.querySelector('.nav-item[data-section="jizdy"]').click();
    openModal('jizdaModal');
  });
  document.getElementById('btnDashAddTank').addEventListener('click', () => {
    document.querySelector('.nav-item[data-section="tankovani"]').click();
    openModal('tankModal');
  });
  bindMojeZarazeni();
  bindEon('dash');
  document.getElementById('btnDashAddObjizdka')?.addEventListener('click', openObjizdkaHlaseniModal);
  document.getElementById('btnDashAddJizdaZaRidice')?.addEventListener('click', openJizdaZaRidiceModal);
  document.getElementById('btnDashAddTankZaRidice')?.addEventListener('click', openTankovaniZaRidiceModal);

  // Zálohu dat vidí jen majitel (řidiči mají na dashboardu jen svoje)
  if (state.role !== 'owner') return;

  document.getElementById('btnStahnoutZalohu').addEventListener('click', () => {
    state.posledniZaloha = new Date().toISOString();
    saveState();
    downloadFile(`vondrasek-zaloha-${toISO(new Date())}.json`, 'application/json;charset=utf-8;', JSON.stringify(state, null, 2));
    renderSection('dashboard');
  });

  const obnovaInput = document.getElementById('obnovaZalohyInput');
  document.getElementById('btnObnovitZalohu').addEventListener('click', () => obnovaInput.click());
  obnovaInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      let data;
      try { data = JSON.parse(ev.target.result); } catch { alert('Soubor není platný JSON.'); return; }
      if (!data || typeof data !== 'object' || !Array.isArray(data.jizdy) || !Array.isArray(data.vozidla) || !Array.isArray(data.ridici)) {
        alert('Tento soubor nevypadá jako záloha appky Vondrášek — chybí očekávaná data (jízdy, vozidla, řidiči).');
        return;
      }
      if (!confirm('Obnovit ze zálohy PŘEPÍŠE všechna data na serveru — změna se projeví u všech (i u řidičů). Tato akce je nevratná. Pokračovat?')) return;
      const rel = nactiRelaci();
      Object.keys(state).forEach(k => delete state[k]);
      Object.assign(state, novyPrazdnyStav(), data);
      state.role = rel.role; state.driverId = rel.driverId; state.driverName = rel.driverName;
      state.ridici.forEach(r => { delete r.pin; });   // PINy se do serveru nikdy neposílají
      ulozKopii();
      odesli().then(() => { alert('Záloha je obnovena.'); location.reload(); })
              .catch(err => alert('Obnovení se nepodařilo dokončit: ' + err.message + '\nZkus to znovu s připojením k internetu.'));
    };
    reader.readAsText(file);
  });
}

// Posbírá stejná upozornění, která ukazuje dashboard (renderUpozorneni) — používá se i pro browser notifikace.
// Pole "dny" = počet dní do termínu (záporné = po termínu); u STK/pojistky/známky/karty řidiče bez přesného
// vlastního okna dopočítáme dny stejně jako zobrazený počet.
function ziskatVarovani() {
  if (state.role === 'driver') return [];   // řidič nevidí STK, pojistky ani termíny cizích vozidel a řidičů
  const dnes = new Date();
  const varovani = [];
  state.vozidla.forEach(v => {
    const s = daysDiff(v.stk, dnes);
    if (s <= 60 && s >= 0) varovani.push({ ico:'🔧', text:`STK vozidla ${v.spz} za ${s} dní`, level: s<=30?'err':'warn', dny: s });
    const p = daysDiff(v.pojistka, dnes);
    if (p <= 60 && p >= 0) varovani.push({ ico:'🛡️', text:`Pojistka vozidla ${v.spz} za ${p} dní`, level: p<=30?'err':'warn', dny: p });
    const dz = daysDiff(v.dalnicniZnamka, dnes);
    if (dz <= 60 && dz >= 0) varovani.push({ ico:'🛣️', text:`Dálniční známka vozidla ${v.spz} za ${dz} dní`, level: dz<=30?'err':'warn', dny: dz });
    const sk = state.role === 'owner' ? servisKmStav(v) : null;
    if (sk && sk.zbyva <= 1000) varovani.push({ ico:'🛠️', text: sk.zbyva <= 0 ? `Servis vozidla ${v.spz} je po intervalu o ${(-sk.zbyva).toLocaleString('cs-CZ')} km` : `Servis vozidla ${v.spz} za ${sk.zbyva.toLocaleString('cs-CZ')} km`, level: sk.zbyva <= 300 ? 'err' : 'warn' });
    if (TACHO_TYPY.includes(v.typ)) {
      const t = stazeniVarovani(`Stažení tachografu vozidla ${v.spz}`, v.posledniStazeniTacho, 90);
      if (t) varovani.push({ ico:'📡', ...t });
    }
  });
  state.ridici.forEach(r => {
    const k = daysDiff(r.kartaRidice, dnes);
    if (k <= 60 && k >= 0) varovani.push({ ico:'💳', text:`Karta řidiče ${r.jmeno} vyprší za ${k} dní`, level:'warn', dny: k });
    const c = stazeniVarovani(`Stažení karty řidiče ${r.jmeno}`, r.posledniStazeniKarty, 28);
    if (c) varovani.push({ ico:'📥', ...c });
  });
  (state.terminy || []).forEach(t => {
    const st = terminStav(t);
    if (!st.due || !st.urgent) return;
    const text = st.dny < 0 ? `Termín „${t.nazev}" prošel o ${-st.dny} dní (${formatDate(st.due)})` : st.dny === 0 ? `Termín „${t.nazev}" je dnes` : `Termín „${t.nazev}" za ${st.dny} dní (${formatDate(st.due)})`;
    varovani.push({ ico: '📍❗', text, level: st.dny <= 0 ? 'err' : 'warn', dny: st.dny });
  });
  if (state.role === 'owner') volnoProblemy(7).filter(p => p.typ === 'bez').forEach(p => {   // trasa bez řidiče kvůli volnu
    const dny = dnyDoData(p.iso);
    varovani.push({ ico: '🌴', text: `Trasa ${p.route} ${dny <= 0 ? 'dnes' : formatDate(p.iso)} nemá řidiče — ${p.n.ridic} má volno`, level: dny <= 1 ? 'err' : 'warn', dny });
  });
  return varovani;
}

// Tlačítko/stav pro browser notifikace — Notification nemusí v prohlížeči existovat (starší prohlížeče, iOS bez PWA)
function renderNotifikaceOvladani() {
  if (!('Notification' in window)) return '';
  if (Notification.permission === 'granted') return `<span class="badge ok">🔔 Upozornění zapnuta</span>`;
  if (Notification.permission === 'denied') return `<span class="badge err" title="Povolení bylo zablokováno v prohlížeči">🔔 Upozornění blokována</span>`;
  return `<button class="btn btn-ghost btn-sm" id="btnZapnoutNotifikace">🔔 Zapnout upozornění</button>`;
}

// Projde stejná upozornění jako dashboard a pro ta s termínem do 7 dní (nebo prošlá) pošle browser notifikaci — max 1x denně
function posliNotifikaceProUpozorneni() {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const dnesIso = toISO(new Date());
  if (state.posledniNotifikace === dnesIso) return;
  const urgentni = ziskatVarovani().filter(v => typeof v.dny === 'number' && v.dny <= 7);
  urgentni.forEach(v => {
    try { new Notification('Vondrášek — Provozní systém', { body: v.text, icon: 'icon-192.png' }); } catch (e) {}
  });
  state.posledniNotifikace = dnesIso;
  saveState();
}

function renderUpozorneni() {
  const varovani = ziskatVarovani();
  if (!varovani.length) return `<div class="empty-state"><div class="empty-ic">✅</div>Žádná upozornění.</div>`;
  return varovani.map(v => `
    <div style="display:flex;align-items:center;gap:12px;padding:10px 12px;background:var(--card);border-radius:var(--radius-sm);margin-bottom:8px;border-left:3px solid ${v.level==='err'?'var(--red)':'var(--amber)'};">
      <span style="font-size:18px;">${v.ico}</span>
      <div style="flex:1;font-size:13px;">${escH(v.text)}</div>
      <span class="badge ${v.level}">${v.level==='err'?'Urgentní':'Brzy'}</span>
    </div>
  `).join('');
}

// ==========================================================
// EVIDENCE JÍZD
// ==========================================================
function renderJizdy() {
  const isOwner = state.role === 'owner';
  const list = mojeJizdy();
  return `
    <div class="page-head">
      <div><h1>🛣️ Evidence jízd</h1><p>${isOwner ? 'Přehled všech jízd — filtruj, hledej, exportuj.' : state.role === 'dispecer' ? 'Přehled jízd za všechny řidiče — bez financí.' : 'Tvoje jízdy.'}</p></div>
      <div class="page-actions"><button class="btn btn-primary" id="btnAddJizda">+ Nová jízda</button></div>
    </div>
    ${renderJizdyPoMesicich(isOwner || state.role === 'dispecer')}
    <div class="table-wrap">
      <div class="table-toolbar">
        <input type="text" id="jizdyFilter" placeholder="Hledat (řidič, trasa, vozidlo...)">
        <select id="jizdyTyp">
          <option value="">Všechny druhy dopravy</option>
          <option value="cz">🚚 Velká doprava vnitro (ČR)</option>
          <option value="eu">🌍 Velká doprava mimo ČR</option>
          <option value="mala">📰 Malá doprava PNS</option>
          <option value="eon">🚐 Eon</option>
        </select>
        <select id="jizdyMesic">
          <option value="">Všechny měsíce</option>
          ${mesiceOptions(aktualniMesic())}
        </select>
        <div class="spacer"></div>
        <button class="btn btn-ghost btn-sm" id="btnExportJizdy">📥 Export CSV</button>
      </div>
      <table class="data-table">
        <thead><tr><th>Datum</th><th>Řidič</th><th>Vozidlo</th><th>Trasa</th><th style="text-align:right">km</th><th>Poznámka</th>${isOwner?'<th style="text-align:right">Zisk</th><th></th>':''}</tr></thead>
        <tbody id="jizdyBody">${renderJizdyRows(list, isOwner)}</tbody>
      </table>
    </div>
    ${renderJizdaModal()}
    ${renderFinanceModal()}
  `;
}

// zobrazitTyp: na stránce, kde se mísí CZ i EU jízdy (Evidence jízd), ukáže u trasy malý štítek CZ/EU.
// Na vlastních stránkách Velké dopravy (už filtrovaných na jeden typ) je štítek zbytečný — tam se vypne.
function renderJizdyRows(list, isOwner, zobrazitTyp = true) {
  if (!list.length) return `<tr><td colspan="${isOwner?8:6}"><div class="empty-state"><div class="empty-ic">🛣️</div>Žádné jízdy.</div></td></tr>`;
  return list.map(j => {
    const jeEu = (j.typ || 'cz') === 'eu';
    const typBadge = zobrazitTyp ? `<span class="badge ${jeEu?'info':'ok'}" style="margin-right:6px;">${jeEu?'EU':'CZ'}</span>` : '';
    return `
    <tr>
      <td>${formatDate(j.datum)}</td><td>${escH(j.ridic)}</td><td>${escH(j.vozidlo)}</td>
      <td><button class="btn btn-ghost btn-sm" style="padding:1px 7px; margin-right:6px;" onclick="jizdaMapa(${+j.id})" title="Mapa trasy">🗺️</button>${typBadge}${escH(jizdaTrasaText(j))}${(j.linka || j.vlek || j.tachDo || j.dobaMin) ? `<div style="font-size:11.5px; color:var(--dim); margin-top:2px;">${[j.linka ? '🛣️ ' + escH(j.linka) : '', j.vlek ? '🚛 vlek ' + escH(j.vlek) : '', j.tachDo ? 'tach. ' + (+j.tachOd).toLocaleString('cs-CZ') + ' → ' + (+j.tachDo).toLocaleString('cs-CZ') : '', j.dobaMin ? '⏱ ' + formatDoba(j.dobaMin) + ' (' + escH(j.casOd) + '–' + escH(j.casDo) + ')' : ''].filter(Boolean).join(' · ')}</div>` : ''}</td>
      <td style="text-align:right">${escH(j.km)}</td>
      <td style="color:var(--muted);font-size:12.5px;">${escH(j.poznamka||'—')}</td>
      ${isOwner?`<td style="text-align:right">${ziskBadge(j.financni)}</td>
      <td style="display:flex;gap:6px;">
        <button class="btn btn-ghost btn-sm" onclick="openFinance(${+j.id})">💰 Finance</button>
        <button class="btn btn-danger btn-sm" onclick="deleteJizda(${+j.id})">Smazat</button>
      </td>`:''}
    </tr>
  `;}).join('');
}

function ziskBadge(f) {
  if (!f) return `<span style="color:var(--dim); font-size:12px;">Doplnit</span>`;
  const naklady = (+f.palivo||0)+(+f.mytne||0)+(+f.clo||0)+(+f.amortizace||0)+(+f.pojisteni||0)+(+f.ridicNaklad||0)+(+f.ostatni||0);
  const zisk = (+f.fakturovano||0) - naklady;
  const barva = zisk >= 0 ? 'var(--green)' : 'var(--red)';
  return `<b style="color:${barva};">${zisk.toLocaleString('cs-CZ')} Kč</b>`;
}

function bindJizdy() {
  const isOwner = state.role === 'owner';
  document.getElementById('btnAddJizda').addEventListener('click', () => openModal('jizdaModal'));
  document.getElementById('btnExportJizdy').addEventListener('click', exportJizdyCSV);

  function applyFilter() {
    const q = (document.getElementById('jizdyFilter').value||'').toLowerCase();
    const m = document.getElementById('jizdyMesic').value;
    const typ = document.getElementById('jizdyTyp').value;
    if (typ === 'mala' || typ === 'eon') {
      let v = jizdyVirtualni(typ, m);
      if (q) v = v.filter(r => `${r.ridic} ${r.trasa} ${r.vozidlo} ${r.pozn}`.toLowerCase().includes(q));
      document.getElementById('jizdyBody').innerHTML = renderVirtualniRadky(v, isOwner, typ);
      return;
    }
    let list = mojeJizdy();
    if (q) list = list.filter(j => `${j.ridic} ${jizdaTrasaText(j)} ${j.vlek||''} ${j.vozidlo} ${j.poznamka||''}`.toLowerCase().includes(q));
    if (m) list = list.filter(j => j.datum.startsWith(m));
    if (typ) list = list.filter(j => (j.typ || 'cz') === typ);
    document.getElementById('jizdyBody').innerHTML = renderJizdyRows(list, isOwner);
  }
  document.getElementById('jizdyTyp').addEventListener('change', applyFilter);
  bindJizdyMesice();
  document.getElementById('jizdyFilter').addEventListener('input', applyFilter);
  document.getElementById('jizdyMesic').addEventListener('change', applyFilter);
  applyFilter();

  bindJizdaForm('jizdy');
  if (isOwner) wireFinanceModal();
}

// Sdílený zápis formuláře nové jízdy — používá ho Evidence jízd i obě stránky Velké dopravy (mají
// vlastní #jizdaModal/#jizdaForm ve svém vykresleném obsahu, jen se po uložení vrátí na svou sekci).
function bindJizdaForm(sekceProRenderPoUlozeni) {
  wireJizdaExtras(document.getElementById('jizdaForm'));
  document.getElementById('jizdaForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const vozidlo = fd.get('vozidlo');
    const zapis = {
      id: Date.now(), datum: fd.get('datum'), ridic: fd.get('ridic'), driverId: idRidiceZVyberu(fd.get('ridic')),
      vozidlo, typ: fd.get('typ') === 'eu' ? 'eu' : 'cz', trasaOd: fd.get('trasaOd'), trasaDo: fd.get('trasaDo'),
      km: +fd.get('km'), poznamka: fd.get('poznamka'), financni: null
    };
    const vykladky = fd.getAll('vykladka').map(s => String(s).trim()).filter(Boolean);
    if (vykladky.length) zapis.vykladky = vykladky;
    if (fd.get('vlek')) zapis.vlek = fd.get('vlek');
    const tOd = fd.get('tachOd'), tDo = fd.get('tachDo');
    if (tOd !== null && tDo !== null && tOd !== '' && tDo !== '') {
      if (!(+tDo > +tOd)) { alert('Tachometr při příjezdu musí být vyšší než při výjezdu.'); return; }
      zapis.tachOd = +tOd; zapis.tachDo = +tDo; zapis.km = Math.round(+tDo - +tOd);
    }
    const cOd = fd.get('casOd'), cDo = fd.get('casDo'), min = dobaMinut(cOd, cDo);
    if (cOd && cDo && min > 0) { zapis.casOd = cOd; zapis.casDo = cDo; zapis.dobaMin = min; }
    const linka = fd.get('linka') ? state.linky.find(l => String(l.id) === String(fd.get('linka'))) : null;
    if (linka) { zapis.linka = linka.nazev; zapis.linkaId = linka.id; zapis.smer = fd.get('smer') === 'zpet' ? 'zpet' : 'tam'; }
    state.jizdy.unshift(zapis);
    if (state.role === 'driver' && state.driverId) {
      state.lastVozidloPerDriver[state.driverId] = vozidlo;
    }
    saveState(); closeModal('jizdaModal'); renderSection(sekceProRenderPoUlozeni);
  });
}

// ==========================================================
// FINANCE NA JÍZDU — fakturováno, náklady, čistý zisk
// ==========================================================
// Denní náklad na řidiče z jeho profilu: zadaný denní náklad, jinak měsíční mzda ÷ 22 pracovních dní
const PRACOVNICH_DNU_V_MESICI = 22;
function denniNakladRidice(r) {
  if (+r.denniNakladRidice > 0) return +r.denniNakladRidice;
  if (+r.mesicniMzda > 0) return Math.round(+r.mesicniMzda / PRACOVNICH_DNU_V_MESICI);
  return 0;
}
// Průměrná cena litru paliva z evidence tankování: nejdřív u daného vozidla, jinak za všechna vozidla
function cenaPalivaZaLitr(spz) {
  const prumer = (list) => { const l = list.reduce((s, t) => s + (+t.litry || 0), 0); return l > 0 ? list.reduce((s, t) => s + (+t.cenaCelkem || 0), 0) / l : 0; };
  return prumer(state.tankovani.filter(t => t.vozidlo === spz)) || prumer(state.tankovani);
}

function renderFinanceModal(j={}, f={}) {
  return `
    <div class="modal-overlay" id="financeModal">
      <div class="modal">
        <h2>💰 Finance na jízdu</h2>
        <p class="modal-sub">${j.trasaOd ? `${escH(jizdaTrasaText(j))} · ${formatDate(j.datum)} · ${escH(j.km)} km` : 'Vyplň fakturovanou částku a náklady na tuto jízdu.'}</p>
        <form id="financeForm">
          <input type="hidden" name="jizdaId" value="${escH(j.id||'')}">
          <div class="form-row">
            <label>Fakturováno klientovi (Kč) *</label>
            <input type="number" name="fakturovano" step="1" min="0" required value="${escH(f.fakturovano||'')}" style="font-size:18px; font-weight:700;">
          </div>

          <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin:18px 0 8px; padding-top:14px; border-top:1px solid var(--border-c);">Náklady na jízdu</div>
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
            <button type="button" class="btn btn-ghost btn-sm" id="btnDopocitatNaklady" title="Podle km jízdy, sazeb vozidla a nákladů na řidiče">⚙️ Dopočítat z vozidla a řidiče</button>
            <span id="dopocitatInfo" style="font-size:11.5px; color:var(--muted);"></span>
          </div>

          <div class="form-cols-2">
            <div class="form-row"><label>Palivo (Kč)</label><input type="number" name="palivo" step="1" min="0" value="${escH(f.palivo||'')}"></div>
            <div class="form-row"><label>Mýtné (Kč)</label><input type="number" name="mytne" step="1" min="0" value="${escH(f.mytne||'')}"></div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Clo (Kč)</label><input type="number" name="clo" step="1" min="0" value="${escH(f.clo||'')}"></div>
            <div class="form-row">
              <label>Amortizace (Kč)</label>
              <div style="display:flex; gap:6px;">
                <input type="number" name="amortizace" step="1" min="0" value="${escH(f.amortizace||'')}" id="amortizaceField">
                <button type="button" class="btn btn-ghost btn-sm" id="btnAutoAmortizace" style="white-space:nowrap;" title="Spočítat podle km × Kč/km vozidla">Auto</button>
              </div>
            </div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Pojištění (Kč)</label><input type="number" name="pojisteni" step="1" min="0" value="${escH(f.pojisteni||'')}"></div>
            <div class="form-row"><label>Náklad na řidiče (Kč)</label><input type="number" name="ridicNaklad" step="1" min="0" value="${escH(f.ridicNaklad||'')}"></div>
          </div>
          <div class="form-row"><label>Ostatní poplatky (Kč)</label><input type="number" name="ostatni" step="1" min="0" value="${escH(f.ostatni||'')}"></div>

          <div id="ziskPreview" style="margin-top:18px; padding:16px; background:var(--card); border-radius:var(--radius-sm); border:1px solid var(--border-c);"></div>

          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="closeModal('financeModal')">Zrušit</button>
            <button type="submit" class="btn btn-primary">Uložit finance</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function wireFinanceModal() {
  const form = document.getElementById('financeForm');
  if (!form) return;

  function updatePreview() {
    const fd = new FormData(form);
    const fakturovano = +fd.get('fakturovano') || 0;
    const naklady = ['palivo','mytne','clo','amortizace','pojisteni','ridicNaklad','ostatni'].reduce((s,k) => s + (+fd.get(k)||0), 0);
    const zisk = fakturovano - naklady;
    const marze = fakturovano > 0 ? (zisk/fakturovano*100).toFixed(1) : '0.0';
    const barva = zisk >= 0 ? 'var(--green)' : 'var(--red)';
    document.getElementById('ziskPreview').innerHTML = `
      <div style="display:flex; justify-content:space-between; font-size:13px; color:var(--muted); margin-bottom:6px;">
        <span>Náklady celkem</span><span>${naklady.toLocaleString('cs-CZ')} Kč</span>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <span style="font-size:14px; font-weight:600; color:var(--white);">Čistý zisk</span>
        <span style="font-size:22px; font-weight:800; color:${barva};">${zisk.toLocaleString('cs-CZ')} Kč</span>
      </div>
      <div style="text-align:right; font-size:11.5px; color:var(--dim); margin-top:2px;">marže ${marze} %</div>
    `;
  }
  form.querySelectorAll('input').forEach(inp => inp.addEventListener('input', updatePreview));
  updatePreview();

  document.getElementById('btnDopocitatNaklady')?.addEventListener('click', () => {
    const j = state.jizdy.find(x => x.id === +form.querySelector('[name="jizdaId"]').value);
    const info = document.getElementById('dopocitatInfo');
    if (!j) { info.textContent = 'Nejprve ulož jízdu.'; return; }
    const v = state.vozidla.find(x => x.spz === j.vozidlo);
    const km = +j.km || 0;
    const nastav = (name, hodnota) => { form.querySelector(`[name="${name}"]`).value = Math.round(hodnota); };
    const dopocteno = [], chybi = [];
    if (v && v.amortizaceKm) { nastav('amortizace', v.amortizaceKm * km); dopocteno.push('amortizace'); } else chybi.push('amortizace');
    if (v && v.mytoKm) { nastav('mytne', v.mytoKm * km); dopocteno.push('mýto'); } else chybi.push('mýto');
    if (v && v.servisKm) { nastav('ostatni', v.servisKm * km); dopocteno.push('servis do ostatních'); } else chybi.push('servis');
    const cena = cenaPalivaZaLitr(j.vozidlo);
    if (v && v.prumernaSpotreba && cena) { nastav('palivo', km * v.prumernaSpotreba / 100 * cena); dopocteno.push(`palivo (${cena.toFixed(1)} Kč/l)`); } else chybi.push('palivo (spotřeba nebo cena paliva z tankování)');
    const r = state.ridici.find(x => String(x.id) === String(j.driverId));
    const denni = r ? denniNakladRidice(r) : 0;
    if (denni) { nastav('ridicNaklad', denni); dopocteno.push('řidič'); } else chybi.push('řidič');
    updatePreview();
    info.textContent = (dopocteno.length ? 'Dopočítáno: ' + dopocteno.join(', ') + '. ' : '') + (chybi.length ? 'Chybí údaje: ' + chybi.join(', ') + '.' : '');
  });

  const btnAuto = document.getElementById('btnAutoAmortizace');
  if (btnAuto) {
    btnAuto.addEventListener('click', () => {
      const jizdaId = +form.querySelector('[name="jizdaId"]').value;
      const j = state.jizdy.find(j=>j.id===jizdaId);
      if (!j) { alert('Nejprve jízdu ulož, pak lze dopočítat amortizaci.'); return; }
      const v = state.vozidla.find(v=>v.spz===j.vozidlo);
      if (!v || !v.amortizaceKm) { alert('U vozidla ' + j.vozidlo + ' není nastavená sazba Kč/km. Nastav ji v sekci Vozidla → Upravit.'); return; }
      document.getElementById('amortizaceField').value = Math.round(v.amortizaceKm * j.km);
      updatePreview();
    });
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const jizdaId = +fd.get('jizdaId');
    const financni = {
      fakturovano: +fd.get('fakturovano')||0, palivo: +fd.get('palivo')||0, mytne: +fd.get('mytne')||0,
      clo: +fd.get('clo')||0, amortizace: +fd.get('amortizace')||0, pojisteni: +fd.get('pojisteni')||0,
      ridicNaklad: +fd.get('ridicNaklad')||0, ostatni: +fd.get('ostatni')||0
    };
    const idx = state.jizdy.findIndex(j=>j.id===jizdaId);
    if (idx>=0) state.jizdy[idx].financni = financni;
    saveState(); closeModal('financeModal'); renderSection(aktualniSekceNazev('jizdy'));
  });
}

window.openFinance = function(id) {
  const j = state.jizdy.find(j=>j.id===id);
  if (!j) return;
  document.getElementById('content').querySelector('.modal-overlay#financeModal').outerHTML = renderFinanceModal(j, j.financni || {});
  wireFinanceModal();
  openModal('financeModal');
};

// ---------- Tachometr, časy jízd, linky, servis podle km ----------
const escH = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function dobaMinut(od, doo) {
  const m = /^(\d{1,2}):(\d{2})$/, a = m.exec(od || ''), b = m.exec(doo || '');
  if (!a || !b) return 0;
  let d = (+b[1] * 60 + +b[2]) - (+a[1] * 60 + +a[2]);
  if (d < 0) d += 1440;
  return d;
}
function formatDoba(min) { const h = Math.floor(min / 60), m = min % 60; return h ? `${h} h${m ? ' ' + m + ' min' : ''}` : `${m} min`; }

// Poslední známý stav tachometru vozidla z jízd a denních hlášení PNS — bere se NEJNOVĚJŠÍ záznam, ne největší číslo,
// aby jeden překlep nezkazil stav navždy. Řidič vidí jen svoje záznamy, takže jeho číslo je spodní odhad.
function tachStavVozidla(spz) {
  let best = null;
  const zkus = (datum, id, tach) => {
    if (!(+tach > 0)) return;
    const k = String(datum || '') + '|' + String(id).padStart(16, '0');
    if (!best || k > best.k) best = { k, tach: +tach };
  };
  (state.jizdy || []).forEach(j => { if (j.vozidlo === spz) zkus(j.datum, j.id, j.tachDo); });
  (state.hlaseniObjizdek || []).forEach(h => { if (h.vozidlo === spz) zkus(h.datum, h.id, h.tachDo); });
  (state.tankovani || []).forEach(t => { if (t.vozidlo === spz) zkus(t.datum, t.id, t.tach); });
  return best ? best.tach : 0;
}
// Servis podle najetých km: interval + stav tachometru při posledním servisu → kolik km zbývá
function servisKmStav(v) {
  const interval = +v.servisPoKm || 0, zaklad = +v.servisTachStav || 0, tach = tachStavVozidla(v.spz);
  if (!interval || !zaklad || !tach) return null;
  return { interval, zaklad, tach, zbyva: interval - (tach - zaklad) };
}
window.servisProveden = function(id) {
  const v = state.vozidla.find(x => x.id === id); if (!v) return;
  const zadano = prompt(`Stav tachometru při servisu vozidla ${v.spz} (km):`, tachStavVozidla(v.spz) || '');
  if (zadano === null) return;
  const n = +String(zadano).replace(/\s/g, '');
  if (!(n > 0)) { alert('Zadej stav tachometru jako číslo.'); return; }
  v.servisTachStav = n; v.servisDatum = toISO(new Date());
  saveState(); renderSection('vozidla');
};
function hlaseniKmText(h) {
  if (h.kmDen) return `najeto <b style="color:var(--amber);">${escH(h.kmDen)} km</b>${h.km > 0 ? ` (+${escH(h.km)} km objížďka)` : ''}`;
  return `<b style="color:var(--amber);">+${escH(h.km)} km</b>`;
}

// Celá trasa jízdy: místo výjezdu → vykládky (žádná až víc) → cíl příjezdu
const jizdaTrasaPole = (j) => [j.trasaOd, ...(j.vykladky || []), j.trasaDo].filter(Boolean);
const jizdaTrasaText = (j) => jizdaTrasaPole(j).join(' → ');
const LINKA_TYPY = { cz: 'Vnitro (ČR)', eu: 'Mimo ČR', obe: 'Vnitro i mimo ČR' };
const linkaPlatiPro = (l, typ) => { const t = l.typ || 'obe'; return t === 'obe' || t === typ; };
const jmenoRidiceId = (id) => { const r = state.ridici.find(x => String(x.id) === String(id)); return r ? r.jmeno : ''; };

// Linky (např. GW Jihotrans) — pevné trasy, které řidič vybere jedním klikem; spravuje je majitel na stránkách Velká doprava (CZ i EU).
// Linka může mít stálého řidiče (pevné přiřazení: v jeho formuláři jízdy je nahoře) nebo žádného (volitelná, jede ji kdokoli).
function renderLinkyKarta(typ) {
  const seznam = (state.linky || []).filter(l => linkaPlatiPro(l, typ));
  const radky = seznam.map(l => {
    const pocet = state.jizdy.filter(j => String(j.linkaId) === String(l.id)).length;
    const trasa = [l.odkud, ...mapaRadky(l.pres), l.kam].map(escH).join(' → ');
    return `<tr><td><b>${escH(l.nazev)}</b><div style="font-size:11.5px; color:var(--dim);">${LINKA_TYPY[l.typ || 'obe']}</div></td><td style="font-size:12.5px;">${trasa}</td>
      <td>${l.ridicId ? `👷 ${escH(jmenoRidiceId(l.ridicId) || '—')}` : '<span style="color:var(--dim);">volitelná</span>'}</td>
      <td style="text-align:right">${l.km ? (+l.km).toLocaleString('cs-CZ') + ' km' : '—'}</td><td style="text-align:right">${pocet}</td>
      <td style="display:flex;gap:6px;"><button class="btn btn-ghost btn-sm" onclick="editLinka(${+l.id})">Upravit</button><button class="btn btn-danger btn-sm" onclick="deleteLinka(${+l.id})">Smazat</button></td></tr>`;
  }).join('');
  return `
    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <h3 style="margin-bottom:0;">🛣️ Linky (např. GW Jihotrans)</h3>
        <button class="btn btn-ghost btn-sm" onclick="editLinka(0, '${typ}')">+ Nová linka</button>
      </div>
      <p class="csub">Nastav linku jednou (název, výjezd, případné zastávky s vykládkou, cíl, km). Řidič pak ve formuláři jízdy jen vybere linku a směr a trasa i km se doplní samy. Linku můžeš pevně přiřadit řidiči (je mu nabízená nahoře), nebo ji nechat volitelnou pro všechny. Finance se zadávají jako u každé jízdy (💰 Finance).</p>
      ${radky ? `<table class="data-table"><thead><tr><th>Linka</th><th>Trasa</th><th>Řidič</th><th style="text-align:right">km</th><th style="text-align:right">Jízd</th><th></th></tr></thead><tbody>${radky}</tbody></table>
      <div class="mapa-panel-misto" data-scope="linky:${typ}" style="margin-top:14px;"></div>` : `<div class="empty-state"><div class="empty-ic">🛣️</div>Zatím žádná linka pro tuto dopravu.</div>`}
    </div>`;
}
function renderLinkaModal(l = {}) {
  return `
    <div class="modal-overlay" id="linkaModal">
      <div class="modal">
        <h2>${l.id ? 'Upravit linku' : 'Nová linka'}</h2>
        <p class="modal-sub">Pevná trasa, kterou řidič vybere jedním klikem (včetně směru tam / zpět).</p>
        <form id="linkaForm">
          <input type="hidden" name="editId" value="${escH(l.id || '')}">
          <div class="form-row"><label>Název linky *</label><input type="text" name="nazev" required value="${escH(l.nazev || '')}" placeholder="např. GW Jihotrans — linka 1"></div>
          <div class="form-cols-2">
            <div class="form-row"><label>Platí pro *</label>
              <select name="typ">${Object.entries(LINKA_TYPY).map(([k, n]) => `<option value="${k}" ${(l.typ || (l.id ? 'obe' : 'cz')) === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
            </div>
            <div class="form-row"><label>Stálý řidič</label>
              <select name="ridicId"><option value="">— volitelná, může jet kdokoli —</option>${state.ridici.map(r => `<option value="${escH(r.id)}" ${String(l.ridicId) === String(r.id) ? 'selected' : ''}>${escH(r.jmeno)}</option>`).join('')}</select>
            </div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Místo výjezdu *</label><input type="text" name="odkud" required value="${escH(l.odkud || '')}"></div>
            <div class="form-row"><label>Cíl příjezdu *</label><input type="text" name="kam" required value="${escH(l.kam || '')}"></div>
          </div>
          <div class="form-row"><label>Vykládky / zastávky mezi tím (nepovinné, jedna na řádek)</label><textarea name="pres" rows="3" placeholder="např. Třeboň, náměstí">${escH(l.pres || '')}</textarea>
            <span style="font-size:11px; color:var(--dim); margin-top:4px; display:block;">Po uložení appka najde trasu na mapě; názvy míst piš i s městem.</span></div>
          <div class="form-row"><label>Vzdálenost (km, jedním směrem)</label><input type="number" name="km" min="0" step="1" value="${escH(l.km || '')}" placeholder="doplní se do jízdy, když řidič nezadá tachometr"></div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="closeModal('linkaModal')">Zrušit</button>
            <button type="submit" class="btn btn-primary">${l.id ? 'Uložit změny' : 'Přidat linku'}</button>
          </div>
        </form>
      </div>
    </div>`;
}
const aktualniStranka = () => (document.querySelector('.nav-item.active') || {}).dataset ? document.querySelector('.nav-item.active').dataset.section : 'velka-cz';
function wireLinkaModal() {
  const form = document.getElementById('linkaForm'); if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form), editId = fd.get('editId');
    const data = { nazev: String(fd.get('nazev')).trim(), typ: fd.get('typ') || 'obe', ridicId: fd.get('ridicId') || '', odkud: String(fd.get('odkud')).trim(), kam: String(fd.get('kam')).trim(), pres: String(fd.get('pres') || '').trim(), km: +fd.get('km') || 0, mapa: null, mapaKlic: '' };
    const puvodni = editId ? state.linky.find(x => x.id === +editId) : null;
    const texty = [data.odkud, ...mapaRadky(data.pres), data.kam], klic = texty.join('\n');
    if (puvodni && puvodni.mapa && puvodni.mapaKlic === klic) { data.mapa = puvodni.mapa; data.mapaKlic = klic; }
    else {
      const tl = form.querySelector('button[type="submit"]'), text = tl.textContent;
      tl.disabled = true;
      try {
        const r = await mapaSestav(texty, (t) => { tl.textContent = t; });
        if (r.mapa) { data.mapa = r.mapa; data.mapaKlic = klic; if (!data.km && r.mapa.km) data.km = Math.round(r.mapa.km); }
        if (r.nenalezeno.length) alert('Na mapě jsem nenašel: ' + r.nenalezeno.join(', ') + '. Linka se uloží, zkus upřesnit název místa (i s městem).');
      } catch (err) { /* linka se uloží i bez mapy */ }
      tl.disabled = false; tl.textContent = text;
    }
    if (editId) { const i = state.linky.findIndex(x => x.id === +editId); if (i >= 0) state.linky[i] = { ...state.linky[i], ...data }; }
    else state.linky.push({ id: Date.now(), ...data });
    saveState(); closeModal('linkaModal'); renderSection(aktualniStranka());
  });
}
window.editLinka = function(id, typ) {
  const l = id ? state.linky.find(x => x.id === id) : null;
  const stary = document.getElementById('linkaModal'); if (!stary) return;
  stary.outerHTML = renderLinkaModal(l || { typ: typ || 'cz' });
  wireLinkaModal(); openModal('linkaModal');
};
window.deleteLinka = function(id) {
  if (!confirm('Smazat linku? Už zapsané jízdy zůstanou, jen se ztratí vazba na linku.')) return;
  state.linky = state.linky.filter(x => x.id !== id); saveState(); renderSection(aktualniStranka());
};

// Formulář jízdy: linka + směr doplní trasu (výjezd, vykládky, cíl), tachometr dopočítá km, časy dopočítají dobu jízdy
function wireJizdaExtras(form) {
  if (!form || !form.elements['tachOd']) return;
  const f = (n) => form.elements[n];
  const info = form.querySelector('#jizdaTachInfo'), dobaEl = form.querySelector('#jizdaDobaInfo');
  let predvyplneno = '';
  const prepocitej = () => {
    const od = +f('tachOd').value, doo = +f('tachDo').value, last = tachStavVozidla(f('vozidlo').value);
    let t = '';
    if (last) t += `Poslední známý stav tohoto vozidla: <b>${last.toLocaleString('cs-CZ')} km</b>. `;
    if (f('tachOd').value && last && od < last) t += '<span style="color:var(--amber);">⚠ Výjezd je nižší než poslední známý stav.</span> ';
    if (f('tachOd').value && f('tachDo').value) {
      if (doo > od) { f('km').value = Math.round(doo - od); f('km').readOnly = true; t += `Najeto: <b>${Math.round(doo - od)} km</b>`; }
      else { f('km').readOnly = false; t += '<span style="color:var(--red);">Příjezd musí být vyšší než výjezd.</span>'; }
    } else f('km').readOnly = false;
    info.innerHTML = t;
    const min = dobaMinut(f('casOd').value, f('casDo').value);
    dobaEl.innerHTML = min ? `Doba jízdy: <b>${formatDoba(min)}</b>` : '';
  };
  const predvyplnVyjezd = () => {
    const last = tachStavVozidla(f('vozidlo').value);
    if (!f('tachOd').value || f('tachOd').value === predvyplneno) { f('tachOd').value = last || ''; predvyplneno = last ? String(last) : ''; }
    prepocitej();
  };
  f('vozidlo').addEventListener('change', predvyplnVyjezd);
  ['tachOd', 'tachDo', 'casOd', 'casDo'].forEach(n => f(n).addEventListener('input', prepocitej));

  // Vykládky: žádná až víc, přidávají se tlačítkem
  const box = form.querySelector('#vykladkyBox');
  const radekVykladky = (hodnota) => {
    const d = document.createElement('div');
    d.className = 'vykladka-row'; d.style.cssText = 'display:flex; gap:8px; margin-bottom:8px;';
    d.innerHTML = `<input type="text" name="vykladka" placeholder="např. Mnichov" style="flex:1;"><button type="button" class="btn btn-ghost btn-sm" title="Odebrat vykládku">✕</button>`;
    d.querySelector('input').value = hodnota || '';
    d.querySelector('button').addEventListener('click', () => d.remove());
    return d;
  };
  const nastavVykladky = (pole) => { box.innerHTML = ''; (pole.length ? pole : ['']).forEach(v => box.appendChild(radekVykladky(v))); };
  nastavVykladky([]);
  form.querySelector('#btnDalsiVykladka').addEventListener('click', () => { const r = radekVykladky(''); box.appendChild(r); r.querySelector('input').focus(); });

  // Linky: nabídka podle typu dopravy a řidiče (nejdřív jeho pevné linky), po výběru se doplní trasa
  const linkaSel = f('linka'), smerSel = f('smer'), smerRow = form.querySelector('#linkaSmerRow'), linkaRadek = form.querySelector('#linkaRadek');
  const idRidice = () => String(idRidiceZVyberu(f('ridic').value));
  const aplikuj = () => {
    const l = state.linky.find(x => String(x.id) === linkaSel.value);
    if (!l) { smerRow.style.display = 'none'; return; }
    const pres = mapaRadky(l.pres);
    if (smerSel.dataset.linka !== linkaSel.value) {
      smerSel.innerHTML = `<option value="tam">→ ${escH(l.odkud)} → ${escH(l.kam)}</option><option value="zpet">← ${escH(l.kam)} → ${escH(l.odkud)}</option>`;
      smerSel.dataset.linka = linkaSel.value;
    }
    smerRow.style.display = '';
    const tam = smerSel.value !== 'zpet';
    f('trasaOd').value = tam ? l.odkud : l.kam; f('trasaDo').value = tam ? l.kam : l.odkud;
    nastavVykladky(tam ? pres : pres.slice().reverse());
    if (!(f('tachOd').value && f('tachDo').value) && +l.km > 0) f('km').value = l.km;
  };
  const naplnLinky = (predvybratPevnou) => {
    const typ = f('typ').value, ridic = idRidice(), stara = linkaSel.value;
    const dostupne = (state.linky || []).filter(l => linkaPlatiPro(l, typ));
    const jeJeho = (l) => l.ridicId && String(l.ridicId) === ridic;
    const moje = dostupne.filter(jeJeho), ostatni = dostupne.filter(l => !jeJeho(l));
    const opt = (l) => `<option value="${escH(l.id)}">${escH(l.nazev)}${l.ridicId && !jeJeho(l) ? ' — ' + escH(jmenoRidiceId(l.ridicId)) : ''}</option>`;
    linkaSel.innerHTML = '<option value="">— vlastní trasa —</option>'
      + (moje.length ? `<optgroup label="Linky řidiče">${moje.map(opt).join('')}</optgroup>` : '')
      + (ostatni.length ? `<optgroup label="${moje.length ? 'Ostatní linky' : 'Linky'}">${ostatni.map(opt).join('')}</optgroup>` : '');
    if (dostupne.some(l => String(l.id) === stara)) linkaSel.value = stara;
    else { linkaSel.value = ''; smerRow.style.display = 'none'; }
    linkaRadek.style.display = dostupne.length ? '' : 'none';
    // jediná pevná linka řidiče se předvybere (pokud ještě nic nevyplnil)
    if (predvybratPevnou && moje.length === 1 && !linkaSel.value && !f('trasaOd').value && !f('trasaDo').value) { linkaSel.value = String(moje[0].id); aplikuj(); }
  };
  linkaSel.addEventListener('change', aplikuj); smerSel.addEventListener('change', aplikuj);
  f('typ').addEventListener('change', () => naplnLinky(true));
  f('ridic').addEventListener('change', () => naplnLinky(true));
  naplnLinky(true);
  predvyplnVyjezd();
}
// Hlášení PNS řidiče: tachometr výjezd/příjezd → najeté km za den
function wireHlaseniTach(form) {
  if (!form || !form.elements['tachOd']) return;
  const f = (n) => form.elements[n];
  const info = form.querySelector('#hlaseniTachInfo');
  let predvyplneno = '';
  const prepocitej = () => {
    const od = +f('tachOd').value, doo = +f('tachDo').value, last = f('vozidlo') ? tachStavVozidla(f('vozidlo').value) : 0;
    let t = '';
    if (f('tachOd').value && last && od < last) t += `<span style="color:var(--amber);">⚠ Výjezd je nižší než poslední známý stav (${last.toLocaleString('cs-CZ')} km).</span> `;
    if (f('tachOd').value && f('tachDo').value) t += doo > od ? `Najeto dnes: <b>${Math.round(doo - od)} km</b>` : '<span style="color:var(--red);">Příjezd musí být vyšší než výjezd.</span>';
    info.innerHTML = t;
  };
  const predvyplnVyjezd = () => {
    const last = f('vozidlo') ? tachStavVozidla(f('vozidlo').value) : 0;
    if (!f('tachOd').value || f('tachOd').value === predvyplneno) { f('tachOd').value = last || ''; predvyplneno = last ? String(last) : ''; }
    prepocitej();
  };
  if (f('vozidlo')) f('vozidlo').addEventListener('change', predvyplnVyjezd);
  ['tachOd', 'tachDo'].forEach(n => f(n).addEventListener('input', prepocitej));
  predvyplnVyjezd();
}

function renderJizdaModal(vychoziTyp, zaJineho = false) {
  const dnes = new Date().toISOString().slice(0,10);
  const isDriver = state.role === 'driver';
  const isDispecer = state.role === 'dispecer';
  const jeEu = vychoziTyp === 'eu';
  const vleky = state.vozidla.filter(v => jeNemotorove(v.typ));
  return `
    <div class="modal-overlay" id="jizdaModal">
      <div class="modal">
        <h2>${zaJineho ? '🚚 Jízda za řidiče' : 'Nová jízda'}</h2>
        <p class="modal-sub">${zaJineho ? 'Zapisuješ za JINÉHO řidiče, kterého jako vedoucí dopravy dozoruješ — ne za svou vlastní trasu.' : 'Vyplň údaje o jízdě.'}</p>
        <form id="jizdaForm">
          <div class="form-cols-2">
            <div class="form-row"><label>Datum *</label><input type="date" name="datum" value="${dnes}" required></div>
            <div class="form-row"><label>Řidič *</label>
              <select name="ridic" required>
                ${zaJineho ? '<option value="" disabled selected>— vyber řidiče —</option>' : ''}
                ${ridiciProVyber().map(r => { const s = kratkeJmenoRidice(r.jmeno); const vlastni = String(r.id)===String(state.driverId); return `<option value="${escH(s)}" ${!zaJineho&&(isDriver||(isDispecer&&vlastni))?'selected':''}>${escH(r.jmeno)}</option>`; }).join('')}
                ${state.ridici.length===0?'<option>Nejprve přidej řidiče</option>':''}
              </select>
              ${isDispecer && !zaJineho ? '<span style="font-size:11px; color:var(--purple-light); display:block; margin-top:4px;">Tohle je tvůj vlastní záznam. Za jiného řidiče použij tlačítko „Jízda za řidiče" na dashboardu.</span>' : ''}
            </div>
          </div>
          <div class="form-row"><label>Typ dopravy *</label>
            <select name="typ" required>
              <option value="cz" ${!jeEu?'selected':''}>🚚 Velká doprava vnitro (ČR)</option>
              <option value="eu" ${jeEu?'selected':''}>🌍 Velká doprava mimo ČR</option>
            </select>
          </div>
          <div class="form-row"><label>Vozidlo *</label>
            <select name="vozidlo" required>
              ${state.vozidla.filter(v => !jeNemotorove(v.typ)).map(v => {
                const posledni = isDriver ? state.lastVozidloPerDriver[state.driverId] : null;
                const selected = posledni ? v.spz === posledni : false;
                return `<option value="${escH(v.spz)}" ${selected?'selected':''}>${escH(v.spz)} — ${escH(v.znacka)}</option>`;
              }).join('')}
              ${state.vozidla.length===0?'<option>Nejprve přidej vozidlo</option>':''}
            </select>
            ${isDriver && state.lastVozidloPerDriver[state.driverId] ? '<span style="font-size:11px;color:var(--purple-light);">Předvyplněno podle poslední jízdy</span>' : ''}
          </div>
          <div class="form-cols-2" id="linkaRadek" style="display:none;">
            <div class="form-row"><label>Linka (pevná trasa)</label><select name="linka"><option value="">— vlastní trasa —</option></select></div>
            <div class="form-row" id="linkaSmerRow" style="display:none;"><label>Směr</label><select name="smer"></select></div>
          </div>
          <div class="form-row"><label>Místo výjezdu *</label><input type="text" name="trasaOd" required placeholder="např. Dolní Třebonín"></div>
          <div class="form-row" style="margin-bottom:6px;"><label>Vykládka (nepovinné)</label><div id="vykladkyBox"></div>
            <button type="button" class="btn btn-ghost btn-sm" id="btnDalsiVykladka">+ Další vykládka</button></div>
          <div class="form-row"><label>Cíl příjezdu *</label><input type="text" name="trasaDo" required placeholder="např. Dolní Třebonín (zpět na sklad)"></div>
          ${vleky.length ? `<div class="form-row"><label>Vlek (nepovinné)</label><select name="vlek"><option value="">— bez vleku —</option>${vleky.map(v => `<option value="${escH(v.spz)}">${escH(v.spz)} — ${escH(v.znacka || v.typ)}</option>`).join('')}</select></div>` : ''}
          <div class="form-cols-2">
            <div class="form-row"><label>Tachometr — výjezd (km)</label><input type="number" name="tachOd" min="0" step="1" placeholder="stav při výjezdu"></div>
            <div class="form-row"><label>Tachometr — příjezd (km)</label><input type="number" name="tachDo" min="0" step="1" placeholder="stav při příjezdu"></div>
          </div>
          <div id="jizdaTachInfo" style="font-size:12px; color:var(--muted); margin:-4px 0 12px;"></div>
          <div class="form-cols-2">
            <div class="form-row"><label>Čas výjezdu</label><input type="time" name="casOd"></div>
            <div class="form-row"><label>Čas příjezdu</label><input type="time" name="casDo"></div>
          </div>
          <div id="jizdaDobaInfo" style="font-size:12px; color:var(--muted); margin:-4px 0 12px;"></div>
          <div class="form-row"><label>Kilometry *</label><input type="number" name="km" required min="1" placeholder="vyplní se z tachometru, jinak zadej ručně">
            <span style="font-size:11px; color:var(--dim); margin-top:4px; display:block;">Zadáš-li stav tachometru při výjezdu i příjezdu, km se spočítají samy.</span></div>
          <div class="form-row"><label>Poznámka</label><textarea name="poznamka" rows="2"></textarea></div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="closeModal('jizdaModal')">Zrušit</button>
            <button type="submit" class="btn btn-primary">Uložit jízdu</button>
          </div>
        </form>
      </div>
    </div>
  `;
}
window.deleteJizda = function(id) { if(!confirm('Smazat jízdu?')) return; state.jizdy = state.jizdy.filter(j=>j.id!==id); saveState(); renderSection(aktualniSekceNazev('jizdy')); };

function exportJizdyCSV() {
  const isOwner = state.role === 'owner';
  const mesic = document.getElementById('jizdyMesic')?.value || '';
  let list = mojeJizdy();
  if (mesic) list = list.filter(j => j.datum.startsWith(mesic));
  const rows = [['Datum','Typ','Řidič','Vozidlo','Linka','Místo výjezdu','Vykládky','Cíl příjezdu','Vlek','Tachometr výjezd','Tachometr příjezd','km','Čas výjezdu','Čas příjezdu','Doba jízdy (min)','Poznámka'], ...list.map(j=>[j.datum,(j.typ||'cz')==='eu'?'EU':'CZ',j.ridic,j.vozidlo,j.linka||'',j.trasaOd,(j.vykladky||[]).join(' | '),j.trasaDo,j.vlek||'',j.tachOd||'',j.tachDo||'',j.km,j.casOd||'',j.casDo||'',j.dobaMin||'',j.poznamka||''])];
  const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  downloadFile('jizdy.csv','text/csv;charset=utf-8;','\uFEFF'+csv);
}

// ==========================================================
// VELKÁ DOPRAVA — CZ (vnitrostátní) a EU (mezinárodní), dvě stránky nad stejnou evidencí jízd
// ==========================================================
const VELKA_DOPRAVA_INFO = {
  cz: { nazev: 'Velká doprava (CZ – vnitrostátní)', ikona: '🚚', popis: 'Vnitrostátní přepravy po celé ČR.' },
  eu: { nazev: 'Velká doprava EU (zahraničí)', ikona: '🌍', popis: 'Mezinárodní přepravy po Evropě.' }
};

// Jízdy přihlášeného (majitel všechny, řidič své) filtrované na jeden typ dopravy
function jizdyPodleTypu(typ) {
  return mojeJizdy().filter(j => (j.typ || 'cz') === typ);
}

function renderVelkaDoprava(typ) {
  const info = VELKA_DOPRAVA_INFO[typ];
  const isOwner = state.role === 'owner';
  const list = jizdyPodleTypu(typ);
  const kmCelkem = list.reduce((s,j)=>s+(+j.km||0),0);

  // Ziskovost — jen jízdy, kde je finance vyplněné (stejná logika jako v Reportech)
  const listFinance = list.filter(j => j.financni);
  let sumFakturovano = 0, sumNaklady = 0;
  listFinance.forEach(j => {
    const f = j.financni;
    sumFakturovano += (+f.fakturovano||0);
    sumNaklady += (+f.palivo||0)+(+f.mytne||0)+(+f.clo||0)+(+f.amortizace||0)+(+f.pojisteni||0)+(+f.ridicNaklad||0)+(+f.ostatni||0);
  });
  const sumZisk = sumFakturovano - sumNaklady;
  const marze = sumFakturovano > 0 ? (sumZisk/sumFakturovano*100).toFixed(1) : '0.0';

  return `
    <div class="page-head">
      <div><h1>${info.ikona} ${info.nazev}</h1><p>${info.popis} ${isOwner ? 'Přehled všech jízd — filtruj, hledej, exportuj.' : 'Tvoje jízdy.'}</p></div>
      <div class="page-actions"><button class="btn btn-primary" id="btnAddJizdaVelka">+ Nová jízda</button></div>
    </div>

    ${isOwner ? renderLinkyKarta(typ) : ''}
    ${isOwner ? `
    <div class="metrics" style="margin-bottom:20px;">
      <div class="metric"><div class="m-label">Počet jízd</div><div class="m-value">${list.length}</div></div>
      <div class="metric"><div class="m-label">Km celkem</div><div class="m-value">${kmCelkem.toLocaleString('cs-CZ')}</div></div>
      <div class="metric"><div class="m-label">Tržby</div><div class="m-value">${sumFakturovano.toLocaleString('cs-CZ')} Kč</div>${listFinance.length < list.length ? `<div class="m-delta neutral">${listFinance.length}/${list.length} jízd s financemi</div>` : ''}</div>
      <div class="metric"><div class="m-label">Čistý zisk</div><div class="m-value" style="color:${sumZisk>=0?'var(--green)':'var(--red)'};">${sumZisk.toLocaleString('cs-CZ')} Kč</div><div class="m-delta neutral">marže ${marze} %</div></div>
    </div>
    ` : ''}

    <div class="table-wrap">
      <div class="table-toolbar">
        <input type="text" id="velkaFilter" placeholder="Hledat (řidič, trasa, vozidlo...)">
        <select id="velkaMesic">
          <option value="">Všechny měsíce</option>
          ${mesiceOptions(aktualniMesic())}
        </select>
        <div class="spacer"></div>
        <button class="btn btn-ghost btn-sm" id="btnExportVelka">📥 Export CSV</button>
      </div>
      <table class="data-table">
        <thead><tr><th>Datum</th><th>Řidič</th><th>Vozidlo</th><th>Trasa</th><th style="text-align:right">km</th><th>Poznámka</th>${isOwner?'<th style="text-align:right">Zisk</th><th></th>':''}</tr></thead>
        <tbody id="velkaBody">${renderJizdyRows(list, isOwner, false)}</tbody>
      </table>
    </div>
    ${renderJizdaModal(typ)}
    ${renderFinanceModal()}
    ${isOwner ? renderLinkaModal({ typ }) : ''}
  `;
}

function bindVelkaDoprava(typ) {
  const isOwner = state.role === 'owner';
  const sekce = typ === 'eu' ? 'velka-eu' : 'velka-cz';
  document.getElementById('btnAddJizdaVelka').addEventListener('click', () => openModal('jizdaModal'));
  document.getElementById('btnExportVelka').addEventListener('click', () => exportVelkaDopravaCSV(typ));

  function applyFilter() {
    const q = (document.getElementById('velkaFilter').value||'').toLowerCase();
    const m = document.getElementById('velkaMesic').value;
    let list = jizdyPodleTypu(typ);
    if (q) list = list.filter(j => `${j.ridic} ${jizdaTrasaText(j)} ${j.vlek||''} ${j.vozidlo} ${j.poznamka||''}`.toLowerCase().includes(q));
    if (m) list = list.filter(j => j.datum.startsWith(m));
    document.getElementById('velkaBody').innerHTML = renderJizdyRows(list, isOwner, false);
  }
  document.getElementById('velkaFilter').addEventListener('input', applyFilter);
  document.getElementById('velkaMesic').addEventListener('change', applyFilter);
  applyFilter();

  bindJizdaForm(sekce);
  if (isOwner) wireFinanceModal();
  if (isOwner) { wireLinkaModal(); mapaPanelyInit(document.getElementById('content')); }
}

// Export jízd dané kategorie (CZ/EU) i s financemi — podklad pro účetnictví/fakturaci
function exportVelkaDopravaCSV(typ) {
  const mesic = document.getElementById('velkaMesic')?.value || '';
  let list = jizdyPodleTypu(typ);
  if (mesic) list = list.filter(j => j.datum.startsWith(mesic));
  const rows = [['Datum','Řidič','Vozidlo','Linka','Místo výjezdu','Vykládky','Cíl příjezdu','Vlek','Tachometr výjezd','Tachometr příjezd','km','Čas výjezdu','Čas příjezdu','Doba jízdy (min)','Fakturováno Kč','Náklady Kč','Zisk Kč','Poznámka'], ...list.map(j => {
    const f = j.financni;
    const naklady = f ? (+f.palivo||0)+(+f.mytne||0)+(+f.clo||0)+(+f.amortizace||0)+(+f.pojisteni||0)+(+f.ridicNaklad||0)+(+f.ostatni||0) : '';
    const fakturovano = f ? (+f.fakturovano||0) : '';
    const zisk = f ? ((+f.fakturovano||0) - naklady) : '';
    return [j.datum, j.ridic, j.vozidlo, j.linka||'', j.trasaOd, (j.vykladky||[]).join(' | '), j.trasaDo, j.vlek||'', j.tachOd||'', j.tachDo||'', j.km, j.casOd||'', j.casDo||'', j.dobaMin||'', fakturovano, naklady, zisk, j.poznamka||''];
  })];
  const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  downloadFile(`velka-doprava-${typ}-${mesic||'vse'}.csv`,'text/csv;charset=utf-8;',String.fromCharCode(0xFEFF)+csv);
}

// ==========================================================
// TANKOVÁNÍ
// ==========================================================
function renderTankovani() {
  return `
    <div class="page-head">
      <div><h1>⛽ Tankování</h1><p>Evidence tankování — litry, cena, spotřeba.</p></div>
      <div class="page-actions"><button class="btn btn-primary" id="btnAddTank">+ Nové tankování</button></div>
    </div>
    <div class="table-wrap">
      <div class="table-toolbar">
        <select id="tankMesic">
          <option value="">Všechny měsíce</option>
          ${mesiceOptions(aktualniMesic())}
        </select>
        <div class="spacer"></div>
        <button class="btn btn-ghost btn-sm" id="btnExportTank">📥 Export CSV</button>
      </div>
      <table class="data-table">
        <thead><tr><th>Datum</th><th>Vozidlo</th><th>Řidič</th><th>Místo</th><th style="text-align:right">Litry</th><th style="text-align:right">Tachometr</th><th style="text-align:right">Spotřeba</th>${state.role === 'owner' ? '<th style="text-align:right">Cena</th>' : ''}<th>Účtenka</th><th></th></tr></thead>
        <tbody id="tankBody">${renderTankRows(state.tankovani)}</tbody>
      </table>
    </div>
    ${renderTankModal()}
    ${renderReceiptLightbox()}
  `;
}

// Spotřeba z tankování se stavem tachometru (metoda do plné nádrže): litry od posledního plného tankování ÷ ujeté km × 100.
// Částečná tankování mezi dvěma plnými se přičtou; záznamy bez tachometru se nedají zařadit, takže se přeskočí.
function tankSpotreby(spz, seznam) {
  const zaznamy = (seznam || state.tankovani || []).filter(t => t.vozidlo === spz && +t.tach > 0).sort((a, b) => +a.tach - +b.tach);
  const vysl = new Map();
  let predPlna = null, litryOdPlne = 0;
  zaznamy.forEach(t => {
    litryOdPlne += +t.litry || 0;
    if (t.plna === false) return;
    if (predPlna && +t.tach > +predPlna.tach) {
      const km = +t.tach - +predPlna.tach;
      vysl.set(t.id, { km, litry: litryOdPlne, spotreba: litryOdPlne / km * 100 });
    }
    predPlna = t; litryOdPlne = 0;
  });
  return vysl;
}
const spotrebaBarva = (sp, norma) => !norma ? 'var(--ice)' : sp > norma * 1.1 ? 'var(--red)' : sp > norma * 1.03 ? 'var(--amber)' : 'var(--green)';

function renderTankRows(list) {
  if (!list.length) return `<tr><td colspan="10"><div class="empty-state"><div class="empty-ic">⛽</div>Žádné záznamy.</div></td></tr>`;
  const mapy = {};
  return list.map(t=>{
    const m = mapy[t.vozidlo] || (mapy[t.vozidlo] = tankSpotreby(t.vozidlo));
    const sp = m.get(t.id), voz = state.vozidla.find(v => v.spz === t.vozidlo), norma = voz ? +voz.prumernaSpotreba || 0 : 0;
    return `
    <tr>
      <td>${formatDate(t.datum)}</td><td>${escH(t.vozidlo)}</td><td>${escH(t.ridic)}</td><td>${escH(t.misto)}</td>
      <td style="text-align:right">${escH(t.litry)} l${t.plna === false ? '<div style="font-size:11px; color:var(--dim);">nedoplněno</div>' : ''}</td>
      <td style="text-align:right">${+t.tach > 0 ? (+t.tach).toLocaleString('cs-CZ') + ' km' : '<span style="color:var(--dim);">—</span>'}</td>
      <td style="text-align:right">${sp ? `<b style="color:${spotrebaBarva(sp.spotreba, norma)};">${sp.spotreba.toFixed(1)}</b> l/100<div style="font-size:11px; color:var(--dim);">ujeto ${sp.km.toLocaleString('cs-CZ')} km${norma ? ` · norma ${norma}` : ''}</div>` : '<span style="color:var(--dim);">—</span>'}</td>
      ${state.role === 'owner' ? `<td style="text-align:right"><b>${(+t.cenaCelkem).toLocaleString('cs-CZ')} Kč</b></td>` : ''}
      <td>${t.uctenka ? `<img src="${hAttr(t.uctenka)}" class="receipt-thumb" onclick="showReceipt(this.src)" alt="Účtenka">` : '<span style="color:var(--dim);font-size:12px;">—</span>'}</td>
      <td style="display:flex;gap:6px;">
        <button class="btn btn-ghost btn-sm" onclick="editTank(${+t.id})">Upravit</button>
        <button class="btn btn-danger btn-sm" onclick="deleteTank(${+t.id})">Smazat</button>
      </td>
    </tr>
  `;}).join('');
}
function renderReceiptLightbox() {
  return `
    <div class="modal-overlay" id="receiptLightbox" onclick="closeModal('receiptLightbox')">
      <div style="max-width:90vw; max-height:90vh;" onclick="event.stopPropagation()">
        <img id="receiptLightboxImg" src="" style="max-width:100%; max-height:85vh; border-radius:12px; display:block;">
        <button class="btn btn-ghost btn-block" style="margin-top:12px;" onclick="closeModal('receiptLightbox')">Zavřít</button>
      </div>
    </div>
  `;
}
window.showReceipt = function(src) {
  document.getElementById('receiptLightboxImg').src = src;
  openModal('receiptLightbox');
};

function renderTankModal(t={}, zaJineho = false) {
  const dnes = new Date().toISOString().slice(0,10);
  const isDriver = state.role === 'driver';
  const isDispecer = state.role === 'dispecer';
  return `
    <div class="modal-overlay" id="tankModal">
      <div class="modal">
        <h2>${zaJineho ? '⛽ Tankování za řidiče' : (t.id?'Upravit tankování':'Nové tankování')}</h2>
        <p class="modal-sub">${zaJineho ? 'Zapisuješ za JINÉHO řidiče, kterého jako vedoucí dopravy dozoruješ — ne za svou vlastní trasu.' : (t.id?'Uprav údaje o tankování.':'Zápis o tankování — klidně vyfoť účtenku.')}</p>
        <form id="tankForm">
          <input type="hidden" name="editId" value="${escH(t.id||'')}">
          <input type="hidden" name="uctenkaData" id="uctenkaDataField" value="${hAttr(t.uctenka)}">
          <div class="form-cols-2">
            <div class="form-row"><label>Datum *</label><input type="date" name="datum" value="${escH(t.datum||dnes)}" required></div>
            <div class="form-row"><label>Místo *</label><input type="text" name="misto" required value="${escH(t.misto||'')}" placeholder="např. OMV Praha"></div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Vozidlo *</label>
              <select name="vozidlo" required>
                ${state.vozidla.filter(v => !jeNemotorove(v.typ)).map(v => {
                  const posledni = isDriver ? state.lastVozidloPerDriver[state.driverId] : null;
                  const selected = t.vozidlo ? v.spz === t.vozidlo : (posledni ? v.spz === posledni : false);
                  return `<option ${selected?'selected':''}>${escH(v.spz)}</option>`;
                }).join('')}
              </select>
              ${!t.id && isDriver && state.lastVozidloPerDriver[state.driverId] ? '<span style="font-size:11px;color:var(--purple-light);">Předvyplněno podle posledního tankování</span>' : ''}
            </div>
            <div class="form-row"><label>Řidič *</label>
              <select name="ridic" required>
                ${zaJineho ? '<option value="" disabled selected>— vyber řidiče —</option>' : ''}
                ${ridiciProVyber().map(r => {
                  const s = kratkeJmenoRidice(r.jmeno);
                  const vlastni = String(r.id)===String(state.driverId);
                  const selected = t.ridic ? t.ridic === s : (!zaJineho && (isDriver || (isDispecer && vlastni)));
                  return `<option value="${escH(s)}" ${selected?'selected':''}>${escH(s)}</option>`;
                }).join('')}
              </select>
              ${isDispecer && !zaJineho ? '<span style="font-size:11px; color:var(--purple-light); display:block; margin-top:4px;">Tohle je tvůj vlastní záznam. Za jiného řidiče použij tlačítko „Tankování za řidiče" na dashboardu.</span>' : ''}
            </div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Litry *</label><input type="number" name="litry" step="0.01" required value="${escH(t.litry||'')}"></div>
            <div class="form-row"><label>Cena celkem (Kč) *</label><input type="number" name="cenaCelkem" step="0.01" required value="${escH(t.cenaCelkem||'')}"></div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Stav tachometru (km)</label><input type="number" name="tach" min="0" step="1" value="${escH(t.tach||'')}" placeholder="přečti z palubní desky"></div>
            <div class="form-row"><label style="display:flex; align-items:center; gap:8px; cursor:pointer; margin-top:24px; text-transform:none; letter-spacing:0; font-size:13px;"><input type="checkbox" name="plna" ${t.plna === false ? '' : 'checked'} style="width:18px; height:18px;"> Natankováno do plné nádrže</label></div>
          </div>
          <div id="tankSpotrebaInfo" style="font-size:12px; color:var(--muted); margin:-4px 0 12px;"></div>
          <div class="form-row">
            <label>📷 Fotka účtenky (nepovinné)</label>
            <input type="file" name="uctenkaFile" id="uctenkaInput" accept="image/*" capture="environment">
            <div id="uctenkaPreviewWrap" style="${t.uctenka?'':'display:none;'} margin-top:10px;">
              <img id="uctenkaPreview" src="${hAttr(t.uctenka)}" style="max-width:160px; border-radius:8px; border:1px solid var(--border-c);">
              <button type="button" class="btn btn-ghost btn-sm" id="btnRemoveUctenka" style="margin-left:10px;">Odebrat fotku</button>
            </div>
            <span style="font-size:11.5px; color:var(--dim); margin-top:4px; display:block;">Fotka se zmenší, aby zbytečně nezabírala místo. Slouží jako doklad k záznamu.</span>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="closeModal('tankModal')">Zrušit</button>
            <button type="submit" class="btn btn-primary">${t.id?'Uložit změny':'Uložit'}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

// Připojí posluchače na aktuální (právě vykreslený) tankModal formulář.
// Voláno vždy po vykreslení nového modalu — DOM uzel je vždy čerstvý, takže nehrozí zdvojení listenerů.
function wireTankModal() {
  const uctenkaInput = document.getElementById('uctenkaInput');
  const uctenkaDataField = document.getElementById('uctenkaDataField');

  uctenkaInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    resizeImageToBase64(file, 900, 0.72).then(base64 => {
      uctenkaDataField.value = base64;
      document.getElementById('uctenkaPreview').src = base64;
      document.getElementById('uctenkaPreviewWrap').style.display = 'block';
    });
  });
  document.getElementById('btnRemoveUctenka').addEventListener('click', () => {
    uctenkaDataField.value = '';
    uctenkaInput.value = '';
    document.getElementById('uctenkaPreviewWrap').style.display = 'none';
  });

  // Živý náhled: poslední známý stav vozidla a spotřeba, kterou by toto tankování dalo
  const tankForm = document.getElementById('tankForm'), info = document.getElementById('tankSpotrebaInfo');
  const prepocitejSpotrebu = () => {
    const f = (n) => tankForm.elements[n], spz = f('vozidlo').value, tach = +f('tach').value, litry = +f('litry').value;
    const last = tachStavVozidla(spz), editId = +f('editId').value || null;
    let t = last ? `Poslední známý stav tohoto vozidla: <b>${last.toLocaleString('cs-CZ')} km</b>. ` : '';
    if (f('tach').value && !editId && last && tach < last) t += '<span style="color:var(--amber);">⚠ Zadaný stav je nižší než poslední známý.</span> ';
    if (f('tach').value && litry > 0) {
      const seznam = state.tankovani.filter(x => x.id !== editId).concat([{ id: '__nove', vozidlo: spz, tach, litry, plna: f('plna').checked }]);
      const sp = tankSpotreby(spz, seznam).get('__nove');
      const voz = state.vozidla.find(v => v.spz === spz), norma = voz ? +voz.prumernaSpotreba || 0 : 0;
      if (sp) t += `Od posledního plného tankování ujeto <b>${sp.km.toLocaleString('cs-CZ')} km</b> → spotřeba <b style="color:${spotrebaBarva(sp.spotreba, norma)};">${sp.spotreba.toFixed(1)} l/100 km</b>${norma ? ` (norma ${norma})` : ''}.`;
      else t += f('plna').checked ? 'Spotřeba se spočítá od příštího tankování do plné nádrže.' : 'Spotřeba se dopočítá při příštím tankování do plné nádrže.';
    }
    info.innerHTML = t;
  };
  ['tach', 'litry', 'vozidlo', 'plna'].forEach(n => tankForm.elements[n].addEventListener('input', prepocitejSpotrebu));
  tankForm.elements['vozidlo'].addEventListener('change', prepocitejSpotrebu);
  prepocitejSpotrebu();

  document.getElementById('tankForm').addEventListener('submit', (e) => {
    e.preventDefault(); const fd = new FormData(e.target);
    const vozidlo = fd.get('vozidlo');
    const editId = fd.get('editId');
    const data = {
      datum: fd.get('datum'), vozidlo, ridic: fd.get('ridic'), driverId: idRidiceZVyberu(fd.get('ridic')),
      misto: fd.get('misto'), litry: +fd.get('litry'), cenaCelkem: +fd.get('cenaCelkem'),
      tach: fd.get('tach') !== '' && fd.get('tach') !== null ? +fd.get('tach') : null, plna: fd.get('plna') === 'on',
      uctenka: fd.get('uctenkaData') || null
    };
    if (editId) {
      const idx = state.tankovani.findIndex(t=>t.id===+editId);
      if (idx>=0) state.tankovani[idx] = { ...state.tankovani[idx], ...data };
    } else {
      state.tankovani.unshift({ id: Date.now(), ...data });
    }
    if (state.role === 'driver' && state.driverId) {
      state.lastVozidloPerDriver[state.driverId] = vozidlo;
    }
    saveState(); closeModal('tankModal'); renderSection('tankovani');
  });
}

function bindTankovani() {
  wireTankModal();
  document.getElementById('btnAddTank').addEventListener('click', () => {
    // Nahradí modal čerstvou prázdnou verzí (kdyby předtím byl otevřený s daty k editaci)
    document.getElementById('content').querySelector('.modal-overlay#tankModal').outerHTML = renderTankModal();
    wireTankModal();
    openModal('tankModal');
  });

  document.getElementById('tankMesic').addEventListener('change', (e) => {
    const m = e.target.value;
    const list = m ? state.tankovani.filter(t => t.datum.startsWith(m)) : state.tankovani;
    document.getElementById('tankBody').innerHTML = renderTankRows(list);
  });
  document.getElementById('tankMesic').dispatchEvent(new Event('change'));
  document.getElementById('btnExportTank').addEventListener('click', exportTankovaniCSV);
}

function exportTankovaniCSV() {
  const mesic = document.getElementById('tankMesic')?.value || '';
  const list = mesic ? state.tankovani.filter(t => t.datum.startsWith(mesic)) : state.tankovani;
  const jeMajitel = state.role === 'owner';
  const mapy = {};
  const rows = [['Datum','Vozidlo','Řidič','Místo','Litry','Tachometr','Do plné nádrže','Spotřeba l/100 km', ...(jeMajitel ? ['Cena celkem','Cena za litr'] : [])], ...list.map(t => {
    const cenaZaLitr = (+t.litry) > 0 ? (+t.cenaCelkem / +t.litry).toFixed(2) : '';
    const sp = (mapy[t.vozidlo] || (mapy[t.vozidlo] = tankSpotreby(t.vozidlo))).get(t.id);
    return [t.datum, t.vozidlo, t.ridic, t.misto, t.litry, t.tach || '', t.plna === false ? 'ne' : 'ano', sp ? sp.spotreba.toFixed(1) : '', ...(jeMajitel ? [t.cenaCelkem, cenaZaLitr] : [])];
  })];
  const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  downloadFile('tankovani.csv','text/csv;charset=utf-8;','﻿'+csv);
}
window.editTank = function(id) {
  const t = state.tankovani.find(t=>t.id===id);
  if (!t) return;
  document.getElementById('content').querySelector('.modal-overlay#tankModal').outerHTML = renderTankModal(t);
  wireTankModal();
  openModal('tankModal');
};
window.deleteTank = function(id) { if(!confirm('Smazat záznam?')) return; state.tankovani = state.tankovani.filter(t=>t.id!==id); saveState(); renderSection('tankovani'); };

// Zmenší fotku na max šířku a zakóduje do base64 (JPEG), ať nezaplní localStorage
function resizeImageToBase64(file, maxWidth, quality) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

// ==========================================================
// VOZIDLA — CRUD + EDITACE
// ==========================================================
function renderVozidla() {
  return `
    <div class="page-head">
      <div><h1>🚛 Vozidla</h1><p>Přehled vozového parku, STK a pojistek.</p></div>
      <div class="page-actions"><button class="btn btn-primary" id="btnAddVozidlo">+ Nové vozidlo</button></div>
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>SPZ</th><th>Typ</th><th>Značka</th><th>STK</th><th>Pojistka</th><th>Dálniční známka</th><th>Tachograf</th><th>Provozní údaje</th><th>Poznámka</th><th></th></tr></thead>
        <tbody>
          ${state.vozidla.length===0 ? `<tr><td colspan="10"><div class="empty-state"><div class="empty-ic">🚛</div>Žádná vozidla — přidej první.</div></td></tr>` :
          state.vozidla.map(v=>{
            const maTacho = TACHO_TYPY.includes(v.typ);
            const tachStav = tachStavVozidla(v.spz), sk = servisKmStav(v);
            return `
            <tr style="cursor:pointer;" onclick="openVozidloDetail(${+v.id})" title="Klikni pro historii tankování a spotřeby">
              <td><b>${escH(v.spz)}</b><div style="font-size:11.5px; margin-top:2px;">${v.doprava==='mala'?'<span class="badge ok">📰 Malá</span>':v.doprava==='velka'?'<span class="badge warn">🚛 Velká</span>':''}${v.ridicId?` <span style="color:var(--muted);">👷 ${escH((state.ridici.find(r=>String(r.id)===String(v.ridicId))||{}).jmeno||'')}</span>`:''}</div></td><td>${escH(v.typ)}</td><td>${escH(v.znacka)}</td>
              <td>${formatDate(v.stk)} ${termBadge(v.stk)}</td>
              <td>${formatDate(v.pojistka)} ${termBadge(v.pojistka)}</td>
              <td>${v.dalnicniZnamka ? formatDate(v.dalnicniZnamka)+' '+termBadge(v.dalnicniZnamka) : '<span style="color:var(--dim);font-size:12px;">—</span>'}</td>
              <td>${maTacho ? (v.posledniStazeniTacho ? formatDate(v.posledniStazeniTacho)+' '+stazeniBadge(v.posledniStazeniTacho,90) : '<span style="color:var(--dim);font-size:12px;">nikdy</span>') : '<span style="color:var(--dim);font-size:12px;">—</span>'}</td>
              <td style="font-size:12.5px; line-height:1.6; white-space:nowrap;">${[
                tachStav ? `Tachometr <b>${tachStav.toLocaleString('cs-CZ')} km</b>` : '',
                sk ? (sk.zbyva <= 0 ? `<span style="color:var(--red);">Servis po intervalu o <b>${(-sk.zbyva).toLocaleString('cs-CZ')} km</b></span>` : `Servis za <b${sk.zbyva <= 1000 ? ' style="color:var(--amber);"' : ''}>${sk.zbyva.toLocaleString('cs-CZ')} km</b>`) : '',
                v.amortizaceKm ? `Amortizace <b>${(+v.amortizaceKm).toLocaleString('cs-CZ')} Kč/km</b>` : '',
                v.mytoKm ? `Mýto <b>${(+v.mytoKm).toLocaleString('cs-CZ')} Kč/km</b>` : '',
                v.prumernaSpotreba ? `Spotřeba <b>${(+v.prumernaSpotreba).toLocaleString('cs-CZ')} l/100 km</b>` : '',
                v.objemNadrze ? `Nádrž <b>${(+v.objemNadrze).toLocaleString('cs-CZ')} l</b>` : '',
                v.servisKm ? `Servis <b>${(+v.servisKm).toLocaleString('cs-CZ')} Kč/km</b>` : '',
                v.fixniMesicne ? `Fixní <b>${(+v.fixniMesicne).toLocaleString('cs-CZ')} Kč/měs.</b>` : ''
              ].filter(Boolean).join('<br>') || '<span style="color:var(--dim);">—</span>'}</td>
              <td style="color:var(--muted);font-size:12.5px;">${escH(v.poznamka||'—')}</td>
              <td style="display:flex;gap:6px;" onclick="event.stopPropagation()">
                ${+v.servisPoKm > 0 ? `<button class="btn btn-ghost btn-sm" onclick="servisProveden(${+v.id})">🔧 Servis proveden</button>` : ''}
                ${maTacho ? `<button class="btn btn-ghost btn-sm" onclick="stazenoTachoDnes(${+v.id})">📡 Staženo dnes</button>` : ''}
                <button class="btn btn-ghost btn-sm" onclick="editVozidlo(${+v.id})">Upravit</button>
                <button class="btn btn-danger btn-sm" onclick="deleteVozidlo(${+v.id})">Smazat</button>
              </td>
            </tr>
          `;}).join('')}
        </tbody>
      </table>
    </div>
    ${renderVozidloModal()}
  `;
}
// Nemotorová vozidla (vlek, návěs) nemají spotřebu, nádrž ani se netankují
const NEMOTOROVE_TYPY = ['Přípojný vlek', 'Návěs'];
const TACHO_TYPY = ['Kamion', 'Tahač', 'Sólo'];   // vozidla s tachografem (stahování každých 90 dní)
const jeNemotorove = (typ) => NEMOTOROVE_TYPY.includes(typ);

function renderVozidloModal(v={}) {
  return `
    <div class="modal-overlay" id="vozidloModal">
      <div class="modal">
        <h2 id="vozidloModalTitle">${v.id?'Upravit vozidlo':'Nové vozidlo'}</h2>
        <p class="modal-sub">Vyplň údaje o vozidle.</p>
        <form id="vozidloForm">
          <input type="hidden" name="editId" value="${escH(v.id||'')}">
          <div class="form-cols-2">
            <div class="form-row"><label>SPZ *</label><input type="text" name="spz" required value="${escH(v.spz||'')}" placeholder="např. 3C1 2345"></div>
            <div class="form-row"><label>Typ *</label>
              <select name="typ" required>
                ${['Dodávka','Sólo','Kamion','Tahač','Návěs','Přípojný vlek','Jiné'].map(t=>`<option ${v.typ===t?'selected':''}>${t}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="form-row"><label>Značka a model *</label><input type="text" name="znacka" required value="${escH(v.znacka||'')}" placeholder="např. Mercedes Sprinter 316"></div>
          <div class="form-cols-2">
            <div class="form-row"><label>Doprava</label>
              <select name="doprava">
                <option value="" ${!v.doprava?'selected':''}>— nezařazeno —</option>
                <option value="mala" ${v.doprava==='mala'?'selected':''}>📰 Malá doprava</option>
                <option value="velka" ${v.doprava==='velka'?'selected':''}>🚛 Velká doprava</option>
              </select>
            </div>
            <div class="form-row"><label>Přiřazený řidič</label>
              <select name="ridicId">
                <option value="">— zatím nikdo —</option>
                ${state.ridici.map(r => `<option value="${escH(r.id)}" ${String(v.ridicId)===String(r.id)?'selected':''}>${escH(r.jmeno)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>STK platná do</label><input type="date" name="stk" value="${escH(v.stk||'')}"></div>
            <div class="form-row"><label>Pojistka platná do</label><input type="date" name="pojistka" value="${escH(v.pojistka||'')}"></div>
          </div>
          <div class="form-row"><label>Dálniční známka platná do</label><input type="date" name="dalnicniZnamka" value="${escH(v.dalnicniZnamka||'')}"></div>
          <div class="form-row" id="tachoFieldWrap" style="${TACHO_TYPY.includes(v.typ)?'':'display:none;'}">
            <label>Poslední stažení tachografu</label>
            <input type="date" name="posledniStazeniTacho" value="${escH(v.posledniStazeniTacho||'')}">
            <span style="font-size:11.5px; color:var(--dim); margin-top:4px; display:block;">Povinné stahovat každých 90 dní. Jen u kamionu a tahače.</span>
          </div>
          <div class="form-row">
            <label>Amortizace (Kč/km)</label>
            <input type="number" name="amortizaceKm" step="0.1" min="0" value="${escH(v.amortizaceKm||'')}" placeholder="např. 3.0">
            <span style="font-size:11.5px; color:var(--dim); margin-top:4px; display:block;">Odhad opotřebení vozidla na kilometr — použije se pro výpočet zisku na jízdu.</span>
          </div>
          <div class="form-cols-2">
            <div class="form-row">
              <label>Mýto (Kč/km)</label>
              <input type="number" name="mytoKm" step="0.01" min="0" value="${escH(v.mytoKm||'')}" placeholder="např. 2.5">
            </div>
            <div class="form-row">
              <label>Průměrná spotřeba (l/100 km)</label>
              <input type="number" name="prumernaSpotreba" step="0.1" min="0" value="${escH(v.prumernaSpotreba||'')}" placeholder="např. 28">
            </div>
          </div>
          <div class="form-row">
            <label>Velikost palivové nádrže (l)</label>
            <input type="number" name="objemNadrze" step="1" min="0" value="${escH(v.objemNadrze||'')}" placeholder="např. 400">
          </div>
          <div class="form-cols-2">
            <div class="form-row">
              <label>Servis a pneu (Kč/km)</label>
              <input type="number" name="servisKm" step="0.01" min="0" value="${escH(v.servisKm||'')}" placeholder="např. 1.2">
            </div>
            <div class="form-row">
              <label>Fixní náklady (Kč/měsíc)</label>
              <input type="number" name="fixniMesicne" step="1" min="0" value="${escH(v.fixniMesicne||'')}" placeholder="leasing, pojištění, daň…">
            </div>
          </div>
          <div class="form-cols-2">
            <div class="form-row">
              <label>Servis po každých (km)</label>
              <input type="number" name="servisPoKm" min="0" step="500" value="${escH(v.servisPoKm||'')}" placeholder="např. 15000">
            </div>
            <div class="form-row">
              <label>Tachometr při posledním servisu (km)</label>
              <input type="number" name="servisTachStav" min="0" step="1" value="${escH(v.servisTachStav||'')}" placeholder="např. 120000">
            </div>
          </div>
          <p style="font-size:11.5px; color:var(--dim); margin:-6px 0 14px;">Tyhle sazby se používají v tlačítku „Dopočítat" ve financích jízdy a v přehledu nákladovosti a ziskovosti vozidel (Reporty). Vidí je jen majitel.</p>
          <div class="form-row"><label>Poznámka</label><input type="text" name="poznamka" value="${escH(v.poznamka||'')}" placeholder="např. V provozu"></div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="closeModal('vozidloModal')">Zrušit</button>
            <button type="submit" class="btn btn-primary">${v.id?'Uložit změny':'Přidat vozidlo'}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}
function bindVozidla() {
  document.getElementById('btnAddVozidlo').addEventListener('click', () => openModal('vozidloModal'));
  const typSelect = document.querySelector('#vozidloForm [name="typ"]');
  if (typSelect) {
    const prepni = () => {
      document.getElementById('tachoFieldWrap').style.display = TACHO_TYPY.includes(typSelect.value) ? '' : 'none';
      const bez = jeNemotorove(typSelect.value);
      ['prumernaSpotreba', 'objemNadrze', 'mytoKm'].forEach(n => { const r = typSelect.form[n]?.closest('.form-row'); if (r) r.style.display = bez ? 'none' : ''; });
    };
    typSelect.addEventListener('change', prepni);
    prepni();
  }
  document.getElementById('vozidloForm').addEventListener('submit', (e) => {
    e.preventDefault(); const fd = new FormData(e.target);
    const editId = fd.get('editId');
    const data = { spz: fd.get('spz'), typ: fd.get('typ'), znacka: fd.get('znacka'), stk: fd.get('stk'), pojistka: fd.get('pojistka'), dalnicniZnamka: fd.get('dalnicniZnamka') || null, poznamka: fd.get('poznamka'), amortizaceKm: +fd.get('amortizaceKm') || 0, mytoKm: +fd.get('mytoKm') || 0, prumernaSpotreba: +fd.get('prumernaSpotreba') || 0, objemNadrze: +fd.get('objemNadrze') || 0, servisKm: +fd.get('servisKm') || 0, fixniMesicne: +fd.get('fixniMesicne') || 0, servisPoKm: +fd.get('servisPoKm') || 0, servisTachStav: +fd.get('servisTachStav') || 0, posledniStazeniTacho: fd.get('posledniStazeniTacho') || null, doprava: fd.get('doprava') || '', ridicId: fd.get('ridicId') || null };
    if (editId) {
      const idx = state.vozidla.findIndex(v=>v.id===+editId);
      if (idx>=0) state.vozidla[idx] = { ...state.vozidla[idx], ...data };
    } else {
      state.vozidla.push({ id: Date.now(), ...data });
    }
    saveState(); closeModal('vozidloModal'); renderSection('vozidla');
  });
}
// Detail vozidla: historie tankování a spotřeby (klik na řádek ve Vozidlech)
function spotrebaGraf(body, norma) {
  if (!body.length) return '';
  const W = 600, H = 150, pad = 26, max = Math.max(...body.map(b => b.sp), norma || 0) * 1.2 || 1;
  const step = (W - 2 * pad) / body.length, bw = Math.min(44, step - 8), vyska = H - 40;
  const bars = body.map((b, i) => {
    const h = Math.max(2, b.sp / max * vyska), x = pad + i * step + (step - bw) / 2, y = H - 22 - h;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${spotrebaBarva(b.sp, norma)}"><title>${b.label}: ${b.sp.toFixed(1)} l/100 km</title></rect>
      <text x="${(x + bw / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" font-size="10" text-anchor="middle" fill="currentColor">${b.sp.toFixed(1)}</text>
      <text x="${(x + bw / 2).toFixed(1)}" y="${H - 7}" font-size="9" text-anchor="middle" fill="currentColor" opacity="0.6">${b.label}</text>`;
  }).join('');
  const yn = norma ? H - 22 - norma / max * vyska : null;
  const nl = norma ? `<line x1="${pad}" x2="${W - pad}" y1="${yn.toFixed(1)}" y2="${yn.toFixed(1)}" stroke="currentColor" stroke-dasharray="4 3" opacity="0.55"/><text x="${W - pad}" y="${(yn - 3).toFixed(1)}" font-size="9" text-anchor="end" fill="currentColor" opacity="0.7">norma ${norma}</text>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%; height:auto; color:var(--muted); margin:8px 0 14px;">${bars}${nl}</svg>`;
}
window.openVozidloDetail = function(id) {
  const v = state.vozidla.find(x => x.id === id); if (!v) return;
  const stare = document.getElementById('vozidloDetailModal'); if (stare) stare.remove();
  const jeMajitel = state.role === 'owner';
  const tank = state.tankovani.filter(t => t.vozidlo === v.spz).sort((a, b) => String(b.datum).localeCompare(String(a.datum)) || (+b.tach || 0) - (+a.tach || 0));
  const sp = tankSpotreby(v.spz);
  let kmSp = 0, lSp = 0; sp.forEach(x => { kmSp += x.km; lSp += x.litry; });
  const prum = kmSp > 0 ? lSp / kmSp * 100 : 0, norma = +v.prumernaSpotreba || 0;
  const litryCelkem = tank.reduce((s, t) => s + (+t.litry || 0), 0), kcCelkem = tank.reduce((s, t) => s + (+t.cenaCelkem || 0), 0);
  const tachStav = tachStavVozidla(v.spz);
  const krat = (iso) => { const [, m, d] = String(iso).split('-'); return `${+d}. ${+m}.`; };
  const body = tank.filter(t => sp.has(t.id)).sort((a, b) => +a.tach - +b.tach).slice(-12).map(t => ({ sp: sp.get(t.id).spotreba, label: krat(t.datum) }));
  const mes = {};
  tank.forEach(t => {
    const m = String(t.datum).slice(0, 7), o = mes[m] || (mes[m] = { l: 0, kc: 0, km: 0, lSp: 0 });
    o.l += +t.litry || 0; o.kc += +t.cenaCelkem || 0;
    const x = sp.get(t.id); if (x) { o.km += x.km; o.lSp += x.litry; }
  });
  const mesice = Object.keys(mes).sort().reverse();
  const nazvyMesicu = ['Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen', 'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'];
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay open" id="vozidloDetailModal"><div class="modal" style="max-width:820px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px;">
        <div><h2 style="margin-bottom:2px;">🚛 ${escH(v.spz)} — ${escH(v.znacka || v.typ || '')}</h2>
          <p class="modal-sub" style="margin-bottom:0;">${escH(v.typ || '')}${v.doprava === 'mala' ? ' · malá doprava' : v.doprava === 'velka' ? ' · velká doprava' : ''}${v.ridicId ? ` · 👷 ${escH(jmenoRidiceId(v.ridicId))}` : ''}${tachStav ? ` · tachometr ${tachStav.toLocaleString('cs-CZ')} km` : ''}${v.objemNadrze ? ` · nádrž ${escH(v.objemNadrze)} l` : ''}</p></div>
        <button class="btn btn-ghost btn-sm" onclick="document.getElementById('vozidloDetailModal').remove()">✕</button>
      </div>
      <div class="metrics" style="margin:12px 0;">
        <div class="metric"><div class="m-label">Průměrná spotřeba</div><div class="m-value" style="color:${prum ? spotrebaBarva(prum, norma) : 'var(--white)'};">${prum ? prum.toFixed(1) + ' l/100' : '—'}</div><div class="m-delta neutral">${norma ? 'norma ' + norma + ' l/100 km' : 'norma nezadána'}${prum && norma ? ` · ${prum >= norma ? '+' : ''}${((prum - norma) / norma * 100).toFixed(0)} %` : ''}</div></div>
        <div class="metric"><div class="m-label">Tankování</div><div class="m-value">${tank.length}</div><div class="m-delta neutral">${Math.round(litryCelkem).toLocaleString('cs-CZ')} l celkem</div></div>
        <div class="metric"><div class="m-label">Ujeto (podle tachometru)</div><div class="m-value">${kmSp ? kmSp.toLocaleString('cs-CZ') + ' km' : '—'}</div><div class="m-delta neutral">mezi plnými tankováními</div></div>
        ${jeMajitel ? `<div class="metric"><div class="m-label">Za palivo</div><div class="m-value">${Math.round(kcCelkem).toLocaleString('cs-CZ')} Kč</div><div class="m-delta neutral">${litryCelkem > 0 ? (kcCelkem / litryCelkem).toFixed(1) + ' Kč/l' : ''}</div></div>` : ''}
      </div>
      ${body.length ? `<div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase;">Spotřeba po jednotlivých tankováních (l/100 km)</div>${spotrebaGraf(body, norma)}` : `<p class="csub">${tank.length ? 'Spotřebu zatím nejde spočítat — chybí stav tachometru u tankování (stačí dvě plná tankování se stavem tachometru).' : 'U tohoto vozidla zatím není žádné tankování.'}</p>`}
      ${mesice.length ? `
      <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin:6px 0 8px;">Po měsících</div>
      <table class="data-table" style="margin-bottom:16px;"><thead><tr><th>Měsíc</th><th style="text-align:right">Litry</th><th style="text-align:right">Ujeto km</th><th style="text-align:right">Spotřeba</th>${jeMajitel ? '<th style="text-align:right">Kč</th>' : ''}</tr></thead><tbody>
        ${mesice.map(m => { const o = mes[m], s = o.km > 0 ? o.lSp / o.km * 100 : 0; const [y, mm] = m.split('-'); return `<tr><td>${nazvyMesicu[+mm - 1]} ${escH(y)}</td><td style="text-align:right">${Math.round(o.l).toLocaleString('cs-CZ')} l</td><td style="text-align:right">${o.km ? o.km.toLocaleString('cs-CZ') : '—'}</td><td style="text-align:right">${s ? `<b style="color:${spotrebaBarva(s, norma)};">${s.toFixed(1)}</b> l/100` : '—'}</td>${jeMajitel ? `<td style="text-align:right">${Math.round(o.kc).toLocaleString('cs-CZ')} Kč</td>` : ''}</tr>`; }).join('')}
      </tbody></table>
      <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin-bottom:8px;">Historie tankování</div>
      <table class="data-table"><thead><tr><th>Datum</th><th>Řidič</th><th>Místo</th><th style="text-align:right">Litry</th><th style="text-align:right">Tachometr</th><th style="text-align:right">Ujeto</th><th style="text-align:right">Spotřeba</th>${jeMajitel ? '<th style="text-align:right">Kč</th>' : ''}</tr></thead><tbody>
        ${tank.map(t => { const x = sp.get(t.id); return `<tr><td>${formatDate(t.datum)}</td><td>${escH(t.ridic)}</td><td>${escH(t.misto)}</td><td style="text-align:right">${escH(t.litry)} l${t.plna === false ? '<div style="font-size:11px; color:var(--dim);">nedoplněno</div>' : ''}</td><td style="text-align:right">${+t.tach > 0 ? (+t.tach).toLocaleString('cs-CZ') : '—'}</td><td style="text-align:right">${x ? x.km.toLocaleString('cs-CZ') + ' km' : '—'}</td><td style="text-align:right">${x ? `<b style="color:${spotrebaBarva(x.spotreba, norma)};">${x.spotreba.toFixed(1)}</b>` : '—'}</td>${jeMajitel ? `<td style="text-align:right">${(+t.cenaCelkem || 0).toLocaleString('cs-CZ')} Kč</td>` : ''}</tr>`; }).join('')}
      </tbody></table>` : ''}
    </div></div>`);
};

window.editVozidlo = function(id) {
  const v = state.vozidla.find(v=>v.id===id);
  if (!v) return;
  document.getElementById('content').querySelector('.modal-overlay').remove();
  document.getElementById('content').insertAdjacentHTML('beforeend', renderVozidloModal(v));
  bindVozidla();
  openModal('vozidloModal');
};
window.deleteVozidlo = function(id) { if(!confirm('Smazat vozidlo?')) return; state.vozidla = state.vozidla.filter(v=>v.id!==id); saveState(); renderSection('vozidla'); };
window.stazenoTachoDnes = function(id) {
  const v = state.vozidla.find(v=>v.id===id);
  if (!v) return;
  v.posledniStazeniTacho = toISO(new Date());
  saveState(); renderSection('vozidla');
};

// ==========================================================
// ŘIDIČI — CRUD + EDITACE
// ==========================================================
const RIDICI_FILTRY = [['vse', 'Všichni'], ['mala', '📰 Malá doprava'], ['velka', '🚛 Velká doprava'], ['eon', '🚐 Eon'], ['nezarazeno', 'Nezařazení']];
function ridiciPodleFiltru(f) {
  if (f === 'mala') return state.ridici.filter(r => r.malaDoprava);
  if (f === 'velka') return state.ridici.filter(r => r.velkaDoprava);
  if (f === 'eon') return state.ridici.filter(r => r.eon);
  if (f === 'nezarazeno') return state.ridici.filter(r => !r.malaDoprava && !r.velkaDoprava && !r.eon);
  return state.ridici;
}
window.setRidiciFilter = function(f) { window._ridiciFilter = f; renderSection('ridici'); };

function renderRidici() {
  const filtr = window._ridiciFilter || 'vse';
  const seznam = ridiciPodleFiltru(filtr);
  return `
    <div class="page-head">
      <div><h1>👷 Řidiči</h1><p>Seznam řidičů, kam jsou zařazení (malá / velká doprava), karty, průkazy a jejich výkon.</p></div>
      <div class="page-actions"><button class="btn btn-ghost" onclick="openPinDialog('owner','majitele')">🔑 PIN majitele</button><button class="btn btn-primary" id="btnAddRidic">+ Nový řidič</button></div>
    </div>
    <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
      ${RIDICI_FILTRY.map(([k, n]) => `<button class="btn ${filtr===k?'btn-primary':'btn-ghost'} btn-sm" onclick="setRidiciFilter('${k}')">${n} (${ridiciPodleFiltru(k).length})</button>`).join('')}
    </div>
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>Jméno</th><th>Telefon</th><th>Skupina</th><th style="text-align:right">Jízd</th><th style="text-align:right">km celkem</th><th style="text-align:right">Zisk</th><th>Karty</th><th>Stažení karty</th><th></th></tr></thead>
        <tbody>
          ${seznam.length===0 ? `<tr><td colspan="9"><div class="empty-state"><div class="empty-ic">👷</div>${state.ridici.length===0 ? 'Žádní řidiči — přidej prvního.' : 'Žádný řidič v tomhle zařazení.'}</div></td></tr>` :
          seznam.map(r=>{
            const stats = ridicStats(r);
            return `
            <tr>
              <td><b>${escH(r.jmeno)}</b> ${r.vedouciDopravy ? '<span class="badge info" title="Vedoucí dopravy — zapisuje i za jiné řidiče, bez financí">🧭 vedoucí</span>' : ''}
                ${r.malaDoprava ? '<span class="badge ok" title="Jezdí malou dopravu">📰 Malá</span>' : ''}${r.velkaDoprava ? '<span class="badge warn" title="Jezdí velkou dopravu">🚛 Velká</span>' : ''}${r.eon ? '<span class="badge info" title="Trasa 20001+ (Eon)">🚐 Eon</span>' : ''}</td>
              <td><a href="tel:${escH(r.telefon.replace(/\s/g,''))}" style="color:var(--cyan);">${escH(r.telefon)}</a></td>
              <td><span class="badge info">${escH(r.skupina)}</span></td>
              <td style="text-align:right">${stats.pocetJizd}</td>
              <td style="text-align:right">${stats.kmCelkem.toLocaleString('cs-CZ')}</td>
              <td style="text-align:right">${stats.pocetJizdSFinance>0 ? `<b style="color:${stats.zisk>=0?'var(--green)':'var(--red)'};">${stats.zisk.toLocaleString('cs-CZ')} Kč</b>` : '<span style="color:var(--dim);font-size:12px;">—</span>'}</td>
              <td>${termBadge(r.kartaRidice)||''} ${termBadge(r.profesniPrukaz)||''} ${!termBadge(r.kartaRidice)&&!termBadge(r.profesniPrukaz)?'<span class="badge ok">OK</span>':''}</td>
              <td>${r.posledniStazeniKarty ? formatDate(r.posledniStazeniKarty)+' '+stazeniBadge(r.posledniStazeniKarty,28) : '<span style="color:var(--dim);font-size:12px;">nikdy</span>'}</td>
              <td style="display:flex;gap:6px;">
                <button class="btn btn-ghost btn-sm" onclick="openRidicDetail(${+r.id})">📊 Přehled</button>
                <button class="btn btn-ghost btn-sm" onclick="stazenoKartaDnes(${+r.id})">📥 Staženo dnes</button>
                <button class="btn btn-ghost btn-sm" onclick="editRidic(${+r.id})">Upravit</button>
                <button class="btn btn-danger btn-sm" onclick="deleteRidic(${+r.id})">Smazat</button>
              </td>
            </tr>
          `;}).join('')}
        </tbody>
      </table>
    </div>
    ${renderRidicModal()}
    ${renderRidicDetailModal()}
  `;
}

// Spočítá souhrnné statistiky řidiče — jízdy, km, zisk, tankování
function ridicStats(r) {
  const shortName = r.jmeno.split(' ')[0]+' '+r.jmeno.split(' ')[1][0]+'.';
  const jizdy = state.jizdy.filter(j => j.ridic === shortName);
  const kmCelkem = jizdy.reduce((s,j)=>s+(+j.km||0), 0);
  const jizdySFinance = jizdy.filter(j => j.financni);
  const zisk = jizdySFinance.reduce((s,j) => {
    const f = j.financni;
    const naklady = (+f.palivo||0)+(+f.mytne||0)+(+f.clo||0)+(+f.amortizace||0)+(+f.pojisteni||0)+(+f.ridicNaklad||0)+(+f.ostatni||0);
    return s + ((+f.fakturovano||0) - naklady);
  }, 0);
  const tankovani = state.tankovani.filter(t => t.ridic === shortName);
  const litryCelkem = tankovani.reduce((s,t)=>s+(+t.litry||0), 0);
  const nakladyPHM = tankovani.reduce((s,t)=>s+(+t.cenaCelkem||0), 0);
  return { shortName, jizdy, pocetJizd: jizdy.length, kmCelkem, pocetJizdSFinance: jizdySFinance.length, zisk, tankovani, litryCelkem, nakladyPHM };
}

// Statistika malé dopravy pro daného řidiče (podle celého jména) za aktuální kalendářní měsíc
function malaDopravaRidicMesic(jmeno) {
  const monthNames = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
  const now = new Date();
  const year = now.getFullYear(), month = now.getMonth();
  const daysInMonth = new Date(year, month+1, 0).getDate();
  const vlastniTrasy = PNS_ROUTES.filter(r => state.pnsRouteConfig[r].stalyRidic === jmeno);

  let dnyOdjeto = 0, kmCelkem = 0, zastupy = 0;
  for (let d=1; d<=daysInMonth; d++) {
    const iso = toISO(new Date(year, month, d));
    if (!isDrivingDay(iso) || iso > toISO(now)) continue;
    let jelDnes = false;
    PNS_ROUTES.forEach(route => {
      const eff = efektivniTrasaDen(route, iso);
      if (eff.nejelo || eff.ridic !== jmeno) return;
      jelDnes = true;
      const cfg = state.pnsRouteConfig[route];
      kmCelkem += (+cfg.kmZaDen||0) + eff.objizdkaKm;
      if (cfg.stalyRidic !== jmeno) zastupy++;
    });
    if (jelDnes) dnyOdjeto++;
  }
  return { vlastniTrasy, dnyOdjeto, kmCelkem, zastupy, monthLabel: `${monthNames[month]} ${year}` };
}

// Sekce v detailu řidiče — zobrazí se jen když má trasu jako stálý řidič nebo letos zastupoval
function renderMalaDopravaRidicSekce(jmeno) {
  const s = malaDopravaRidicMesic(jmeno);
  if (s.vlastniTrasy.length === 0 && s.zastupy === 0) return '';
  return `
    <div style="font-size:12px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin:20px 0 10px; padding-top:14px; border-top:1px solid var(--border-c);">📰 Malá doprava — ${s.monthLabel}</div>
    ${s.vlastniTrasy.length ? `<p style="font-size:12.5px; color:var(--muted); margin-bottom:10px;">Stálé trasy: ${s.vlastniTrasy.map(r=>`<span class="badge info" style="margin-right:4px;">${r}</span>`).join('')}</p>` : `<p style="font-size:12.5px; color:var(--dim); font-style:italic; margin-bottom:10px;">Nemá žádnou trasu jako stálý řidič.</p>`}
    <div class="metrics" style="margin-bottom:0;">
      <div class="metric"><div class="m-label">Dní odjeto</div><div class="m-value">${s.dnyOdjeto}</div></div>
      <div class="metric"><div class="m-label">Km celkem</div><div class="m-value">${s.kmCelkem.toLocaleString('cs-CZ')}</div></div>
      <div class="metric"><div class="m-label">Zástupy</div><div class="m-value">${s.zastupy}</div></div>
    </div>
  `;
}

function renderRidicDetailModal() {
  return `
    <div class="modal-overlay" id="ridicDetailModal">
      <div class="modal" style="max-width:720px;" id="ridicDetailContent"></div>
    </div>
  `;
}

window.openRidicDetail = function(id) {
  const r = state.ridici.find(r=>r.id===id);
  if (!r) return;
  const s = ridicStats(r);
  const speeda = s.kmCelkem>0 ? (s.litryCelkem/s.kmCelkem*100).toFixed(1) : '—';

  document.getElementById('ridicDetailContent').innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px;">
      <div>
        <h2 style="margin-bottom:2px;">👷 ${escH(r.jmeno)}</h2>
        <p class="modal-sub" style="margin-bottom:0;">${escH(r.skupina)} · <a href="tel:${escH(r.telefon.replace(/\s/g,''))}" style="color:var(--cyan);">${escH(r.telefon)}</a></p>
      </div>
      <button class="btn btn-ghost btn-sm" onclick="closeModal('ridicDetailModal')">✕ Zavřít</button>
    </div>

    <div style="display:flex; gap:16px; margin:16px 0; flex-wrap:wrap;">
      <div style="display:flex; align-items:center; gap:8px; font-size:12.5px;">
        <span>Karta řidiče:</span> <b>${formatDate(r.kartaRidice)}</b> ${termBadge(r.kartaRidice)}
      </div>
      <div style="display:flex; align-items:center; gap:8px; font-size:12.5px;">
        <span>Profesní průkaz:</span> <b>${formatDate(r.profesniPrukaz)}</b> ${termBadge(r.profesniPrukaz)}
      </div>
    </div>

    <div class="metrics" style="margin-bottom:20px;">
      <div class="metric"><div class="m-label">Počet jízd</div><div class="m-value">${s.pocetJizd}</div></div>
      <div class="metric"><div class="m-label">Najeté km</div><div class="m-value">${s.kmCelkem.toLocaleString('cs-CZ')}</div></div>
      <div class="metric"><div class="m-label">Čistý zisk</div><div class="m-value" style="color:${s.zisk>=0?'var(--green)':'var(--red)'};">${s.pocetJizdSFinance>0 ? s.zisk.toLocaleString('cs-CZ')+' Kč' : '—'}</div>${s.pocetJizdSFinance < s.pocetJizd ? `<div class="m-delta neutral">${s.pocetJizdSFinance}/${s.pocetJizd} jízd s financemi</div>` : ''}</div>
      <div class="metric"><div class="m-label">Spotřeba</div><div class="m-value">${speeda}</div><div class="m-delta neutral">l/100 km</div></div>
    </div>

    <div style="font-size:12px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin-bottom:10px;">Posledních 5 jízd</div>
    <table class="data-table" style="margin-bottom:20px;">
      <thead><tr><th>Datum</th><th>Trasa</th><th style="text-align:right">km</th><th style="text-align:right">Zisk</th></tr></thead>
      <tbody>
        ${s.jizdy.slice(0,5).map(j => `
          <tr>
            <td>${formatDate(j.datum)}</td>
            <td>${escH(j.trasaOd)} → ${escH(j.trasaDo)}</td>
            <td style="text-align:right">${escH(j.km)}</td>
            <td style="text-align:right">${ziskBadge(j.financni)}</td>
          </tr>
        `).join('') || `<tr><td colspan="4" class="empty-state">Žádné jízdy</td></tr>`}
      </tbody>
    </table>

    <div style="font-size:12px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin-bottom:10px;">Posledních 5 tankování</div>
    <table class="data-table">
      <thead><tr><th>Datum</th><th>Vozidlo</th><th>Místo</th><th style="text-align:right">Litry</th><th style="text-align:right">Cena</th></tr></thead>
      <tbody>
        ${s.tankovani.slice(0,5).map(t => `
          <tr>
            <td>${formatDate(t.datum)}</td>
            <td>${escH(t.vozidlo)}</td>
            <td>${escH(t.misto)}</td>
            <td style="text-align:right">${escH(t.litry)} l</td>
            <td style="text-align:right"><b>${(+t.cenaCelkem).toLocaleString('cs-CZ')} Kč</b></td>
          </tr>
        `).join('') || `<tr><td colspan="5" class="empty-state">Žádné tankování</td></tr>`}
      </tbody>
    </table>
    ${renderMalaDopravaRidicSekce(r.jmeno)}
  `;
  openModal('ridicDetailModal');
};

function renderRidicModal(r={}) {
  return `
    <div class="modal-overlay" id="ridicModal">
      <div class="modal">
        <h2>${r.id?'Upravit řidiče':'Nový řidič'}</h2>
        <p class="modal-sub">Vyplň údaje o řidiči.</p>
        <form id="ridicForm">
          <input type="hidden" name="editId" value="${escH(r.id||'')}">
          <div class="form-cols-2">
            <div class="form-row"><label>Jméno a příjmení *</label><input type="text" name="jmeno" required value="${escH(r.jmeno||'')}" placeholder="např. Jan Novák"></div>
            <div class="form-row"><label>Telefon *</label><input type="tel" name="telefon" required value="${escH(r.telefon||'')}" placeholder="+420 601 111 222"></div>
          </div>
          <div class="form-row"><label>Skupina *</label>
            <select name="skupina" required>
              ${['C','C+E','D','B'].map(s=>`<option ${r.skupina===s?'selected':''}>${s}</option>`).join('')}
            </select>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Karta řidiče platná do *</label><input type="date" name="kartaRidice" required value="${escH(r.kartaRidice||'')}"></div>
            <div class="form-row"><label>Profesní průkaz platný do *</label><input type="date" name="profesniPrukaz" required value="${escH(r.profesniPrukaz||'')}"></div>
          </div>
          <div class="form-row">
            <label>Poslední stažení karty řidiče</label>
            <input type="date" name="posledniStazeniKarty" value="${escH(r.posledniStazeniKarty||'')}">
            <span style="font-size:11.5px; color:var(--dim); margin-top:4px; display:block;">Povinné stahovat každých 28 dní.</span>
          </div>
          <div class="form-row" style="flex-direction:row; align-items:center; gap:10px;">
            <input type="checkbox" name="vedouciDopravy" id="ridicVedouciDopravy" ${r.vedouciDopravy?'checked':''} style="width:18px; height:18px;">
            <label for="ridicVedouciDopravy" style="margin:0;">🧭 Vedoucí dopravy</label>
          </div>
          <p style="font-size:11.5px; color:var(--dim); margin:-6px 0 14px;">Navíc k vlastní trase smí zapisovat jízdy, tankování a objížďky i za ostatní řidiče (bez přístupu k financím, cenám a nákladům).</p>
          <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin:6px 0 8px;">Náklady na řidiče (vidí jen majitel)</div>
          <div class="form-cols-2">
            <div class="form-row"><label>Denní náklad / odměna (Kč za den)</label><input type="number" name="denniNakladRidice" step="1" min="0" value="${escH(r.denniNakladRidice||'')}" placeholder="např. 1200"></div>
            <div class="form-row"><label>Měsíční mzda (Kč)</label><input type="number" name="mesicniMzda" step="1" min="0" value="${escH(r.mesicniMzda||'')}" placeholder="např. 35000"></div>
          </div>
          <p style="font-size:11.5px; color:var(--dim); margin:-6px 0 14px;">U velké dopravy se z toho předvyplní „Náklad na řidiče" ve financích jízdy (tlačítko Dopočítat). Denní náklad má přednost; když je zadaná jen mzda, počítá se mzda ÷ 22 pracovních dní.</p>
          <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin:6px 0 8px;">Zařazení (řidič si malou/velkou umí přepnout i sám ze svého přístupu)</div>
          <div style="display:flex; gap:22px; flex-wrap:wrap; margin-bottom:14px;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;"><input type="checkbox" name="malaDoprava" ${r.malaDoprava?'checked':''} style="width:18px;height:18px;"> 📰 Malá doprava</label>
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;"><input type="checkbox" name="velkaDoprava" ${r.velkaDoprava?'checked':''} style="width:18px;height:18px;"> 🚛 Velká doprava</label>
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;"><input type="checkbox" name="eon" ${r.eon?'checked':''} style="width:18px;height:18px;"> 🚐 Trasa 20001+ (Eon)</label>
          </div>
          <div class="form-row">
            <label>PIN pro přihlášení do appky (4 číslice) ${r.id?'':'*'}</label>
            <input type="text" name="pin" inputmode="numeric" maxlength="4" ${r.id?'':'required'} value="" autocomplete="off" placeholder="${r.id?'nech prázdné = PIN se nemění':'např. 1234'}" style="letter-spacing:4px; font-weight:700;">
            <span style="font-size:11.5px; color:var(--dim); margin-top:4px; display:block;">PIN se ukládá jen na serveru a nelze ho zpětně zobrazit — když ho řidič zapomene, nastav mu nový.</span>
            <span id="ridicPinError" style="display:none; color:var(--red); font-size:12px;"></span>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="closeModal('ridicModal')">Zrušit</button>
            <button type="submit" class="btn btn-primary">${r.id?'Uložit změny':'Přidat řidiče'}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}
// Okno pro nastavení PINu: target = 'owner' nebo id řidiče
window.openPinDialog = function(target, komu) {
  const stare = document.getElementById('pinDialog'); if (stare) stare.remove();
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay open" id="pinDialog"><div class="modal" style="max-width:380px;">
      <h2>🔑 Nový PIN</h2><p class="modal-sub">Čtyřmístný PIN pro ${escH(komu)}.</p>
      <div class="form-row"><input type="text" id="pinDialogInput" inputmode="numeric" maxlength="4" class="pin-input" autocomplete="off" placeholder="• • • •"></div>
      <p id="pinDialogErr" style="display:none; color:var(--red); font-size:12.5px;"></p>
      <div class="modal-actions"><button class="btn btn-ghost" id="pinDialogCancel">Zrušit</button><button class="btn btn-primary" id="pinDialogOk">Uložit PIN</button></div>
    </div></div>`);
  const input = document.getElementById('pinDialogInput'), err = document.getElementById('pinDialogErr');
  input.focus();
  input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 4); });
  document.getElementById('pinDialogCancel').addEventListener('click', () => document.getElementById('pinDialog').remove());
  document.getElementById('pinDialogOk').addEventListener('click', async () => {
    if (!/^\d{4}$/.test(input.value)) { err.textContent = 'PIN musí mít přesně 4 číslice.'; err.style.display = 'block'; return; }
    try {
      const odp = await api('/api/pin', { method: 'POST', body: { target: String(target), pin: input.value } });
      if (odp.token) { const rel = nactiRelaci(); ulozRelaci({ ...rel, token: odp.token }); if (sync.me) sync.me.mustChangePin = false; }
      document.getElementById('pinDialog').remove();
      alert('PIN je nastavený.');
      const aktivni = document.querySelector('.nav-item.active'); renderSection(aktivni ? aktivni.dataset.section : 'dashboard');
    } catch (e) {
      err.textContent = e.status === 409 ? 'Tento PIN už používá někdo jiný — zvol jiný.' : (e.message || 'PIN se nepodařilo uložit.');
      err.style.display = 'block';
    }
  });
};

// Zkrácené jméno ("Jan Novák" -> "Jan N."), pod kterým se řidič ukládá do jízd a tankování
function kratkeJmenoRidice(jmeno) {
  const casti = (jmeno || '').trim().split(' ');
  return casti[0] + ' ' + (casti[1] ? casti[1][0] : '') + '.';
}

// Když majitel řidiči změní jméno, přenese se do všeho, co se na řidiče odkazuje jménem:
// stálé trasy PNS, výjimky v malé dopravě, zapsané jízdy a tankování.
function prenesPrejmenovaniRidice(stare, nove) {
  if (!stare || !nove || stare === nove) return;
  Object.values(state.pnsRouteConfig).forEach(cfg => { if (cfg.stalyRidic === stare) cfg.stalyRidic = nove; });
  (state.nepritomnosti || []).forEach(n => {
    if (n.ridic === stare) n.ridic = nove;
    Object.keys(n.zastupy || {}).forEach(route => { if (n.zastupy[route] === stare) n.zastupy[route] = nove; });
  });
  Object.values(state.malaDoprava).forEach(den => {
    if (den.ridic === stare) den.ridic = nove;
    [den.vyjimky, den.trasy].forEach(mapa => {
      if (mapa) Object.values(mapa).forEach(v => { if (v && v.ridic === stare) v.ridic = nove; });
    });
  });
  // Jízdy a tankování nesou jen zkrácené jméno — přepíšeme je, jen když ho nesdílí jiný řidič
  const staryKratky = kratkeJmenoRidice(stare), novyKratky = kratkeJmenoRidice(nove);
  const sdileno = state.ridici.some(r => r.jmeno !== stare && kratkeJmenoRidice(r.jmeno) === staryKratky);
  if (!sdileno) {
    state.jizdy.forEach(j => { if (j.ridic === staryKratky) j.ridic = novyKratky; });
    state.tankovani.forEach(t => { if (t.ridic === staryKratky) t.ridic = novyKratky; });
  }
  if (state.role === 'driver' && state.driverName === stare) state.driverName = nove;
}

function bindRidici() {
  document.getElementById('btnAddRidic').addEventListener('click', () => openModal('ridicModal'));
  const pinField = document.querySelector('#ridicForm [name="pin"]');
  if (pinField) pinField.addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g,'').slice(0,4); });

  document.getElementById('ridicForm').addEventListener('submit', async (e) => {
    e.preventDefault(); const fd = new FormData(e.target);
    const editId = fd.get('editId');
    const pin = (fd.get('pin') || '').trim();
    const chyba = document.getElementById('ridicPinError');
    chyba.style.display = 'none';
    if (pin && !/^\d{4}$/.test(pin)) { chyba.textContent = 'PIN musí mít přesně 4 číslice.'; chyba.style.display = 'block'; return; }
    const id = editId ? +editId : Date.now();
    if (pin) {
      // PIN se nastavuje přímo na serveru (ten hlídá, aby ho nemělo víc lidí); záznam řidiče PIN neobsahuje
      try { await api('/api/pin', { method: 'POST', body: { target: String(id), pin } }); }
      catch (err) {
        chyba.textContent = err.status === 409 ? 'Tento PIN už používá někdo jiný — zvol jiný.' : (err.message || 'PIN se nepodařilo uložit.');
        chyba.style.display = 'block'; return;
      }
    }
    const data = { jmeno: fd.get('jmeno'), telefon: fd.get('telefon'), skupina: fd.get('skupina'), kartaRidice: fd.get('kartaRidice'), profesniPrukaz: fd.get('profesniPrukaz'), posledniStazeniKarty: fd.get('posledniStazeniKarty') || null, vedouciDopravy: fd.get('vedouciDopravy') === 'on', denniNakladRidice: +fd.get('denniNakladRidice') || 0, mesicniMzda: +fd.get('mesicniMzda') || 0, malaDoprava: fd.get('malaDoprava') === 'on', velkaDoprava: fd.get('velkaDoprava') === 'on', eon: fd.get('eon') === 'on' };
    if (editId) {
      const idx = state.ridici.findIndex(r=>r.id===+editId);
      if (idx>=0) {
        const stareJmeno = state.ridici[idx].jmeno;
        state.ridici[idx] = { ...state.ridici[idx], ...data };
        prenesPrejmenovaniRidice(stareJmeno, data.jmeno);
      }
    } else {
      state.ridici.push({ id, ...data });
    }
    saveState(); closeModal('ridicModal'); renderSection('ridici');
  });
}
window.editRidic = function(id) {
  const r = state.ridici.find(r=>r.id===id);
  if (!r) return;
  document.getElementById('content').querySelector('.modal-overlay').remove();
  document.getElementById('content').insertAdjacentHTML('beforeend', renderRidicModal(r));
  bindRidici();
  openModal('ridicModal');
};
window.deleteRidic = function(id) { if(!confirm('Smazat řidiče?')) return; state.ridici = state.ridici.filter(r=>r.id!==id); saveState(); renderSection('ridici'); };
window.stazenoKartaDnes = function(id) {
  const r = state.ridici.find(r=>r.id===id);
  if (!r) return;
  r.posledniStazeniKarty = toISO(new Date());
  saveState(); renderSection('ridici');
};

// ==========================================================
// ZAKÁZKY — barevné karty + filtr + CRUD + EDITACE
// ==========================================================
function renderZakazky() {
  const stavFilter = window._stavFilter || 'vse';
  const stavy = ['vse','Naplánováno','Probíhá','Dokončeno','Zrušeno'];
  let list = state.zakazky;
  if (stavFilter !== 'vse') list = list.filter(z => z.stav === stavFilter);

  return `
    <div class="page-head">
      <div><h1>📋 Zakázky</h1><p>Přehled zakázek a jejich stavu.</p></div>
      <div class="page-actions"><button class="btn btn-primary" id="btnAddZakazka">+ Nová zakázka</button></div>
    </div>

    <!-- Filtr podle stavu -->
    <div style="display:flex;gap:8px;margin-bottom:18px;flex-wrap:wrap;">
      ${stavy.map(s => `
        <button class="btn ${stavFilter===s?'btn-primary':'btn-ghost'} btn-sm" onclick="setStavFilter('${s}')">
          ${s==='vse'?'Všechny':s} ${s!=='vse'?'('+state.zakazky.filter(z=>z.stav===s).length+')':'('+state.zakazky.length+')'}
        </button>
      `).join('')}
    </div>

    <!-- Barevné karty -->
    ${list.length===0 ? `<div class="empty-state" style="margin:40px auto;"><div class="empty-ic">📋</div>Žádné zakázky ${stavFilter!=='vse'?'v tomto stavu':''} — přidej první.</div>` : `
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;margin-bottom:24px;">
      ${list.map(z => zakazkaKartaFull(z)).join('')}
    </div>
    `}
    ${renderZakazkaModal()}
  `;
}

function zakazkaKartaFull(z) {
  const colors = { 'Naplánováno':'var(--amber)', 'Probíhá':'var(--cyan)', 'Dokončeno':'var(--green)', 'Zrušeno':'var(--red)' };
  const bgs = { 'Naplánováno':'rgba(245,158,11,0.1)', 'Probíhá':'rgba(34,211,238,0.1)', 'Dokončeno':'rgba(16,185,129,0.1)', 'Zrušeno':'rgba(239,68,68,0.1)' };
  const col = colors[z.stav]||'var(--muted)';
  const bg = bgs[z.stav]||'var(--card)';
  return `
    <div style="background:${bg};border:1px solid ${col};border-radius:14px;padding:18px 20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span style="font-size:10.5px;font-weight:700;color:${col};letter-spacing:1px;">${escH(z.stav.toUpperCase())}</span>
        <span style="font-size:11px;color:var(--dim);">${formatDate(z.datum)}</span>
      </div>
      <div style="font-weight:800;font-size:16px;color:var(--white);margin-bottom:5px;">${escH(z.klient)}</div>
      <div style="font-size:13px;color:var(--muted);margin-bottom:4px;">📍 ${escH(z.trasa)}</div>
      ${z.poznamka?`<div style="font-size:12px;color:var(--dim);margin-bottom:8px;">📝 ${escH(z.poznamka)}</div>`:''}
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;padding-top:10px;border-top:1px solid var(--border-c);">
        <span style="font-size:16px;font-weight:800;color:var(--white);">${(+z.cena||0).toLocaleString('cs-CZ')} Kč</span>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-ghost btn-sm" onclick="editZakazka(${+z.id})">Upravit</button>
          <button class="btn btn-danger btn-sm" onclick="deleteZakazka(${+z.id})">Smazat</button>
        </div>
      </div>
    </div>
  `;
}

window.setStavFilter = function(stav) { window._stavFilter = stav; renderSection('zakazky'); };

function renderZakazkaModal(z={}) {
  const dnes = new Date().toISOString().slice(0,10);
  return `
    <div class="modal-overlay" id="zakazkaModal">
      <div class="modal">
        <h2>${z.id?'Upravit zakázku':'Nová zakázka'}</h2>
        <p class="modal-sub">Vyplň údaje o zakázce.</p>
        <form id="zakazkaForm">
          <input type="hidden" name="editId" value="${escH(z.id||'')}">
          <div class="form-row"><label>Klient *</label><input type="text" name="klient" required value="${escH(z.klient||'')}" placeholder="např. Výrobní firma Brno"></div>
          <div class="form-cols-2">
            <div class="form-row"><label>Odkud *</label><input type="text" name="trasaOd" required value="${escH((z.trasa||'').split(' → ')[0]||'')}" placeholder="např. Brno"></div>
            <div class="form-row"><label>Kam *</label><input type="text" name="trasaDo" required value="${escH((z.trasa||'').split(' → ')[1]||'')}" placeholder="např. Vídeň"></div>
          </div>
          <div class="form-cols-2">
            <div class="form-row"><label>Datum *</label><input type="date" name="datum" value="${escH(z.datum||dnes)}" required></div>
            <div class="form-row"><label>Stav *</label>
              <select name="stav" required>
                ${['Naplánováno','Probíhá','Dokončeno','Zrušeno'].map(s=>`<option ${z.stav===s?'selected':''}>${s}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="form-row"><label>Cena (Kč)</label><input type="number" name="cena" min="0" value="${escH(z.cena||'')}" placeholder="např. 12500"></div>
          <div class="form-row"><label>Poznámka</label><textarea name="poznamka" rows="2">${escH(z.poznamka||'')}</textarea></div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="closeModal('zakazkaModal')">Zrušit</button>
            <button type="submit" class="btn btn-primary">${z.id?'Uložit změny':'Přidat zakázku'}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}
function bindZakazky() {
  document.getElementById('btnAddZakazka').addEventListener('click', () => openModal('zakazkaModal'));
  document.getElementById('zakazkaForm').addEventListener('submit', (e) => {
    e.preventDefault(); const fd = new FormData(e.target);
    const editId = fd.get('editId');
    const data = { klient: fd.get('klient'), trasa: `${fd.get('trasaOd')} → ${fd.get('trasaDo')}`, datum: fd.get('datum'), stav: fd.get('stav'), cena: +fd.get('cena')||0, poznamka: fd.get('poznamka') };
    if (editId) {
      const idx = state.zakazky.findIndex(z=>z.id===+editId);
      if (idx>=0) state.zakazky[idx] = { ...state.zakazky[idx], ...data };
    } else {
      state.zakazky.unshift({ id: Date.now(), ...data });
    }
    saveState(); closeModal('zakazkaModal'); renderSection('zakazky');
  });
}
window.editZakazka = function(id) {
  const z = state.zakazky.find(z=>z.id===id);
  if (!z) return;
  const mo = document.getElementById('content').querySelector('.modal-overlay');
  if (mo) mo.remove();
  document.getElementById('content').insertAdjacentHTML('beforeend', renderZakazkaModal(z));
  bindZakazky();
  openModal('zakazkaModal');
};
window.deleteZakazka = function(id) { if(!confirm('Smazat zakázku?')) return; state.zakazky = state.zakazky.filter(z=>z.id!==id); saveState(); renderSection('zakazky'); };

// ==========================================================
// MALÁ DOPRAVA — PNS rozvoz tisku
// ==========================================================
let malaDopravaMonthOffset = 0;

// Souhrn vícenákladů z objížděk za měsíc, po trasách — jen km NAVÍC (ne základní km trasy), pro fakturaci
// platci. Dny "nejelo" se nepočítají (stejně jako jinde v appce). Paušálové trasy nemají Kč/km, takže se
// u nich vícenáklad nedá takhle vyčíslit — km se pro přehled sečtou, ale částka zůstane 0/„paušál".
function vicenakladyObjizdekMesic(year, month, daysInMonth) {
  const radky = PNS_ROUTES.map(route => {
    const cfg = state.pnsRouteConfig[route];
    let dny = 0, km = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = toISO(new Date(year, month, d));
      if (!isDrivingDay(iso)) continue;
      const eff = efektivniTrasaDen(route, iso);
      if (eff.nejelo || eff.objizdkaKm <= 0) continue;
      dny++; km += eff.objizdkaKm;
    }
    const jePausal = cfg.cenovyModel === 'pausal';
    const cenaZaKm = +cfg.cenaZaKm || 0;
    return { route, dny, km, cenaZaKm, jePausal, vicenaklad: jePausal ? 0 : km * cenaZaKm };
  });
  return { radky, sumKm: radky.reduce((s, r) => s + r.km, 0), sumVicenaklad: radky.reduce((s, r) => s + r.vicenaklad, 0) };
}

// Součty PNS za měsíc ('RRRR-MM') pro jízdní dny do data cutIso včetně: počet dnů, příjem, náklady, dny s výjimkou
function pnsStatMesice(mesic, cutIso) {
  const out = { dny: 0, prijem: 0, naklady: 0, vyjimek: 0 };
  prehledJizdniDny(mesic).filter(iso => iso <= cutIso).forEach(iso => {
    out.dny++;
    out.prijem += vypocetPrijemDne(iso);
    out.naklady += vypocetOdhadNakladuDne(iso);
    const rec = state.malaDoprava[iso];
    if (rec) {
      out.naklady += (+rec.nakladyRidic || 0) + (+rec.nakladyAuto || 0) + (+rec.nakladyOstatni || 0);
      if (Object.keys(denniVyjimky(iso)).length > 0) out.vyjimek++;
    }
  });
  return out;
}

// 💶 Příjmy podle tras PNS: co Jarda fakturuje za jednotlivé trasy (cena trasy × odjeté dny), do dneška i plán celého měsíce
function cenaTrasyText(cfg) {
  const kc = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
  if (cfg.cenovyModel === 'pausal') return +cfg.pausalZaDen > 0 ? `paušál ${kc(+cfg.pausalZaDen)}/den` : '<span style="color:var(--amber);">⚠ bez ceny</span>';
  if (!(+cfg.cenaZaKm > 0)) return '<span style="color:var(--amber);">⚠ bez ceny</span>';
  const c = (+cfg.cenaZaKm).toLocaleString('cs-CZ'), km = (+cfg.kmZaDen || 0).toLocaleString('cs-CZ');
  return `${c} Kč/km × ${km} km<div style="font-size:11px; color:var(--dim);">= ${kc(+cfg.cenaZaKm * (+cfg.kmZaDen || 0))}/den</div>`;
}
function renderPnsPrijmyTrasy(mesic, zDashboardu, vlozene) {
  const [y, m] = mesic.split('-').map(Number), dnes = toISO(new Date());
  const vse = prehledJizdniDny(mesic).filter(iso => iso >= PROVOZ_OD);
  const dosud = vse.filter(iso => iso <= dnes);
  const kc = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
  const radky = PNS_ROUTES.map(route => ({ route, a: prehledTrasa(route, dosud), p: prehledTrasa(route, vse) }));
  const s = radky.reduce((o, r) => ({ km: o.km + r.a.km, prijem: o.prijem + r.a.prijem, plan: o.plan + r.p.prijem, zisk: o.zisk + r.a.zisk }), { km: 0, prijem: 0, plan: 0, zisk: 0 });
  const eonDnu = eonPocetDnuMesice(y, m - 1);
  const obal = vlozene ? '<div style="margin-top:22px;">' : '<div class="card-panel" style="margin-bottom:20px;">';
  return `
    ${obal}
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <h3 style="margin-bottom:0;">💶 Příjmy podle tras PNS — ${EON_MESICE[m - 1]} ${y}</h3>
        ${zDashboardu ? `<button class="btn btn-ghost btn-sm" onclick="document.querySelector('.nav-item[data-section=mala-doprava]').click()">Otevřít Malou dopravu</button>` : ''}
      </div>
      <p class="csub">Co Jarda fakturuje PNS za jednotlivé trasy: cena trasy × odjeté dny (včetně objížděk). „K fakturaci za měsíc" je plán celého měsíce. Klik na trasu otevře její nastavení.</p>
      <div style="overflow-x:auto;"><table class="data-table"><thead><tr><th>Trasa</th><th>Stálý řidič</th><th>Cena</th><th style="text-align:right">Dní odjeto</th><th style="text-align:right">km</th><th style="text-align:right">Příjem do dneška</th><th style="text-align:right">K fakturaci za měsíc</th><th style="text-align:right">Zisk do dneška</th></tr></thead><tbody>
        ${radky.map(r => `<tr style="cursor:pointer;" onclick="openTrasaDetail('${r.route}')" title="Otevřít nastavení trasy">
          <td><b>${r.route}</b></td><td>${escH(r.a.cfg.stalyRidic || '—')}</td><td style="font-size:12.5px;">${cenaTrasyText(r.a.cfg)}</td>
          <td style="text-align:right">${r.a.odjeto}${r.a.nejelo ? ` <span style="color:var(--red); font-size:11.5px;">(${r.a.nejelo}× nejelo)</span>` : ''}<div style="font-size:11px; color:var(--dim);">z ${r.p.odjeto + r.p.nejelo}</div></td>
          <td style="text-align:right">${Math.round(r.a.km).toLocaleString('cs-CZ')}</td>
          <td style="text-align:right"><b>${kc(r.a.prijem)}</b></td><td style="text-align:right">${kc(r.p.prijem)}</td>
          <td style="text-align:right; color:${r.a.zisk >= 0 ? 'var(--green)' : 'var(--red)'};">${r.a.cfg.odmenaRidiceZaDen ? kc(r.a.zisk) : '<span style="color:var(--dim);" title="Chybí odměna řidiče u trasy">—</span>'}</td></tr>`).join('')}
        <tr><td><b>20001+ (Eon)</b></td><td>${escH(eonRidiciJmena().join(', ') || '—')}</td><td style="font-size:12.5px;">paušál ${kc(EON_PRIJEM_ZA_DEN)}/den</td><td style="text-align:right">${eonDnu}</td><td style="text-align:right">—</td><td style="text-align:right"><b>${kc(eonDnu * EON_PRIJEM_ZA_DEN)}</b></td><td style="text-align:right">${kc(eonDnu * EON_PRIJEM_ZA_DEN)}</td><td style="text-align:right; color:var(--green);">${kc(eonDnu * (EON_PRIJEM_ZA_DEN - EON_KC_ZA_DEN))}</td></tr>
        <tr style="font-weight:700;"><td>CELKEM</td><td></td><td></td><td></td><td style="text-align:right">${Math.round(s.km).toLocaleString('cs-CZ')}</td><td style="text-align:right">${kc(s.prijem + eonDnu * EON_PRIJEM_ZA_DEN)}</td><td style="text-align:right">${kc(s.plan + eonDnu * EON_PRIJEM_ZA_DEN)}</td><td></td></tr>
      </tbody></table></div>
    </div>`;
}

function renderMalaDoprava() {
  const now = new Date();
  const viewDate = new Date(now.getFullYear(), now.getMonth() + malaDopravaMonthOffset, 1);
  const year = viewDate.getFullYear(), month = viewDate.getMonth();
  const monthNames = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];

  // Statistika aktuálního zobrazeného měsíce — počítá se automaticky pro KAŽDÝ jízdní den,
  // i když ho Jarda nikdy neotevřel (výchozí nastavení tras stačí)
  const daysInMonth = new Date(year, month+1, 0).getDate();
  const todayIso = toISO(now);
  // skutečně odjeté dny = jízdní dny do dneška (včetně); plán = celý měsíc
  const mesicIso = `${year}-${String(month + 1).padStart(2, '0')}`;
  const odjeto = pnsStatMesice(mesicIso, todayIso), plan = pnsStatMesice(mesicIso, '9999-12-31');
  const drivingDays = odjeto.dny, exceptionDays = odjeto.vyjimek, sumPrijem = odjeto.prijem, sumNaklady = odjeto.naklady;
  const sumZisk = sumPrijem - sumNaklady;
  const marze = sumPrijem > 0 ? (sumZisk/sumPrijem*100).toFixed(1) : '0.0';
  const vic = vicenakladyObjizdekMesic(year, month, daysInMonth);

  return `
    <div class="page-head">
      <div><h1>📰 Malá doprava — PNS</h1><p>Rozvoz tisku, ${PNS_ROUTES.length} tras. Jezdí se vždy až po půlnoci daného dne: každý den kromě státních svátků a neděle (neděle po svátku se jede).</p></div>
      <div class="page-actions"><button class="btn btn-ghost btn-sm" onclick="window.print()">🖨️ Tisk / PDF</button><button class="btn btn-ghost btn-sm" onclick="openExportObjizdekModal()">📥 Export objížděk</button><button class="btn btn-primary btn-sm" onclick="openDenniList()">📋 Denní list objížděk</button></div>
    </div>

    <div class="card-panel" style="margin-bottom:20px;">
      <h3>Trasy</h3>
      <p class="csub">Klikni na trasu — nastavíš cenu jednou a appka ji pak automaticky použije každý den. Uvidíš tam i měsíční přehled té trasy.</p>
      <div style="display:flex; flex-wrap:wrap; gap:8px;">
        ${PNS_ROUTES.map(r => {
          const cfg = state.pnsRouteConfig[r];
          const cenaNastavena = cfg.cenovyModel === 'pausal' ? cfg.pausalZaDen > 0 : (cfg.cenaZaKm > 0 && cfg.kmZaDen > 0);
          const nastaveno = cenaNastavena && !!cfg.stalyRidic;
          return `<button class="badge info" style="font-size:12px; padding:6px 14px; cursor:pointer; ${!nastaveno?'border-style:dashed;':''}" onclick="openTrasaDetail('${r}')" title="${nastaveno?'Nastaveno':'Zatím bez nastavené ceny — klikni pro nastavení'}">${r}${!nastaveno?' ⚠':''}</button>`;
        }).join('')}
      </div>
    </div>

    ${renderPnsPrijmyTrasy(mesicIso)}

    ${renderMapaKarta('pns')}

    ${renderEonKarta(year, month, 'mala')}

    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div>
          <h3 style="margin-bottom:4px;">🛣️ Objížďka na více dní</h3>
          <p class="csub" style="margin-bottom:0;">Trvá objížďka déle? Zadej rozmezí dat a km jednou — appka to sama zapíše na každý jízdní den v tom období.</p>
        </div>
        <button class="btn btn-primary btn-sm" id="btnHromadnaObjizdka">+ Hromadná objížďka</button>
      </div>
    </div>

    <div class="card-panel" style="margin-bottom:20px;">
      <h3>💰 Ziskovost — ${monthNames[month]} ${year}</h3>
      <p class="csub">Skutečně odjeto <b>${drivingDays}</b> z <b>${plan.dny}</b> jízdních dnů měsíce (do dneška včetně). ${exceptionDays>0?`${exceptionDays} dnů má zapsanou výjimku (objížďka, zástup, nejelo). `:''}Plán celého měsíce: příjem ${plan.prijem.toLocaleString('cs-CZ')} Kč, náklady ${plan.naklady.toLocaleString('cs-CZ')} Kč, zisk ${(plan.prijem-plan.naklady).toLocaleString('cs-CZ')} Kč.</p>
      <div class="metrics" style="margin-bottom:0;">
        <div class="metric"><div class="m-label">Příjmy</div><div class="m-value">${sumPrijem.toLocaleString('cs-CZ')} Kč</div></div>
        <div class="metric"><div class="m-label">Náklady (odhad)</div><div class="m-value">${sumNaklady.toLocaleString('cs-CZ')} Kč</div></div>
        <div class="metric"><div class="m-label">Čistý zisk</div><div class="m-value" style="color:${sumZisk>=0?'var(--green)':'var(--red)'};">${sumZisk.toLocaleString('cs-CZ')} Kč</div><div class="m-delta neutral">marže ${marze} %</div></div>
      </div>
    </div>

    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:4px;">
        <div>
          <h3 style="margin-bottom:4px;">💶 Vícenáklady z objížděk — ${monthNames[month]} ${year}</h3>
          <p class="csub" style="margin-bottom:0;">Jen km navíc (ne základní km trasy) × cena za km, po trasách — podklad k fakturaci platci za objížďky tohoto měsíce.</p>
        </div>
        <button class="btn btn-ghost btn-sm" id="btnExportVicenaklady">📥 Export k fakturaci (CSV)</button>
      </div>
      <table class="data-table" style="margin-top:14px;">
        <thead><tr><th>Trasa</th><th style="text-align:right">Dní s objížďkou</th><th style="text-align:right">Km navíc</th><th style="text-align:right">Cena/km</th><th style="text-align:right">Vícenáklad</th></tr></thead>
        <tbody>
          ${vic.radky.map(r => `
            <tr>
              <td>${r.route}</td>
              <td style="text-align:right">${r.dny || '—'}</td>
              <td style="text-align:right">${r.km>0 ? r.km.toLocaleString('cs-CZ')+' km' : '—'}</td>
              <td style="text-align:right">${r.jePausal ? 'paušál' : (r.cenaZaKm ? r.cenaZaKm.toLocaleString('cs-CZ')+' Kč' : '—')}</td>
              <td style="text-align:right">${r.jePausal ? '<span style="color:var(--dim);">— paušál</span>' : (r.vicenaklad>0 ? '<b>'+r.vicenaklad.toLocaleString('cs-CZ')+' Kč</b>' : '—')}</td>
            </tr>
          `).join('')}
          <tr style="font-weight:700;">
            <td>CELKEM</td><td></td>
            <td style="text-align:right">${vic.sumKm.toLocaleString('cs-CZ')} km</td><td></td>
            <td style="text-align:right; color:var(--amber);">${vic.sumVicenaklad.toLocaleString('cs-CZ')} Kč</td>
          </tr>
        </tbody>
      </table>
      ${vic.sumVicenaklad === 0 ? `<p style="font-size:12.5px; color:var(--dim); font-style:italic; margin-top:10px;">Tento měsíc zatím žádné vyčíslitelné vícenáklady z objížděk.</p>` : ''}
    </div>

    <div class="card-panel">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
        <button class="btn btn-ghost btn-sm" id="btnMesicPred">← Předchozí</button>
        <h3 style="margin:0;">${monthNames[month]} ${year}</h3>
        <button class="btn btn-ghost btn-sm" id="btnMesicDal">Další →</button>
      </div>
      <div style="display:flex; justify-content:flex-end; gap:8px; margin-bottom:14px; flex-wrap:wrap;">
        <button class="btn btn-ghost btn-sm" id="btnExportMalaMesic">📥 Export měsíce (CSV)</button>
        <button class="btn btn-ghost btn-sm" id="btnExportMalaVyjimky">📥 Export výjimek (CSV)</button>
      </div>
      <p class="csub" style="margin-bottom:14px;">Trasy jedou automaticky se stálým řidičem. Klikni na den jen když nastala výjimka — objížďka, zástup, nebo že trasa nejela.</p>
      ${renderMalaDopravaCalendar(year, month)}
      <div style="display:flex; gap:18px; flex-wrap:wrap; margin-top:16px; padding-top:14px; border-top:1px solid var(--border-c); font-size:11.5px; color:var(--muted);">
        <span><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--panel);border:1px solid var(--outline);margin-right:5px;"></span>Normální den (automaticky)</span>
        <span><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--amber);margin-right:5px;"></span>Má výjimku</span>
        <span>🌴 někdo má volno</span>
        <span><span style="display:inline-block;width:10px;height:10px;border-radius:3px;border:1px solid var(--red);margin-right:5px;"></span>Trasa bez řidiče</span>
        <span><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--bg);border:1px dashed var(--border-c);margin-right:5px;"></span>Nejede se</span>
      </div>
    </div>

    ${renderMalaDopravaModal()}
    ${renderTrasaDetailModal()}
    ${renderHromadnaObjizdkaModal()}
  `;
}

// Trasa 20001+ (Eon) — paušální, bez cen: jen se zaškrtává, který den jela. Zapisuje ji k ní přiřazená řidička
// (příznak "eon" u řidiče nastavuje majitel) i majitel. Kolekce eonDny = jeden záznam na měsíc ("RRRR-MM"),
// mimo seznam PNS_ROUTES, takže se nepočítá do ziskovosti ani do exportů PNS tras.
const EON_MESICE = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
let eonDashOffset = 0;
function eonKlic(year, month) { return `${year}-${String(month + 1).padStart(2, '0')}`; }
function eonDnyMesice(year, month) { const r = state.eonDny[eonKlic(year, month)]; return (r && r.dny) || {}; }
function eonPocetDnuMesice(year, month) { return Object.keys(eonDnyMesice(year, month)).length; }
const EON_KC_ZA_DEN = 200;   // paušál řidičce za každý den, kdy trasa jela
const EON_PRIJEM_ZA_DEN = 250;   // příjem od klienta za každý den, kdy trasa jela
function eonSouhrnMajitele(year, month) {
  const n = eonPocetDnuMesice(year, month), prijem = n * EON_PRIJEM_ZA_DEN, vyplata = n * EON_KC_ZA_DEN;
  return `Příjem od klienta: <b>${kcFmt(prijem)}</b> (${n} × ${EON_PRIJEM_ZA_DEN} Kč) · výplata řidičce ${kcFmt(vyplata)} · zisk <b style="color:var(--green);">${kcFmt(prijem - vyplata)}</b>`;
}
const kcFmt = (n) => n.toLocaleString('cs-CZ') + ' Kč';
function eonCastkaMesice(year, month) { return eonPocetDnuMesice(year, month) * EON_KC_ZA_DEN; }
// Přehled výdělku řidičky Eon (její čistých 200 Kč za den): jednotlivé dny zvoleného měsíce a součet za všechny měsíce — žádné příjmy od klienta
function eonVydelekHtml(year, month) {
  const dny = Object.keys(eonDnyMesice(year, month)).sort();
  const chip = (iso) => `<span style="display:inline-block; margin:3px 6px 3px 0; padding:3px 9px; border-radius:999px; background:rgba(16,185,129,0.14); font-size:12px;">${formatDate(iso)} · <b>${EON_KC_ZA_DEN} Kč</b></span>`;
  return `<div style="margin-top:10px;">${dny.map(chip).join('') || '<span style="color:var(--dim); font-size:12.5px;">V tomto měsíci zatím žádný zapsaný den.</span>'}</div>`;
}
function eonRidiciJmena() { return state.ridici.filter(r => r.eon).map(r => r.jmeno); }
function eonDashMesic() {
  const d = new Date(new Date().getFullYear(), new Date().getMonth() + eonDashOffset, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}

function renderEonKarta(year, month, ctx) {
  const dow = ['Po','Út','St','Čt','Pá','So','Ne'];
  const dny = eonDnyMesice(year, month);
  const startOffset = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  let cells = '';
  for (let i = 0; i < startOffset; i++) cells += `<div class="cal-cell muted"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = toISO(new Date(year, month, d));
    const jela = !!dny[iso];
    const vypnuto = !isEonDay(iso);
    cells += `<label class="cal-cell" style="min-height:56px; cursor:pointer; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px; ${jela ? 'border-color:var(--green); background:rgba(16,185,129,0.12);' : ''} ${vypnuto ? 'opacity:0.6;' : ''}" title="${holidayName(iso) || (vypnuto ? 'Víkend — Eon nejede' : '')}">
      <span class="cal-daynum" style="${vypnuto ? 'color:var(--dim);' : ''}">${d}</span>
      <input type="checkbox" class="eon-den" data-iso="${iso}" ${jela ? 'checked' : ''} style="width:18px; height:18px;">
    </label>`;
  }
  const jmena = ctx === 'mala' ? eonRidiciJmena() : [];
  return `
    <div class="card-panel" style="margin-bottom:20px;" id="eonKarta">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:6px;">
        <div>
          <h3 style="margin-bottom:4px;">🚐 Trasa 20001+ (Eon) — paušál</h3>
          <p class="csub" style="margin-bottom:0;">Zaškrtni dny, kdy trasa jela. Nic jiného se nezadává.${ctx === 'mala' ? (jmena.length ? ` Své dny zadává ${escH(jmena.join(', '))}.` : ' Zatím k ní není přiřazen žádný řidič (v Řidiči → Upravit).') : ''}</p>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-ghost btn-sm" id="btnEonPred">←</button>
          <b>${EON_MESICE[month]} ${year}</b>
          <button class="btn btn-ghost btn-sm" id="btnEonDal">→</button>
          ${ctx === 'mala' ? `<button class="btn btn-ghost btn-sm" id="btnEonTisk">🖨️ Tisk / PDF za měsíc</button>` : ''}
        </div>
      </div>
      <div class="cal-grid" id="eonKalendar">
        ${dow.map(x => `<div class="cal-dow">${x}</div>`).join('')}
        ${cells}
      </div>
      <div style="margin-top:14px; padding:12px 14px; border:1px solid var(--green); border-radius:var(--radius-sm); background:rgba(16,185,129,0.08);">
        <div style="font-size:13px;">Jela <b id="eonPocet">${eonPocetDnuMesice(year, month)}</b> dní v měsíci ${EON_MESICE[month].toLowerCase()} × ${EON_KC_ZA_DEN} Kč za den (paušál)</div>
        <div style="font-size:16px; margin-top:4px;">${ctx === 'mala' ? 'K vyplacení řidičce' : 'Za tento měsíc jsi vydělala'}: <b id="eonCastka" style="color:var(--green); font-size:20px;">${kcFmt(eonCastkaMesice(year, month))}</b></div>
        ${ctx === 'mala' ? '' : `<div id="eonVydelekDny">${eonVydelekHtml(year, month)}</div>`}
        ${ctx === 'mala' ? `<div id="eonSouhrnMajitele" style="font-size:13px; margin-top:6px; color:var(--muted);">${eonSouhrnMajitele(year, month)}</div>` : ''}
      </div>
    </div>
  `;
}

function bindEon(ctx) {
  const kal = document.getElementById('eonKalendar');
  if (!kal) return;
  const mesic = () => ctx === 'dash' ? eonDashMesic() : malaDopravaAktualniMesic();
  const posun = (d) => {
    if (ctx === 'dash') eonDashOffset += d; else malaDopravaMonthOffset += d;
    renderSection(ctx === 'dash' ? 'dashboard' : 'mala-doprava');
  };
  document.getElementById('btnEonPred').addEventListener('click', () => posun(-1));
  document.getElementById('btnEonDal').addEventListener('click', () => posun(1));
  document.getElementById('btnEonTisk')?.addEventListener('click', () => { const { year, month } = mesic(); tiskEonMesic(year, month); });
  kal.addEventListener('change', (e) => {
    const cb = e.target.closest('.eon-den'); if (!cb) return;
    const klic = cb.dataset.iso.slice(0, 7);
    const rec = state.eonDny[klic] || (state.eonDny[klic] = { dny: {} });
    if (cb.checked) rec.dny[cb.dataset.iso] = true; else delete rec.dny[cb.dataset.iso];
    if (!Object.keys(rec.dny).length) delete state.eonDny[klic];
    const lab = cb.closest('label');
    lab.style.borderColor = cb.checked ? 'var(--green)' : '';
    lab.style.background = cb.checked ? 'rgba(16,185,129,0.12)' : '';
    const { year, month } = mesic();
    document.getElementById('eonPocet').textContent = eonPocetDnuMesice(year, month);
    const castkaEl = document.getElementById('eonCastka'); if (castkaEl) castkaEl.textContent = kcFmt(eonCastkaMesice(year, month));
    const vydelekEl = document.getElementById('eonVydelekDny'); if (vydelekEl) vydelekEl.innerHTML = eonVydelekHtml(year, month);
    const souhrn = document.getElementById('eonSouhrnMajitele');
    if (souhrn) souhrn.innerHTML = eonSouhrnMajitele(year, month);
    const mesice = document.getElementById('jizdyMesiceBody');   // přehled jízd na dashboardu se přepočítá hned
    if (mesice) mesice.innerHTML = jizdyMesiceRadky();
    saveState();
  });
}

// Tiskový výkaz Eonu za měsíc (majitel ho uloží do PDF v tiskovém dialogu prohlížeče)
// 📦 Měsíční uzávěrka (jen majitel): za zvolený měsíc podklad pro odměny řidičů a pro fakturaci, tisk / PDF a CSV
function uzaverkaMesic() {
  return window._uzaverkaMesic || aktualniMesic();
}
function uzaverkaData(mesic) {
  const [y, m] = mesic.split('-').map(Number), dnes = toISO(new Date());
  const dny = prehledJizdniDny(mesic).filter(iso => iso >= PROVOZ_OD && iso <= dnes);
  const ridici = state.ridici.map(r => {
    const x = prehledRidic(r, mesic, dny);
    // co Jarda za tohoto řidiče fakturuje: ceny jeho tras za odjeté dny + Eon (250 Kč/den) + fakturace jeho jízd velké dopravy
    const trasy = new Set();
    let prijemPns = 0;
    dny.forEach(iso => PNS_ROUTES.forEach(route => {
      const eff = efektivniTrasaDen(route, iso);
      if (eff.nejelo || eff.ridic !== r.jmeno) return;
      const cfg = state.pnsRouteConfig[route] || {};
      trasy.add(route);
      prijemPns += cfg.cenovyModel === 'pausal' ? (+cfg.pausalZaDen || 0) : (((+cfg.kmZaDen || 0) + eff.objizdkaKm) * (+cfg.cenaZaKm || 0));
    }));
    const prijemVelka = state.jizdy.filter(j => String(j.driverId) === String(r.id) && String(j.datum || '').startsWith(mesic) && j.financni).reduce((s, j) => s + (+j.financni.fakturovano || 0), 0);
    const volno = { dovolena: 0, nemoc: 0, jine: 0 };   // jízdní dny volna do dneška — podklad pro náhradu mzdy
    dny.forEach(iso => { const n = nepritomnost(r.jmeno, iso); if (n) volno[volnoDruh(n)]++; });
    return { jmeno: r.jmeno, trasy: [...trasy], prijem: prijemPns + x.eonDny * EON_PRIJEM_ZA_DEN + prijemVelka, pns: x.pnsDny, eon: x.eonDny, velka: x.jizdy, km: x.km + x.pnsKm, odmena: x.odmena, mzda: +r.mesicniMzda || 0, volno,
      hlaseni: (state.incidenty || []).filter(i => String(i.driverId) === String(r.id) && String(i.datum).startsWith(mesic)).length };
  }).filter(x => x.pns || x.eon || x.velka || x.mzda || x.hlaseni || x.volno.dovolena || x.volno.nemoc || x.volno.jine);
  const bezRidice = dny.reduce((s, iso) => s + PNS_ROUTES.filter(route => { const e = efektivniTrasaDen(route, iso); return !e.nejelo && !e.ridic && e.zastupZa; }).length, 0);
  const b = businessData(mesic, false);
  const objizdky = vicenakladyObjizdekMesic(y, m - 1, new Date(y, m, 0).getDate()).sumVicenaklad;
  const bezOdmeny = PNS_ROUTES.filter(r => !(+(state.pnsRouteConfig[r] || {}).odmenaRidiceZaDen > 0));
  const fakturace = [['📰 PNS (trasy včetně objížděk)', b.radky[2].p], ['🚐 Eon', b.radky[3].p], ['🚚 Velká doprava CZ', b.radky[0].p], ['🌍 Velká doprava EU', b.radky[1].p]];
  return { y, m, mesic, nazev: `${EON_MESICE[m - 1]} ${y}`, ridici, b, objizdky, bezOdmeny, bezRidice, fakturace, odmeny: ridici.reduce((s, x) => s + x.odmena, 0) };
}
const volnoBunka = (v) => Object.entries(VOLNO_DUVODY).filter(([k]) => v[k]).map(([k, d]) => `${d.ik} ${v[k]}`).join(' · ') || '—';
function uzaverkaTabulka(u) {
  return `<table class="data-table"><thead><tr><th>Řidič</th><th>Trasy</th><th style="text-align:right">Příjem (fakturace)</th><th style="text-align:right">PNS dní</th><th style="text-align:right">Eon dní</th><th style="text-align:right">Velká jízd</th><th style="text-align:right">km</th><th style="text-align:right">Odměna za jízdy</th><th style="text-align:right">Měsíční mzda</th><th style="text-align:right">Volno (dní)</th><th style="text-align:right">Hlášení</th></tr></thead><tbody>
    ${u.ridici.map(x => `<tr><td><b>${escH(x.jmeno)}</b></td><td style="font-size:12.5px;">${x.trasy.join(', ') || '—'}</td><td style="text-align:right"><b>${x.prijem ? kcFmt(Math.round(x.prijem)) : '—'}</b></td><td style="text-align:right">${x.pns || '—'}</td><td style="text-align:right">${x.eon || '—'}</td><td style="text-align:right">${x.velka || '—'}</td><td style="text-align:right">${x.km ? Math.round(x.km).toLocaleString('cs-CZ') : '—'}</td><td style="text-align:right"><b>${x.odmena ? kcFmt(Math.round(x.odmena)) : '—'}</b></td><td style="text-align:right">${x.mzda ? kcFmt(x.mzda) : '—'}</td><td style="text-align:right; white-space:nowrap;">${volnoBunka(x.volno)}</td><td style="text-align:right">${x.hlaseni || '—'}</td></tr>`).join('') || '<tr><td colspan="11">Za tento měsíc zatím nic.</td></tr>'}
    <tr style="font-weight:700;"><td>CELKEM</td><td></td><td style="text-align:right">${kcFmt(Math.round(u.ridici.reduce((s, x) => s + x.prijem, 0)))}</td><td></td><td></td><td></td><td></td><td style="text-align:right">${kcFmt(Math.round(u.odmeny))}</td><td></td><td></td><td></td></tr></tbody></table>`;
}
// Grafy nad uzávěrkou: vlevo koláč (z čeho jsou příjmy), vpravo sloupce (příjem po řidičích).
// Barva patří zdroji příjmu, ne pořadí — když některý v měsíci chybí, ostatní barvu nemění.
function svgKolac(dily) {   // dily = [{ nazev, barva, hodnota }]
  const celkem = dily.reduce((s, d) => s + d.hodnota, 0), r = 90, c = 100;
  const bod = (podil, pol = r) => [c + pol * Math.sin(2 * Math.PI * podil), c - pol * Math.cos(2 * Math.PI * podil)].map(v => v.toFixed(2));
  let od = 0, stitky = '';
  const vysece = dily.filter(d => d.hodnota > 0).map(d => {
    const podil = d.hodnota / celkem, zac = od; od += podil;
    const popis = `<title>${escH(d.nazev)}: ${kcFmt(Math.round(d.hodnota))} (${Math.round(podil * 100)} %)</title>`;
    if (podil >= 0.07) {   // procenta přímo ve výseči, na drobné výseče se nevejdou (jsou v popiskách vedle)
      const [x, y] = podil > 0.999 ? [c, c] : bod(zac + podil / 2, r * 0.62);
      stitky += `<g style="pointer-events:none;"><rect x="${x - 28}" y="${y - 14}" width="56" height="28" rx="14" style="fill:var(--panel);"/><text x="${x}" y="${+y + 6.5}" text-anchor="middle" font-size="18" font-weight="700" style="fill:var(--white);">${Math.round(podil * 100)} %</text></g>`;
    }
    if (podil > 0.999) return `<circle cx="${c}" cy="${c}" r="${r}" style="fill:${d.barva};">${popis}</circle>`;
    return `<path d="M${c} ${c}L${bod(zac).join(' ')}A${r} ${r} 0 ${podil > 0.5 ? 1 : 0} 1 ${bod(od).join(' ')}Z" style="fill:${d.barva}; stroke:var(--panel); stroke-width:2;">${popis}</path>`;
  }).join('');
  return `<svg viewBox="0 0 200 200" role="img" aria-label="Koláčový graf příjmů podle zdroje">${vysece}${stitky}</svg>`;
}
function svgPrijemRidicu(radky) {   // radky = [{ jmeno, prijem }]
  const w = 280, h = 218, lev = 30, pra = 4, hor = 28, dol = 62, n = radky.length, zaklad = h - dol;
  const nejvic = Math.max(...radky.map(x => x.prijem)) / 1000;   // osa je v tisících Kč
  const mocnina = Math.pow(10, Math.floor(Math.log10(nejvic / 3 || 1))), krokOsy = [1, 2, 2.5, 5, 10].map(k => k * mocnina).find(k => k * 3 >= nejvic) || 10 * mocnina;
  const horni = Math.ceil(nejvic / krokOsy) * krokOsy || krokOsy, y = (tis) => zaklad - tis / horni * (zaklad - hor);
  const cislo = (tis) => tis.toLocaleString('cs-CZ', { maximumFractionDigits: tis < 10 ? 1 : 0 });
  let osa = '';
  for (let v = 0; v <= horni + krokOsy / 2; v += krokOsy) {
    osa += `<line x1="${lev}" x2="${w - pra}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--border-c);" stroke-width="${v ? 0.6 : 1.4}"/><text x="${lev - 4}" y="${y(v) + 3}" text-anchor="end" font-size="9" style="fill:var(--muted);">${cislo(v)}</text>`;
  }
  const krok = (w - lev - pra) / n, sirka = Math.min(22, krok - 4);
  const sloupce = radky.map((x, i) => {
    const stred = lev + i * krok + krok / 2, vrch = Math.min(zaklad - 2, y(x.prijem / 1000)), rx = Math.min(3, sirka / 2, zaklad - vrch);
    const casti = String(x.jmeno).trim().split(/\s+/), jmeno = casti.length > 1 ? `${casti[0][0]}. ${casti.slice(1).join(' ')}` : casti[0];
    return `<path d="M${stred - sirka / 2} ${zaklad}V${vrch + rx}q0 ${-rx} ${rx} ${-rx}h${sirka - 2 * rx}q${rx} 0 ${rx} ${rx}V${zaklad}Z" style="fill:var(--graf1);"><title>${escH(x.jmeno)}: ${kcFmt(Math.round(x.prijem))}</title></path>
      <text x="${stred}" y="${vrch - 3}" text-anchor="middle" font-size="9" font-weight="700" style="fill:var(--white);">${cislo(x.prijem / 1000)}</text>
      <text transform="translate(${stred + 3} ${zaklad + 9}) rotate(-35)" text-anchor="end" font-size="9" style="fill:var(--muted);">${escH(jmeno)}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Sloupcový graf příjmů po řidičích v tisících Kč">${osa}${sloupce}</svg>`;
}
// Zisk po trasách (PNS i velká doprava): sloupec = příjem do dneška, rozdělený na náklady a zisk.
// U PNS bez vyplněné odměny řidiče zisk neznáme, takový sloupec je jen „příjem“.
function grafTrasData(mesic) {
  const dnes = toISO(new Date()), dny = prehledJizdniDny(mesic).filter(iso => iso >= PROVOZ_OD && iso <= dnes);
  return PNS_ROUTES.map(route => {
    const a = prehledTrasa(route, dny);
    return { popisek: route, nazev: `Trasa ${route}${a.cfg.stalyRidic ? ' – ' + a.cfg.stalyRidic : ''}`, prijem: a.prijem, zisk: a.cfg.odmenaRidiceZaDen ? a.zisk : null };
  }).filter(x => x.prijem > 0).sort((a, b) => (a.zisk === null) - (b.zisk === null) || (b.zisk ?? b.prijem) - (a.zisk ?? a.prijem));
}
// Velká doprava: jízdy sečtené podle linky nebo trasy odkud → kam. Trasa bez vyplněné fakturace se v grafu
// ukáže taky (s otazníkem), ať je vidět, že tam je a co doplnit.
function grafVelkaData(mesic) {
  const dnes = toISO(new Date()), trasy = new Map();
  let bezFinanci = 0;
  state.jizdy.filter(j => String(j.datum || '').startsWith(mesic) && j.datum <= dnes).forEach(j => {
    const nazev = j.linka || `${j.trasaOd || '?'} → ${j.trasaDo || '?'}`;
    const t = trasy.get(nazev) || { popisek: nazev, nazev, prijem: 0, zisk: null, jizd: 0, km: 0, chybi: 0 };
    t.jizd++; t.km += +j.km || 0;
    if (j.financni) {
      const prijem = +j.financni.fakturovano || 0;
      t.prijem += prijem; t.zisk = (t.zisk || 0) + prijem - nakladyJizdy(j.financni);
    } else { t.chybi++; bezFinanci++; }
    trasy.set(nazev, t);
  });
  // nejdřív trasy se známým ziskem od nejlepší, pak ty bez fakturace
  let radky = [...trasy.values()].sort((a, b) => (a.zisk === null) - (b.zisk === null) || (b.zisk ?? b.km) - (a.zisk ?? a.km));
  if (radky.length > 10) {   // hodně různých tras: prvních 9, zbytek dohromady
    const zbytek = radky.slice(9), znam = zbytek.filter(x => x.zisk !== null);
    radky = [...radky.slice(0, 9), zbytek.reduce((o, x) => ({ ...o, prijem: o.prijem + x.prijem, jizd: o.jizd + x.jizd, km: o.km + x.km, chybi: o.chybi + x.chybi }),
      { popisek: `ostatní (${zbytek.length})`, nazev: `Ostatní trasy (${zbytek.length})`, prijem: 0, zisk: znam.length ? znam.reduce((s, x) => s + x.zisk, 0) : null, jizd: 0, km: 0, chybi: 0 })];
  }
  return { radky, bezFinanci };
}
function svgTrasy(skupiny) {   // skupiny = [{ nazev, radky }] vedle sebe na společné ose
  const radky = skupiny.flatMap(s => s.radky), n = radky.length, mezi = skupiny.length > 1 ? 16 : 0;
  const lev = 44, pra = 4, hor = 28, dol = 62, h = 218, zaklad = h - dol, w = Math.max(560, lev + pra + mezi + n * 24);
  const naklad = (x) => x.zisk === null ? 0 : x.prijem - x.zisk;
  const nejvic = Math.max(...radky.map(x => Math.max(x.prijem, naklad(x)))) / 1000 || 1;
  const mocnina = Math.pow(10, Math.floor(Math.log10(nejvic / 3))), krokOsy = [1, 2, 2.5, 5, 10].map(k => k * mocnina).find(k => k * 3 >= nejvic) || 10 * mocnina;
  const horni = Math.ceil(nejvic / krokOsy) * krokOsy, y = (kc) => zaklad - kc / 1000 / horni * (zaklad - hor);
  const cislo = (tis) => tis.toLocaleString('cs-CZ', { maximumFractionDigits: Math.abs(tis) < 10 ? 1 : 0 });
  const kc = (v) => kcFmt(Math.round(v));
  let obsah = '';
  for (let v = 0; v <= horni + krokOsy / 2; v += krokOsy) {
    obsah += `<line x1="${lev}" x2="${w - pra}" y1="${y(v * 1000)}" y2="${y(v * 1000)}" style="stroke:var(--border-c);" stroke-width="${v ? 0.6 : 1.4}"/><text x="${lev - 4}" y="${y(v * 1000) + 3}" text-anchor="end" font-size="10" style="fill:var(--muted);">${cislo(v)}</text>`;
  }
  const krok = (w - lev - pra - mezi) / n, sirka = Math.max(6, Math.min(24, krok - 6));
  let x0 = lev;
  skupiny.forEach((s, si) => {
    if (si) { obsah += `<line x1="${x0 + mezi / 2}" x2="${x0 + mezi / 2}" y1="6" y2="${zaklad}" style="stroke:var(--outline);" stroke-dasharray="4 3"/>`; x0 += mezi; }
    obsah += `<text x="${x0 + 4}" y="12" font-size="10.5" font-weight="700" style="fill:var(--muted);">${s.nazev}</text>`;
    s.radky.forEach((x, i) => {
      const stred = x0 + i * krok + krok / 2, vlevo = stred - sirka / 2;
      const cast = (od, po, barva) => po > od ? `<rect x="${vlevo}" y="${y(po)}" width="${sirka}" height="${y(od) - y(po)}" style="fill:${barva}; stroke:var(--panel); stroke-width:1;"/>` : '';
      const ztrata = x.zisk !== null && x.zisk < 0, n2 = naklad(x);
      const telo = x.zisk === null ? cast(0, x.prijem, 'var(--graf1)')
        : ztrata ? cast(0, x.prijem, 'var(--outline)') + cast(x.prijem, n2, 'var(--red)')
        : cast(0, n2, 'var(--outline)') + cast(n2, x.prijem, 'var(--green)');
      const popis = `${x.nazev}: příjem ${kc(x.prijem)}` + (x.zisk === null ? ', náklady nevyplněné' : `, náklady ${kc(n2)}, ${ztrata ? 'ztráta' : 'zisk'} ${kc(Math.abs(x.zisk))}`);
      const bezCastky = x.zisk === null && !x.prijem;
      const popisek = x.popisek.length > 13 ? x.popisek.slice(0, 12) + '…' : x.popisek;
      if (bezCastky) {
        obsah += `<g><title>${escH(`${x.nazev}: ${x.jizd}× jízda, ${Math.round(x.km).toLocaleString('cs-CZ')} km — fakturace není vyplněná`)}</title>
          <rect x="${vlevo}" y="${zaklad - 34}" width="${sirka}" height="34" rx="3" style="fill:transparent; stroke:var(--amber);" stroke-width="1.4" stroke-dasharray="4 3"/>
          <text x="${stred}" y="${zaklad - 12}" text-anchor="middle" font-size="13" font-weight="700" style="fill:var(--amber);">?</text>
          <text transform="translate(${stred + 3} ${zaklad + 11}) rotate(-45)" text-anchor="end" font-size="9.5" style="fill:var(--muted);">${escH(popisek)}</text></g>`;
        return;
      }
      obsah += `<g><title>${escH(popis)}</title>${telo}
        <text x="${stred}" y="${y(Math.max(x.prijem, n2)) - 4}" text-anchor="middle" font-size="9.5" font-weight="700" style="fill:${ztrata ? 'var(--red)' : 'var(--white)'};">${cislo((x.zisk ?? x.prijem) / 1000)}</text>
        <text transform="translate(${stred + 3} ${zaklad + 11}) rotate(-45)" text-anchor="end" font-size="9.5" style="fill:var(--muted);">${escH(popisek)}</text></g>`;
    });
    x0 += s.radky.length * krok;
  });
  return `<svg viewBox="0 0 ${w} ${h}" style="min-width:${Math.round(w * 0.85)}px;" role="img" aria-label="Příjem, náklady a zisk podle tras PNS a velké dopravy v tisících Kč">${obsah}</svg>`;
}
function renderGrafTras(u) {
  const pns = grafTrasData(u.mesic), velka = grafVelkaData(u.mesic), bezi = u.mesic === aktualniMesic();
  const vse = velka.radky.concat(pns);
  const skupiny = [{ nazev: 'Velká doprava', radky: velka.radky }, { nazev: 'PNS', radky: pns }].filter(s => s.radky.length);
  const klic = (barva, text) => `<span><span class="graf-tecka" style="background:${barva};"></span>${text}</span>`;
  return `
    <div class="graf-trasy">
      <h4>Zisk po trasách</h4>
      <p class="graf-popis">Sloupec = příjem z trasy${bezi ? ' do dneška' : ''}, <b>v tisících Kč</b>, číslo nahoře = zisk.</p>
      ${vse.length ? `<div class="graf-klic">${vse.some(x => x.zisk !== null) ? klic('var(--green)', 'zisk') + klic('var(--outline)', 'náklady') : ''}${vse.some(x => x.zisk < 0) ? klic('var(--red)', 'ztráta') : ''}${pns.some(x => x.zisk === null) ? klic('var(--graf1)', 'jen příjem (chybí odměna řidiče)') : ''}${velka.radky.some(x => x.zisk === null && !x.prijem) ? klic('var(--amber)', '? chybí fakturace') : ''}</div>
      <div class="graf-posun">${svgTrasy(skupiny)}</div>` : '<p class="csub">Za tento měsíc zatím žádná trasa nic nevydělala.</p>'}
      ${velka.bezFinanci ? `<p class="graf-popis" style="color:var(--amber);">⚠ Jízd velké dopravy bez fakturace: ${velka.bezFinanci}. Zisk se ukáže, až u nich ve Velké dopravě doplníš finance.</p>` : ''}
      ${velka.radky.length ? '' : '<p class="graf-popis">V tomto měsíci není zapsaná žádná jízda velké dopravy.</p>'}
    </div>`;
}
function renderUzaverkaGrafy(u) {
  // názvy a vysvětlení k výsečím, ve stejném pořadí jako u.fakturace
  const zdroje = [['var(--graf1)', 'PNS', 'rozvoz tisku, malá doprava'], ['var(--graf2)', 'Eon', 'trasa 20001+'],
    ['var(--graf3)', 'Velká CZ', 'jízdy po Česku'], ['var(--graf4)', 'Velká EU', 'jízdy do zahraničí']];
  const dily = u.fakturace.map(([, hodnota], i) => ({ barva: zdroje[i][0], nazev: zdroje[i][1], popis: zdroje[i][2], hodnota }));
  const celkem = dily.reduce((s, d) => s + d.hodnota, 0);
  const ridici = u.ridici.filter(x => x.prijem > 0).sort((a, b) => b.prijem - a.prijem);
  const bezi = u.mesic === aktualniMesic(), plan = u.mesic >= aktualniMesic();
  const nic = (text) => `<p class="csub" style="margin:8px 0 0;">${text}</p>`;
  const legenda = dily.filter(d => d.hodnota > 0).map(d => `<div><span class="graf-tecka" style="background:${d.barva};"></span><b>${d.nazev}</b> <span style="color:var(--muted);">– ${d.popis}</span><div class="graf-castka">${kcFmt(Math.round(d.hodnota))} · ${Math.round(d.hodnota / celkem * 100)} %</div></div>`).join('');
  return `
    <div class="card-panel grafy-karta">
      <h3>📊 Grafy — ${u.nazev}</h3>
      <div class="grafy">
        <div>
          <h4>Z čeho jsou příjmy</h4>
          <p class="graf-popis">Výseč = část provozu. ${plan ? 'Plán za celý měsíc' : 'Za celý měsíc'}, celkem <b>${kcFmt(Math.round(celkem))}</b>.</p>
          ${celkem > 0 ? `<div class="graf-kolac">${svgKolac(dily)}<div class="graf-legenda">${legenda}</div></div>` : nic('Za tento měsíc žádné příjmy.')}
        </div>
        <div>
          <h4>Příjem po řidičích</h4>
          <p class="graf-popis">Sloupec = kolik se fakturuje za řidiče, <b>v tisících Kč</b>${bezi ? ', do dneška' : ''}.</p>
          ${ridici.length ? svgPrijemRidicu(ridici) : nic('Zatím tu není nic zapsáno.')}
        </div>
        ${renderGrafTras(u)}
      </div>
    </div>`;
}

function renderUzaverkaKarta() {
  const u = uzaverkaData(uzaverkaMesic()), kc = (n) => kcFmt(Math.round(n));
  return `<div id="uzaverkaKarta">${renderUzaverkaGrafy(u)}
    <div class="card-panel" style="margin-bottom:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <h3 style="margin-bottom:0;">📦 Měsíční uzávěrka — ${u.nazev}</h3>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <select onchange="uzaverkaNastav(this.value)" style="max-width:180px;">${mesiceOptions(u.mesic)}</select>
          <button class="btn btn-primary btn-sm" onclick="tiskUzaverky()">🖨️ Tisk / PDF</button>
          <button class="btn btn-ghost btn-sm" onclick="exportUzaverkyCSV()">📥 CSV</button>
        </div>
      </div>
      <p class="csub">Podklad pro odměny řidičů a pro fakturaci. Čísla vycházejí z toho, co je v systému zapsané — před výplatou je zkontroluj.</p>
      ${u.mesic > toISO(new Date()).slice(0, 7) ? '<p class="csub" style="color:var(--amber);"><b>Tenhle měsíc ještě nezačal</b> — částky jsou jen plán podle nastavených tras, k fakturaci zatím nic není.</p>' : ''}
      ${u.mesic === aktualniMesic() ? '<p class="csub" style="color:var(--amber);"><b>Měsíc ještě běží</b> — částky k fakturaci jsou plán za celý měsíc, tabulka řidičů je do dneška. Pro fakturaci uplynulého měsíce ho vyber v nabídce.</p>' : ''}
      <div class="metrics" style="margin-bottom:12px;">
        ${u.fakturace.filter(f => f[1] > 0).map(f => `<div class="metric"><div class="m-label">${f[0]}</div><div class="m-value">${kc(f[1])}</div><div class="m-delta neutral">k fakturaci / příjem</div></div>`).join('')}
        <div class="metric"><div class="m-label">Zisk za měsíc</div><div class="m-value" style="color:${u.b.zisk >= 0 ? 'var(--green)' : 'var(--red)'};">${kc(u.b.zisk)}</div><div class="m-delta neutral">příjmy ${kc(u.b.prijmy)} − náklady ${kc(u.b.naklady)}</div></div>
      </div>
      ${u.bezOdmeny.length ? `<p style="font-size:12.5px; color:var(--amber); margin-bottom:6px;">⚠ Trasy bez nastavené odměny řidiče (jejich dny se do odměny nepočítají): ${u.bezOdmeny.join(', ')}</p>` : ''}
      ${u.b.bezFinanci ? `<p style="font-size:12.5px; color:var(--amber); margin-bottom:6px;">⚠ ${u.b.bezFinanci}× jízda velké dopravy bez vyplněných financí.</p>` : ''}
      ${u.bezRidice ? `<p style="font-size:12.5px; color:var(--amber); margin-bottom:6px;">⚠ ${u.bezRidice}× trasa bez řidiče (volno bez zástupu) — nepočítá se do ničí odměny. Doplň zástup v Dovolené a nemoci.</p>` : ''}
      <div style="overflow-x:auto;">${uzaverkaTabulka(u)}</div>
      ${renderPnsPrijmyTrasy(u.mesic, false, true)}
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
        <button class="btn btn-ghost btn-sm" onclick="tiskEonMesic(${u.y}, ${u.m - 1})">🚐 Výkaz Eon pro plátce</button>
        <button class="btn btn-ghost btn-sm" onclick="openExportObjizdekModal()">🛣️ Export objížděk${u.objizdky ? ` (${kc(u.objizdky)})` : ''}</button>
      </div>
    </div></div>`;
}
window.uzaverkaNastav = function (m) {
  window._uzaverkaMesic = m;
  const el = document.getElementById('uzaverkaKarta');
  if (el) el.outerHTML = renderUzaverkaKarta();
};
window.exportUzaverkyCSV = function () {
  const u = uzaverkaData(uzaverkaMesic());
  const rows = [['Řidič', 'Trasy', 'Příjem (fakturace) Kč', 'PNS dní', 'Eon dní', 'Velká jízd', 'km', 'Odměna za jízdy Kč', 'Měsíční mzda Kč', 'Hlášení', 'Dovolená dní', 'Nemoc dní', 'Jiné volno dní'], ...u.ridici.map(x => [x.jmeno, x.trasy.join(' '), Math.round(x.prijem), x.pns, x.eon, x.velka, Math.round(x.km), Math.round(x.odmena), x.mzda || '', x.hlaseni, x.volno.dovolena, x.volno.nemoc, x.volno.jine])];
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
  downloadFile(`uzaverka-${u.mesic}.csv`, 'text/csv;charset=utf-8;', String.fromCharCode(0xFEFF) + csv);
};
window.tiskUzaverky = function () {
  const u = uzaverkaData(uzaverkaMesic()), kc = (n) => kcFmt(Math.round(n));
  const html = `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>Uzávěrka ${u.nazev}</title><style>
    @page { size: A4 landscape; margin: 12mm; } body { font-family: 'Segoe UI', Arial, sans-serif; color: #1b2233; font-size: 12px; margin: 0; }
    h1 { font-size: 20px; color: #1f3a6e; border-bottom: 3px solid #1f3a6e; padding-bottom: 8px; } h2 { font-size: 13px; margin: 16px 0 6px; }
    table { border-collapse: collapse; width: 100%; } th { background: #1f3a6e; color: #fff; text-align: left; padding: 5px 8px; font-size: 10.5px; } td { padding: 4px 8px; border-bottom: 1px solid #e3e7f0; }
  </style></head><body><h1>Autodoprava Vondrášek, s.r.o. — měsíční uzávěrka ${u.nazev}</h1>
    <h2>Příjmy a zisk</h2><table><tbody>${u.fakturace.map(f => `<tr><td>${f[0]}</td><td style="text-align:right">${kc(f[1])}</td></tr>`).join('')}<tr><td><b>Příjmy celkem</b></td><td style="text-align:right"><b>${kc(u.b.prijmy)}</b></td></tr><tr><td>Náklady (odhad)</td><td style="text-align:right">${kc(u.b.naklady)}</td></tr><tr><td><b>Zisk</b></td><td style="text-align:right"><b>${kc(u.b.zisk)}</b></td></tr></tbody></table>
    <h2>Odměny řidičů (podklad)</h2>${uzaverkaTabulka(u)}
    <p style="color:#667; font-size:10px;">Vytvořeno ${new Date().toLocaleDateString('cs-CZ')}. Interní dokument.</p></body></html>`;
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0;';
  document.body.appendChild(f);
  const d = f.contentWindow.document;
  d.open(); d.write(html); d.close();
  setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 2000); }, 300);
};

function eonTiskHtml(year, month) {
  const dny = Object.keys(eonDnyMesice(year, month)).sort();
  const pocet = dny.length;
  const dnyTydne = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
  const cena = EON_PRIJEM_ZA_DEN;   // výkaz je podklad pro plátce: cena za den, bez jmen řidičů
  const radky = dny.map((iso, i) => {
    const dt = new Date(iso + 'T00:00:00');
    return `<tr><td class="c">${i + 1}</td><td>${formatDate(iso)}</td><td>${dnyTydne[dt.getDay()]}</td><td class="c">${kcFmt(cena)}</td></tr>`;
  }).join('');
  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>Trasa 20001+ ${EON_MESICE[month]} ${year}</title>
<style>
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, Helvetica, sans-serif; color: #1b2233; font-size: 12px; margin: 0; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #1f3a6e; padding-bottom: 10px; margin-bottom: 18px; }
  .brand { font-size: 12px; font-weight: 700; color: #1f3a6e; letter-spacing: .3px; }
  h1 { font-size: 22px; margin: 4px 0 0; color: #111a2e; }
  .mes { font-size: 17px; font-weight: 700; color: #1f3a6e; text-align: right; }
  .mes small { display: block; font-size: 10.5px; font-weight: 400; color: #667; }
  .boxy { display: flex; gap: 12px; margin-bottom: 18px; }
  .box { flex: 1; border: 1px solid #d5dbe8; border-radius: 8px; padding: 10px 14px; background: #f5f7fc; }
  .box b { display: block; font-size: 20px; color: #1f3a6e; margin-top: 2px; }
  .box span { font-size: 10px; text-transform: uppercase; letter-spacing: .7px; color: #667; }
  table { border-collapse: collapse; width: 100%; }
  thead { display: table-header-group; }
  th { background: #1f3a6e; color: #fff; text-align: left; font-weight: 600; font-size: 10.5px; padding: 6px 9px; }
  th.c, td.c { text-align: right; white-space: nowrap; }
  td { padding: 5px 9px; border-bottom: 1px solid #e3e7f0; }
  tr { page-break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #f8f9fc; }
  tr.suma td { font-weight: 700; border-top: 2px solid #1f3a6e; background: #eef2fb !important; }
  .prazdno { padding: 26px; text-align: center; color: #667; border: 1px dashed #c5cde0; border-radius: 8px; }
  .sign { display: flex; justify-content: space-between; margin-top: 54px; } .sign div { width: 44%; border-top: 1px solid #1b2233; padding-top: 4px; font-size: 10.5px; color: #556; }
  .pata { margin-top: 14px; font-size: 10px; color: #778; display: flex; justify-content: space-between; }
</style></head><body>
<div class="top">
  <div><div class="brand">AUTODOPRAVA VONDRÁŠEK, S.R.O.</div><h1>Trasa 20001+ — výkaz jízd</h1></div>
  <div class="mes">${EON_MESICE[month]} ${year}<small>paušál za každý den, kdy trasa jela</small></div>
</div>
<div class="boxy">
  <div class="box"><span>Počet dní, kdy trasa jela</span><b>${pocet}</b></div>
  <div class="box"><span>Cena za den</span><b>${kcFmt(cena)}</b></div>
  <div class="box"><span>Celkem k úhradě</span><b>${kcFmt(pocet * cena)}</b></div>
</div>
${pocet ? `<table><thead><tr><th class="c" style="width:40px;">#</th><th>Datum</th><th>Den</th><th class="c">Cena</th></tr></thead><tbody>${radky}
<tr class="suma"><td></td><td>CELKEM</td><td>${pocet} ${pocet === 1 ? 'den' : pocet < 5 ? 'dny' : 'dní'}</td><td class="c">${kcFmt(pocet * cena)}</td></tr></tbody></table>`
  : '<div class="prazdno">V tomto měsíci trasa nejela žádný den.</div>'}
<div class="sign"><div>Za Autodopravu Vondrášek, s.r.o.</div><div>Převzal (plátce)</div></div>
<div class="pata"><span>Cena celkem = počet dní × ${kcFmt(cena)}.</span><span>Vytvořeno ${new Date().toLocaleDateString('cs-CZ')}</span></div>
</body></html>`;
}
window.tiskEonMesic = function (year, month) {
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0;';
  document.body.appendChild(f);
  const d = f.contentWindow.document;
  d.open(); d.write(eonTiskHtml(year, month)); d.close();
  setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 2000); }, 300);
};

function renderMalaDopravaCalendar(year, month) {
  const dow = ['Po','Út','St','Čt','Pá','So','Ne'];
  const firstDay = new Date(year, month, 1);
  const startOffset = (firstDay.getDay() + 6) % 7; // pondělí = 0
  const daysInMonth = new Date(year, month+1, 0).getDate();
  const todayIso = toISO(new Date());

  let cells = '';
  for (let i=0; i<startOffset; i++) cells += `<div class="cal-cell muted"></div>`;

  for (let d=1; d<=daysInMonth; d++) {
    const iso = toISO(new Date(year, month, d));
    const holiday = holidayName(iso);
    const driving = isDrivingDay(iso);
    const isToday = iso === todayIso;

    if (!driving) {
      cells += `<div class="cal-cell muted" style="min-height:56px;" title="${dnyNejedeDuvod(iso)}">
        <span class="cal-daynum" style="color:var(--dim);">${d}</span>
        <span class="cal-tag" style="color:var(--dim);">${new Date(year, month, d).getDay() === 6 ? 'So' : 'před sv.'}</span>
      </div>`;
      continue;
    }

    const pocetVyjimek = Object.keys(denniVyjimky(iso)).length;
    const prijem = vypocetPrijemDne(iso);
    const naklady = vypocetOdhadNakladuDne(iso) + (state.malaDoprava[iso] ? (+state.malaDoprava[iso].nakladyRidic||0)+(+state.malaDoprava[iso].nakladyAuto||0)+(+state.malaDoprava[iso].nakladyOstatni||0) : 0);
    const zisk = prijem - naklady;

    let barva = 'var(--outline)', bg = 'var(--panel)';
    if (pocetVyjimek > 0) { barva = 'var(--amber)'; bg = 'rgba(245,158,11,0.08)'; }

    // trasy, kde ten den platí volno (zástup), a z nich ty bez řidiče
    const volne = PNS_ROUTES.map(r => ({ r, e: efektivniTrasaDen(r, iso) })).filter(x => x.e.zastupZa && !x.e.nejelo);
    const bezRidice = volne.filter(x => !x.e.ridic);
    if (bezRidice.length) barva = 'var(--red)';
    const volnoPopis = volne.map(x => `${x.r}: ${x.e.ridic || 'nikdo'} za ${x.e.zastupZa}`).join(', ');

    cells += `<div class="cal-cell" style="min-height:56px; cursor:pointer; border-color:${barva}; background:${bg}; ${isToday?'box-shadow:0 0 0 2px var(--purple);':''}" onclick="openMalaDopravaDen('${iso}')" title="${pocetVyjimek>0?pocetVyjimek+' výjimek · ':''}${volne.length ? 'volno — ' + hAttr(volnoPopis) + ' · ' : ''}zisk ${zisk.toLocaleString('cs-CZ')} Kč">
      <span class="cal-daynum">${d}${volne.length ? ' 🌴' : ''}</span>
      <span class="cal-tag" style="color:${pocetVyjimek>0?barva:'var(--muted)'};">${pocetVyjimek>0 ? pocetVyjimek+' výj.' : zisk.toLocaleString('cs-CZ')+' Kč'}</span>
    </div>`;
  }

  const totalCells = startOffset + daysInMonth;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let i=0; i<trailing; i++) cells += `<div class="cal-cell muted"></div>`;

  return `
    <div class="cal-grid">
      ${dow.map(d=>`<div class="cal-dow">${d}</div>`).join('')}
      ${cells}
    </div>
  `;
}

function renderMalaDopravaModal() {
  return `<div class="modal-overlay" id="malaDopravaModal"><div class="modal" style="max-width:560px;" id="malaDopravaContent"></div></div>`;
}

// ==========================================================
// HROMADNÁ OBJÍŽĎKA — zadání km navíc pro rozmezí dat najednou
// ==========================================================
function renderHromadnaObjizdkaModal() {
  const dnes = new Date().toISOString().slice(0,10);
  return `
    <div class="modal-overlay" id="hromadnaObjizdkaModal">
      <div class="modal" style="max-width:520px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px;">
          <h2 style="margin-bottom:2px;">🛣️ Hromadná objížďka</h2>
          <button class="btn btn-ghost btn-sm" onclick="closeModal('hromadnaObjizdkaModal')">✕</button>
        </div>
        <p class="modal-sub">Zadej km navíc jednou pro celé období — appka je zapíše na každý jízdní den (přeskočí státní svátky a neděle).</p>

        <div class="form-row">
          <label>Trasa *</label>
          <select id="hoTrasa">
            ${PNS_ROUTES.map(r => `<option value="${r}">${r}</option>`).join('')}
          </select>
        </div>
        <div class="form-cols-2">
          <div class="form-row"><label>Od data *</label><input type="date" id="hoOd" value="${dnes}"></div>
          <div class="form-row"><label>Do data *</label><input type="date" id="hoDo" value="${dnes}"></div>
        </div>
        <div class="form-cols-2">
          <div class="form-row"><label>Km navíc (na každý den) *</label><input type="number" id="hoKm" min="1" step="1" placeholder="např. 15"></div>
          <div class="form-row">
            <label>Řidič po dobu objížďky</label>
            <select id="hoRidic">
              <option value="">— ponechat stávající —</option>
              ${state.ridici.map(r => `<option value="${escH(r.jmeno)}">${escH(r.jmeno)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div id="hoPreview" style="margin:14px 0 4px; padding:14px 16px; background:var(--card); border-radius:var(--radius-sm); border:1px solid var(--border-c); font-size:12.5px; color:var(--muted);">
          Vyplň trasu, data a km — appka spočítá, kolik to přidá do rozpočtu.
        </div>

        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" onclick="closeModal('hromadnaObjizdkaModal')">Zrušit</button>
          <button type="button" class="btn btn-primary" id="btnHoUlozit">Zapsat objížďku</button>
        </div>
      </div>
    </div>
  `;
}

function bindHromadnaObjizdka() {
  const btn = document.getElementById('btnHromadnaObjizdka');
  if (!btn) return;
  btn.addEventListener('click', () => openModal('hromadnaObjizdkaModal'));

  function jizdniDnyVRozmezi(odIso, doIso) {
    const dny = [];
    let cur = new Date(odIso);
    const end = new Date(doIso);
    while (cur <= end) {
      const iso = toISO(cur);
      if (isDrivingDay(iso)) dny.push(iso);
      cur.setDate(cur.getDate() + 1);
    }
    return dny;
  }

  function updateHoPreview() {
    const route = document.getElementById('hoTrasa').value;
    const od = document.getElementById('hoOd').value;
    const doD = document.getElementById('hoDo').value;
    const km = +document.getElementById('hoKm').value || 0;
    const preview = document.getElementById('hoPreview');
    if (!od || !doD || !km || od > doD) {
      preview.innerHTML = 'Vyplň trasu, platné rozmezí dat a km — appka spočítá, kolik to přidá do rozpočtu.';
      return;
    }
    const dny = jizdniDnyVRozmezi(od, doD);
    const cfg = state.pnsRouteConfig[route];
    let kcCelkem = 0, kcInfo = '';
    if (cfg.cenovyModel === 'pausal') {
      kcInfo = 'Trasa má paušál — objížďka neovlivní příjem, ale zapíše se pro přehled km.';
    } else {
      kcCelkem = dny.length * km * (+cfg.cenaZaKm || 0);
      kcInfo = `${dny.length} jízdních dnů × ${km} km × ${escH(cfg.cenaZaKm||0)} Kč/km = <b style="color:var(--amber); font-size:15px;">${kcCelkem.toLocaleString('cs-CZ')} Kč navíc</b>`;
    }
    preview.innerHTML = `
      <div style="margin-bottom:6px;">📅 Zapíše se na <b>${dny.length} jízdních dnů</b> (${formatDate(od)} – ${formatDate(doD)})</div>
      <div>${kcInfo}</div>
    `;
  }
  ['hoTrasa','hoOd','hoDo','hoKm'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateHoPreview);
    document.getElementById(id).addEventListener('change', updateHoPreview);
  });

  document.getElementById('btnHoUlozit').addEventListener('click', () => {
    const route = document.getElementById('hoTrasa').value;
    const od = document.getElementById('hoOd').value;
    const doD = document.getElementById('hoDo').value;
    const km = +document.getElementById('hoKm').value || 0;
    const ridicOverride = document.getElementById('hoRidic').value;

    if (!od || !doD || od > doD) { alert('Zadej platné rozmezí dat.'); return; }
    if (!km || km <= 0) { alert('Zadej počet km navíc.'); return; }

    const dny = jizdniDnyVRozmezi(od, doD);
    if (dny.length === 0) { alert('V tomto rozmezí není žádný jízdní den (samé neděle / státní svátky).'); return; }

    dny.forEach(iso => {
      if (!state.malaDoprava[iso]) state.malaDoprava[iso] = { vyjimky: {}, nakladyRidic:0, nakladyAuto:0, nakladyOstatni:0 };
      if (!state.malaDoprava[iso].vyjimky) state.malaDoprava[iso].vyjimky = {};
      const existing = state.malaDoprava[iso].vyjimky[route] || {};
      state.malaDoprava[iso].vyjimky[route] = {
        ridic: ridicOverride || existing.ridic || '',
        objizdkaKm: km,
        nejelo: existing.nejelo || false
      };
    });
    saveState();
    closeModal('hromadnaObjizdkaModal');
    renderSection('mala-doprava');
    alert(`Hotovo — objížďka ${km} km zapsána na ${dny.length} jízdních dnů u trasy ${route}.`);
  });
}

window.openMalaDopravaDen = function(iso) {
  const dateObj = new Date(iso);
  const dowNames = ['Neděle','Pondělí','Úterý','Středa','Čtvrtek','Pátek','Sobota'];
  const vyjimky = denniVyjimky(iso);

  document.getElementById('malaDopravaContent').innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:16px;">
      <div>
        <h2 style="margin-bottom:2px;">📰 ${dowNames[dateObj.getDay()]} ${formatDate(iso)}</h2>
        <p class="modal-sub" style="margin-bottom:0;">Trasy jedou automaticky se stálým řidičem. Uprav jen tam, kde nastala výjimka.</p>
      </div>
      <button class="btn btn-ghost btn-sm" onclick="closeModal('malaDopravaModal')">✕</button>
    </div>

    <label style="display:flex; align-items:center; gap:8px; padding:10px 12px; background:var(--card); border-radius:8px; margin-bottom:14px; cursor:pointer; border:1px solid var(--border-c);">
      <input type="checkbox" id="malaCelyDenNejelo" ${PNS_ROUTES.every(r => vyjimky[r] && vyjimky[r].nejelo) ? 'checked' : ''}>
      <span style="font-size:13px; font-weight:600;">Celý den nejelo (sníh, kalamita, PNS nevydala)</span>
    </label>

    <div class="mapa-panel-misto" data-scope="den:${escH(iso)}" style="margin-bottom:14px;"></div>

    <div id="malaRoutesList" style="display:flex; flex-direction:column; gap:6px; margin-bottom:16px; ${PNS_ROUTES.every(r => vyjimky[r] && vyjimky[r].nejelo) ? 'opacity:0.4;' : ''}">
      ${PNS_ROUTES.map(route => {
        const cfg = state.pnsRouteConfig[route];
        const maVyjimku = !!vyjimky[route];
        const eff = efektivniTrasaDen(route, iso);
        const pravidlo = ridicTrasyDen(route, iso);   // kdo by jel bez ruční výjimky (stálý řidič, nebo zástup za volno)
        const cenaInfo = cfg.cenovyModel === 'pausal'
          ? `paušál ${escH(cfg.pausalZaDen||0)} Kč/den`
          : `${escH(cfg.cenaZaKm||0)} Kč/km × ${escH(cfg.kmZaDen||0)} km`;
        return `
        <div class="mala-route-row" data-route="${route}" style="background:var(--card); border-radius:8px; border:1px solid ${maVyjimku?'var(--amber)':'var(--border-c)'};">
          <div style="display:flex; align-items:center; gap:10px; padding:9px 12px;">
            <div style="flex:0 0 auto; min-width:56px;">
              <span style="font-weight:700; font-size:13px;"><span class="mapa-tecka" style="background:${barvaTrasy(PNS_ROUTES.indexOf(route))}"></span>${route}</span>
              <div style="font-size:10.5px; color:var(--dim);">${cenaInfo}</div>
            </div>
            <div style="flex:1; font-size:12.5px; color:var(--ice);">
              👷 ${escH(eff.ridic) || (eff.zastupZa ? '<span style="color:var(--red);">— bez zástupu —</span>' : '— bez stálého řidiče —')}${eff.zastupZa ? ` <span style="color:var(--muted);">· za ${escH(eff.zastupZa)} 🌴</span>` : ''}
              ${eff.objizdkaKm>0 ? `<span style="color:var(--amber);"> · +${eff.objizdkaKm} km objížďka${cfg.cenovyModel!=='pausal' ? ' (+'+(eff.objizdkaKm*(+cfg.cenaZaKm||0)).toLocaleString('cs-CZ')+' Kč)' : ''}</span>` : ''}
              ${eff.kmSkutecne > 0 ? `<span style="color:var(--ice);"> · najeto ${eff.kmSkutecne} km (tachometr ${(+vyjimky[route].tachOd).toLocaleString('cs-CZ')} → ${(+vyjimky[route].tachDo).toLocaleString('cs-CZ')}${vyjimky[route].vozidlo ? ', ' + escH(vyjimky[route].vozidlo) : ''})</span>` : ''}
              ${eff.nejelo ? `<span style="color:var(--red);"> · nejelo</span>` : ''}
            </div>
            <button type="button" class="btn btn-ghost btn-sm mala-toggle-edit" data-route="${route}">${maVyjimku?'Upravit':'+ Výjimka'}</button>
          </div>
          <div class="mala-edit-panel" data-route="${route}" style="display:none; padding:0 12px 12px; border-top:1px solid var(--border-c); margin-top:2px; padding-top:10px;">
            <div style="display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap;">
              <div class="form-row" style="margin-bottom:0; flex:1; min-width:140px;">
                <label style="font-size:11px;">Řidič (zástup)</label>
                <select class="mala-edit-ridic" data-route="${route}">
                  <option value="">${pravidlo.zastupZa ? `— podle volna (${escH(pravidlo.ridic || 'bez zástupu')}) —` : `— stálý (${escH(cfg.stalyRidic||'nenastaven')}) —`}</option>
                  ${state.ridici.map(r => `<option value="${escH(r.jmeno)}" ${vyjimky[route]&&vyjimky[route].ridic===r.jmeno?'selected':''}>${escH(r.jmeno)}</option>`).join('')}
                </select>
              </div>
              <div class="form-row" style="margin-bottom:0; width:90px;">
                <label style="font-size:11px;">Km navíc</label>
                <input type="number" class="mala-edit-objizdka" data-route="${route}" data-cena-km="${escH(cfg.cenaZaKm||0)}" data-model="${escH(cfg.cenovyModel)}" min="0" step="1" value="${escH(vyjimky[route]&&vyjimky[route].objizdkaKm||'')}" placeholder="0">
              </div>
              <div style="min-width:90px; padding-bottom:9px;">
                <span style="font-size:10.5px; color:var(--dim); display:block;">Vícenáklad</span>
                <span class="mala-objizdka-kc" data-route="${route}" style="font-size:13px; font-weight:700; color:var(--amber);">
                  ${cfg.cenovyModel==='pausal' ? '— paušál' : (((vyjimky[route]&&vyjimky[route].objizdkaKm)||0) * (+cfg.cenaZaKm||0)).toLocaleString('cs-CZ') + ' Kč'}
                </span>
              </div>
              <label style="display:flex; align-items:center; gap:5px; font-size:11.5px; cursor:pointer; padding-bottom:8px;">
                <input type="checkbox" class="mala-edit-nejelo" data-route="${route}" ${vyjimky[route]&&vyjimky[route].nejelo?'checked':''}> Trasa nejela
              </label>
              <button type="button" class="btn btn-danger btn-sm mala-clear-exception" data-route="${route}" style="margin-bottom:2px;">Zrušit výjimku</button>
            </div>
          </div>
        </div>
      `;}).join('')}
    </div>

    <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin-bottom:10px; padding-top:14px; border-top:1px solid var(--border-c);">Náklady dne navíc (nepovinné)</div>

    <div class="form-cols-2">
      <div class="form-row"><label>Mimořádné náklady na řidiče (Kč)</label><input type="number" id="malaNakladyRidic" step="1" min="0" value="${escH((state.malaDoprava[iso]&&state.malaDoprava[iso].nakladyRidic)||'')}"></div>
      <div class="form-row"><label>Mimořádné náklady na auto (Kč)</label><input type="number" id="malaNakladyAuto" step="1" min="0" value="${escH((state.malaDoprava[iso]&&state.malaDoprava[iso].nakladyAuto)||'')}"></div>
    </div>
    <div class="form-row"><label>Ostatní mimořádné náklady (Kč)</label><input type="number" id="malaNakladyOstatni" step="1" min="0" value="${escH((state.malaDoprava[iso]&&state.malaDoprava[iso].nakladyOstatni)||'')}"></div>

    <div id="malaZiskPreview" style="margin:14px 0 4px; padding:14px 16px; background:var(--card); border-radius:var(--radius-sm); border:1px solid var(--border-c);"></div>

    <div class="modal-actions">
      <button type="button" class="btn btn-ghost" onclick="closeModal('malaDopravaModal')">Zavřít</button>
      <button type="button" class="btn btn-primary" id="btnMalaUlozit">Uložit</button>
    </div>
  `;

  mapaPanelyInit(document.getElementById('malaDopravaContent'));

  // Rozbalení/sbalení editace výjimky u trasy
  document.querySelectorAll('.mala-toggle-edit').forEach(btn => {
    btn.addEventListener('click', () => {
      const route = btn.dataset.route;
      const panel = document.querySelector(`.mala-edit-panel[data-route="${route}"]`);
      panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
    });
  });

  const zrusene = new Set();   // trasy, u kterých majitel zrušil výjimku (i s tachometrem z hlášení řidiče)
  document.querySelectorAll('.mala-clear-exception').forEach(btn => {
    btn.addEventListener('click', () => {
      const route = btn.dataset.route;
      zrusene.add(route);
      document.querySelector(`.mala-edit-ridic[data-route="${route}"]`).value = '';
      document.querySelector(`.mala-edit-objizdka[data-route="${route}"]`).value = '';
      document.querySelector(`.mala-edit-nejelo[data-route="${route}"]`).checked = false;
      const cfg = state.pnsRouteConfig[route];
      const kcSpan = document.querySelector(`.mala-objizdka-kc[data-route="${route}"]`);
      kcSpan.textContent = cfg.cenovyModel==='pausal' ? '— paušál' : '0 Kč';
      updateZiskPreview();
    });
  });

  function currentVyjimkyObj() {
    const v = {};
    PNS_ROUTES.forEach(route => {
      const ridic = document.querySelector(`.mala-edit-ridic[data-route="${route}"]`).value;
      const objKm = +document.querySelector(`.mala-edit-objizdka[data-route="${route}"]`).value || 0;
      const nejelo = document.querySelector(`.mala-edit-nejelo[data-route="${route}"]`).checked;
      const stara = (state.malaDoprava[iso] && state.malaDoprava[iso].vyjimky && state.malaDoprava[iso].vyjimky[route]) || null;
      const pozn = stara && stara.poznamkaObjizdky && objKm > 0 ? { poznamkaObjizdky: stara.poznamkaObjizdky } : {};
      const extra = (stara && stara.kmSkutecne && !zrusene.has(route)) ? { kmSkutecne: stara.kmSkutecne, tachOd: stara.tachOd, tachDo: stara.tachDo, vozidlo: stara.vozidlo || '' } : {};
      if (ridic || objKm > 0 || nejelo || extra.kmSkutecne) {
        v[route] = { ridic, objizdkaKm: objKm, nejelo, ...extra, ...pozn };
      }
    });
    return v;
  }

  function ziskZeVyjimek(vyjimkyObj) {
    let prijem = 0;
    PNS_ROUTES.forEach(route => {
      const cfg = state.pnsRouteConfig[route];
      const v = vyjimkyObj[route];
      if (v && v.nejelo) return;
      const extra = (v && v.objizdkaKm) || 0;
      if (cfg.cenovyModel === 'pausal') prijem += (+cfg.pausalZaDen||0);
      else prijem += ((+cfg.kmZaDen||0)+extra) * (+cfg.cenaZaKm||0);
    });
    return prijem;
  }

  function updateZiskPreview() {
    const vyjimkyObj = currentVyjimkyObj();
    const prijem = ziskZeVyjimek(vyjimkyObj);
    const nakladyTras = PNS_ROUTES.reduce((s,route) => {
      if (vyjimkyObj[route] && vyjimkyObj[route].nejelo) return s;
      return s + (+state.pnsRouteConfig[route].odhadNakladuZaDen || 0);
    }, 0);
    const nakladyDenNavic = ['malaNakladyRidic','malaNakladyAuto','malaNakladyOstatni'].reduce((s,id) => s + (+document.getElementById(id).value||0), 0);
    const naklady = nakladyTras + nakladyDenNavic;
    const zisk = prijem - naklady;
    const marze = prijem > 0 ? (zisk/prijem*100).toFixed(1) : '0.0';
    const barva = zisk >= 0 ? 'var(--green)' : 'var(--red)';
    const pocetVyjimek = Object.keys(vyjimkyObj).length;
    document.getElementById('malaZiskPreview').innerHTML = `
      <div style="display:flex; justify-content:space-between; font-size:12.5px; color:var(--muted); margin-bottom:5px;">
        <span>Výjimek zapsáno</span><span>${pocetVyjimek}</span>
      </div>
      <div style="display:flex; justify-content:space-between; font-size:12.5px; color:var(--muted); margin-bottom:5px;">
        <span>Příjem dne</span><span>${prijem.toLocaleString('cs-CZ')} Kč</span>
      </div>
      <div style="display:flex; justify-content:space-between; font-size:12.5px; color:var(--muted); margin-bottom:5px;">
        <span>Náklady dne (odhad + mimořádné)</span><span>${naklady.toLocaleString('cs-CZ')} Kč</span>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <span style="font-size:13.5px; font-weight:600; color:var(--white);">Čistý zisk</span>
        <span style="font-size:20px; font-weight:800; color:${barva};">${zisk.toLocaleString('cs-CZ')} Kč</span>
      </div>
      <div style="text-align:right; font-size:11px; color:var(--dim); margin-top:2px;">marže ${marze} %</div>
    `;
  }

  document.querySelectorAll('.mala-edit-objizdka').forEach(inp => {
    inp.addEventListener('input', () => {
      const route = inp.dataset.route;
      const kcSpan = document.querySelector(`.mala-objizdka-kc[data-route="${route}"]`);
      if (inp.dataset.model === 'pausal') {
        kcSpan.textContent = '— paušál';
      } else {
        const kc = (+inp.value || 0) * (+inp.dataset.cenaKm || 0);
        kcSpan.textContent = kc.toLocaleString('cs-CZ') + ' Kč';
      }
    });
  });
  document.querySelectorAll('.mala-edit-ridic, .mala-edit-objizdka').forEach(el => el.addEventListener('input', updateZiskPreview));
  document.querySelectorAll('.mala-edit-nejelo').forEach(el => el.addEventListener('change', updateZiskPreview));
  ['malaNakladyRidic','malaNakladyAuto','malaNakladyOstatni'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateZiskPreview);
  });

  document.getElementById('malaCelyDenNejelo').addEventListener('change', (e) => {
    const checked = e.target.checked;
    PNS_ROUTES.forEach(route => {
      document.querySelector(`.mala-edit-nejelo[data-route="${route}"]`).checked = checked;
    });
    document.getElementById('malaRoutesList').style.opacity = checked ? '0.4' : '1';
    updateZiskPreview();
  });

  updateZiskPreview();

  document.getElementById('btnMalaUlozit').addEventListener('click', () => {
    const vyjimkyNove = currentVyjimkyObj();
    const nakladyRidic = +document.getElementById('malaNakladyRidic').value || 0;
    const nakladyAuto = +document.getElementById('malaNakladyAuto').value || 0;
    const nakladyOstatni = +document.getElementById('malaNakladyOstatni').value || 0;
    const hasFinance = nakladyRidic || nakladyAuto || nakladyOstatni;
    if (Object.keys(vyjimkyNove).length === 0 && !hasFinance) {
      delete state.malaDoprava[iso];
    } else {
      state.malaDoprava[iso] = { vyjimky: vyjimkyNove, nakladyRidic, nakladyAuto, nakladyOstatni };
    }
    saveState(); closeModal('malaDopravaModal'); renderSection('mala-doprava');
  });

  openModal('malaDopravaModal');
};


function renderTrasaDetailModal() {
  return `<div class="modal-overlay" id="trasaDetailModal"><div class="modal" style="max-width:560px;" id="trasaDetailContent"></div></div>`;
}

window.openTrasaDetail = function(route) {
  const cfg = state.pnsRouteConfig[route];

  // Statistika trasy za aktuálně zobrazený měsíc v kalendáři
  const now = new Date();
  const viewDate = new Date(now.getFullYear(), now.getMonth() + malaDopravaMonthOffset, 1);
  const year = viewDate.getFullYear(), month = viewDate.getMonth();
  const monthNames = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
  const daysInMonth = new Date(year, month+1, 0).getDate();

  let dnyJizdnich = 0, kmZakladCelkem = 0, kmObjizdkaCelkem = 0, prijemCelkem = 0, dnyNejelo = 0, kmSkutecneCelkem = 0, dnySTach = 0;
  const vyjimkyList = [];
  const ridicPocty = {};
  const dnesIso = toISO(now);
  const planDni = prehledJizdniDny(`${year}-${String(month + 1).padStart(2, '0')}`).length;
  for (let d=1; d<=daysInMonth; d++) {
    const iso = toISO(new Date(year, month, d));
    if (!isDrivingDay(iso) || iso > dnesIso) continue;
    const eff = efektivniTrasaDen(route, iso);
    if (eff.nejelo) { dnyNejelo++; if (eff.maVyjimku) vyjimkyList.push({ iso, extra:0, ridic: eff.ridic||'—', nejelo:true }); continue; }
    dnyJizdnich++;
    kmZakladCelkem += (+cfg.kmZaDen || 0);
    kmObjizdkaCelkem += eff.objizdkaKm;
    prijemCelkem += cfg.cenovyModel === 'pausal' ? (+cfg.pausalZaDen||0) : (((+cfg.kmZaDen||0)+eff.objizdkaKm) * (+cfg.cenaZaKm||0));
    if (eff.ridic) ridicPocty[eff.ridic] = (ridicPocty[eff.ridic]||0) + 1;
    if (eff.kmSkutecne) { kmSkutecneCelkem += eff.kmSkutecne; dnySTach++; }
    if (eff.maVyjimku) vyjimkyList.push({ iso, extra: eff.objizdkaKm, najeto: eff.kmSkutecne, ridic: eff.ridic||'—', nejelo:false });
  }
  const nakladyCelkem = dnyJizdnich * ((+cfg.odhadNakladuZaDen || 0) + (+cfg.odmenaRidiceZaDen || 0));
  const ziskTrasy = prijemCelkem - nakladyCelkem;
  const ridicSouhrn = Object.entries(ridicPocty).sort((a,b)=>b[1]-a[1]).map(([r,c]) => `${r} (${c}×)`).join(', ');

  document.getElementById('trasaDetailContent').innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px;">
      <h2 style="margin-bottom:2px;">📍 Trasa ${route}</h2>
      <button class="btn btn-ghost btn-sm" onclick="closeModal('trasaDetailModal')">✕</button>
    </div>
    <p class="modal-sub">Nastav cenu jednou — appka ji pak použije automaticky, kdykoli trase přiřadíš řidiče.</p>

    <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin:16px 0 10px;">Cenový model</div>
    <div style="display:flex; gap:16px; margin-bottom:14px;">
      <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
        <input type="radio" name="cenovyModel" value="km" id="modelKm" ${cfg.cenovyModel!=='pausal'?'checked':''}> Cena za km
      </label>
      <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
        <input type="radio" name="cenovyModel" value="pausal" id="modelPausal" ${cfg.cenovyModel==='pausal'?'checked':''}> Denní paušál od klienta
      </label>
    </div>

    <div id="polaKm" class="form-cols-2" style="${cfg.cenovyModel==='pausal'?'display:none;':''}">
      <div class="form-row"><label>Cena za km (Kč)</label><input type="number" id="trasaCenaZaKm" step="0.1" min="0" value="${escH(cfg.cenaZaKm||'')}"></div>
      <div class="form-row"><label>Počet km trasy (za den)</label><input type="number" id="trasaKmZaDen" step="0.1" min="0" value="${escH(cfg.kmZaDen||'')}"></div>
    </div>
    <div id="poleParusal" class="form-row" style="${cfg.cenovyModel!=='pausal'?'display:none;':''}">
      <label>Denní paušál od klienta — příjem (Kč za den)</label>
      <input type="number" id="trasaPausalZaDen" step="1" min="0" value="${escH(cfg.pausalZaDen||'')}">
    </div>

    <div class="form-cols-2">
      <div class="form-row">
        <label>Stálý řidič</label>
        <select id="trasaStalyRidic">
          <option value="">— nevybráno —</option>
          ${state.ridici.map(r => `<option value="${escH(r.jmeno)}" ${cfg.stalyRidic===r.jmeno?'selected':''}>${escH(r.jmeno)}</option>`).join('')}
        </select>
      </div>
      <div class="form-row">
        <label>Odměna řidiče za den (Kč)</label>
        <input type="number" id="trasaOdmenaRidice" step="1" min="0" value="${escH(cfg.odmenaRidiceZaDen||'')}">
      </div>
    </div>
    <div class="form-row">
      <label>Ostatní náklady za den (palivo, auto… Kč)</label>
      <input type="number" id="trasaOdhadNakladu" step="1" min="0" value="${escH(cfg.odhadNakladuZaDen||'')}">
    </div>

    <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin:6px 0 10px; padding-top:14px; border-top:1px solid var(--border-c);">Mapa trasy</div>
    <div class="form-row">
      <label>Zastávky trasy (jedna na řádek, v pořadí jízdy)</label>
      <textarea id="trasaZastavky" rows="4" placeholder="např. Sklad PNS, České Budějovice&#10;Třeboň, náměstí&#10;Suchdol nad Lužnicí">${escH(cfg.zastavky || '')}</textarea>
      <span style="font-size:11.5px; color:var(--dim); margin-top:4px; display:block;">Adresa nebo název místa. U okružní trasy napiš jako poslední znovu výchozí místo.</span>
    </div>
    <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:10px;">
      <button type="button" class="btn btn-ghost btn-sm" id="btnTrasaMapa">🗺️ Najít trasu na mapě</button>
      <span id="trasaMapaStav" class="mapa-stav"></span>
    </div>
    <div id="trasaMapaMisto" style="margin-bottom:18px;"></div>

    <div class="modal-actions" style="margin-bottom:12px;">
      <button type="button" class="btn btn-primary" id="btnTrasaUlozit">Uložit nastavení</button>
    </div>
    <div style="display:flex; justify-content:flex-end; margin-bottom:20px;">
      <button type="button" class="btn btn-ghost btn-sm" id="btnTrasaKopirovat">Použít cenu na všechny trasy</button>
    </div>

    <div style="font-size:11px; letter-spacing:1px; color:var(--muted); text-transform:uppercase; margin-bottom:10px; padding-top:14px; border-top:1px solid var(--border-c);">Přehled — ${monthNames[month]} ${year} (do dneška)</div>
    <div class="metrics" style="margin-bottom:16px;">
      <div class="metric"><div class="m-label">Dní odjeto</div><div class="m-value">${dnyJizdnich}</div><div class="m-delta neutral">z ${planDni} v měsíci</div>${dnyNejelo>0?`<div class="m-delta" style="color:var(--red);">${dnyNejelo}× nejelo</div>`:''}</div>
      <div class="metric"><div class="m-label">Km celkem</div><div class="m-value">${(kmZakladCelkem+kmObjizdkaCelkem).toLocaleString('cs-CZ')}</div>${kmObjizdkaCelkem>0?`<div class="m-delta neutral">z toho ${kmObjizdkaCelkem} km objížďky</div>`:''}</div>
      <div class="metric"><div class="m-label">Příjem</div><div class="m-value" style="color:var(--green);">${prijemCelkem.toLocaleString('cs-CZ')} Kč</div></div>
      <div class="metric"><div class="m-label">Náklady</div><div class="m-value">${nakladyCelkem.toLocaleString('cs-CZ')} Kč</div><div class="m-delta neutral">odměna řidiče + ostatní</div></div>
      <div class="metric"><div class="m-label">Zisk</div><div class="m-value" style="color:${ziskTrasy>=0?'var(--green)':'var(--red)'};">${ziskTrasy.toLocaleString('cs-CZ')} Kč</div></div>
    </div>
    ${ridicSouhrn ? `<p style="font-size:12px; color:var(--muted); margin-bottom:14px;">👷 Jezdili: ${escH(ridicSouhrn)}</p>` : ''}
    ${dnySTach ? `<p style="font-size:12px; color:var(--ice); margin-bottom:14px;">🧭 Podle tachometru z hlášení řidiče (${dnySTach} ${dnySTach===1?'den':'dní'}): skutečně najeto ${kmSkutecneCelkem.toLocaleString('cs-CZ')} km, plán trasy ${(dnySTach*(+cfg.kmZaDen||0)).toLocaleString('cs-CZ')} km.</p>` : ''}
    ${kmObjizdkaCelkem > 0 && cfg.cenovyModel !== 'pausal' ? `<p style="font-size:12px; color:var(--amber); margin-bottom:14px;">🛣️ Objížďky tento měsíc: ${kmObjizdkaCelkem} km navíc = ${(kmObjizdkaCelkem*(+cfg.cenaZaKm||0)).toLocaleString('cs-CZ')} Kč navíc</p>` : ''}

    ${vyjimkyList.length > 0 ? `
      <div style="font-size:12px; color:var(--muted); margin-bottom:8px;">Dny s výjimkou (${vyjimkyList.length}):</div>
      <table class="data-table">
        <thead><tr><th>Datum</th><th>Řidič</th><th>Km navíc</th><th style="text-align:right">Vícenáklad</th></tr></thead>
        <tbody>
          ${vyjimkyList.map(o => `<tr><td>${formatDate(o.iso)}</td><td>${escH(o.ridic)}</td><td>${o.nejelo?'<span style="color:var(--red);">Nejelo</span>':(o.extra>0?'+'+o.extra+' km':(o.najeto?'najeto '+o.najeto+' km':'zástup'))}</td><td style="text-align:right">${(!o.nejelo && o.extra>0 && cfg.cenovyModel!=='pausal')?('+'+(o.extra*(+cfg.cenaZaKm||0)).toLocaleString('cs-CZ')+' Kč'):'—'}</td></tr>`).join('')}
        </tbody>
      </table>
    ` : `<p style="font-size:12.5px; color:var(--dim); font-style:italic;">Tento měsíc žádné výjimky — jelo se podle výchozího nastavení.</p>`}
  `;

  document.getElementById('modelKm').addEventListener('change', toggleCenovyModel);
  document.getElementById('modelPausal').addEventListener('change', toggleCenovyModel);
  function toggleCenovyModel() {
    const jePausal = document.getElementById('modelPausal').checked;
    document.getElementById('polaKm').style.display = jePausal ? 'none' : 'grid';
    document.getElementById('poleParusal').style.display = jePausal ? 'flex' : 'none';
  }

  const vykresliTrasuNaMape = (mapa) => {
    const misto = document.getElementById('trasaMapaMisto');
    if (!mapa) { misto.innerHTML = ''; return; }
    misto.innerHTML = `<div class="mapa-box" style="height:280px;"></div>
      <div class="mapa-popis" style="margin-top:8px;">${popisTrasy(mapa)}</div>
      ${mapa.km ? `<p style="font-size:12.5px; color:var(--muted); margin:8px 0 0;">Trasa po silnicích: <b>${(+mapa.km).toLocaleString('cs-CZ')} km</b>. <button type="button" class="btn btn-ghost btn-sm" id="btnPouzitKmZMapy">Použít jako km trasy za den</button></p>` : ''}`;
    mapaVykresli(misto.querySelector('.mapa-box'), [{ id: 't', nazev: `Trasa ${route}`, barva: barvaTrasy(PNS_ROUTES.indexOf(route)), body: mapa.body, linie: mapa.linie }]);
    const b = document.getElementById('btnPouzitKmZMapy');
    if (b) b.addEventListener('click', () => { document.getElementById('trasaKmZaDen').value = Math.round(mapa.km); });
  };
  vykresliTrasuNaMape(cfg.mapa);
  document.getElementById('btnTrasaMapa').addEventListener('click', async () => {
    const stavEl = document.getElementById('trasaMapaStav'), btn = document.getElementById('btnTrasaMapa');
    const radky = mapaRadky(document.getElementById('trasaZastavky').value);
    if (radky.length < 2) { stavEl.textContent = 'Zadej aspoň dvě zastávky.'; return; }
    btn.disabled = true;
    try {
      const r = await mapaSestav(radky, (t) => { stavEl.textContent = t; });
      if (!r.mapa) { stavEl.textContent = 'Nenašel jsem aspoň dvě místa (' + r.nenalezeno.join(', ') + '). Zkus přesnější název.'; return; }
      state.pnsRouteConfig[route] = { ...state.pnsRouteConfig[route], zastavky: radky.join('\n'), mapa: r.mapa };
      saveState();
      stavEl.textContent = r.nenalezeno.length ? 'Hotovo, ale nenašel jsem: ' + r.nenalezeno.join(', ') : 'Hotovo — mapa je uložená.';
      vykresliTrasuNaMape(r.mapa);
    } finally { btn.disabled = false; }
  });

  document.getElementById('btnTrasaUlozit').addEventListener('click', () => {
    const cenovyModel = document.getElementById('modelPausal').checked ? 'pausal' : 'km';
    const zastavkyText = mapaRadky(document.getElementById('trasaZastavky').value).join('\n');
    const aktualni = state.pnsRouteConfig[route] || {};
    state.pnsRouteConfig[route] = {
      ...aktualni,
      zastavky: zastavkyText,
      mapa: zastavkyText === (aktualni.zastavky || '') ? aktualni.mapa : undefined,
      cenovyModel,
      cenaZaKm: +document.getElementById('trasaCenaZaKm').value || 0,
      kmZaDen: +document.getElementById('trasaKmZaDen').value || 0,
      pausalZaDen: +document.getElementById('trasaPausalZaDen').value || 0,
      odhadNakladuZaDen: +document.getElementById('trasaOdhadNakladu').value || 0,
      odmenaRidiceZaDen: +document.getElementById('trasaOdmenaRidice').value || 0,
      stalyRidic: document.getElementById('trasaStalyRidic').value
    };
    saveState(); closeModal('trasaDetailModal'); renderSection('mala-doprava');
  });

  document.getElementById('btnTrasaKopirovat').addEventListener('click', () => {
    const zdroj = {
      cenovyModel: document.getElementById('modelPausal').checked ? 'pausal' : 'km',
      cenaZaKm: +document.getElementById('trasaCenaZaKm').value || 0,
      kmZaDen: +document.getElementById('trasaKmZaDen').value || 0,
      pausalZaDen: +document.getElementById('trasaPausalZaDen').value || 0,
      odhadNakladuZaDen: +document.getElementById('trasaOdhadNakladu').value || 0,
      odmenaRidiceZaDen: +document.getElementById('trasaOdmenaRidice').value || 0
    };
    const ostatni = PNS_ROUTES.filter(r => r !== route);
    if (!confirm(`Přepsat cenu, model, odměnu řidiče a náklady na ${ostatni.length} ostatních tras podle trasy ${route}?\n\nStálý řidič u každé trasy zůstane beze změny. Tato akce je nevratná.`)) return;
    ostatni.forEach(r => { state.pnsRouteConfig[r] = { ...state.pnsRouteConfig[r], ...zdroj }; });
    saveState();
    alert(`Hotovo — cena přepsána na ${ostatni.length} tras.`);
    closeModal('trasaDetailModal'); renderSection('mala-doprava');
  });

  openModal('trasaDetailModal');
};

function bindMalaDoprava() {
  mapaPanelyInit(document.getElementById('content'));
  document.getElementById('btnMesicPred').addEventListener('click', () => { malaDopravaMonthOffset--; renderSection('mala-doprava'); });
  document.getElementById('btnMesicDal').addEventListener('click', () => { malaDopravaMonthOffset++; renderSection('mala-doprava'); });
  document.getElementById('btnExportMalaMesic').addEventListener('click', exportMalaDopravaMesicCSV);
  document.getElementById('btnExportMalaVyjimky').addEventListener('click', exportMalaDopravaVyjimkyCSV);
  document.getElementById('btnExportVicenaklady').addEventListener('click', exportVicenakladyObjizdekCSV);
  bindHromadnaObjizdka();
  bindEon('mala');
}

// Aktuálně zobrazený měsíc v kalendáři malé dopravy (rok, měsíc 0-11, počet dní)
function malaDopravaAktualniMesic() {
  const now = new Date();
  const viewDate = new Date(now.getFullYear(), now.getMonth() + malaDopravaMonthOffset, 1);
  const year = viewDate.getFullYear(), month = viewDate.getMonth();
  return { year, month, daysInMonth: new Date(year, month+1, 0).getDate() };
}

// Export k fakturaci PNS — jeden řádek na trasu, součty za zobrazený měsíc
function exportMalaDopravaMesicCSV() {
  const { year, month, daysInMonth } = malaDopravaAktualniMesic();
  const rows = [['Trasa','Cenový model','Stálý řidič','Dní odjeto','Dní nejelo','Km základ','Km objížďky','Km celkem','Příjem Kč']];
  let sumOdjeto=0, sumNejelo=0, sumKmZaklad=0, sumKmObjizdka=0, sumKmCelkem=0, sumPrijem=0;

  PNS_ROUTES.forEach(route => {
    const cfg = state.pnsRouteConfig[route];
    let dnyOdjeto=0, dnyNejelo=0, kmZaklad=0, kmObjizdka=0, prijem=0;
    for (let d=1; d<=daysInMonth; d++) {
      const iso = toISO(new Date(year, month, d));
      if (!isDrivingDay(iso) || iso > toISO(new Date())) continue;   // jen skutečně odjeté dny (do dneška)
      const eff = efektivniTrasaDen(route, iso);
      if (eff.nejelo) { dnyNejelo++; continue; }
      dnyOdjeto++;
      kmZaklad += (+cfg.kmZaDen || 0);
      kmObjizdka += eff.objizdkaKm;
      prijem += cfg.cenovyModel === 'pausal' ? (+cfg.pausalZaDen||0) : (((+cfg.kmZaDen||0)+eff.objizdkaKm) * (+cfg.cenaZaKm||0));
    }
    const kmCelkem = kmZaklad + kmObjizdka;
    rows.push([route, cfg.cenovyModel==='pausal'?'Paušál':'Km', cfg.stalyRidic||'—', dnyOdjeto, dnyNejelo, kmZaklad, kmObjizdka, kmCelkem, prijem]);
    sumOdjeto+=dnyOdjeto; sumNejelo+=dnyNejelo; sumKmZaklad+=kmZaklad; sumKmObjizdka+=kmObjizdka; sumKmCelkem+=kmCelkem; sumPrijem+=prijem;
  });
  rows.push(['CELKEM','','', sumOdjeto, sumNejelo, sumKmZaklad, sumKmObjizdka, sumKmCelkem, sumPrijem]);

  const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  const mesicStr = `${year}-${String(month+1).padStart(2,'0')}`;
  downloadFile(`mala-doprava-${mesicStr}.csv`, 'text/csv;charset=utf-8;', '﻿'+csv);
}

// Export vícenákladů z objížděk pro fakturaci platci — jeden řádek na trasu, součty za zobrazený měsíc
// Export objížděk tras malé dopravy PNS za zvolený měsíc ('RRRR-MM'): jeden řádek na trasu a den s objížďkou (Eon tu není)
function objizdkyMesicRadky(mesic) {
  const rows = [];
  Object.keys(state.malaDoprava).filter(iso => iso.startsWith(mesic + '-')).sort().forEach(iso => {
    PNS_ROUTES.forEach(route => {
      const eff = efektivniTrasaDen(route, iso);
      if (eff.nejelo || !(eff.objizdkaKm > 0)) return;
      const cfg = state.pnsRouteConfig[route] || {};
      const jePausal = cfg.cenovyModel === 'pausal';
      const hlaseni = state.hlaseniObjizdek.filter(h => h.datum === iso && String(h.trasa) === route);
      rows.push({
        iso, route, stalyRidic: cfg.stalyRidic || '', ridic: eff.ridic || cfg.stalyRidic || '', km: eff.objizdkaKm,
        cenaKm: jePausal ? 'paušál' : (+cfg.cenaZaKm || 0), vicenaklad: jePausal ? 0 : eff.objizdkaKm * (+cfg.cenaZaKm || 0),
        poznamka: hlaseni.map(h => h.poznamka).filter(Boolean).join('; ')
      });
    });
  });
  return rows;
}
function exportObjizdkyCSV(mesic) {
  const rows = [['Datum', 'Trasa', 'Stálý řidič', 'Jel řidič', 'Km navíc', 'Cena za km Kč', 'Vícenáklad Kč', 'Poznámka']];
  const data = objizdkyMesicRadky(mesic);
  data.forEach(r => rows.push([formatDate(r.iso), r.route, r.stalyRidic, r.ridic, r.km, r.cenaKm, r.vicenaklad, r.poznamka]));
  rows.push(['CELKEM', '', '', '', data.reduce((a, r) => a + r.km, 0), '', data.reduce((a, r) => a + r.vicenaklad, 0), '']);
  const csv = rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n');
  downloadFile('objizdky-' + mesic + '.csv', 'text/csv;charset=utf-8;', '\ufeff' + csv);
}
// Tiskový výkaz objížděk (PDF přes tiskový dialog prohlížeče): souhrn po trasách + podrobný seznam
function objizdkyTiskHtml(mesic) {
  const esc = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const kc = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
  const mesiceNazvy = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
  const dnyTydne = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'];
  const [y, m] = mesic.split('-').map(Number);
  const data = objizdkyMesicRadky(mesic);
  const sumKm = data.reduce((a, r) => a + r.km, 0), sumKc = data.reduce((a, r) => a + r.vicenaklad, 0);
  const poTrasach = {};
  data.forEach(r => { const t = poTrasach[r.route] || (poTrasach[r.route] = { route: r.route, stalyRidic: r.stalyRidic, dny: 0, km: 0, kc: 0, cenaKm: r.cenaKm }); t.dny++; t.km += r.km; t.kc += r.vicenaklad; });
  const souhrn = Object.values(poTrasach).sort((a, b) => a.route.localeCompare(b.route));
  const radky = data.map(r => {
    const d = new Date(r.iso + 'T00:00:00');
    return `<tr><td>${formatDate(r.iso)}</td><td>${dnyTydne[d.getDay()]}</td><td><b>${esc(r.route)}</b></td><td>${esc(r.ridic)}</td><td class="c">+${r.km} km</td><td class="c">${r.cenaKm === 'paušál' ? 'paušál' : kc(r.vicenaklad)}</td><td>${esc(r.poznamka)}</td></tr>`;
  }).join('');
  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>Objížďky ${mesiceNazvy[m - 1]} ${y}</title>
<style>
  @page { size: A4 landscape; margin: 14mm 16mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, Helvetica, sans-serif; color: #1b2233; font-size: 11.5px; margin: 0; }
  .top { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #1f3a6e; padding-bottom: 10px; margin-bottom: 16px; }
  .brand { font-size: 12px; font-weight: 700; color: #1f3a6e; letter-spacing: .3px; }
  h1 { font-size: 23px; margin: 4px 0 0; color: #111a2e; }
  .mes { font-size: 17px; font-weight: 700; color: #1f3a6e; text-align: right; }
  .mes small { display: block; font-size: 10.5px; font-weight: 400; color: #667; }
  .boxy { display: flex; gap: 12px; margin-bottom: 18px; }
  .box { flex: 1; border: 1px solid #d5dbe8; border-radius: 8px; padding: 10px 14px; background: #f5f7fc; }
  .box b { display: block; font-size: 20px; color: #1f3a6e; margin-top: 2px; }
  .box span { font-size: 10px; text-transform: uppercase; letter-spacing: .7px; color: #667; }
  h2 { font-size: 13px; margin: 16px 0 6px; color: #1f3a6e; text-transform: uppercase; letter-spacing: .6px; }
  table { border-collapse: collapse; width: 100%; }
  thead { display: table-header-group; }
  th { background: #1f3a6e; color: #fff; text-align: left; font-weight: 600; font-size: 10.5px; padding: 6px 9px; }
  td { padding: 5px 9px; border-bottom: 1px solid #e3e7f0; vertical-align: top; }
  tr { page-break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #f8f9fc; }
  .c { text-align: right; white-space: nowrap; }
  th.c { text-align: right; }
  tr.suma td { font-weight: 700; border-top: 2px solid #1f3a6e; background: #eef2fb !important; }
  .prazdno { padding: 26px; text-align: center; color: #667; border: 1px dashed #c5cde0; border-radius: 8px; }
  .pata { margin-top: 16px; font-size: 10px; color: #778; display: flex; justify-content: space-between; }
</style></head><body>
<div class="top">
  <div><div class="brand">AUTODOPRAVA VONDRÁŠEK, S.R.O.</div><h1>Objížďky tras malé dopravy</h1></div>
  <div class="mes">${mesiceNazvy[m - 1]} ${y}<small>trasy PNS</small></div>
</div>
<div class="boxy">
  <div class="box"><span>Počet objížděk</span><b>${data.length}</b></div>
  <div class="box"><span>Km navíc celkem</span><b>${sumKm.toLocaleString('cs-CZ')} km</b></div>
  <div class="box"><span>Vícenáklad k fakturaci</span><b>${kc(sumKc)}</b></div>
</div>
${data.length ? `
<h2>Souhrn po trasách</h2>
<table><thead><tr><th>Trasa</th><th>Stálý řidič</th><th class="c">Dní s objížďkou</th><th class="c">Km navíc</th><th class="c">Cena za km</th><th class="c">Vícenáklad</th></tr></thead><tbody>
${souhrn.map(t => `<tr><td><b>${esc(t.route)}</b></td><td>${esc(t.stalyRidic) || '—'}</td><td class="c">${t.dny}</td><td class="c">${t.km.toLocaleString('cs-CZ')} km</td><td class="c">${t.cenaKm === 'paušál' ? 'paušál' : t.cenaKm.toLocaleString('cs-CZ', { maximumFractionDigits: 2 }) + ' Kč'}</td><td class="c">${t.cenaKm === 'paušál' ? '—' : kc(t.kc)}</td></tr>`).join('')}
<tr class="suma"><td>CELKEM</td><td></td><td class="c">${data.length}</td><td class="c">${sumKm.toLocaleString('cs-CZ')} km</td><td></td><td class="c">${kc(sumKc)}</td></tr>
</tbody></table>
<h2>Přehled objížděk</h2>
<table><thead><tr><th>Datum</th><th>Den</th><th>Trasa</th><th>Jel řidič</th><th class="c">Km navíc</th><th class="c">Vícenáklad</th><th>Poznámka</th></tr></thead><tbody>${radky}</tbody></table>
` : '<div class="prazdno">V tomto měsíci nejsou na trasách malé dopravy žádné objížďky.</div>'}
<div class="pata"><span>Vícenáklad = km navíc × cena za km dané trasy; u paušálních tras se nepočítá.</span><span>Vytvořeno ${new Date().toLocaleDateString('cs-CZ')}</span></div>
</body></html>`;
}
window.tiskObjizdky = function(mesic) {
  const fr = document.createElement('iframe');
  fr.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0;';
  document.body.appendChild(fr);
  const d = fr.contentWindow.document;
  d.open(); d.write(objizdkyTiskHtml(mesic)); d.close();
  setTimeout(() => { fr.contentWindow.focus(); fr.contentWindow.print(); setTimeout(() => fr.remove(), 2000); }, 300);
};

window.openExportObjizdekModal = function() {
  const stare = document.getElementById('exportObjizdekModal'); if (stare) stare.remove();
  const vychozi = aktualniMesic();
  const mimo = nabidkaMesicu().some(m => m.value === vychozi) ? '' : `<option value="${vychozi}" selected>${vychozi}</option>`;
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay open" id="exportObjizdekModal"><div class="modal" style="max-width:420px;">
      <h2>📥 Export objížděk</h2>
      <p class="modal-sub">Objížďky tras malé dopravy PNS za zvolený měsíc — jako tabulka (CSV) nebo přehledný PDF výkaz.</p>
      <div class="form-row"><label>Měsíc</label>
        <select id="exportObjizdekMesic">${mimo}${mesiceOptions(vychozi)}</select>
      </div>
      <p id="exportObjizdekInfo" style="font-size:12.5px; color:var(--muted);"></p>
      <p style="font-size:11.5px; color:var(--dim);">PDF: v okně tisku zvol „Uložit jako PDF".</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" onclick="document.getElementById('exportObjizdekModal').remove()">Zavřít</button>
        <button type="button" class="btn btn-ghost" id="btnExportObjizdekCsv">Stáhnout CSV</button>
        <button type="button" class="btn btn-primary" id="btnExportObjizdekPdf">📄 PDF výkaz</button>
      </div>
    </div></div>`);
  const sel = document.getElementById('exportObjizdekMesic'), info = document.getElementById('exportObjizdekInfo');
  const popis = () => {
    const d = objizdkyMesicRadky(sel.value);
    info.textContent = d.length ? `V tomto měsíci: ${d.length} objížděk, ${d.reduce((a, r) => a + r.km, 0).toLocaleString('cs-CZ')} km navíc.` : 'V tomto měsíci nejsou žádné objížďky.';
  };
  sel.addEventListener('change', popis); popis();
  document.getElementById('btnExportObjizdekCsv').addEventListener('click', () => { exportObjizdkyCSV(sel.value); document.getElementById('exportObjizdekModal').remove(); });
  document.getElementById('btnExportObjizdekPdf').addEventListener('click', () => { const mesic = sel.value; document.getElementById('exportObjizdekModal').remove(); tiskObjizdky(mesic); });
};

function exportVicenakladyObjizdekCSV() {
  const { year, month, daysInMonth } = malaDopravaAktualniMesic();
  const vic = vicenakladyObjizdekMesic(year, month, daysInMonth);
  const rows = [['Trasa','Dní s objížďkou','Km navíc celkem','Cena za km Kč','Vícenáklad Kč']];
  vic.radky.forEach(r => rows.push([r.route, r.dny, r.km, r.jePausal ? 'paušál' : r.cenaZaKm, r.vicenaklad]));
  rows.push(['CELKEM', '', vic.sumKm, '', vic.sumVicenaklad]);
  const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  const mesicStr = `${year}-${String(month+1).padStart(2,'0')}`;
  downloadFile(`objizdky-vicenaklady-${mesicStr}.csv`, 'text/csv;charset=utf-8;', '﻿'+csv);
}

// Export výjimek k fakturaci — jeden řádek na každou zapsanou výjimku v měsíci
function exportMalaDopravaVyjimkyCSV() {
  const { year, month, daysInMonth } = malaDopravaAktualniMesic();
  const rows = [['Datum','Trasa','Řidič','Km navíc','Vícenáklad Kč','Nejelo']];

  for (let d=1; d<=daysInMonth; d++) {
    const iso = toISO(new Date(year, month, d));
    if (!isDrivingDay(iso)) continue;
    const vyjimky = denniVyjimky(iso);
    PNS_ROUTES.forEach(route => {
      const v = vyjimky[route];
      if (!v) return;
      const cfg = state.pnsRouteConfig[route];
      const objKm = +v.objizdkaKm || 0;
      const vicenaklad = (!v.nejelo && objKm>0 && cfg.cenovyModel!=='pausal') ? objKm * (+cfg.cenaZaKm||0) : 0;
      rows.push([formatDate(iso), route, v.ridic || cfg.stalyRidic || '', objKm, vicenaklad, v.nejelo ? 'ano' : 'ne']);
    });
  }
  const csv = rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  const mesicStr = `${year}-${String(month+1).padStart(2,'0')}`;
  downloadFile(`mala-doprava-vyjimky-${mesicStr}.csv`, 'text/csv;charset=utf-8;', '﻿'+csv);
}


// ==========================================================
// NÁKLADOVOST A ZISKOVOST VOZIDEL (Reporty) — z financí jízd, tankování a sazeb vozidla
// ==========================================================
function nakladyJizdy(f) {
  return f ? ['palivo','mytne','clo','amortizace','pojisteni','ridicNaklad','ostatni'].reduce((s, k) => s + (+f[k] || 0), 0) : 0;
}
// mesic = 'RRRR-MM' nebo '' (celé období)
function vozidloStatistika(v, mesic) {
  const vMesici = (d) => !mesic || String(d || '').startsWith(mesic);
  const jizdy = state.jizdy.filter(j => j.vozidlo === v.spz && vMesici(j.datum));
  const tank = state.tankovani.filter(t => t.vozidlo === v.spz && vMesici(t.datum));
  const km = jizdy.reduce((s, j) => s + (+j.km || 0), 0);
  const sFinancemi = jizdy.filter(j => j.financni);
  const trzby = sFinancemi.reduce((s, j) => s + (+j.financni.fakturovano || 0), 0);
  const nakladyJizd = sFinancemi.reduce((s, j) => s + nakladyJizdy(j.financni), 0);
  const mesice = new Set(jizdy.concat(tank).map(x => String(x.datum || '').slice(0, 7)).filter(Boolean));
  const fixni = (+v.fixniMesicne || 0) * (mesic ? (mesice.size ? 1 : 0) : mesice.size);
  const litry = tank.reduce((s, t) => s + (+t.litry || 0), 0);
  // spotřeba podle tachometru z tankování do plné nádrže, když ji máme; jinak litry ÷ km z jízd (hrubý odhad)
  const spTank = tankSpotreby(v.spz);
  let kmTank = 0, litryTank = 0;
  tank.forEach(t => { const x = spTank.get(t.id); if (x) { kmTank += x.km; litryTank += x.litry; } });
  const naklady = nakladyJizd + fixni;
  return {
    v, km, pocet: jizdy.length, bezFinanci: jizdy.length - sFinancemi.length, trzby, nakladyJizd, fixni, naklady, zisk: trzby - naklady,
    nakladNaKm: km > 0 ? naklady / km : 0, ziskNaKm: km > 0 ? (trzby - naklady) / km : 0,
    litry, skutecnaSpotreba: kmTank > 0 ? litryTank / kmTank * 100 : (km > 0 && litry > 0 ? litry / km * 100 : 0)
  };
}
window.setVozMesic = function(m) { window._vozMesic = m; renderSection('reporty'); };
function vozidlaPrehledData() {
  const mesic = window._vozMesic === undefined ? toISO(new Date()).slice(0, 7) : window._vozMesic;
  return { mesic, radky: state.vozidla.map(v => vozidloStatistika(v, mesic)) };
}
function renderVozidlaZiskovost() {
  const { mesic, radky } = vozidlaPrehledData();
  const kc = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
  const sum = radky.reduce((a, r) => ({ km: a.km + r.km, trzby: a.trzby + r.trzby, naklady: a.naklady + r.naklady, bez: a.bez + r.bezFinanci }), { km: 0, trzby: 0, naklady: 0, bez: 0 });
  const radkyHtml = radky.map(r => {
    const norma = +r.v.prumernaSpotreba || 0;
    let spotreba = '—';
    if (r.skutecnaSpotreba) {
      const odch = norma ? (r.skutecnaSpotreba - norma) / norma * 100 : null;
      spotreba = `<b>${r.skutecnaSpotreba.toFixed(1)}</b> l/100` + (norma ? ` <span style="color:${odch > 10 ? 'var(--red)' : odch > 3 ? 'var(--amber)' : 'var(--green)'}; font-size:11.5px;">(norma ${norma}, ${odch >= 0 ? '+' : ''}${odch.toFixed(0)} %)</span>` : '');
    } else if (norma) spotreba = `<span style="color:var(--dim);">norma ${norma} l/100</span>`;
    return `<tr>
      <td><b>${escH(r.v.spz)}</b><div style="font-size:11.5px; color:var(--muted);">${escH(r.v.znacka || r.v.typ || '')}</div></td>
      <td style="text-align:right">${r.km.toLocaleString('cs-CZ')}</td>
      <td style="text-align:right">${r.pocet}${r.bezFinanci ? ` <span title="Jízdy bez vyplněných financí se do tržeb a nákladů nepočítají" style="color:var(--amber);">⚠ ${r.bezFinanci}</span>` : ''}</td>
      <td style="text-align:right">${kc(r.trzby)}</td>
      <td style="text-align:right">${kc(r.naklady)}${r.fixni ? `<div style="font-size:11.5px; color:var(--muted);">z toho fixní ${kc(r.fixni)}</div>` : ''}</td>
      <td style="text-align:right"><b style="color:${r.zisk >= 0 ? 'var(--green)' : 'var(--red)'};">${kc(r.zisk)}</b></td>
      <td style="text-align:right">${r.km ? (r.nakladNaKm.toFixed(1) + ' Kč') : '—'}</td>
      <td style="text-align:right">${r.km ? (r.ziskNaKm.toFixed(1) + ' Kč') : '—'}</td>
      <td style="white-space:nowrap;">${spotreba}</td>
    </tr>`;
  }).join('');
  const celkemZisk = sum.trzby - sum.naklady;
  return `
    <div class="card-panel" style="margin-top:20px;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div>
          <h3 style="margin-bottom:4px;">🚛 Nákladovost a ziskovost vozidel</h3>
          <p class="csub" style="margin-bottom:0;">Tržby a náklady z financí jízd (Evidence jízd → 💰 Finance, tlačítko „Dopočítat" použije sazby vozidla a řidiče) plus fixní měsíční náklady vozidla. Skutečná spotřeba je z tankování a km jízd.</p>
        </div>
        <div style="display:flex; gap:8px; align-items:center;">
          <select onchange="setVozMesic(this.value)" style="max-width:200px;">
            <option value="" ${mesic === '' ? 'selected' : ''}>Celé období</option>
            ${mesiceOptions(mesic)}
          </select>
          <button class="btn btn-ghost btn-sm" onclick="exportVozidlaZiskovostCSV()">📥 CSV</button>
        </div>
      </div>
      <div style="overflow-x:auto; margin-top:12px;">
        <table class="data-table">
          <thead><tr><th>Vozidlo</th><th style="text-align:right">Km</th><th style="text-align:right">Jízd</th><th style="text-align:right">Tržby</th><th style="text-align:right">Náklady</th><th style="text-align:right">Zisk</th><th style="text-align:right">Náklad/km</th><th style="text-align:right">Zisk/km</th><th>Spotřeba (skutečná)</th></tr></thead>
          <tbody>
            ${radkyHtml || '<tr><td colspan="9" class="empty-state">Žádná vozidla.</td></tr>'}
            ${radky.length ? `<tr style="font-weight:700;"><td>CELKEM</td><td style="text-align:right">${sum.km.toLocaleString('cs-CZ')}</td><td></td><td style="text-align:right">${kc(sum.trzby)}</td><td style="text-align:right">${kc(sum.naklady)}</td><td style="text-align:right; color:${celkemZisk >= 0 ? 'var(--green)' : 'var(--red)'};">${kc(celkemZisk)}</td><td></td><td></td><td></td></tr>` : ''}
          </tbody>
        </table>
      </div>
      ${sum.bez ? `<p style="font-size:12px; color:var(--amber); margin-top:10px;">⚠ ${sum.bez} jízd nemá vyplněné finance, takže se do tržeb a nákladů nepočítají. Doplň je v Evidenci jízd.</p>` : ''}
    </div>`;
}
window.exportVozidlaZiskovostCSV = function() {
  const { mesic, radky } = vozidlaPrehledData();
  const hlavicka = ['Vozidlo', 'Značka', 'Km', 'Jízd', 'Jízd bez financí', 'Tržby Kč', 'Náklady jízd Kč', 'Fixní náklady Kč', 'Náklady celkem Kč', 'Zisk Kč', 'Náklad na km', 'Zisk na km', 'Litry', 'Skutečná spotřeba l/100km', 'Norma l/100km'];
  const data = radky.map(r => [
    r.v.spz, r.v.znacka || '', r.km, r.pocet, r.bezFinanci, Math.round(r.trzby), Math.round(r.nakladyJizd), Math.round(r.fixni),
    Math.round(r.naklady), Math.round(r.zisk), r.km ? r.nakladNaKm.toFixed(2) : '', r.km ? r.ziskNaKm.toFixed(2) : '',
    Math.round(r.litry), r.skutecnaSpotreba ? r.skutecnaSpotreba.toFixed(1) : '', r.v.prumernaSpotreba || ''
  ]);
  const csv = [hlavicka].concat(data).map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n');
  downloadFile('vozidla-ziskovost-' + (mesic || 'vse') + '.csv', 'text/csv;charset=utf-8;', '﻿' + csv);
};

function renderReporty() {
  const kmPerRidic = {}, kmPerVozidlo = {}, litryPerVozidlo = {};
  state.jizdy.forEach(j => { kmPerRidic[j.ridic] = (kmPerRidic[j.ridic]||0) + (+j.km||0); kmPerVozidlo[j.vozidlo] = (kmPerVozidlo[j.vozidlo]||0) + (+j.km||0); });
  state.tankovani.forEach(t => { litryPerVozidlo[t.vozidlo] = (litryPerVozidlo[t.vozidlo]||0) + (+t.litry||0); });

  // Ziskovost — jen jízdy, kde je finance vyplněné
  const jizdyFinance = state.jizdy.filter(j => j.financni);
  let sumFakturovano = 0, sumNaklady = 0;
  const ziskPerRidic = {};
  jizdyFinance.forEach(j => {
    const f = j.financni;
    const naklady = (+f.palivo||0)+(+f.mytne||0)+(+f.clo||0)+(+f.amortizace||0)+(+f.pojisteni||0)+(+f.ridicNaklad||0)+(+f.ostatni||0);
    const zisk = (+f.fakturovano||0) - naklady;
    sumFakturovano += (+f.fakturovano||0);
    sumNaklady += naklady;
    ziskPerRidic[j.ridic] = (ziskPerRidic[j.ridic]||0) + zisk;
  });
  const sumZisk = sumFakturovano - sumNaklady;
  const marze = sumFakturovano > 0 ? (sumZisk/sumFakturovano*100).toFixed(1) : '0.0';

  return `
    <div class="page-head">
      <div><h1>📊 Reporty</h1><p>Výkon podle řidičů, vozidel a nákladů.</p></div>
      <div class="page-actions"><button class="btn btn-ghost btn-sm" onclick="window.print()">🖨️ Tisk / PDF</button></div>
    </div>

    <div class="card-panel" style="margin-bottom:20px;">
      <h3>💰 Ziskovost</h3>
      <p class="csub">${jizdyFinance.length} z ${state.jizdy.length} jízd má vyplněné finance. ${state.jizdy.length - jizdyFinance.length > 0 ? `Zbytek doplníš tlačítkem „Finance" u jízdy.` : ''}</p>
      <div class="metrics" style="margin-bottom:0;">
        <div class="metric"><div class="m-label">Tržby (fakturováno)</div><div class="m-value">${sumFakturovano.toLocaleString('cs-CZ')} Kč</div></div>
        <div class="metric"><div class="m-label">Náklady celkem</div><div class="m-value">${sumNaklady.toLocaleString('cs-CZ')} Kč</div></div>
        <div class="metric"><div class="m-label">Čistý zisk</div><div class="m-value" style="color:${sumZisk>=0?'var(--green)':'var(--red)'};">${sumZisk.toLocaleString('cs-CZ')} Kč</div><div class="m-delta neutral">marže ${marze} %</div></div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card-panel">
        <h3>Najeté km podle řidiče</h3><p class="csub">Celkový součet.</p>
        <table class="data-table"><thead><tr><th>Řidič</th><th style="text-align:right">km</th></tr></thead><tbody>
          ${Object.entries(kmPerRidic).sort((a,b)=>b[1]-a[1]).map(([r,km])=>`<tr><td>${escH(r)}</td><td style="text-align:right"><b>${km.toLocaleString('cs-CZ')}</b></td></tr>`).join('') || '<tr><td colspan="2" class="empty-state">Žádná data</td></tr>'}
        </tbody></table>
      </div>
      <div class="card-panel">
        <h3>Najeté km podle vozidla</h3><p class="csub">Včetně spotřeby PHM.</p>
        <table class="data-table"><thead><tr><th>Vozidlo</th><th style="text-align:right">km</th><th style="text-align:right">l/100km</th></tr></thead><tbody>
          ${state.vozidla.map(v=>{const km=kmPerVozidlo[v.spz]||0;const l=litryPerVozidlo[v.spz]||0;return `<tr><td>${escH(v.spz)}</td><td style="text-align:right"><b>${km.toLocaleString('cs-CZ')}</b></td><td style="text-align:right">${km>0?(l/km*100).toFixed(1):'—'}</td></tr>`;}).join('')}
        </tbody></table>
      </div>
    </div>

    ${renderVozidlaZiskovost()}

    ${Object.keys(ziskPerRidic).length > 0 ? `
    <div class="card-panel" style="margin-top:20px;">
      <h3>Zisk podle řidiče</h3><p class="csub">Součet čistého zisku z jízd, kde jsou vyplněné finance.</p>
      <table class="data-table"><thead><tr><th>Řidič</th><th style="text-align:right">Zisk</th></tr></thead><tbody>
        ${Object.entries(ziskPerRidic).sort((a,b)=>b[1]-a[1]).map(([r,z])=>`<tr><td>${escH(r)}</td><td style="text-align:right"><b style="color:${z>=0?'var(--green)':'var(--red)'};">${z.toLocaleString('cs-CZ')} Kč</b></td></tr>`).join('')}
      </tbody></table>
    </div>
    ` : ''}
  `;
}
function renderFakturace() {
  const suma = state.zakazky.reduce((s,z)=>s+(+z.cena||0),0);
  const dok = state.zakazky.filter(z=>z.stav==='Dokončeno');
  return `
    <div class="page-head">
      <div><h1>🧾 Podklady k fakturaci</h1><p>Přehled zakázek k fakturaci.</p></div>
      <div class="page-actions"><button class="btn btn-ghost btn-sm" onclick="window.print()">🖨️ Tisk / PDF</button></div>
    </div>
    <div class="metrics">
      <div class="metric"><div class="m-label">Dokončené</div><div class="m-value">${dok.length}</div><div class="m-delta neutral">k fakturaci</div></div>
      <div class="metric"><div class="m-label">Celková hodnota</div><div class="m-value">${suma.toLocaleString('cs-CZ')} Kč</div><div class="m-delta">všechny zakázky</div></div>
    </div>
    <div class="card-panel">
      <h3>Dokončené zakázky</h3><p class="csub">Připravené k fakturaci.</p>
      <table class="data-table"><thead><tr><th>Klient</th><th>Trasa</th><th>Datum</th><th style="text-align:right">Cena</th></tr></thead><tbody>
        ${dok.length===0?'<tr><td colspan="4" class="empty-state">Žádné dokončené zakázky.</td></tr>':dok.map(z=>`<tr><td><b>${escH(z.klient)}</b></td><td>${escH(z.trasa)}</td><td>${formatDate(z.datum)}</td><td style="text-align:right"><b>${(+z.cena||0).toLocaleString('cs-CZ')} Kč</b></td></tr>`).join('')}
      </tbody></table>
    </div>
  `;
}

// ==========================================================
// COMING SOON
// ==========================================================
function cs(phase, ic, title, description, features) {
  return `
    <div class="coming-soon">
      <div class="cs-ic">${ic}</div>
      <span class="cs-phase">${phase}</span>
      <h2>${title}</h2>
      <p>${description}</p>
      <div class="cs-features">${features.map(f=>`<div class="cs-feat">${f}</div>`).join('')}</div>
      <p style="margin-top:24px;font-size:12.5px;font-style:italic;color:var(--dim);">Sekce je v přípravě — dopracujeme podle plánu.</p>
    </div>
  `;
}

// ==========================================================
// UTILS
// ==========================================================
function formatDate(iso) { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString('cs-CZ'); }
function daysDiff(iso, from) { return Math.ceil((new Date(iso) - from) / 86400000); }
function termBadge(iso) {
  const d = daysDiff(iso, new Date());
  if (d < 0) return `<span class="badge err">Prošlo</span>`;
  if (d <= 30) return `<span class="badge err">${d}d</span>`;
  if (d <= 60) return `<span class="badge warn">${d}d</span>`;
  return '';
}

// termBadge pro další povinné stažení (karta řidiče / tachograf) — počítá deadline z posledního stažení + interval
function stazeniBadge(posledniIso, intervalDny) {
  if (!posledniIso) return '';
  return termBadge(toISO(addDays(new Date(posledniIso), intervalDny)));
}

// Skloňování "den/dny/dní" podle počtu (1 den, 2-4 dny, 5+ dní)
function czechDny(n) {
  if (n === 1) return 'den';
  if (n >= 2 && n <= 4) return 'dny';
  return 'dní';
}
// Skloňování "trasa/trasy/tras" podle počtu
function czechTras(n) {
  if (n === 1) return 'trasa';
  if (n >= 2 && n <= 4) return 'trasy';
  return 'tras';
}

// Vrátí { text, level } když se blíží (do 7 dní) nebo prošel termín dalšího stažení, jinak null
function stazeniVarovani(popis, posledniIso, intervalDny) {
  if (!posledniIso) return null;
  const deadline = toISO(addDays(new Date(posledniIso), intervalDny));
  const d = daysDiff(deadline, new Date());
  if (d > 7) return null;
  if (d < 0) return { text: `${popis} — prošlo před ${Math.abs(d)} ${Math.abs(d)===1?'dnem':czechDny(Math.abs(d))}`, level: 'err', dny: d };
  if (d === 0) return { text: `${popis} — dnes`, level: 'err', dny: d };
  return { text: `${popis} — za ${d} ${czechDny(d)}`, level: d<=3?'err':'warn', dny: d };
}
// Měsíce do rozbalovacích nabídek: posledních 12 a k tomu celý rok 2027 (v prosinci vždy i celý další rok)
function nabidkaMesicu() {
  const mesice = ['Leden','Únor','Březen','Duben','Květen','Červen','Červenec','Srpen','Září','Říjen','Listopad','Prosinec'];
  const now = new Date(), rok = now.getFullYear();
  const od = new Date(rok, now.getMonth() - 11, 1);
  const konec = new Date(Math.max(2027, now.getMonth() === 11 ? rok + 1 : rok), 11, 1);
  const result = [];
  for (let d = od; d <= konec; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const val = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    result.push({ value: val, rok: d.getFullYear(), label: `${mesice[d.getMonth()]} ${d.getFullYear()}` });
  }
  return result;
}
// ve všech nabídkách je předvybraný aktuální měsíc
function aktualniMesic() { return toISO(new Date()).slice(0, 7); }
// skupiny po rocích (nejnovější rok nahoře), uvnitř od ledna
function mesiceOptions(vybrany) {
  const vse = nabidkaMesicu();
  return [...new Set(vse.map(m => m.rok))].reverse().map(r => `<optgroup label="Rok ${r}">${
    vse.filter(m => m.rok === r).map(m => `<option value="${m.value}" ${m.value === vybrany ? 'selected' : ''}>${m.label}</option>`).join('')}</optgroup>`).join('');
}
function openModal(id) { const m = document.getElementById(id); if(m) m.classList.add('open'); }
function closeModal(id) { const m = document.getElementById(id); if(m) m.classList.remove('open'); }
window.closeModal = closeModal;
function downloadFile(name, mime, data) {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

// Auto-login if already logged in (must run after SECTIONS is defined above)
if (state.role) showApp();

// Nápověda v menu: po najetí myší na položku se vedle ní ukáže bublina, o čem stránka je a jak na ni
const NAPOVEDA_MENU = {
  'historie': ['Historie změn', 'Kdo, kdy a co v appce upravil — i co tam bylo předtím.', 'Nahoře vyber, čí změny nebo jakou část chceš vidět. „podrobnosti“ ukážou původní a novou hodnotu.'],
  'kalkulace': ['Kalkulace ceny', 'Kolik tě zakázka bude stát a za kolik ji nabídnout.', 'Zadej Odkud a Kam, „Spočítat km z mapy", vyber auto a marži. Výsledek uložíš jako zakázku nebo zkopíruješ pro klienta.'],
  'dashboard': ['Kompletní přehled', 'Hlavní stránka: dnešní shrnutí, termíny, cashflow a ziskovost, počty jízd, mapa tras, hlášení od řidičů a upozornění.', 'Stačí ji otevřít — čísla se doplňují sama, jak se zapisuje. Klik na řádek přehledu otevře detail.'],
  'jizdy': ['Evidence jízd', 'Všechny jízdy velké i malé dopravy s filtrem podle druhu dopravy a měsíce.', 'Nová jízda: „+ Nová jízda" nahoře. U jízdy 💰 Finance zadá fakturaci a náklady, 🗺️ ukáže mapu trasy.'],
  'tankovani': ['Tankování', 'Záznamy o tankování: litry, cena, stav tachometru a automaticky spočítaná spotřeba.', '„+ Nové tankování", zadej stav tachometru a nech zaškrtnuté „do plné nádrže" — spotřeba se spočítá sama.'],
  'vozidla': ['Vozidla', 'Vozový park: STK, pojistky, tachograf, sazby nákladů, stav tachometru a servis podle km.', 'Klik na řádek vozidla ukáže historii tankování a spotřeby. „+ Nové vozidlo" přidá další, „Upravit" změní údaje.'],
  'ridici': ['Řidiči', 'Seznam řidičů: telefon, karty, zařazení (malá / velká doprava), denní náklad a PIN.', '„Upravit" změní údaje a PIN, „📊 Přehled" ukáže výkon řidiče, „🔑 PIN majitele" změní Tvůj PIN.'],
  'zakazky': ['Zakázky', 'Zakázky od klientů se stavem: naplánováno, probíhá, dokončeno.', '„+ Nová zakázka"; dokončené se objeví v Podkladech k fakturaci.'],
  'velka-cz': ['Velká doprava (ČR)', 'Vnitrostátní jízdy se ziskovostí a exportem, plus karta Linky (pevné trasy, např. GW Jihotrans).', '„+ Nová jízda"; v kartě Linky nastavíš pevnou linku a přiřadíš ji řidiči.'],
  'velka-eu': ['Velká doprava EU', 'Zahraniční jízdy se ziskovostí a exportem, plus karta Linky pro mezinárodní trasy.', '„+ Nová jízda"; vykládek můžeš přidat víc tlačítkem „+ Další vykládka".'],
  'mala-doprava': ['Malá doprava (PNS)', '15 tras PNS: kalendář měsíce, ceny, odměny, objížďky, mapa tras a export k fakturaci.', 'Klik na číslo trasy nastaví cenu a zastávky; klik na den v kalendáři zapíše výjimku (objížďka, zástup, nejelo).'],
  'terminy': ['Hlídač termínů', 'Termíny, které nesmíš zapomenout (fakturace PNS, jednorázové akce), s upozorněním předem.', '„+ Nový termín"; hotovo je „✓ Splněno" (měsíční termín se posune na další měsíc).'],
  'volno': ['Dovolená a nemoc', 'Kdo má volno a kdo ho zastupuje: přehled, kalendář volna a počty dní za rok.', '„+ Zapsat volno": řidič, od–do a zástup. Appka ho na trasách dosadí sama.'],
  'reporty': ['Reporty', 'Ziskovost a nákladovost vozidel, skutečná spotřeba proti normě.', 'Vyber měsíc nahoře, export do CSV je tlačítkem vedle.'],
  'fakturace': ['Podklady k fakturaci', 'Dokončené zakázky připravené k fakturaci.', 'Zkontroluj částky a vyfakturuj; export podle potřeby.']
};
const NAPOVEDA_UKAZKA = ['Ukázka rozhraní', 'Tahle část je zatím jen náhled budoucí funkce a nefunguje.', 'Zatím ji nepotřebuješ — dáme vědět, až bude hotová.'];
(function () {
  if (!window.matchMedia || !window.matchMedia('(hover: hover)').matches) return;   // v mobilu bez myši se nezobrazuje
  let bublina = null, casovac = null;
  const skryj = () => { clearTimeout(casovac); if (bublina) bublina.style.display = 'none'; };
  document.addEventListener('mouseover', (e) => {
    const it = e.target.closest && e.target.closest('.nav-item[data-section]');
    if (!it) return;
    clearTimeout(casovac);
    casovac = setTimeout(() => {
      const t = NAPOVEDA_MENU[it.dataset.section] || NAPOVEDA_UKAZKA;
      if (!bublina) { bublina = document.createElement('div'); bublina.id = 'menuNapoveda'; document.body.appendChild(bublina); }
      bublina.innerHTML = `<b>${escH(t[0])}</b><p>${escH(t[1])}</p><p class="jak">💡 ${escH(t[2])}</p>`;
      bublina.style.display = 'block';
      const r = it.getBoundingClientRect(), vyska = bublina.offsetHeight;
      bublina.style.left = Math.round(r.right + 12) + 'px';
      bublina.style.top = Math.round(Math.max(8, Math.min(r.top - 4, window.innerHeight - vyska - 8))) + 'px';
    }, 350);
  });
  document.addEventListener('mouseout', (e) => { const it = e.target.closest && e.target.closest('.nav-item[data-section]'); if (it && !it.contains(e.relatedTarget)) skryj(); });
  document.addEventListener('click', skryj);
})();

// Nová verze systému: appka běží v jedné záložce i celé dny, takže si nové nasazení sama nevšimne. Jednou za 5 minut (a po návratu do záložky)
// porovná ETag app.js; při změně ukáže lištu „Načíst novou verzi" (nic samo nepřekreslí, ať se nesmaže rozepsané).
(function () {
  let znamy = null, ukazano = false;
  async function zkontroluj() {
    if (ukazano || location.protocol === 'file:') return;
    try {
      const r = await fetch('/app.js', { method: 'HEAD', cache: 'no-store' });
      const e = r.headers.get('etag') || r.headers.get('last-modified');
      if (!e) return;
      if (znamy === null) { znamy = e; return; }
      if (e !== znamy) {
        ukazano = true;
        const lista = document.createElement('div');
        lista.style.cssText = 'position:fixed; left:50%; bottom:18px; transform:translateX(-50%); z-index:99999; background:#4f46e5; color:#fff; padding:10px 16px; border-radius:12px; box-shadow:0 6px 24px rgba(26,34,51,0.3); font-size:14px; display:flex; gap:12px; align-items:center;';
        lista.innerHTML = '🆕 Je k dispozici nová verze systému <button style="background:#fff; color:#4f46e5; border:none; border-radius:8px; padding:5px 12px; font-weight:700; cursor:pointer;">Načíst novou verzi</button>';
        lista.querySelector('button').addEventListener('click', () => location.reload());
        document.body.appendChild(lista);
      }
    } catch (e) { /* offline — zkusí se příště */ }
  }
  zkontroluj();
  setInterval(zkontroluj, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) zkontroluj(); });
})();

// PWA — zaregistruje service worker, pokud to prohlížeč umí (na file:// se přeskočí)
if ('serviceWorker' in navigator) {
  try {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  } catch (e) {}
}
