/* =========================================================
   KALKULACE CENY PŘEPRAVY (jen majitel)
   Z trasy, auta a řidiče spočítá náklady a doporučenou cenu s marží. Sazby se předvyplní z vozidla,
   tankování a karty řidiče a dají se v kalkulaci přepsat (uložené údaje se tím nemění).
   Rozepsaná kalkulace drží v paměti (kalk), ať ji nesmaže překreslení po synchronizaci.
========================================================= */
const KALK_MARZE_KLIC = 'vnd_kalk_marze';
const DPH_SAZBA = 21;
let kalk = null;

function kalkNova() {
  let marze = 20;
  try { const u = localStorage.getItem(KALK_MARZE_KLIC); if (u !== null && u !== '') marze = +u; } catch {}
  return { klient: '', od: '', kam: '', pres: '', datum: toISO(new Date()), km: '', zpet: true, vozidlo: '', ridic: '', dny: '', dalsi: '',
    spotreba: '', cenaL: '', amortizaceKm: '', mytoKm: '', servisKm: '', fixniMesicne: '', denni: kalkPrumernyRidic() || '', marze, nabidka: '', mapa: null, stav: '' };
}

function kalkPrumernyRidic() {
  const sazby = state.ridici.map(denniNakladRidice).filter(x => x > 0);
  return sazby.length ? Math.round(sazby.reduce((a, b) => a + b, 0) / sazby.length) : 0;
}

// Sazby podle vybraného auta; co u auta chybí, zůstane prázdné a kalkulace na to upozorní
function kalkSazbyVozidla(spz) {
  const v = state.vozidla.find(x => x.spz === spz);
  if (!v) return { spotreba: '', cenaL: '', amortizaceKm: '', mytoKm: '', servisKm: '', fixniMesicne: '' };
  const spotreba = +v.prumernaSpotreba || Math.round(vozidloStatistika(v, '').skutecnaSpotreba * 10) / 10;
  const cena = cenaPalivaZaLitr(v.spz);
  return { spotreba: spotreba || '', cenaL: cena ? Math.round(cena * 10) / 10 : '', amortizaceKm: v.amortizaceKm || '', mytoKm: v.mytoKm || '', servisKm: v.servisKm || '', fixniMesicne: v.fixniMesicne || '' };
}

// Odhad dnů: jeden řidič za den ujede zhruba 600 km
const kalkOdhadDnu = (km) => Math.max(1, Math.ceil(km / 600));

function kalkSpocitej(k) {
  const km = (+k.km || 0) * (k.zpet ? 2 : 1);
  const dny = +k.dny > 0 ? +k.dny : kalkOdhadDnu(km);
  const polozky = [
    ['⛽ Palivo', km * (+k.spotreba || 0) / 100 * (+k.cenaL || 0)],
    ['🛣️ Mýto', km * (+k.mytoKm || 0)],
    ['📉 Amortizace', km * (+k.amortizaceKm || 0)],
    ['🔧 Servis', km * (+k.servisKm || 0)],
    ['👷 Řidič', dny * (+k.denni || 0)],
    ['🏦 Fixní náklady auta', (+k.fixniMesicne || 0) / PRACOVNICH_DNU_V_MESICI * dny],
    ['➕ Ostatní (clo, parkování, trajekt)', +k.dalsi || 0]
  ].map(([n, c]) => [n, Math.round(c)]);
  const naklady = polozky.reduce((s, p) => s + p[1], 0);
  const marze = Math.min(90, Math.max(0, +k.marze || 0));
  const cena = naklady > 0 ? Math.ceil(naklady / (1 - marze / 100) / 100) * 100 : 0;   // nahoru na celé stovky
  const chybi = [];
  if (!k.vozidlo) chybi.push('auto');
  if (!(+k.spotreba > 0)) chybi.push('spotřeba');
  if (!(+k.cenaL > 0)) chybi.push('cena paliva');
  if (!(+k.denni > 0)) chybi.push('náklad na řidiče');
  if (k.mytoKm === '') chybi.push('mýto');
  if (k.amortizaceKm === '') chybi.push('amortizace');
  return { km, dny, polozky, naklady, marze, cena, chybi };
}

// Kolik Kč/km se skutečně fakturovalo v zapsaných jízdách (stejné auto, jinak všechna)
function kalkHistorie(spz) {
  const s = state.jizdy.filter(j => j.financni && +j.financni.fakturovano > 0 && +j.km > 0);
  const moje = s.filter(j => j.vozidlo === spz);
  const zdroj = moje.length ? moje : s;
  const km = zdroj.reduce((a, j) => a + +j.km, 0);
  return km ? { kcKm: zdroj.reduce((a, j) => a + +j.financni.fakturovano, 0) / km, pocet: zdroj.length, auto: moje.length > 0 } : null;
}

