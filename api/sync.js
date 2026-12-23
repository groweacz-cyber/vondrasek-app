// GET  /api/sync?since=N   -> změny od posledního stažení (řidič dostane jen svoje a jen povolené údaje)
// POST /api/sync { ops: [{ coll, id, data, receipt? } | { coll, id, del: true }] } -> uloží změny
const { db } = require('./_lib/db');
const { vyzadujRelaci } = require('./_lib/auth');
const { zapisHistorii } = require('./_lib/historie');
const { KOLEKCE, RIDIC_PISE, MAX_ZAZNAM, MAX_FOTKA, projekceProRidice, projekceProDispecera, jeObjekt, FOTKA_VZOR, vadnePole } = require('./_lib/data');

const STRANKA = 3000;
const ODDELOVAC = '\u0000';

async function jmenoRidice(q, driverId) {
  const rows = await q(`SELECT data->>'jmeno' AS jmeno FROM vnd_records WHERE coll = 'ridici' AND id = $1 AND deleted = false`, [String(driverId)]);
  return (rows[0] && rows[0].jmeno) || '';
}

// Pro řidiče: trasy PNS, kde je nastavený jako stálý řidič (podle jména) — jen seznam čísel tras,
// žádné ceny ani náklady (ty zůstávají tajné pro majitele). Používá se jen k nabídce ve formuláři hlášení objížďky.
async function zjistiMojeTrasy(q, jmeno) {
  if (!jmeno) return [];
  const rows = await q(`SELECT id FROM vnd_records WHERE coll = 'pnsRouteConfig' AND deleted = false AND data->>'stalyRidic' = $1 ORDER BY id`, [jmeno]);
  return rows.map(r => r.id);
}

// Vlastní volno řidiče a trasy, na kterých za někoho zastupuje (ze zapsaného volna i z ručních zástupů v kalendáři).
// Posílají se jen termíny, čísla tras a jméno kolegy — nikdy důvod volna ani poznámka (zdravotní údaje vidí jen majitel).
async function zjistiVolnoAZastupy(q, jmeno) {
  const out = { volno: [], zastupy: [] };
  if (!jmeno) return out;
  const od = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  const rows = await q(`SELECT coll, id, data FROM vnd_records WHERE deleted = false
                        AND (coll = 'pnsRouteConfig' OR (coll = 'nepritomnosti' AND data->>'do' >= $1))`, [od]);
  const staly = new Map(rows.filter(r => r.coll === 'pnsRouteConfig').map(r => [r.id, r.data.stalyRidic || '']));
  rows.filter(r => r.coll === 'nepritomnosti').forEach(({ data: n }) => {
    if (n.ridic === jmeno) { out.volno.push({ od: n.od, do: n.do }); return; }
    Object.entries(n.zastupy || {}).forEach(([trasa, zastup]) => {
      if (zastup === jmeno && staly.get(trasa) === n.ridic) out.zastupy.push({ trasa, od: n.od, do: n.do, za: n.ridic });
    });
  });
  const rucne = await q(`SELECT r.id AS datum, v.key AS trasa FROM vnd_records r,
                           jsonb_each(CASE WHEN jsonb_typeof(r.data->'vyjimky') = 'object' THEN r.data->'vyjimky' ELSE '{}'::jsonb END) v
                         WHERE r.coll = 'malaDoprava' AND r.deleted = false AND r.id >= $1 AND v.value->>'ridic' = $2`, [od, jmeno]);
  rucne.forEach(({ datum, trasa }) => {
    if (staly.get(trasa) !== jmeno) out.zastupy.push({ trasa, od: datum, do: datum, za: staly.get(trasa) || '', rucne: true });
  });
  return out;
}

// Je řidič přiřazený k trase 20001+ (Eon)? (příznak "eon" u jeho záznamu nastavuje jen majitel)
// Kalendář dnů Eonu (kolekce eonDny) smí číst a zapisovat jen tahle řidička/řidič, ostatní ne.
async function jeEonRidic(q, rel) {
  if (rel.role === 'owner' || rel.driverId == null) return false;
  const rows = await q(`SELECT 1 FROM vnd_records WHERE coll = 'ridici' AND id = $1 AND deleted = false AND data->>'eon' = 'true'`, [String(rel.driverId)]);
  return rows.length > 0;
}

