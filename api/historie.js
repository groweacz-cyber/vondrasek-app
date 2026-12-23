// GET /api/historie?pred=<číslo>&kdo=<subject>&coll=<kolekce>  (jen majitel) — historie změn od nejnovější, po 50
const { db } = require('./_lib/db');
const { vyzadujRelaci } = require('./_lib/auth');

const STRANKA = 50;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Metoda není povolená.' });
  try {
    const q = await db();
    const rel = await vyzadujRelaci(req, res, q);
    if (!rel) return;
    if (rel.role !== 'owner') return res.status(403).json({ error: 'Historii změn vidí jen majitel.' });
    const dotaz = req.query || {};
    const pred = Math.max(0, parseInt(dotaz.pred, 10) || 0);
    const rows = await q(
      `SELECT n, at, subject, name, coll, rec_id, action, context, changes, total FROM vnd_history
       WHERE ($1::bigint = 0 OR n < $1::bigint) AND ($2::text = '' OR subject = $2::text) AND ($3::text = '' OR coll = $3::text)
       ORDER BY n DESC LIMIT ${STRANKA + 1}`,
      [pred, String(dotaz.kdo || ''), String(dotaz.coll || '')]);
    const autori = await q('SELECT subject, max(name) AS name FROM vnd_history GROUP BY subject ORDER BY 2', []);
    return res.status(200).json({
      zaznamy: rows.slice(0, STRANKA).map(r => ({ n: Number(r.n), kdy: r.at, kdo: r.name, coll: r.coll, klic: ['malaDoprava', 'pnsRouteConfig', 'eonDny'].includes(r.coll) ? r.rec_id : '', akce: r.action, kontext: r.context, zmeny: r.changes, celkem: r.total })),
      dalsi: rows.length > STRANKA,
      autori
    });
  } catch (e) {
    console.error('historie:', e);
    return res.status(500).json({ error: 'Historii se nepodařilo načíst.' });
  }
};
