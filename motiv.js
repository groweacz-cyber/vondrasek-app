/* Přepínač vzhledu: světlý (výchozí) / tmavý (původní). Volba se pamatuje v tomhle zařízení.
   Načítá se v <head>, ať stránka při otevření neproblikne druhým vzhledem. */
(function () {
  const KLIC = 'vnd_vzhled';
  const cti = () => { try { return localStorage.getItem(KLIC) === 'tmavy' ? 'tmavy' : 'svetly'; } catch { return 'svetly'; } };
  let vzhled = cti();

  function pouzij() {
    document.getElementById('vzhledCss').setAttribute('href', vzhled === 'tmavy' ? 'styles-tmavy.css' : 'styles.css');
    document.querySelector('meta[name="theme-color"]').setAttribute('content', vzhled === 'tmavy' ? '#0A0A0F' : '#FFFFFF');
    const tlacitko = document.getElementById('vzhledBtn');
    if (tlacitko) tlacitko.textContent = vzhled === 'tmavy' ? '☀️ Světlý vzhled' : '🌙 Tmavý vzhled';
  }
  pouzij();

  document.addEventListener('DOMContentLoaded', () => {
    pouzij();
    document.getElementById('vzhledBtn')?.addEventListener('click', () => {
      vzhled = vzhled === 'tmavy' ? 'svetly' : 'tmavy';
      try { localStorage.setItem(KLIC, vzhled); } catch { /* bez úložiště platí jen do zavření */ }
      pouzij();
    });
  });
})();
