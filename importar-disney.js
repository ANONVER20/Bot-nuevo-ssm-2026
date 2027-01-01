'use strict';
// Importación única de inventario Disney. Ejecutar en Railway desde la carpeta del proyecto.
// Coloca disney_stock_privado.json dentro de DATA_DIR (volumen persistente), nunca en GitHub.
const fs = require('fs');
const path = require('path');

function resolveDataDir() {
  const candidates = [process.env.RAILWAY_VOLUME_MOUNT_PATH, '/app/data', path.join(__dirname, 'data')].filter(Boolean);
  for (const dir of candidates) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); return dir; } catch {}
  }
  throw new Error('No se encontró una carpeta de datos escribible.');
}

const dataDir = resolveDataDir();
const source = path.join(dataDir, 'disney_stock_privado.json');
const dbFile = path.join(dataDir, 'db.json');
if (!fs.existsSync(source)) throw new Error(`No encuentro el archivo privado: ${source}`);
const incoming = JSON.parse(fs.readFileSync(source, 'utf8'));
if (incoming.producto !== 'disneyprivado1mes' || !Array.isArray(incoming.stock)) throw new Error('Formato de inventario inválido.');
if (incoming.stock.length !== 161) throw new Error(`Se esperaban 161 perfiles; encontré ${incoming.stock.length}.`);

let db = {};
if (fs.existsSync(dbFile)) db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
if (!db.stock || typeof db.stock !== 'object') db.stock = {};
if (!db.precios || typeof db.precios !== 'object') db.precios = {};
const product = incoming.producto;
const current = Array.isArray(db.stock[product]) ? db.stock[product] : [];
const existing = new Set(current);
const fresh = incoming.stock.filter(item => !existing.has(item));
db.stock[product] = current.concat(fresh);
if (!Number.isFinite(Number(db.precios[product]))) db.precios[product] = 0;
const tmp = `${dbFile}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
fs.renameSync(tmp, dbFile);
console.log(`Importación terminada: ${fresh.length} perfiles nuevos; ${db.stock[product].length} perfiles totales en ${product}.`);
console.log(`Precio actual: ${db.precios[product]} (configúralo con .setprecio ${product} MONTO).`);
