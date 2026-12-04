// Jednorázový skript (2026-12-04): nastaví u 15 tras PNS cenu, kterou Jarda fakturuje (Kč za km, nebo denní paušál) a km trasy za den.
// Celé číslo v tabulce = denní paušál, číslo s desetinnou čárkou = Kč za km. Stálé řidiče, odměny a ostatní nastavení nechává beze změny.
// Bezpečné pustit znovu. Spuštění (s proměnnými z Vercelu): node scripts/pns-ceny-2026-12.js [--dry]
const { db } = require('../api/_lib/db');

const TRASY = [
  ['20001', 1300, 54.9], ['20004', 1300, 34.9], ['20011', 10.7, 194.7], ['20013', 10.7, 149.3], ['20016', 1176, 131.2],
  ['20018', 10.7, 188], ['20041', 10.7, 186.5], ['20042', 10.7, 162.8], ['20043', 10.7, 309.8], ['20044', 10.7, 195.3],
  ['20045', 10.7, 143], ['20058', 10.7, 198.5], ['20063', 10.7, 230.8], ['20064', 10.7, 176.5], ['20066', 10.7, 162.7]
];
const jePausal = (cena) => Number.isInteger(cena);

async function main(dry) {
  const q = await db();
  let zmeneno = 0;
  for (const [trasa, cena, km] of TRASY) {
    const rows = await q(`SELECT data FROM vnd_records WHERE coll = 'pnsRouteConfig' AND id = $1 AND deleted = false`, [trasa]);
    const stare = (rows[0] && rows[0].data) || { cenovyModel: 'km', cenaZaKm: 0, kmZaDen: 0, pausalZaDen: 0, odhadNakladuZaDen: 0, stalyRidic: '' };
    const nove = jePausal(cena)
      ? { ...stare, cenovyModel: 'pausal', pausalZaDen: cena, cenaZaKm: 0, kmZaDen: km }
      : { ...stare, cenovyModel: 'km', cenaZaKm: cena, pausalZaDen: 0, kmZaDen: km };
    const popis = (c) => `${c.cenovyModel} | ${c.cenovyModel === 'pausal' ? (c.pausalZaDen || 0) + ' Kč/den' : (c.cenaZaKm || 0) + ' Kč/km'} | ${c.kmZaDen || 0} km | řidič: ${c.stalyRidic || '—'} | odměna: ${c.odmenaRidiceZaDen || 0}`;
    const stejne = JSON.stringify(stare) === JSON.stringify(nove);
    console.log(`${trasa}: ${popis(stare)}  =>  ${popis(nove)}${stejne ? '  (beze změny)' : ''}`);
    if (dry || stejne) continue;
    await q(`INSERT INTO vnd_records (coll, id, data, deleted, seq, updated_by) VALUES ('pnsRouteConfig', $1, $2::jsonb, false, nextval('vnd_rev'), 'migrace')
             ON CONFLICT (coll, id) DO UPDATE SET data = EXCLUDED.data, deleted = false, seq = nextval('vnd_rev'), updated_by = 'migrace', updated_at = now()`,
      [trasa, JSON.stringify(nove)]);
    zmeneno++;
  }
  console.log(dry ? 'Nanečisto — nic nezapsáno.' : `Zapsáno tras: ${zmeneno}.`);
  return { zmeneno };
}

module.exports = main;
if (require.main === module) main(process.argv.includes('--dry')).then(() => process.exit(0)).catch(e => { console.error(e.message || e); process.exit(1); });
