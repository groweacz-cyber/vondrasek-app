// Denní list objížděk PNS: tiskový arch s QR kódem a zápis objížděk za celý den (majitel, vedoucí dopravy).
// QR kód na archu vede na app.…/?objizdky=RRRR-MM-DD: po naskenování se appka otevře rovnou na zápisu za ten den.
(function zachytOdkaz() {
  const d = new URLSearchParams(location.search).get('objizdky');
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
  try { sessionStorage.setItem('vnd_objizdky', d); } catch {}
  history.replaceState(null, '', location.pathname);
})();

// Volá se po přihlášení (showApp): řidič dostane svoje hlášení, majitel a vedoucí dopravy všechny trasy
function otevriDenniListZOdkazu() {
  let d = null;
  try { d = sessionStorage.getItem('vnd_objizdky'); sessionStorage.removeItem('vnd_objizdky'); } catch {}
  if (!d || !state.role) return;
  if (state.role === 'driver') openObjizdkaHlaseniModal(d); else openDenniList(d);
}

const dlEsc = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DL_DNY = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
const dlDatum = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${DL_DNY[new Date(y, m - 1, d).getDay()]} ${d}. ${m}. ${y}`; };
const dlPosledniHlaseni = (iso, trasa) => state.hlaseniObjizdek.filter(h => h.datum === iso && String(h.trasa) === trasa).sort((a, b) => b.id - a.id)[0] || null;

// Co už je za den a trasu zapsané (majitel čte kalendář, vedoucí dopravy svá a řidičská hlášení — kalendář s km nevidí)
function dlZapsano(iso, trasa) {
  const h = dlPosledniHlaseni(iso, trasa);
  if (state.role === 'owner') {
    const v = denniVyjimky(iso)[trasa] || {};
    return { km: +v.objizdkaKm > 0 ? +v.objizdkaKm : '', pozn: v.poznamkaObjizdky || (h && h.poznamka) || '' };
  }
  return { km: h && +h.km > 0 ? +h.km : '', pozn: (h && h.poznamka) || '' };
}

window.openDenniList = function (datum) {
  if (state.role !== 'owner' && state.role !== 'dispecer') return;
  const iso = typeof datum === 'string' && datum ? datum : toISO(new Date());
  let okno = document.getElementById('denniListModal');
  if (!okno) {
    document.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay open" id="denniListModal"><div class="modal" style="max-width:760px;"></div></div>');
    okno = document.getElementById('denniListModal');
  }
  const jede = isDrivingDay(iso);
  const radky = PNS_ROUTES.map(trasa => {
    const e = efektivniTrasaDen(trasa, iso), z = dlZapsano(iso, trasa);
    const zamceno = e.nejelo || (state.role !== 'owner' && !e.ridic);
    const kdo = e.ridic ? `${dlEsc(e.ridic)}${e.zastupZa ? `<div style="font-size:11px; color:var(--amber);">zástup za ${dlEsc(e.zastupZa)}</div>` : ''}` : '<span style="color:var(--dim);">bez řidiče</span>';
    return `<tr data-trasa="${trasa}"${zamceno ? ' style="opacity:0.4;"' : ''}>
      <td><b>${trasa}</b></td><td style="font-size:12.5px;">${kdo}${e.nejelo ? '<div style="font-size:11px; color:var(--red);">nejela</div>' : ''}</td>
      <td><input type="number" class="dl-km" inputmode="numeric" min="0" step="1" value="${z.km}" data-puvodni="${z.km}" ${zamceno ? 'disabled' : ''} style="width:86px; font-size:16px;" placeholder="km"></td>
      <td><input type="text" class="dl-pozn" maxlength="200" value="${dlEsc(z.pozn)}" data-puvodni="${dlEsc(z.pozn)}" ${zamceno ? 'disabled' : ''} style="width:100%; min-width:110px; font-size:15px;" placeholder="kudy / proč"></td></tr>`;
  }).join('');
  okno.firstElementChild.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:8px;">
      <div><h2 style="margin-bottom:2px;">📋 Denní list objížděk</h2><p class="modal-sub" style="margin-bottom:0;">${dlDatum(iso)} — vyplň jen trasy, které jely objížďku.</p></div>
      <button class="btn btn-ghost btn-sm" onclick="document.getElementById('denniListModal').remove()">✕</button>
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:10px;">
      <input type="date" value="${iso}" onchange="openDenniList(this.value)" style="max-width:170px;">
      <button type="button" class="btn btn-ghost btn-sm" onclick="tiskDennihoListu('${iso}', 1)">🖨️ Tisk listu na tento den</button>
      <button type="button" class="btn btn-ghost btn-sm" onclick="tiskDennihoListu('${iso}', 6)">🖨️ Na 6 jízdních dnů</button>
    </div>
    ${jede ? '' : `<p style="font-size:12.5px; color:var(--amber);">⚠ V tento den se PNS nejede (${dlEsc(dnyNejedeDuvod(iso))}). Zkontroluj datum.</p>`}
    <div style="overflow-x:auto;"><table class="data-table"><thead><tr><th>Trasa</th><th>Řidič</th><th>Km navíc</th><th>Kudy / proč</th></tr></thead><tbody>${radky}</tbody></table></div>
    <div class="modal-actions">
      <button type="button" class="btn btn-ghost" onclick="document.getElementById('denniListModal').remove()">Zavřít</button>
      <button type="button" class="btn btn-primary" onclick="ulozDenniList('${iso}')">Uložit objížďky</button>
    </div>`;
};

