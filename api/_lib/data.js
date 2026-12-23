// Sdílené definice: které kolekce se synchronizují a co smí který uživatel číst a psát.
const KOLEKCE = ['jizdy', 'tankovani', 'vozidla', 'ridici', 'zakazky', 'malaDoprava', 'pnsRouteConfig', 'hlaseniObjizdek', 'eonDny', 'terminy', 'linky', 'incidenty', 'nepritomnosti']; // nepritomnosti = volno řidičů: píše jen majitel; vedoucí dopravy čte jen termín a zástup
const RIDIC_PISE = ['jizdy', 'tankovani', 'hlaseniObjizdek']; // řidič zapisuje jen svoje jízdy, tankování a hlášení objížděk
const MAX_ZAZNAM = 100000;                  // max. velikost jednoho záznamu (JSON bez fotky účtenky)
const MAX_FOTKA = 700000;                   // max. velikost fotky účtenky (base64)

// Co dostane řidič: nikdy finance jízd, u řidičů jen jméno (žádný telefon, karty ani PINy)
// sazby nákladů vozidla (amortizace, mýto) jsou jen pro majitele
function bezNakladuVozidla(data) { const { amortizaceKm, mytoKm, servisKm, fixniMesicne, ...zbytek } = data; return zbytek; }

// Řidič nevidí ani termíny vozidel (STK, pojistka, dálniční známka, tachograf) ani servisní plán — to hlídá jen majitel a vedoucí dopravy
function bezTerminuVozidla(data) { const { stk, pojistka, dalnicniZnamka, posledniStazeniTacho, servisPoKm, servisTachStav, servisDatum, ...zbytek } = bezNakladuVozidla(data); return zbytek; }

function projekceProRidice(coll, data) {
  if (!data) return data;
  if (coll === 'vozidla') return bezTerminuVozidla(data);
  if (coll === 'ridici') return { id: data.id, jmeno: data.jmeno, malaDoprava: !!data.malaDoprava, velkaDoprava: !!data.velkaDoprava };
  if (coll === 'jizdy') { const { financni, ...zbytek } = data; return zbytek; }
  return data;
}

// Co dostane vedoucí dopravy (role "dispecer"): nikdy finance jízd, ale celé karty řidičů (jméno,
// telefon, platnosti karet) — potřebuje kontaktovat řidiče a vědět o kartách, bez ceníků a nákladů.
// Pro kartu „Malá doprava dnes" dostane z tras, dnů a volna jen to, kdo ten den kterou trasu jede.
function projekceProDispecera(coll, data) {
  if (!data) return data;
  if (coll === 'vozidla') return bezNakladuVozidla(data);
  if (coll === 'ridici') { const { denniNakladRidice, mesicniMzda, ...zbytek } = data; return zbytek; }   // mzdy kolegů vidí jen majitel
  if (coll === 'jizdy') { const { financni, ...zbytek } = data; return zbytek; }
  // vyjmenované jsou jen povolené údaje, ať se nově přidané (ceny, náklady, poznámky) samy neprozradí
  if (coll === 'pnsRouteConfig') return { stalyRidic: data.stalyRidic || '' };
  if (coll === 'malaDoprava') return { vyjimky: Object.fromEntries(Object.entries(data.vyjimky || data.trasy || {}).map(([trasa, v]) => [trasa, { ridic: (v && v.ridic) || '', nejelo: !!(v && v.nejelo) }])) };
  if (coll === 'nepritomnosti') return { id: data.id, ridic: data.ridic, od: data.od, do: data.do, zastupy: data.zastupy || {} };
  return data;
}

const jeObjekt = (x) => x && typeof x === 'object' && !Array.isArray(x);

// Fotka účtenky smí být jen rastrový obrázek — SVG v sobě může nést skript, který by běžel na adrese appky
const FOTKA_VZOR = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;

// Kontrola tvaru záznamu od řidiče nebo vedoucí dopravy. Tyhle záznamy se zobrazují majiteli, takže v číselném
// poli nesmí být text (appka s ním počítá jako s číslem) a id musí být číslo (vkládá se do onclick).
const POLE_CISLO = ['driverId', 'zapsalId', 'km', 'kmDen', 'tachOd', 'tachDo', 'tach', 'litry', 'cenaCelkem', 'dobaMin', 'linkaId', 'minut', 'castka'];
const POLE_VZOR = { datum: /^\d{4}-\d{2}-\d{2}$/, casOd: /^\d{2}:\d{2}(:\d{2})?$/, casDo: /^\d{2}:\d{2}(:\d{2})?$/ };
const POLE_TEXT = ['ridic', 'driverName', 'zapsalJmeno', 'vozidlo', 'misto', 'trasa', 'trasaOd', 'trasaDo', 'linka', 'vlek', 'typ', 'smer', 'stav', 'zavaznost', 'vytvoreno'];
const POLE_DLOUHY_TEXT = ['poznamka', 'popis'];
const prazdne = (v) => v === undefined || v === null || v === '';
const jeText = (v, max) => typeof v === 'string' && v.length <= max;

// Vrátí název vadného pole, nebo null, když je záznam v pořádku
function vadnePole(id, data) {
  if (!/^\d{1,16}$/.test(id) || String(data.id) !== id) return 'id';
  for (const [k, v] of Object.entries(data)) {
    if (k === 'id' || k === 'financni' || prazdne(v)) continue;   // finance řidiči server přepisuje sám
    let ok;
    if (POLE_CISLO.includes(k)) ok = (typeof v === 'number' || typeof v === 'string') && Number.isFinite(Number(v));
    else if (POLE_VZOR[k]) ok = typeof v === 'string' && POLE_VZOR[k].test(v);
    else if (POLE_TEXT.includes(k)) ok = jeText(v, 500);
    else if (POLE_DLOUHY_TEXT.includes(k)) ok = jeText(v, 5000);
    else if (k === 'vykladky') ok = Array.isArray(v) && v.length <= 50 && v.every(x => jeText(x, 500));
    else ok = typeof v !== 'object';
    if (!ok) return k;
  }
  return null;
}

module.exports = { KOLEKCE, RIDIC_PISE, MAX_ZAZNAM, MAX_FOTKA, projekceProRidice, projekceProDispecera, jeObjekt, FOTKA_VZOR, vadnePole };