const kalkKc = (n) => Math.round(n).toLocaleString('cs-CZ') + ' Kč';
const kalkKcKm = (n) => n.toLocaleString('cs-CZ', { maximumFractionDigits: 1 }) + ' Kč/km';

function kalkVysledekHtml() {
  const k = kalk, v = kalkSpocitej(k);
  if (!v.km) return `<div class="empty-state"><div class="empty-ic">🧮</div>Zadej kilometry (nebo je spočítej z mapy) a vyber auto.</div>`;
  const radky = v.polozky.filter(p => p[1] > 0).map(([n, c]) => `<div style="display:flex; justify-content:space-between; gap:10px; padding:4px 0; font-size:13px;"><span style="color:var(--muted);">${n}</span><span>${kalkKc(c)}</span></div>`).join('');
  const cena = +k.nabidka > 0 ? +k.nabidka : v.cena;
  const zisk = cena - v.naklady, marzeSkut = cena > 0 ? zisk / cena * 100 : 0;
  const h = kalkHistorie(k.vozidlo);
  return `
    <p class="csub">${v.km.toLocaleString('cs-CZ')} km ${k.zpet ? '(tam i zpět)' : ''} · ${v.dny} ${v.dny === 1 ? 'den' : v.dny < 5 ? 'dny' : 'dní'}</p>
    ${v.chybi.length ? `<p style="font-size:12.5px; color:var(--amber); margin-bottom:8px;">⚠ Nezapočítáno nebo chybí: ${v.chybi.join(', ')}. Doplň níže v sazbách, ať cena není podhodnocená.</p>` : ''}
    ${radky}
    <div style="display:flex; justify-content:space-between; padding:8px 0; border-top:1px solid var(--border-c); margin-top:4px; font-weight:700;"><span>Náklady celkem</span><span>${kalkKc(v.naklady)}</span></div>
    ${v.naklady ? `
    <div style="padding:14px 16px; background:var(--card); border-radius:var(--radius-sm); border:1px solid var(--border-c); margin-top:6px;">
      <div style="font-size:12px; color:var(--muted);">Doporučená cena bez DPH (marže ${v.marze} %)</div>
      <div style="font-size:28px; font-weight:800; color:var(--green);">${kalkKc(v.cena)}</div>
      <div style="font-size:12.5px; color:var(--muted);">s DPH ${DPH_SAZBA} %: ${kalkKc(v.cena * (1 + DPH_SAZBA / 100))} · ${kalkKcKm(v.cena / v.km)}</div>
      <div style="font-size:12.5px; margin-top:8px; color:${zisk >= 0 ? 'var(--green)' : 'var(--red)'};">${+k.nabidka > 0 ? `Při tvé ceně ${kalkKc(cena)}: ` : ''}zisk ${kalkKc(zisk)} (${marzeSkut.toFixed(1).replace('.', ',')} %)</div>
    </div>` : ''}
    ${h ? `<p class="csub" style="margin:10px 0 0;">Pro srovnání: v zapsaných jízdách ${h.auto ? 'tohoto auta' : 'všech aut'} (${h.pocet}) vychází průměrně ${kalkKcKm(h.kcKm)}.</p>` : ''}`;
}