window.ulozDenniList = function (iso) {
  const majitel = state.role === 'owner';
  let ulozeno = 0, nelzeSmazat = 0, poradi = 0;
  document.querySelectorAll('#denniListModal tr[data-trasa]').forEach(tr => {
    const poleKm = tr.querySelector('.dl-km'), polePozn = tr.querySelector('.dl-pozn');
    if (poleKm.disabled) return;
    const km = Math.max(0, Math.round(+poleKm.value || 0)), pozn = polePozn.value.trim();
    if (String(km || '') === poleKm.dataset.puvodni && pozn === polePozn.dataset.puvodni) return;
    const trasa = tr.dataset.trasa;
    if (majitel) {
      const den = state.malaDoprava[iso] || { nakladyRidic: 0, nakladyAuto: 0, nakladyOstatni: 0 };
      const vyjimky = { ...denniVyjimky(iso) };
      const puvodni = vyjimky[trasa] || { ridic: '', objizdkaKm: 0, nejelo: false };
      vyjimky[trasa] = { ...puvodni, objizdkaKm: km, poznamkaObjizdky: pozn };
      const v = vyjimky[trasa];
      if (!v.ridic && !v.objizdkaKm && !v.nejelo && !v.kmSkutecne && !v.poznamkaObjizdky) delete vyjimky[trasa];
      state.malaDoprava[iso] = { ...den, vyjimky };
      ulozeno++;
      return;
    }
    if (!km) { if (poleKm.dataset.puvodni) nelzeSmazat++; return; }
    const jmeno = efektivniTrasaDen(trasa, iso).ridic;
    const ridic = state.ridici.find(r => r.jmeno === jmeno);
    if (!ridic) return;
    const h = dlPosledniHlaseni(iso, trasa);
    if (h && String(h.driverId) === String(ridic.id)) Object.assign(h, { km, poznamka: pozn, stav: 'nove' });
    else state.hlaseniObjizdek.unshift({ id: Date.now() + (poradi++), driverId: ridic.id, driverName: ridic.jmeno, trasa, datum: iso, km, poznamka: pozn, vytvoreno: new Date().toISOString(), stav: 'nove' });
    ulozeno++;
  });
  if (nelzeSmazat) alert('Už zapsanou objížďku může smazat jen majitel. Jiné změny se uloží.');
  if (!ulozeno) { if (!nelzeSmazat) alert('Nic jsi nezměnil(a).'); return; }
  saveState();
  document.getElementById('denniListModal').remove();
  const aktivni = document.querySelector('.nav-item.active');
  renderSection(aktivni ? aktivni.dataset.section : 'dashboard');
  alert(`Uloženo ✓ ${dlDatum(iso)}: objížďky u ${ulozeno} ${ulozeno === 1 ? 'trasy' : 'tras'}.`);
};

