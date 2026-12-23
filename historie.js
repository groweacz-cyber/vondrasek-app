/* =========================================================
   HISTORIE ZMĚN (jen majitel) — kdo, kdy a co upravil. Data se berou ze serveru (/api/historie),
   do prohlížeče se neukládají. Všechny hodnoty se escapují, píší je i řidiči.
========================================================= */
const HIST_CO = { jizdy: 'Jízda', tankovani: 'Tankování', vozidla: 'Vozidlo', ridici: 'Řidič', zakazky: 'Zakázka', malaDoprava: 'Den malé dopravy',
  pnsRouteConfig: 'Nastavení trasy', hlaseniObjizdek: 'Hlášení km / objížďky', eonDny: 'Dny Eonu', terminy: 'Termín', linky: 'Linka',
  incidenty: 'Hlášení o řidiči', nepritomnosti: 'Volno', pin: 'PIN' };
const HIST_AKCE = { novy: ['➕', 'nový záznam', 'var(--green)'], upraveno: ['✏️', 'úprava', 'var(--amber)'], smazano: ['🗑️', 'smazání', 'var(--red)'] };
const HIST_POLE = { datum: 'datum', km: 'km', ridic: 'řidič', driverName: 'řidič', driverId: 'řidič (číslo)', vozidlo: 'vozidlo', trasa: 'trasa', trasaOd: 'odkud', trasaDo: 'kam',
  jmeno: 'jméno', telefon: 'telefon', spz: 'SPZ', znacka: 'značka', typ: 'typ', klient: 'klient', cena: 'cena', stav: 'stav', poznamka: 'poznámka', nazev: 'název',
  litry: 'litry', cenaCelkem: 'cena celkem', tachometr: 'tachometr', tachOd: 'tachometr ráno', tachDo: 'tachometr večer', kmDen: 'najeto za den', kmSkutecne: 'skutečné km',
  objizdkaKm: 'objížďka km', nejelo: 'nejelo se', od: 'od', do: 'do', duvod: 'důvod', zastupy: 'zástup na trase', stalyRidic: 'stálý řidič', cenaZaKm: 'cena za km',
  kmZaDen: 'km za den', pausalZaDen: 'paušál za den', odmenaRidiceZaDen: 'odměna řidiče za den', odhadNakladuZaDen: 'odhad nákladů za den', cenovyModel: 'cenový model',
  financni: 'finance', fakturovano: 'fakturováno', palivo: 'palivo', mytne: 'mýtné', clo: 'clo', amortizace: 'amortizace', pojisteni: 'pojištění', ridicNaklad: 'náklad na řidiče',
  ostatni: 'ostatní', vyjimky: 'trasa', nakladyRidic: 'náklady na řidiče', nakladyAuto: 'náklady na auto', nakladyOstatni: 'ostatní náklady', stk: 'STK', pojistka: 'pojistka',
  uctenka: 'účtenka', zmena: 'změna', mapa: 'mapa', dny: 'den', zastavky: 'zastávky', mesicniMzda: 'měsíční mzda', denniNakladRidice: 'denní náklad', vedouciDopravy: 'vedoucí dopravy',
  malaDoprava: 'jezdí malou dopravu', velkaDoprava: 'jezdí velkou dopravu', eon: 'trasa Eon', typJizdy: 'druh jízdy' };

let histData = { zaznamy: [], autori: [], dalsi: false, nacteno: 0, chyba: '' };
let histFiltr = { kdo: '', coll: '' };
let histDotaz = 0;

function histHodnota(v) {
  if (v === null || v === undefined) return '—';
  if (v === true) return 'ano';
  if (v === false) return 'ne';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return formatDate(String(v));
  return escH(v);
}
// 'vyjimky.20001.ridic' -> 'trasa 20001 · řidič'
function histPole(cesta) {
  return escH(cesta.split('.').map(c => HIST_POLE[c] || c).join(' · ').replace(/(trasa|den|zástup na trase) · /g, '$1 '));
}
function histKontext(k, coll, kdo) {
  const casti = [];
  if (k.klient) casti.push(k.klient);
  if (k.jmeno) casti.push(k.jmeno);
  if (k.nazev) casti.push(k.nazev);
  if (k.spz) casti.push(k.spz);
  const ridic = k.ridic || k.driverName;
  if (ridic && ridic !== kdo) casti.push(ridic);
  if (k.trasaOd) casti.push(`${k.trasaOd} → ${k.trasaDo || ''}`);
  else if (k.trasa) casti.push(k.trasa);
  if (k.od) casti.push(`${formatDate(k.od)} – ${formatDate(k.do)}`);
  else if (k.datum) casti.push(formatDate(k.datum));
  return escH(casti.join(' · '));
}