function renderKalkulace() {
  if (!kalk) kalk = kalkNova();
  const k = kalk;
  const auta = state.vozidla.filter(v => !jeNemotorove(v.typ));
  const pole = (nazev, popis, typ = 'number', extra = 'min="0" step="any"') => `<div class="form-row"><label>${popis}</label><input type="${typ}" data-k="${nazev}" value="${escH(k[nazev])}" ${extra}></div>`;
  return `
    <div class="page-head"><div><h1>🧮 Kalkulace ceny</h1><p>Co tě zakázka bude stát a za kolik ji nabídnout.</p></div>
      <div class="page-actions"><button class="btn btn-ghost" id="kalkNova">Nová kalkulace</button></div></div>
    <div class="kalk">
      <div class="card-panel">
        <h3>Trasa a auto</h3>
        <div class="form-cols-2">${pole('od', 'Odkud', 'text', 'placeholder="např. České Budějovice"')}${pole('kam', 'Kam', 'text', 'placeholder="např. Linz"')}</div>
        <div class="form-row"><label>Přes (každé místo na nový řádek)</label><textarea data-k="pres" rows="2" placeholder="nepovinné">${escH(k.pres)}</textarea></div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
          <button type="button" class="btn btn-primary btn-sm" id="kalkKm">📍 Spočítat km z mapy</button>
          <button type="button" class="btn btn-ghost btn-sm" id="kalkMapa" ${k.mapa ? '' : 'hidden'}>🗺️ Ukázat na mapě</button>
        </div>
        <p id="kalkStav" style="font-size:12px; color:var(--muted); margin-bottom:8px;">${escH(k.stav)}</p>
        ${pole('km', 'Kilometry jedním směrem')}
        <label style="display:flex; gap:8px; align-items:center; font-size:13px; margin-bottom:12px; cursor:pointer;"><input type="checkbox" data-k="zpet" ${k.zpet ? 'checked' : ''} style="width:auto;"> Započítat i cestu zpátky</label>
        <div class="form-row"><label>Auto</label><select data-k="vozidlo"><option value="">— vyber —</option>${auta.map(v => `<option value="${escH(v.spz)}" ${v.spz === k.vozidlo ? 'selected' : ''}>${escH(v.spz)} — ${escH(v.znacka)}</option>`).join('')}</select></div>
        <div class="form-row"><label>Řidič</label><select data-k="ridic"><option value="">— průměrný náklad —</option>${state.ridici.map(r => `<option value="${+r.id}" ${String(r.id) === k.ridic ? 'selected' : ''}>${escH(r.jmeno)}</option>`).join('')}</select></div>
        <div class="form-cols-2">${pole('dny', 'Počet dní', 'number', 'min="0" step="0.5" placeholder="podle km"')}${pole('dalsi', 'Ostatní náklady (Kč)')}</div>
        <div class="form-cols-2">${pole('marze', 'Marže (% z ceny)', 'number', 'min="0" max="90" step="1"')}${pole('nabidka', 'Vlastní cena bez DPH (Kč)', 'number', 'min="0" step="100" placeholder="nepovinné"')}</div>
        <details style="margin-top:6px;">
          <summary style="cursor:pointer; font-size:13px; font-weight:600;">Sazby (předvyplněné z auta a řidiče)</summary>
          <div style="margin-top:10px;">
            <div class="form-cols-2">${pole('spotreba', 'Spotřeba (l/100 km)')}${pole('cenaL', 'Cena paliva (Kč/l)')}</div>
            <div class="form-cols-2">${pole('mytoKm', 'Mýto (Kč/km)')}${pole('amortizaceKm', 'Amortizace (Kč/km)')}</div>
            <div class="form-cols-2">${pole('servisKm', 'Servis (Kč/km)')}${pole('denni', 'Řidič (Kč/den)')}</div>
            ${pole('fixniMesicne', 'Fixní náklady auta (Kč/měsíc)')}
          </div>
        </details>
      </div>
      <div class="card-panel">
        <h3>Výsledek</h3>
        <div id="kalkVysledek">${kalkVysledekHtml()}</div>
        <div style="margin-top:16px; padding-top:14px; border-top:1px solid var(--border-c);">
          <div class="form-cols-2">${pole('klient', 'Klient', 'text', 'placeholder="pro uložení do zakázek"')}${pole('datum', 'Datum přepravy', 'date', '')}</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-sm" id="kalkZakazka">📋 Uložit jako zakázku</button>
            <button type="button" class="btn btn-ghost btn-sm" id="kalkKopie">📄 Zkopírovat nabídku pro klienta</button>
          </div>
          <p id="kalkHlaska" style="font-size:12.5px; margin-top:8px; white-space:pre-line;"></p>
        </div>
      </div>
    </div>`;
}

// Cena, která jde klientovi: vlastní, pokud je zadaná, jinak doporučená
const kalkCenaProKlienta = () => +kalk.nabidka > 0 ? +kalk.nabidka : kalkSpocitej(kalk).cena;

function kalkTextNabidky() {
  const k = kalk, v = kalkSpocitej(k), cena = kalkCenaProKlienta();
  const mista = [k.od, ...mapaRadky(k.pres), k.kam].map(s => s.trim()).filter(Boolean);
  return `Dobrý den,\nnabízíme přepravu${mista.length > 1 ? ' ' + mista.join(' → ') : ''}${k.zpet ? ' a zpět' : ''}${k.datum ? ', termín ' + formatDate(k.datum) : ''}.\nCena: ${kalkKc(cena)} bez DPH (${kalkKc(cena * (1 + DPH_SAZBA / 100))} s DPH ${DPH_SAZBA} %).\nAutodoprava Vondrášek, s.r.o.`;
}