// ---------- tisk ----------
function dlQr(url) {
  if (typeof window.qrcode !== 'function') return `<div style="font-size:9px; word-break:break-all;">${dlEsc(url)}</div>`;
  const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make();
  return qr.createSvgTag(4, 0);
}
function denniListTiskHtml(dny) {
  const strany = dny.map(iso => {
    const radky = PNS_ROUTES.map(trasa => {
      const e = efektivniTrasaDen(trasa, iso);
      return `<tr class="${e.nejelo ? 'nejelo' : ''}"><td class="t">${trasa}</td><td>${dlEsc(e.ridic || '')}${e.zastupZa && e.ridic ? '<small>zástup</small>' : ''}${e.nejelo ? '<small>nejede</small>' : ''}</td><td></td><td></td><td></td></tr>`;
    }).join('');
    return `<section>
      <div class="hlava"><div><div class="firma">AUTODOPRAVA VONDRÁŠEK</div><h1>Denní list objížděk PNS</h1><div class="den">${dlDatum(iso)}</div>
        <p>Jel(a) jsi objížďku? Napiš <b>hůlkovým písmem</b> do svého řádku, kolik km navíc a kudy nebo proč.<br>Kdo jel normálně, nechá řádek prázdný.</p></div>
        <div class="qr">${dlQr(`${location.origin}/?objizdky=${iso}`)}<small>Vedoucí dopravy: naskenuj<br>a zapiš do systému</small></div></div>
      <table><thead><tr><th style="width:17mm;">Trasa</th><th style="width:44mm;">Řidič</th><th style="width:28mm;">Km navíc</th><th>Kudy / proč</th><th style="width:28mm;">Podpis</th></tr></thead><tbody>${radky}</tbody></table>
    </section>`;
  }).join('');
  return `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>Denní list objížděk</title><style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #111; margin: 0; }
    section { page-break-after: always; } section:last-child { page-break-after: auto; }
    .hlava { display: flex; justify-content: space-between; gap: 6mm; align-items: flex-start; margin-bottom: 4mm; }
    .firma { font-size: 10px; font-weight: 700; letter-spacing: .5px; color: #1f3a6e; }
    h1 { font-size: 20px; margin: 1mm 0; } .den { font-size: 17px; font-weight: 700; } p { font-size: 11.5px; margin: 2mm 0 0; }
    .qr { text-align: center; } .qr svg { width: 32mm; height: 32mm; } .qr small { display: block; font-size: 9px; margin-top: 1mm; }
    table { border-collapse: collapse; width: 100%; table-layout: fixed; }
    th { font-size: 11px; text-align: left; border: 1px solid #222; background: #e8ecf5; padding: 2mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    td { border: 1px solid #222; height: 13.6mm; padding: 0 2mm; font-size: 12px; vertical-align: middle; }
    td.t { font-size: 15px; font-weight: 700; } small { display: block; font-size: 9px; color: #555; }
    tr.nejelo td { background: #ddd; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  </style></head><body>${strany}</body></html>`;
}
window.tiskDennihoListu = function (od, pocet) {
  const [y, m, d] = od.split('-').map(Number);
  const dny = [];
  for (let i = 0; dny.length < pocet && i < 40; i++) {
    const iso = toISO(new Date(y, m - 1, d + i));
    if (pocet === 1 || isDrivingDay(iso)) dny.push(iso);
  }
  const f = document.createElement('iframe');
  f.id = 'denniListTisk';
  f.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0;';
  document.getElementById('denniListTisk')?.remove();
  document.body.appendChild(f);
  const doc = f.contentWindow.document;
  doc.open(); doc.write(denniListTiskHtml(dny)); doc.close();
  setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); }, 300);
};
