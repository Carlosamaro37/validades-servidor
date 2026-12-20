/* Copia de seguranca: a base de dados (com a API do SQLite, segura com o WAL
   ligado) e a pasta das fotos. Correr com: node backup.js /destino          */
const fs = require('fs'), path = require('path');
const { db, DIR, FOTOS } = require('./db');

const destino = process.argv[2] || path.join(DIR, 'copias');
const carimbo = new Date().toISOString().slice(0, 10);
const pasta = path.join(destino, carimbo);
fs.mkdirSync(path.join(pasta, 'fotos'), { recursive: true });

db.backup(path.join(pasta, 'validades.db')).then(() => {
  for (const f of fs.readdirSync(FOTOS))
    fs.copyFileSync(path.join(FOTOS, f), path.join(pasta, 'fotos', f));
  const n = fs.readdirSync(path.join(pasta, 'fotos')).length;
  console.log(`copia em ${pasta} — base de dados + ${n} fotos`);
  process.exit(0);
}).catch(e => { console.error('a copia falhou:', e.message); process.exit(1); });