function bindKalkulace() {
  const obsah = document.getElementById('content');
  const vysledek = () => { const el = document.getElementById('kalkVysledek'); if (el) el.innerHTML = kalkVysledekHtml(); };
  const napln = (hodnoty) => Object.entries(hodnoty).forEach(([n, h]) => { kalk[n] = h; const el = obsah.querySelector(`[data-k="${n}"]`); if (el) el.value = h; });
  const stav = (text) => { kalk.stav = text; const el = document.getElementById('kalkStav'); if (el) el.textContent = text; };
  const hlaska = (text, chyba) => { const el = document.getElementById('kalkHlaska'); el.textContent = text; el.style.color = chyba ? 'var(--amber)' : 'var(--green)'; };

  obsah.querySelectorAll('[data-k]').forEach(el => el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', () => {
    const n = el.dataset.k;
    kalk[n] = el.type === 'checkbox' ? el.checked : el.value;
    if (n === 'vozidlo') napln(kalkSazbyVozidla(el.value));
    if (n === 'ridic') { const r = state.ridici.find(x => String(x.id) === el.value); napln({ denni: (r ? denniNakladRidice(r) : kalkPrumernyRidic()) || '' }); }
    if (n === 'marze') { try { localStorage.setItem(KALK_MARZE_KLIC, el.value); } catch {} }
    if (n === 'od' || n === 'kam' || n === 'pres') { kalk.mapa = null; document.getElementById('kalkMapa').hidden = true; if (kalk.stav) stav('Trasa se změnila — spočítej kilometry znovu.'); }
    vysledek();
  }));

  document.getElementById('kalkNova').addEventListener('click', () => { kalk = kalkNova(); renderSection('kalkulace'); });

  document.getElementById('kalkKm').addEventListener('click', async (e) => {
    const mista = [kalk.od, ...mapaRadky(kalk.pres), kalk.kam].map(s => s.trim()).filter(Boolean);
    if (!kalk.od.trim() || !kalk.kam.trim()) { stav('Vyplň Odkud i Kam.'); return; }
    const tlacitko = e.currentTarget, zadani = kalk, klic = mista.join('|');
    tlacitko.disabled = true;
    const { mapa, nenalezeno } = await mapaSestav(mista, stav);
    tlacitko.disabled = false;
    // mezitím mohla být založená nová kalkulace nebo přepsaná trasa
    if (zadani !== kalk || [kalk.od, ...mapaRadky(kalk.pres), kalk.kam].map(s => s.trim()).filter(Boolean).join('|') !== klic) return;
    if (nenalezeno.length || !mapa) { stav(`Nenašel jsem: ${nenalezeno.join(', ') || 'trasu'}. Zkus přesnější název, nebo kilometry napiš ručně.`); return; }
    if (!mapa.presne) { stav('Mapa teď neodpovídá — napiš kilometry ručně, nebo to zkus za chvíli.'); return; }
    kalk.mapa = mapa;
    napln({ km: Math.round(mapa.km) });
    stav(`Po silnici ${Math.round(mapa.km).toLocaleString('cs-CZ')} km jedním směrem (trasa pro osobní auto, kamion může jet o něco dál).`);
    const b = document.getElementById('kalkMapa'); if (b) b.hidden = false;
    vysledek();
  });

  document.getElementById('kalkMapa').addEventListener('click', () => {
    const m = kalk.mapa;
    if (m) mapaOkno(`${kalk.od} → ${kalk.kam}`, async () => ({ vrstvy: [{ id: 'k', nazev: `${kalk.od} → ${kalk.kam}`, barva: barvaTrasy(2), body: m.body, linie: m.linie, km: m.km }] }));
  });

  document.getElementById('kalkKopie').addEventListener('click', async () => {
    if (!kalkCenaProKlienta()) { hlaska('Nejdřív spočítej cenu.', true); return; }
    const text = kalkTextNabidky();
    try { await navigator.clipboard.writeText(text); hlaska('Zkopírováno. Vlož do e-mailu nebo zprávy.'); }
    catch { hlaska('Zkopíruj ručně:\n' + text); }
  });

  document.getElementById('kalkZakazka').addEventListener('click', () => {
    const v = kalkSpocitej(kalk), cena = kalkCenaProKlienta();
    if (!cena) { hlaska('Nejdřív spočítej cenu.', true); return; }
    if (!kalk.klient.trim() || !kalk.od.trim() || !kalk.kam.trim()) { hlaska('Vyplň klienta, Odkud a Kam.', true); return; }
    state.zakazky.unshift({ id: Date.now(), klient: kalk.klient.trim(), trasa: `${kalk.od.trim()} → ${kalk.kam.trim()}`, datum: kalk.datum || toISO(new Date()), stav: 'Naplánováno', cena,
      poznamka: `Z kalkulace: ${v.km} km, náklady ${kalkKc(v.naklady)}${kalk.vozidlo ? ', auto ' + kalk.vozidlo : ''}` });
    saveState();
    kalk = null;
    window._stavFilter = 'vse';
    document.querySelector('.nav-item[data-section="zakazky"]').click();
  });
}
