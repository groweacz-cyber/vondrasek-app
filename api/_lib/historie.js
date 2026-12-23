// Historie změn: kdo, kdy a co v datech upravil. Zapisuje se na serveru při každém uložení, čte ji jen majitel.
// Ukládají se jen změněná pole (u nového a smazaného záznamu vyplněná pole). PINy se sem nikdy nedostanou,
// fotky účtenek a nakreslené trasy na mapě jen jako informace, že tam jsou.
const MAX_ZMEN = 40;
const MAX_TEXT = 120;
const PRESKOCIT = new Set(['id', 'pin', 'ver']);
// podle čeho se záznam v historii pozná
const POPISNE = ['datum', 'jmeno', 'ridic', 'driverName', 'trasa', 'trasaOd', 'trasaDo', 'spz', 'vozidlo', 'klient', 'nazev', 'od', 'do'];

const kratce = (v) => typeof v === 'string' && v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) + '…' : v;
const jeObjekt = (v) => v && typeof v === 'object' && !Array.isArray(v);

// { vyjimky: { '20001': { ridic } } } -> { 'vyjimky.20001.ridic': … }; prázdné hodnoty se vynechají
function ploche(data, predpona, out, hloubka) {
  Object.entries(data || {}).forEach(([k, v]) => {
    if (!predpona && PRESKOCIT.has(k)) return;
    const cesta = predpona + k;
    if (v === null || v === undefined || v === '') return;
    if (k === 'mapa') out[cesta] = 'uložená trasa na mapě';
    else if (k === 'uctenka') out[cesta] = 'přiložená fotka';
    else if (jeObjekt(v) && hloubka < 3) ploche(v, cesta + '.', out, hloubka + 1);
    else out[cesta] = typeof v === 'object' ? JSON.stringify(v) : v;
  });
  return out;
}

// Vrátí [[pole, předtím, potom], …]
function rozdil(stare, nove) {
  const a = ploche(stare, '', {}, 0), b = ploche(nove, '', {}, 0);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(k => String(a[k]) !== String(b[k]))
    .map(k => [k, a[k] === undefined ? null : kratce(a[k]), b[k] === undefined ? null : kratce(b[k])]);
}

// stare = null → nový záznam, nove = null → smazaný. Chyba se jen zaloguje, uložení dat kvůli ní nesmí selhat.
async function zapisHistorii(q, rel, coll, id, stare, nove) {
  try {
    const zmeny = rozdil(stare, nove);
    if (stare && nove && !zmeny.length) return;
    // majitel si jen otevřel (přečetl) hlášení řidiče — to není úprava dat
    if (coll === 'hlaseniObjizdek' && stare && nove && zmeny.every(z => z[0] === 'stav')) return;
    const zdroj = nove || stare || {};
    const kontext = {};
    POPISNE.forEach(k => { if (zdroj[k] !== undefined && zdroj[k] !== null && zdroj[k] !== '' && typeof zdroj[k] !== 'object') kontext[k] = kratce(zdroj[k]); });
    let jmeno = 'Majitel';
    if (rel.role !== 'owner') {
      const r = await q(`SELECT data->>'jmeno' AS jmeno FROM vnd_records WHERE coll = 'ridici' AND id = $1`, [String(rel.driverId)]);
      jmeno = (r[0] && r[0].jmeno) || 'Řidič ' + rel.driverId;
    }
    const akce = !stare ? 'novy' : !nove ? 'smazano' : 'upraveno';
    await q(`INSERT INTO vnd_history (subject, role, name, coll, rec_id, action, context, changes, total)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)`,
      [rel.subject, rel.role, jmeno, coll, String(id), akce, JSON.stringify(kontext), JSON.stringify(zmeny.slice(0, MAX_ZMEN)), zmeny.length]);
  } catch (e) {
    console.error('historie:', coll, id, e);
  }
}

module.exports = { zapisHistorii, rozdil };
