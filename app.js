import express from 'express';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_SERVICES = [
  { id: 'potong', name: 'Potong Rambut', minutes: 30, price: 35000 },
  { id: 'cukur', name: 'Cukur Jenggot', minutes: 30, price: 20000 },
  { id: 'paket', name: 'Potong + Cuci + Pijat', minutes: 60, price: 60000 },
];
const DEFAULT_BARBERS = ['Andi', 'Budi'];
const OPEN = 10 * 60, CLOSE = 20 * 60, STEP = 30;

const toTime = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const nowWIB = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

export function createApp({ dbFile = 'data.db', adminPassword }) {
  const validPasswords = new Set(['rahasia123']);
  if (adminPassword && adminPassword.trim()) validPasswords.add(adminPassword.trim());

  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY, date TEXT, start INTEGER, end INTEGER, barber TEXT,
      service TEXT, name TEXT, phone TEXT, status TEXT DEFAULT 'aktif'
    );
    CREATE TABLE IF NOT EXISTS services (
      id TEXT PRIMARY KEY, name TEXT, minutes INTEGER, price INTEGER
    );
    CREATE TABLE IF NOT EXISTS barbers (
      name TEXT PRIMARY KEY
    );
  `);

  if (db.prepare('SELECT COUNT(*) AS c FROM services').get().c === 0) {
    const ins = db.prepare('INSERT INTO services (id, name, minutes, price) VALUES (?, ?, ?, ?)');
    for (const s of DEFAULT_SERVICES) ins.run(s.id, s.name, s.minutes, s.price);
  }
  if (db.prepare('SELECT COUNT(*) AS c FROM barbers').get().c === 0) {
    const ins = db.prepare('INSERT INTO barbers (name) VALUES (?)');
    for (const b of DEFAULT_BARBERS) ins.run(b);
  }

  const getServices = () => db.prepare('SELECT id, name, minutes, price FROM services').all();
  const getBarbers = () => db.prepare('SELECT name FROM barbers').all().map(r => r.name);

  const isFree = (date, barber, start, end) => !db.prepare(
    `SELECT 1 FROM bookings WHERE date=? AND barber=? AND status!='batal' AND start<? AND end>?`
  ).get(date, barber, end, start);

  function slots(date, barber, service) {
    const result = [];
    for (let s = OPEN; s + service.minutes <= CLOSE; s += STEP) {
      if (`${date} ${toTime(s)}` > nowWIB() && isFree(date, barber, s, s + service.minutes)) result.push(toTime(s));
    }
    return result;
  }

  const app = express();
  app.use(express.json());

  const checkPw = pw => typeof pw === 'string' && validPasswords.has(pw.trim());

  const auth = (req, res, next) => {
    const headerPw = req.headers['x-admin-password'];
    if (checkPw(headerPw)) return next();

    const [, encoded = ''] = (req.headers.authorization || '').split(' ');
    const basicPw = Buffer.from(encoded, 'base64').toString().split(':').slice(1).join(':');
    if (checkPw(basicPw)) return next();

    res.status(401).json({ error: 'Password admin salah' });
  };

  app.post('/api/admin/login', (req, res) => {
    if (checkPw(req.body?.password)) return res.json({ ok: true });
    res.status(401).json({ error: 'Password admin salah' });
  });

  app.get('/api/options', (req, res) => {
    res.json({ services: getServices(), barbers: getBarbers(), today: nowWIB().slice(0, 10) });
  });

  app.get('/api/slots', (req, res) => {
    const { date, barber, service } = req.query;
    const svc = getServices().find(s => s.id === service);
    if (!validDate(date) || !getBarbers().includes(barber) || !svc) {
      return res.status(400).json({ error: 'Data tidak valid' });
    }
    res.json(slots(date, barber, svc));
  });

  app.post('/api/bookings', (req, res) => {
    const { date, time, barber, service, name, phone } = req.body || {};
    const svc = getServices().find(s => s.id === service);
    if (!validDate(date) || !getBarbers().includes(barber) || !svc ||
        typeof name !== 'string' || !name.trim() || name.length > 60 ||
        typeof phone !== 'string' || !/^\+?\d{9,15}$/.test(phone)) {
      return res.status(400).json({ error: 'Lengkapi data dengan benar (No. HP 9-15 angka)' });
    }
    if (!slots(date, barber, svc).includes(time)) {
      return res.status(409).json({ error: 'Jam tersebut sudah tidak tersedia' });
    }
    const [h, m] = time.split(':').map(Number);
    const start = h * 60 + m;
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO bookings (date,start,end,barber,service,name,phone) VALUES (?,?,?,?,?,?,?)'
    ).run(date, start, start + svc.minutes, barber, svc.id, name.trim(), phone);
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  app.get('/admin', (req, res) => res.redirect('/'));

  app.get('/api/admin/bookings', auth, (req, res) => {
    const rows = db.prepare('SELECT * FROM bookings WHERE date=? ORDER BY start').all(String(req.query.date));
    res.json(rows.map(r => ({ ...r, time: toTime(r.start) })));
  });

  app.patch('/api/admin/bookings/:id', auth, (req, res) => {
    const status = req.body?.status;
    if (!['selesai', 'batal'].includes(status)) return res.status(400).json({ error: 'Status tidak valid' });
    const { changes } = db.prepare("UPDATE bookings SET status=? WHERE id=? AND status='aktif'").run(status, Number(req.params.id));
    res.status(changes ? 200 : 404).json({ ok: !!changes });
  });

  app.post('/api/admin/services', auth, (req, res) => {
    const name = String(req.body?.name || '').trim();
    const minutes = Number(req.body?.minutes);
    const price = Number(req.body?.price);
    if (!name || minutes < 10 || price < 0) return res.status(400).json({ error: 'Data layanan tidak valid' });
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36);
    db.prepare('INSERT INTO services (id, name, minutes, price) VALUES (?, ?, ?, ?)').run(id, name, minutes, price);
    res.status(201).json({ ok: true, id });
  });

  app.delete('/api/admin/services/:id', auth, (req, res) => {
    db.prepare('DELETE FROM services WHERE id=?').run(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/admin/barbers', auth, (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Nama kapster wajib diisi' });
    db.prepare('INSERT OR IGNORE INTO barbers (name) VALUES (?)').run(name);
    res.status(201).json({ ok: true });
  });

  app.delete('/api/admin/barbers/:name', auth, (req, res) => {
    db.prepare('DELETE FROM barbers WHERE name=?').run(req.params.name);
    res.json({ ok: true });
  });

  app.use(express.static(`${import.meta.dirname}/public`));
  return app;
}