async function ctiZmeny(req, res, q, rel) {
  const since = Math.max(0, parseInt(req.query && req.query.since, 10) || 0);
  const jeEon = await jeEonRidic(q, rel);
  const rows = rel.role === 'owner'
    ? await q('SELECT coll, id, data, deleted, seq FROM vnd_records WHERE seq > $1 ORDER BY seq LIMIT ' + STRANKA, [since])
    : rel.role === 'dispecer'
    // Vedoucí dopravy vidí jízdy/tankování/hlášení objížděk za VŠECHNY řidiče (bez financí), ne jen svoje.
    ? await q(`SELECT coll, id, data, deleted, seq FROM vnd_records
               WHERE seq > $1 AND (coll IN ('vozidla', 'ridici', 'linky', 'jizdy', 'tankovani', 'hlaseniObjizdek', 'pnsRouteConfig', 'malaDoprava', 'nepritomnosti') OR (coll = 'eonDny' AND $2::boolean)
                                   OR (coll = 'incidenty' AND data->>'zapsalId' = $3))
               ORDER BY seq LIMIT ` + STRANKA, [since, jeEon, String(rel.driverId)])
    : await q(`SELECT coll, id, data, deleted, seq FROM vnd_records
               WHERE seq > $1 AND (coll IN ('vozidla', 'ridici', 'linky') OR (coll IN ('jizdy', 'tankovani', 'hlaseniObjizdek') AND data->>'driverId' = $2) OR (coll = 'eonDny' AND $3::boolean))
               ORDER BY seq LIMIT ` + STRANKA, [since, String(rel.driverId), jeEon]);
  const dalsi = rows.length === STRANKA;
  let seq;
  if (dalsi) seq = Number(rows[rows.length - 1].seq);
  else { const m = await q('SELECT COALESCE(max(seq), 0) AS m FROM vnd_records', []); seq = Number(m[0].m); }
  const records = rows.map(r => ({
    coll: r.coll, id: r.id, deleted: r.deleted, seq: Number(r.seq),
    data: rel.role === 'owner' ? r.data : rel.role === 'dispecer' ? projekceProDispecera(r.coll, r.data) : projekceProRidice(r.coll, r.data)
  }));
  const me = { role: rel.role, driverId: rel.driverId, mustChangePin: rel.mustChange };
  if (rel.role === 'driver' || rel.role === 'dispecer') {
    const jmeno = await jmenoRidice(q, rel.driverId);
    me.mojeTrasy = await zjistiMojeTrasy(q, jmeno); me.eonRidic = jeEon;
    Object.assign(me, await zjistiVolnoAZastupy(q, jmeno));
  }
  return res.status(200).json({ seq, more: dalsi, records, me });
}

