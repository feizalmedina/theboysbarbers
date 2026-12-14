import { createApp } from './app.js';

const { ADMIN_PASSWORD, PORT = 3000 } = process.env;
if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD belum diisi, halaman admin terkunci.');
createApp({ adminPassword: ADMIN_PASSWORD }).listen(PORT, error => {
  if (error) throw error;
  console.log(`Buka http://localhost:${PORT}`);
});