function histRadek(z) {
  const [ik, slovo, barva] = HIST_AKCE[z.akce] || HIST_AKCE.upraveno;
  // u dnů malé dopravy a tras je klíč záznamu (datum / číslo trasy) součástí popisu
  const popis = histKontext(z.kontext || {}, z.coll, z.kdo) || (z.klic ? escH(/^\d{4}-\d{2}-\d{2}$/.test(z.klic) ? formatDate(z.klic) : z.klic) : '');
  const zmeny = (z.zmeny || []).map(([pole, a, b]) => `<div style="padding:2px 0;"><span style="color:var(--muted);">${histPole(pole)}:</span> ${
    z.akce === 'upraveno' ? `<s style="color:var(--dim);">${histHodnota(a)}</s> → <b>${histHodnota(b)}</b>` : histHodnota(z.akce === 'smazano' ? a : b)}</div>`).join('');
  const kdy = new Date(z.kdy);
  return `
    <div style="padding:10px 12px; background:var(--card); border-radius:var(--radius-sm); margin-bottom:6px; border-left:3px solid ${barva};">
      <div style="display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; font-size:13px;">
        <div>${ik} <b>${escH(z.kdo)}</b> — ${escH(HIST_CO[z.coll] || z.coll)}: ${slovo}${popis ? ` <span style="color:var(--muted);">(${popis})</span>` : ''}</div>
        <div style="color:var(--dim); font-size:12px;">${kdy.toLocaleDateString('cs-CZ')} ${kdy.toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' })}</div>
      </div>
      ${zmeny ? `<details style="margin-top:4px; font-size:12.5px;" ${z.akce === 'upraveno' && z.celkem <= 4 ? 'open' : ''}><summary style="cursor:pointer; color:var(--muted);">podrobnosti (${z.celkem})</summary><div style="margin-top:4px; overflow-wrap:anywhere;">${zmeny}${z.celkem > z.zmeny.length ? '<div style="color:var(--dim);">… a další</div>' : ''}</div></details>` : ''}
    </div>`;
}

function histSeznamHtml() {
  if (histData.chyba) return `<p style="color:var(--amber); font-size:13px;">${escH(histData.chyba)}</p>`;
  if (!histData.nacteno) return '<p class="csub">Načítám…</p>';
  if (!histData.zaznamy.length) return '<div class="empty-state"><div class="empty-ic">🕘</div>Zatím žádné změny.</div>';
  return histData.zaznamy.map(histRadek).join('') + (histData.dalsi ? '<button type="button" class="btn btn-ghost btn-sm" id="histStarsi">Načíst starší</button>' : '');
}

function renderHistorie() {
  const vyber = (klic, popis, volby) => `<div class="form-row" style="margin-bottom:0; min-width:180px;"><label>${popis}</label><select data-h="${klic}"><option value="">— všichni / vše —</option>${volby.map(([h, n]) => `<option value="${escH(h)}" ${histFiltr[klic] === h ? 'selected' : ''}>${escH(n)}</option>`).join('')}</select></div>`;
  return `
    <div class="page-head"><div><h1>🕘 Historie změn</h1><p>Kdo, kdy a co v appce upravil.</p></div></div>
    <div class="card-panel">
      <div style="display:flex; gap:12px; flex-wrap:wrap; margin-bottom:14px;">
        ${vyber('kdo', 'Kdo', histData.autori.map(a => [a.subject, a.name]))}
        ${vyber('coll', 'Co', Object.entries(HIST_CO))}
      </div>
      <div id="histSeznam">${histSeznamHtml()}</div>
    </div>`;
}

async function histNacti(starsi) {
  const cislo = ++histDotaz;
  const posledni = starsi && histData.zaznamy.length ? histData.zaznamy[histData.zaznamy.length - 1].n : 0;
  try {
    const odp = await api(`/api/historie?pred=${posledni}&kdo=${encodeURIComponent(histFiltr.kdo)}&coll=${encodeURIComponent(histFiltr.coll)}`);
    if (cislo !== histDotaz) return;   // mezitím se změnil filtr
    histData = { zaznamy: starsi ? histData.zaznamy.concat(odp.zaznamy) : odp.zaznamy, autori: odp.autori, dalsi: odp.dalsi, nacteno: Date.now(), chyba: '' };
  } catch (e) {
    if (cislo !== histDotaz) return;
    histData.chyba = e.status === 0 ? 'Bez připojení — historii nejde načíst.' : e.message;
  }
  if (document.getElementById('histSeznam')) histPrekresli();
}

function histPrekresli() {
  const obsah = document.getElementById('content');
  obsah.innerHTML = renderHistorie();
  bindHistorie(true);
}

function bindHistorie(jenNavazat) {
  document.querySelectorAll('[data-h]').forEach(el => el.addEventListener('change', () => {
    histFiltr[el.dataset.h] = el.value;
    histData = { ...histData, zaznamy: [], dalsi: false, nacteno: 0, chyba: '' };
    document.getElementById('histSeznam').innerHTML = histSeznamHtml();
    histNacti(false);
  }));
  document.getElementById('histStarsi')?.addEventListener('click', () => histNacti(true));
  // čerstvě načtený seznam se znovu nestahuje; po delší době nebo po chybě ano
  if (jenNavazat !== true && (histData.chyba || Date.now() - histData.nacteno > 10000)) histNacti(false);
}