// Když řidič nahlásí objížďku, km navíc se rovnou promítnou do daného dne v Malé dopravě — jen pro tu jednu
// trasu, ostatní trasy a náklady toho dne zůstanou beze změny. Trasa se ověří podle jména řidiče: musí být
// stálý řidič trasy, nebo na ní ten den zastupovat (volno stálého řidiče, nebo ruční zástup v kalendáři), aby nešlo
// zapsat objížďku na cizí trasu. Vrací text varování, nebo null při úspěchu — hlášení samotné se uloží vždy,
// i když se nepodaří ho promítnout (majitel ho pak zapíše ručně).
async function aplikujHlaseniObjizdky(q, rel, data) {
  let km = +data.km || 0;
  const datum = String(data.datum || '');
  const trasa = String(data.trasa || '');
  // Denní km z tachometru (výjezd/příjezd): server je přepočítá sám, aby nešlo poslat nesedící čísla
  const tachOd = +data.tachOd, tachDo = +data.tachDo;
  const kmDen = (tachOd >= 0 && tachDo > tachOd && tachDo - tachOd <= 3000) ? Math.round(tachDo - tachOd) : 0;
  if ((km <= 0 && kmDen <= 0) || !/^\d{4}-\d{2}-\d{2}$/.test(datum) || !trasa) {
    return 'Hlášení je uložené, ale chybí platné datum nebo km — majitel ho musí do Malé dopravy zapsat ručně.';
  }
  // Komu hlášení patří — řidič hlásí za sebe, vedoucí dopravy (dispecer) může hlásit i za jiného řidiče,
  // takže se trasa ověřuje podle CÍLOVÉHO řidiče (data.driverId), ne podle toho, kdo je přihlášený.
  const cilovyDriverId = String(data.driverId || rel.driverId);
  const jmeno = await jmenoRidice(q, cilovyDriverId);
  const trasaRows = await q(`SELECT data FROM vnd_records WHERE coll = 'pnsRouteConfig' AND id = $1 AND deleted = false`, [trasa]);
  const staly = (trasaRows.length && trasaRows[0].data.stalyRidic) || '';
  const denRows = await q(`SELECT data FROM vnd_records WHERE coll = 'malaDoprava' AND id = $1 AND deleted = false`, [datum]);
  const den = denRows.length ? denRows[0].data : { vyjimky: {}, nakladyRidic: 0, nakladyAuto: 0, nakladyOstatni: 0 };
  const puvodniVyjimka = (den.vyjimky || {})[trasa] || {};
  // volno stálého řidiče v ten den a zástup, kterého majitel na tuhle trasu zapsal
  const volnoStaleho = staly ? await q(`SELECT data->'zastupy'->>($3::text) AS zastup FROM vnd_records WHERE coll = 'nepritomnosti' AND deleted = false
                                         AND data->>'ridic' = $1 AND data->>'od' <= $2 AND data->>'do' >= $2 LIMIT 1`, [staly, datum, trasa]) : [];
  const zastupZVolna = volnoStaleho.length ? (volnoStaleho[0].zastup || '') : '';
  const jeStaly = !!jmeno && staly === jmeno;
  const jeZastup = !jeStaly && !!jmeno && !!trasaRows.length && (puvodniVyjimka.ridic === jmeno || (!puvodniVyjimka.ridic && zastupZVolna === jmeno));
  if (!jmeno || !trasaRows.length || (!jeStaly && !jeZastup)) {
    return 'Hlášení je uložené, ale tahle trasa u tebe není vedená jako stálá ani jako zástup — majitel ho musí do Malé dopravy zapsat ručně.';
  }
  // Kdo trasu podle hlášení skutečně jel: zástup, nebo stálý řidič, který má volno a žádný zástup zapsaný není
  const jelRidic = puvodniVyjimka.ridic || (jeZastup || (volnoStaleho.length && !zastupZVolna) ? jmeno : '');
  let varovaniKm = null;
  if (kmDen > 0 && km <= 0) {
    // km navíc = skutečně najeto − km trasy za den (jen když má trasa km za den nastavené, jinak by se celý den počítal jako objížďka)
    const planKm = +trasaRows[0].data.kmZaDen || 0;
    if (planKm > 0) km = Math.max(0, Math.round(kmDen - planKm));
    else varovaniKm = 'Najeté km jsou uložené, ale trasa nemá u majitele nastavené km za den, takže se objížďka nepočítá.';
  }
  const novyDen = { ...den, vyjimky: { ...(den.vyjimky || {}), [trasa]: { ridic: jelRidic, objizdkaKm: km, nejelo: puvodniVyjimka.nejelo || false,
      ...(kmDen > 0 ? { kmSkutecne: kmDen, tachOd, tachDo, vozidlo: String(data.vozidlo || '').slice(0, 20) } : {}) } } };
  await q(`INSERT INTO vnd_records (coll, id, data, deleted, seq, updated_by) VALUES ('malaDoprava', $1, $2::jsonb, false, nextval('vnd_rev'), $3)
           ON CONFLICT (coll, id) DO UPDATE SET data = EXCLUDED.data, deleted = false, seq = nextval('vnd_rev'), updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [datum, JSON.stringify(novyDen), rel.subject]);
  await zapisHistorii(q, rel, 'malaDoprava', datum, denRows.length ? den : null, novyDen);
  return varovaniKm;
}

async function ulozZmeny(req, res, q, rel) {
  const ops = req.body && req.body.ops;
  if (!Array.isArray(ops) || ops.length === 0) return res.status(400).json({ error: 'Chybí změny k uložení.' });
  if (ops.length > 60) return res.status(400).json({ error: 'Příliš mnoho změn najednou.' });
  const jeMajitel = rel.role === 'owner';
  const jeDispecer = rel.role === 'dispecer'; // vedoucí dopravy — smí zapisovat jízdy/tankování/objížďky za KTERÉHOKOLI řidiče, ale bez financí

  // normalizace + základní kontrola
  const seznam = ops.map(o => ({
    coll: String(o && o.coll), id: String(o && o.id), del: !!(o && o.del),
    data: o && o.data, receipt: o ? o.receipt : undefined
  }));
  const vysledky = new Array(seznam.length);
  let eonPovoleno = null;   // zjistí se líně, jen když přijde zápis do eonDny

  // načtení stávajících záznamů jedním dotazem (kvůli oprávněním a zachování financí / účtenek)
  const platne = seznam.filter(o => KOLEKCE.includes(o.coll) && o.id && o.id !== 'undefined');
  const existujici = new Map();
  if (platne.length) {
    const rows = await q(`SELECT coll, id, data, deleted FROM vnd_records
                          WHERE (coll, id) IN (SELECT c, i FROM unnest($1::text[], $2::text[]) AS t(c, i))`,
      [platne.map(o => o.coll), platne.map(o => o.id)]);
    rows.forEach(r => existujici.set(r.coll + ODDELOVAC + r.id, r));
  }

  for (let i = 0; i < seznam.length; i++) {
    const o = seznam[i];
    const chyba = (text) => { vysledky[i] = { coll: o.coll, id: o.id, ok: false, error: text }; };
    if (!KOLEKCE.includes(o.coll) || !o.id || o.id === 'undefined') { chyba('Neznámá kolekce nebo chybí id.'); continue; }
    const stary = existujici.get(o.coll + ODDELOVAC + o.id);
    const staryData = stary && !stary.deleted ? stary.data : null;

    if (!jeMajitel) {
      if (o.coll === 'eonDny') {
        if (eonPovoleno === null) eonPovoleno = await jeEonRidic(q, rel);
        if (!eonPovoleno) { chyba('Kalendář trasy Eon smí upravovat jen k ní přiřazená řidička.'); continue; }
      } else if (o.coll === 'incidenty') {
        // hlášení o řidičích (nehoda, srážka se zvěří, pozdní příchod…): zapisuje a maže jen vedoucí dopravy své vlastní záznamy; řidič je nevidí ani nepíše
        if (!jeDispecer) { chyba('Hlášení o řidičích smí zapisovat jen majitel a vedoucí dopravy.'); continue; }
        if (staryData && String(staryData.zapsalId) !== String(rel.driverId)) { chyba('Cizí záznam.'); continue; }
      } else {
        if (!RIDIC_PISE.includes(o.coll)) { chyba('Tuhle část smí upravovat jen majitel.'); continue; }
        if (!jeDispecer && staryData && String(staryData.driverId) !== String(rel.driverId)) { chyba('Cizí záznam.'); continue; }
      }
    }

    try {
      if (o.del) {
        if (!stary) { vysledky[i] = { coll: o.coll, id: o.id, ok: true }; continue; }
        await q(`UPDATE vnd_records SET deleted = true,
                   data = CASE WHEN data ? 'driverId' THEN jsonb_strip_nulls(jsonb_build_object('driverId', data->'driverId', 'zapsalId', data->'zapsalId')) ELSE '{}'::jsonb END,
                   seq = nextval('vnd_rev'), updated_by = $3, updated_at = now()
                 WHERE coll = $1 AND id = $2`, [o.coll, o.id, rel.subject]);
        if (o.coll === 'ridici') await q('DELETE FROM vnd_access WHERE subject = $1', ['driver:' + o.id]);
        if (o.coll === 'tankovani') await q('DELETE FROM vnd_receipts WHERE tank_id = $1', [o.id]);
        if (staryData) await zapisHistorii(q, rel, o.coll, o.id, staryData, null);
        vysledky[i] = { coll: o.coll, id: o.id, ok: true };
        continue;
      }

      if (!jeObjekt(o.data)) { chyba('Neplatná data záznamu.'); continue; }
      let data = { ...o.data };
      if (o.coll === 'eonDny') {
        // záznam = jeden měsíc ("RRRR-MM"), uvnitř jen platná data z toho měsíce
        if (!/^\d{4}-\d{2}$/.test(o.id)) { chyba('Neplatný měsíc.'); continue; }
        const dny = {};
        Object.keys(jeObjekt(data.dny) ? data.dny : {}).forEach(k => { if (/^\d{4}-\d{2}-\d{2}$/.test(k) && k.startsWith(o.id + '-') && data.dny[k]) dny[k] = true; });
        data = { dny };
      } else if (!jeMajitel && !jeDispecer && String(data.driverId) !== String(rel.driverId)) { chyba('Záznam musí patřit přihlášenému řidiči.'); continue; }
      if (!jeMajitel && o.coll !== 'eonDny') {
        const vadne = vadnePole(o.id, data);
        if (vadne) { chyba(`Neplatná hodnota v poli „${vadne.slice(0, 30)}“.`); continue; }
      }
      if (o.coll === 'ridici') delete data.pin;                       // PINy se na serveru drží jen jako otisk
      if (o.coll === 'incidenty' && !jeMajitel) data.zapsalId = rel.driverId;   // autora nelze podvrhnout
      if (o.coll === 'jizdy' && !jeMajitel) data.financni = staryData ? (staryData.financni || null) : null; // finance řidič nemění
      const nahrano = {};

      if (o.coll === 'tankovani') {
        delete data.uctenka;
        if (typeof o.receipt === 'string' && o.receipt.startsWith('data:')) {
          if (o.receipt.length > MAX_FOTKA) { chyba('Fotka účtenky je příliš velká.'); continue; }
          if (!FOTKA_VZOR.test(o.receipt)) { chyba('Účtenka musí být fotka (JPEG, PNG nebo WebP).'); continue; }
          const r = await q(`INSERT INTO vnd_receipts (tank_id, data, ver) VALUES ($1, $2, nextval('vnd_rev'))
                             ON CONFLICT (tank_id) DO UPDATE SET data = EXCLUDED.data, ver = nextval('vnd_rev') RETURNING ver`, [o.id, o.receipt]);
          data.uctenka = `/api/receipt?id=${encodeURIComponent(o.id)}&v=${r[0].ver}`;
          nahrano.uctenka = data.uctenka;
        } else if (o.receipt === null) {
          await q('DELETE FROM vnd_receipts WHERE tank_id = $1', [o.id]);
          data.uctenka = null;
        } else {
          data.uctenka = staryData && staryData.uctenka ? staryData.uctenka : null;
        }
      }
      if (JSON.stringify(data).length > MAX_ZAZNAM) { chyba('Záznam je příliš velký.'); continue; }

      await q(`INSERT INTO vnd_records (coll, id, data, deleted, seq, updated_by) VALUES ($1, $2, $3::jsonb, false, nextval('vnd_rev'), $4)
               ON CONFLICT (coll, id) DO UPDATE SET data = EXCLUDED.data, deleted = false, seq = nextval('vnd_rev'),
                 updated_by = EXCLUDED.updated_by, updated_at = now()`, [o.coll, o.id, JSON.stringify(data), rel.subject]);
      await zapisHistorii(q, rel, o.coll, o.id, staryData, data);

      if (o.coll === 'hlaseniObjizdek' && !jeMajitel) {
        const varovani = await aplikujHlaseniObjizdky(q, rel, data);
        if (varovani) nahrano.varovani = varovani;
      }
      vysledky[i] = { coll: o.coll, id: o.id, ok: true, ...nahrano };
    } catch (e) {
      console.error('sync op:', o.coll, o.id, e);
      chyba('Chyba serveru při ukládání.');
    }
  }
  const m = await q('SELECT COALESCE(max(seq), 0) AS m FROM vnd_records', []);
  return res.status(200).json({ seq: Number(m[0].m), results: vysledky });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const q = await db();
    const rel = await vyzadujRelaci(req, res, q);
    if (!rel) return;
    if (req.method === 'GET') return await ctiZmeny(req, res, q, rel);
    if (req.method === 'POST') return await ulozZmeny(req, res, q, rel);
    return res.status(405).json({ error: 'Metoda není povolená.' });
  } catch (e) {
    console.error('sync:', e);
    return res.status(500).json({ error: 'Chyba serveru při synchronizaci.' });
  }
};
