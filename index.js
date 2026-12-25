process.on('uncaughtException', (err) => {
    console.error('❌ ERROR NO CAPTURADO:', err);
});

process.on('unhandledRejection', (reason) => {
    console.error('❌ PROMESA RECHAZADA:', reason);
});

const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    Browsers,
    fetchLatestWaWebVersion,
    downloadContentFromMessage
} = require('@whiskeysockets/baileys');

const express = require('express');
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');
const ytSearch = require('yt-search');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

// ======================================================
// CONFIGURACIÓN (CON RESPALDO SI FALLA EL VOLUMEN)
// ======================================================

function resolveDataDir() {
    const candidates = [
        process.env.RAILWAY_VOLUME_MOUNT_PATH,
        '/app/data',
        path.join(__dirname, 'data')
    ].filter(Boolean);

    for (const dir of candidates) {
        try {
            fs.mkdirSync(dir, { recursive: true });
            const testFile = path.join(dir, '.write_test');
            fs.writeFileSync(testFile, 'ok');
            fs.unlinkSync(testFile);
            return dir;
        } catch (err) {
            console.warn(`⚠️ No se pudo usar ${dir}:`, err.message);
        }
    }
    return path.join(__dirname, 'data');
}

const DATA_DIR = resolveDataDir();
const AUTH_DIR = path.join(DATA_DIR, 'sesion_tienda_v3');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const TMP_MEDIA_DIR = path.join(DATA_DIR, 'tmp_media');

function normalizarNumeroAdmin(raw) {
    if (!raw) return '';
    const digits = String(raw).replace(/\D/g, '');
    if (!digits) return '';
    return `${digits}@s.whatsapp.net`;
}

const ADMIN_JID = normalizarNumeroAdmin(process.env.ADMIN_JID || process.env.ADMIN_NUMBER || '');

// Propietarios autorizados para gestionar el inventario en chat privado.
// Se conserva también el ADMIN_JID configurado en Railway o en la base de datos.
const ADMIN_NUMEROS_AUTORIZADOS = [
    '522941575105',
    '522949413486'
].map(n => n.replace(/\\D/g, '').slice(-10));

console.log('');
console.log('========================================');
console.log('🤖 BOT TIENDA SAMANTHA LA HACKER');
console.log('========================================');
console.log('📁 DATA_DIR:', DATA_DIR);
console.log('🔐 AUTH_DIR:', AUTH_DIR);
console.log('🗄️ DB_FILE:', DB_FILE);
console.log('👑 ADMIN_JID:', ADMIN_JID || '(no configurado - usa .setadmin en privado)');
console.log('========================================');
console.log('');

// ======================================================
// EXPRESS
// ======================================================

let qrImage = '';
let botStatus = 'iniciando';
let lastError = '';

const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
    if (qrImage) {
        res.send(`
<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="refresh" content="10">
    <title>Bot Tienda Samantha</title>
    <style>
        * { box-sizing: border-box; }
        body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: Arial, Helvetica, sans-serif; background: linear-gradient(135deg, #111827, #1f2937); color: #111827; }
        .card { width: 90%; max-width: 450px; background: white; padding: 30px; border-radius: 20px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.35); }
        h1 { margin-top: 0; font-size: 25px; }
        img { width: 280px; height: 280px; max-width: 100%; margin: 15px 0; border-radius: 10px; }
        .success { color: #16a34a; font-weight: bold; }
        .info { color: #666; font-size: 14px; }
    </style>
</head>
<body>
    <div class="card">
        <h1>📱 Vincular Bot WhatsApp</h1>
        <p>Escanea este código QR desde WhatsApp.</p>
        <img src="${qrImage}" alt="Código QR de WhatsApp">
        <p class="success">🟢 QR generado correctamente</p>
        <p class="info">El código se actualiza automáticamente.</p>
        <p class="info">Bot Tienda Samantha Online 24/7 🚀</p>
    </div>
</body>
</html>
        `);
    } else {
        res.send(`
<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="refresh" content="5">
    <title>Bot Tienda Samantha</title>
</head>
<body style="margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; font-family:Arial, sans-serif; background:#f4f4f9; text-align:center;">
    <div>
        <h1>🤖 Bot Tienda Samantha Online 24/7 🚀</h1>
        <p><b>Estado:</b> ${botStatus}</p>
        ${lastError ? `<p style="color:#dc2626;font-size:13px;"><b>Detalle:</b> ${lastError}</p>` : ''}
        <p>El QR aparecerá automáticamente.</p>
        <p>🔄 Recargando...</p>
    </div>
</body>
</html>
        `);
    }
});

app.get('/health', (req, res) => {
    res.json({
        ok: true,
        bot: 'Tienda Samantha',
        status: botStatus,
        qr: !!qrImage,
        lastError,
        dataDir: DATA_DIR,
        adminConfigured: Boolean(ADMIN_JID),
        time: new Date().toISOString()
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 Servidor Express activo en 0.0.0.0:${PORT}`);
});

// ======================================================
// BASE DE DATOS (ESCRITURA ATÓMICA + SANEAMIENTO)
// ======================================================

function sanitizeRecordatorios(rawMap) {
    const clean = {};
    if (!rawMap || typeof rawMap !== 'object') return clean;
    for (const [key, val] of Object.entries(rawMap)) {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
            clean[key] = val;
        }
    }
    return clean;
}

function fechaTienda(iso) {
    return new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: 'long', year: 'numeric' }).format(new Date(iso));
}
function sumarMeses(fecha, meses) {
    const d = new Date(fecha);
    const dia = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + meses);
    const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(dia, ultimo));
    return d;
}

function defaultDB() {
    return {
        configProductos: {},
        saldos: {},
        stock: {},
        precios: {},
        pago: '',
        ventas: [],
        grupos: {},
        textos: {},
        comandosCustom: {},
        recordatorios: {},
        adminJid: ADMIN_JID
    };
}

function loadDB() {
    const base = defaultDB();
    if (!fs.existsSync(DB_FILE)) {
        saveDB(base);
        return base;
    }
    try {
        const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
        const recordatorios = sanitizeRecordatorios(data?.recordatorios);
        const dbLimpias = {
            ...base,
            ...(data && typeof data === 'object' ? data : {}),
            saldos: data?.saldos && typeof data.saldos === 'object' ? data.saldos : {},
            configProductos: data?.configProductos && typeof data.configProductos === 'object' ? data.configProductos : {},
            stock: data?.stock && typeof data.stock === 'object' ? data.stock : {},
            precios: data?.precios && typeof data.precios === 'object' ? data.precios : {},
            ventas: Array.isArray(data?.ventas) ? data.ventas : [],
            grupos: data?.grupos && typeof data.grupos === 'object' ? data.grupos : {},
            textos: data?.textos && typeof data.textos === 'object' ? data.textos : {},
            comandosCustom: data?.comandosCustom && typeof data.comandosCustom === 'object' ? data.comandosCustom : {},
            recordatorios,
            adminJid: ADMIN_JID || data?.adminJid || ''
        };
        if (data?.recordatorios && Object.keys(data.recordatorios).length !== Object.keys(recordatorios).length) {
            saveDB(dbLimpias);
        }
        return dbLimpias;
    } catch (error) {
        console.error('❌ ERROR LEYENDO db.json:', error);
        return base;
    }
}

function saveDB(data) {
    try {
        const payload = {
            ...data,
            recordatorios: sanitizeRecordatorios(data?.recordatorios)
        };
        const tmpFile = `${DB_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2));
        fs.renameSync(tmpFile, DB_FILE);
    } catch (error) {
        console.error('❌ ERROR GUARDANDO db.json:', error);
    }
}

let reconnectTimer = null;
let botStarting = false;
const reportesPendientes = new Map();
const groupMetaCache = new Map();

function scheduleReconnect(delay = 5000) {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        startBot();
    }, delay);
}

function obtenerNumeroBase(jid) {
    if (!jid) return '';
    const num = String(jid).split('@')[0].split(':')[0].replace(/\\D/g, '');
    return num.length >= 10 ? num.slice(-10) : num;
}

function obtenerJidsAlternosMensaje(messageKey, senderActual) {
    const posibles = [
        senderActual,
        messageKey?.participant,
        messageKey?.participantAlt,
        messageKey?.remoteJid,
        messageKey?.remoteJidAlt,
        messageKey?.senderPn
    ];
    return [...new Set(posibles.filter(Boolean))];
}

function sanitizarNombreComando(raw) {
    if (!raw) return '';
    return String(raw)
        .toLowerCase()
        .trim()
        .replace(/^\.+/, '')
        .replace(/[^a-z0-9_-]/g, '');
}

function limpiarArchivoSeguro(filePath) {
    try {
        if (filePath && fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
    } catch (_) {}
}

const COMANDOS_RESERVADOS = new Set([
    'ayuda', 'comandos', 'soporte', 'versaldo', 'verbalance', 'historial', 'compras',
    'expulsar', 'kick', 'promocion', 'oferta', 'todo', 'todos', 'welcome', 'bye',
    'setwelcome', 'setbye', 'menu', 'tienda', 'saldo', 'stock', 'pago', 'setpago',
    'ventas', 'abrir', 'cerrar', 'comprar', 'addsaldo', 'removesaldo', 'addstock',
    'delstock', 'setprecio', 'crearcmd', 'setcmd', 'editcmd', 'delcmd', 'borrarcomando',
    'cmds', 'listacmd', 'reporte', 'cancelar', 'setadmin', 'musica', 'video',
    'recordatorio', 'recordatorios', 'delproducto', 'renombrar', 'setduracion', 'setaviso',
    'verstock', 'editarunidad', 'eliminarunidad'
]);

async function getWaVersionWithTimeout(ms = 8000) {
    const fallback = [2, 3000, 1015901307];
    try {
        const result = await Promise.race([
            fetchLatestWaWebVersion(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout fetchLatestWaWebVersion')), ms))
        ]);
        if (result?.version) return result;
    } catch (err) {
        console.warn('⚠️ Usando versión WA Web de respaldo:', err.message);
    }
    return { version: fallback, isLatest: false };
}

// ======================================================
// INICIAR BOT
// ======================================================

async function startBot() {
    if (botStarting) return;
    botStarting = true;
    botStatus = 'conectando con WhatsApp...';

    try {
        console.log('\n========================================');
        console.log('🚀 INICIANDO BAILEYS');
        console.log('========================================');

        fs.mkdirSync(AUTH_DIR, { recursive: true });
        fs.mkdirSync(TMP_MEDIA_DIR, { recursive: true });

        const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
        const { version, isLatest } = await getWaVersionWithTimeout();
        console.log('📱 Versión WA Web:', version.join('.'), '| isLatest:', isLatest);

        const sock = makeWASocket({
            version,
            logger: pino({ level: 'warn' }),
            auth: state,
            printQRInTerminal: false,
            browser: Browsers.ubuntu('Chrome'),
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 30000,
            markOnlineOnConnect: false
        });

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr) {
                console.log('📱 QR RECIBIDO DE WHATSAPP — generando imagen...');
                try {
                    qrImage = await QRCode.toDataURL(qr);
                    botStatus = 'esperando escaneo de QR';
                    lastError = '';
                    console.log('✅ QR listo en la URL pública.');
                } catch (error) {
                    lastError = `Error QR: ${error.message}`;
                    console.error('❌ ERROR GENERANDO QR:', error);
                }
            }

            if (connection === 'close') {
                qrImage = '';
                const error = lastDisconnect?.error;
                const statusCode = error?.output?.statusCode;
                lastError = `Desconectado (${statusCode || 'sin código'}): ${error?.message || ''}`;
                console.error('❌ CONEXIÓN CERRADA:', statusCode, error?.message || '');

                const shouldResetAuth = [
                    DisconnectReason.loggedOut,
                    401,
                    403,
                    405,
                    440
                ].includes(statusCode);

                if (shouldResetAuth) {
                    console.log('🗑️ Limpiando credenciales para forzar QR nuevo...');
                    try {
                        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
                    } catch (err) {
                        console.error('❌ ERROR ELIMINANDO AUTH:', err);
                    }
                    botStatus = 'sesión limpiada, generando QR nuevo...';
                } else {
                    botStatus = 'reconectando en 5s...';
                }

                botStarting = false;
                scheduleReconnect(5000);
                return;
            }

            if (connection === 'open') {
                console.log('✅ WHATSAPP CONECTADO CORRECTAMENTE');
                qrImage = '';
                lastError = '';
                botStatus = 'conectado y en línea';
                botStarting = false;

                if (global.renovacionInterval) clearInterval(global.renovacionInterval);
                const revisarRenovaciones = async () => {
                    if (global.renovacionEnCurso) return;
                    global.renovacionEnCurso = true;
                    try {
                        const ahora = Date.now();
                        const pendientes = loadDB().ventas.filter(v => v.avisoEn && !v.avisoEnviado && !v.avisoCancelado && Date.parse(v.avisoEn) <= ahora);
                        for (const v of pendientes) {
                            try {
                                await sock.sendMessage(v.comprador, { text: `⏰ *AVISO DE RENOVACIÓN*\n\n📦 ${v.producto.toUpperCase()}\n📅 Vence: ${fechaTienda(v.venceEn)}\n\nSi deseas renovar, contacta a la tienda.` });
                                const actual = loadDB();
                                const venta = actual.ventas.find(x => x.idVenta === v.idVenta);
                                if (venta) { venta.avisoEnviado = true; saveDB(actual); }
                            } catch (e) { console.error('Error aviso renovación:', e.message); }
                        }
                    } catch (e) { console.error('Error revisando renovaciones:', e.message); }
                    finally { global.renovacionEnCurso = false; }
                };
                void revisarRenovaciones();
                global.renovacionInterval = setInterval(revisarRenovaciones, 60000);
                if (global.recordatoriosInterval) clearInterval(global.recordatoriosInterval);
                global.recordatoriosInterval = setInterval(async () => {
                    try {
                        const now = new Date();
                        const fechaMx = new Intl.DateTimeFormat('en-CA', {
                            timeZone: 'America/Mexico_City',
                            year: 'numeric',
                            month: '2-digit',
                            day: '2-digit'
                        }).format(now);
                        const horaMx = new Intl.DateTimeFormat('es-MX', {
                            timeZone: 'America/Mexico_City',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false
                        }).format(now);

                        const dbRec = loadDB();
                        const recs = sanitizeRecordatorios(dbRec.recordatorios);
                        let huboCambios = false;

                        for (const [id, r] of Object.entries(recs)) {
                            if (!r || typeof r !== 'object') {
                                delete dbRec.recordatorios[id];
                                huboCambios = true;
                                continue;
                            }
                            if (r.activo === false) continue;
                            if (r.hora !== horaMx) continue;
                            if (r.ultimoEnvioFecha === fechaMx) continue;
                            if (!r.destino) continue;

                            const mediaPath = r.mediaFile ? path.join(DATA_DIR, r.mediaFile) : null;
                            if (r.mediaType === 'image' && mediaPath && fs.existsSync(mediaPath)) {
                                await sock.sendMessage(r.destino, {
                                    image: fs.readFileSync(mediaPath),
                                    caption: r.texto || ''
                                });
                            } else if (r.mediaType === 'video' && mediaPath && fs.existsSync(mediaPath)) {
                                await sock.sendMessage(r.destino, {
                                    video: fs.readFileSync(mediaPath),
                                    mimetype: 'video/mp4',
                                    caption: r.texto || ''
                                });
                            } else {
                                await sock.sendMessage(r.destino, { text: r.texto || `⏰ Recordatorio: ${id}` });
                            }

                            r.ultimoEnvioFecha = fechaMx;
                            huboCambios = true;
                        }

                        if (huboCambios) {
                            dbRec.recordatorios = recs;
                            saveDB(dbRec);
                        }
                    } catch (errRec) {
                        console.error('❌ Error enviando recordatorio automático:', errRec);
                    }
                }, 20000);
            }
        });

        // ==================================================
        // SISTEMA DE BIENVENIDAS Y DESPEDIDAS
        // ==================================================
        sock.ev.on('group-participants.update', async (update) => {
            try {
                const { id, participants, action } = update;
                const db = loadDB();
                if (!db.grupos || !db.grupos[id]) return;
                const config = db.grupos[id];

                for (const participant of participants) {
                    if (action === 'add' && config.welcome) {
                        const text = (config.welcomeMsg || '¡Bienvenido(a) al grupo @usuario!').replace(/@usuario/gi, `@${participant.split('@')[0]}`);
                        const imgPath = path.join(DATA_DIR, `welcome_${id.split('@')[0]}.jpg`);
                        if (fs.existsSync(imgPath)) {
                            await sock.sendMessage(id, { image: fs.readFileSync(imgPath), caption: text, mentions: [participant] });
                        } else {
                            await sock.sendMessage(id, { text, mentions: [participant] });
                        }
                    }

                    if (action === 'remove' && config.bye) {
                        const text = (config.byeMsg || '¡Adiós @usuario, te extrañaremos!').replace(/@usuario/gi, `@${participant.split('@')[0]}`);
                        const imgPath = path.join(DATA_DIR, `bye_${id.split('@')[0]}.jpg`);
                        if (fs.existsSync(imgPath)) {
                            await sock.sendMessage(id, { image: fs.readFileSync(imgPath), caption: text, mentions: [participant] });
                        } else {
                            await sock.sendMessage(id, { text, mentions: [participant] });
                        }
                    }
                }
            } catch (e) {
                console.error('❌ Error enviando Bienvenida/Despedida:', e);
            }
        });

        // ==================================================
        // LECTURA DE MENSAJES
        // ==================================================
        sock.ev.on('messages.upsert', async ({ messages, type }) => {
            try {
                if (type !== 'notify') return;
                const m = messages[0];
                if (!m || !m.message || m.key.fromMe) return;

                const from = m.key.remoteJid;
                if (!from) return;

                const isGroup = from.endsWith('@g.us');
                const sender = isGroup ? m.key.participant : from;
                if (!sender) return;

                const bodyRaw =
                    m.message.conversation ||
                    m.message.extendedTextMessage?.text ||
                    m.message.imageMessage?.caption ||
                    m.message.videoMessage?.caption ||
                    '';
                const body = bodyRaw.trim();
                if (!body) return;

                console.log('📩 MSG:', { isGroup, from, sender, body });

                const db = loadDB();
                const reporteKey = obtenerNumeroBase(sender) || sender;

                async function getCachedGroupMetadata(jid) {
                    const cached = groupMetaCache.get(jid);
                    if (cached && Date.now() - cached.ts < 15000) return cached.data;
                    const meta = await sock.groupMetadata(jid);
                    groupMetaCache.set(jid, { ts: Date.now(), data: meta });
                    return meta;
                }

                function esOwnerPrivado() {
                    if (isGroup) return false;

                    const numerosDelMensaje = obtenerJidsAlternosMensaje(m.key, sender)
                        .map(obtenerNumeroBase)
                        .filter(Boolean);

                    const administradoresConfigurados = [
                        ...ADMIN_NUMEROS_AUTORIZADOS,
                        obtenerNumeroBase(ADMIN_JID),
                        obtenerNumeroBase(db.adminJid)
                    ].filter(Boolean);

                    // No se concede acceso por defecto si falta la configuración.
                    return numerosDelMensaje.some(numero =>
                        administradoresConfigurados.includes(numero)
                    );
                }

                async function isAdmin() {
                    if (!isGroup) return esOwnerPrivado();
                    try {
                        const metadata = await getCachedGroupMetadata(from);
                        const senderBase = obtenerNumeroBase(sender);
                        const participant = metadata.participants.find(p => obtenerNumeroBase(p.id) === senderBase);
                        const isGroupAdmin = Boolean(participant && (participant.admin === 'admin' || participant.admin === 'superadmin'));
                        const adminRef = ADMIN_JID || db.adminJid;
                        const isBotOwner = Boolean(adminRef && obtenerNumeroBase(sender) === obtenerNumeroBase(adminRef));
                        return isGroupAdmin || isBotOwner;
                    } catch (_) {
                        return false;
                    }
                }

                async function descargarImagen(msgObj) {
                    const mediaMessage =
                        msgObj.message?.imageMessage ||
                        msgObj.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage ||
                        null;
                    if (!mediaMessage) return null;
                    const stream = await downloadContentFromMessage(mediaMessage, 'image');
                    let buffer = Buffer.from([]);
                    for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
                    return buffer;
                }

                async function descargarMedia(msgObj) {
                    const quoted = msgObj.message?.extendedTextMessage?.contextInfo?.quotedMessage;
                    const imgMsg = msgObj.message?.imageMessage || quoted?.imageMessage || null;
                    const vidMsg = msgObj.message?.videoMessage || quoted?.videoMessage || null;

                    if (imgMsg) {
                        const stream = await downloadContentFromMessage(imgMsg, 'image');
                        let buffer = Buffer.from([]);
                        for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
                        return { tipo: 'image', buffer, ext: 'jpg' };
                    }
                    if (vidMsg) {
                        const stream = await downloadContentFromMessage(vidMsg, 'video');
                        let buffer = Buffer.from([]);
                        for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
                        return { tipo: 'video', buffer, ext: 'mp4' };
                    }
                    return null;
                }

                // --------------------------------------------------
                // FLUJO CONVERSACIONAL DE .reporte (SOLO EN PRIVADO)
                // --------------------------------------------------
                const reporteActual = reportesPendientes.get(reporteKey);
                if (reporteActual && !isGroup && !body.startsWith('.')) {
                    const texto = body.trim();
                    const limpio = texto.toLowerCase().replace(/[.!¡?¿]/g, '').trim();

                    if (limpio === 'cancelar') {
                        reportesPendientes.delete(reporteKey);
                        await sock.sendMessage(from, { text: '❌ Reporte cancelado.' }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'plataforma') {
                        reporteActual.plataforma = texto;
                        reporteActual.paso = 'fechaCompra';
                        reportesPendientes.set(reporteKey, reporteActual);
                        await sock.sendMessage(from, {
                            text: '📅 *Paso 2 de 7:* ¿Cuál fue la *fecha de compra*?\n(Ejemplo: `15/12/2026`)'
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'fechaCompra') {
                        reporteActual.fechaCompra = texto;
                        reporteActual.paso = 'fechaFalla';
                        reportesPendientes.set(reporteKey, reporteActual);
                        await sock.sendMessage(from, {
                            text: '⚠️ *Paso 3 de 7:* ¿Cuál fue la *fecha de falla*?\n(Ejemplo: `22/12/2026`)'
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'fechaFalla') {
                        reporteActual.fechaFalla = texto;
                        reporteActual.paso = 'correo';
                        reportesPendientes.set(reporteKey, reporteActual);
                        await sock.sendMessage(from, {
                            text: '✉️ *Paso 4 de 7:* Escribe el *correo* de la cuenta que falla:'
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'correo') {
                        reporteActual.correo = texto;
                        reporteActual.paso = 'contrasena';
                        reportesPendientes.set(reporteKey, reporteActual);
                        await sock.sendMessage(from, {
                            text: '🔑 *Paso 5 de 7:* Escribe la *contraseña* de la cuenta que falla:'
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'contrasena') {
                        reporteActual.contrasena = texto;
                        reporteActual.paso = 'whatsappContacto';
                        reportesPendientes.set(reporteKey, reporteActual);
                        await sock.sendMessage(from, {
                            text: '📱 *Paso 6 de 7:* Escribe tu *WhatsApp de contacto* (con lada):\n(Ejemplo: `522871234567`)'
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'whatsappContacto') {
                        reporteActual.whatsappContacto = texto;
                        reporteActual.paso = 'falla';
                        reportesPendientes.set(reporteKey, reporteActual);
                        await sock.sendMessage(from, {
                            text: '🛠️ *Paso 7 de 7:* Describe brevemente *qué falla tiene* la cuenta:'
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'falla') {
                        reporteActual.falla = texto;
                        reporteActual.paso = 'confirmar';
                        reportesPendientes.set(reporteKey, reporteActual);

                        await sock.sendMessage(from, {
                            text:
                                `📋 *Confirma los datos de tu reporte:*\n\n` +
                                `• *Plataforma:* ${reporteActual.plataforma}\n` +
                                `• *Fecha de compra:* ${reporteActual.fechaCompra}\n` +
                                `• *Fecha de falla:* ${reporteActual.fechaFalla}\n` +
                                `• *Correo:* ${reporteActual.correo}\n` +
                                `• *Contraseña:* ${reporteActual.contrasena}\n` +
                                `• *WhatsApp contacto:* ${reporteActual.whatsappContacto}\n` +
                                `• *Falla:* ${reporteActual.falla}\n\n` +
                                `Responde *SI* para enviar a soporte o *NO* / *CANCELAR* para anular.`
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'confirmar') {
                        if (['si', 'sí', 'confirmar', 'ok', 'va'].includes(limpio)) {
                            const rawAdmin = ADMIN_JID || db.adminJid || '';
                            const digits = String(rawAdmin).replace(/\D/g, '');
                            const clienteNum = String(sender).split('@')[0].replace(/\D/g, '');
                            const contactoDigits = String(reporteActual.whatsappContacto || '').replace(/\D/g, '') || clienteNum;
                            const fechaMx = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' });

                            if (!digits) {
                                reportesPendientes.delete(reporteKey);
                                await sock.sendMessage(from, {
                                    text: '⚠️ Falta configurar ADMIN_NUMBER en Railway o usar *.setadmin <numero>* en privado.'
                                }, { quoted: m });
                                return;
                            }

                            const msgAdmin =
                                `🚨 *NUEVO REPORTE DE REPOSICIÓN*\n\n` +
                                `👤 Cliente: wa.me/${clienteNum}\n` +
                                `📱 WhatsApp contacto: ${reporteActual.whatsappContacto} (wa.me/${contactoDigits})\n` +
                                `📍 Origen: ${reporteActual.origenGrupo ? `Grupo (${reporteActual.origenGrupo})` : 'Chat privado'}\n` +
                                `📺 Plataforma: ${reporteActual.plataforma}\n` +
                                `📅 Fecha de compra: ${reporteActual.fechaCompra}\n` +
                                `⚠️ Fecha de falla: ${reporteActual.fechaFalla}\n` +
                                `✉️ Correo: ${reporteActual.correo}\n` +
                                `🔑 Contraseña: ${reporteActual.contrasena}\n` +
                                `🛠️ Falla: ${reporteActual.falla}\n` +
                                `🕒 Enviado: ${fechaMx}`;

                            let destinos = [];
                            if (db.adminJid && String(db.adminJid).endsWith('@lid')) {
                                destinos.push(String(db.adminJid));
                            }

                            try {
                                if (typeof sock.onWhatsApp === 'function') {
                                    const res = await sock.onWhatsApp(digits);
                                    const info = Array.isArray(res) ? res[0] : null;
                                    console.log('🔎 onWhatsApp admin:', JSON.stringify(info));
                                    if (info?.lid) destinos.push(info.lid);
                                    if (info?.jid) destinos.push(info.jid);
                                }
                            } catch (errCheck) {
                                console.warn('⚠️ Error en onWhatsApp:', errCheck?.message);
                            }

                            destinos.push(`${digits}@s.whatsapp.net`);
                            if (digits.startsWith('521')) destinos.push(`52${digits.slice(3)}@s.whatsapp.net`);
                            if (digits.startsWith('52') && !digits.startsWith('521')) destinos.push(`521${digits.slice(2)}@s.whatsapp.net`);
                            destinos = Array.from(new Set(destinos.filter(Boolean)));

                            let enviado = false;
                            let destinoExitoso = '';
                            let ultimoError = null;

                            for (const destino of destinos) {
                                try {
                                    console.log('📤 Intentando enviar reporte a:', destino);
                                    await sock.sendMessage(destino, { text: msgAdmin });
                                    console.log('✅ Reporte enviado correctamente a:', destino);
                                    enviado = true;
                                    destinoExitoso = destino;
                                    break;
                                } catch (errIntento) {
                                    ultimoError = errIntento;
                                    console.warn(`⚠️ Falló envío a ${destino}:`, errIntento?.data || errIntento?.output?.statusCode || errIntento?.message);
                                }
                            }

                            if (enviado) {
                                if (destinoExitoso && db.adminJid !== destinoExitoso) {
                                    db.adminJid = destinoExitoso;
                                    saveDB(db);
                                }
                                reportesPendientes.delete(reporteKey);
                                await sock.sendMessage(from, {
                                    text: '✅ Datos confirmados y enviados a soporte por privado. En breve te ayudan con tu reposición.'
                                }, { quoted: m });
                            } else {
                                const code = ultimoError?.data || ultimoError?.output?.statusCode || ultimoError?.message || '400';
                                console.error('❌ ERROR ENVIO ADMIN:', code, ultimoError);
                                await sock.sendMessage(from, {
                                    text: `⚠️ No pude enviar el reporte al admin (${code}). Revisa los logs de Railway.`
                                }, { quoted: m });
                            }
                            return;
                        }

                        if (['no', 'cancelar'].includes(limpio)) {
                            reportesPendientes.delete(reporteKey);
                            await sock.sendMessage(from, { text: '❌ Reporte cancelado.' }, { quoted: m });
                            return;
                        }

                        await sock.sendMessage(from, { text: 'Responde *SI* para confirmar el envío o *CANCELAR*.' }, { quoted: m });
                        return;
                    }
                }

                if (!body.startsWith('.')) return;

                const args = body.slice(1).trim().split(/\s+/);
                const command = (args.shift() || '').toLowerCase();
                if (!command) return;

                if (isGroup) {
                    try {
                        await getCachedGroupMetadata(from);
                    } catch (e) {
                        console.warn('⚠️ No se pudo leer metadata del grupo:', e?.message || e);
                    }
                }

                // --------------------------------------------------
                // .musica / .video (SIN API DE PAGO)
                // --------------------------------------------------
                if (command === 'musica' || command === 'video') {
                    const query = args.join(' ').trim();
                    if (!query) {
                        return sock.sendMessage(from, {
                            text: `🎵 Uso: *.${command} Michael Jackson - Billie Jean*`
                        }, { quoted: m });
                    }

                    await sock.sendMessage(from, { text: `🔎 Buscando *${query}*...` }, { quoted: m });

                    const search = await ytSearch(query);
                    const video = search?.videos?.[0];
                    if (!video) {
                        return sock.sendMessage(from, { text: '❌ No encontré resultados en YouTube.' }, { quoted: m });
                    }

                    if (video.seconds > 900) {
                        return sock.sendMessage(from, { text: '⚠️ El video supera los 15 minutos; elige uno más corto.' }, { quoted: m });
                    }

                    const safeId = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
                    const baseOut = path.join(TMP_MEDIA_DIR, safeId);
                    const safeTitle = (video.title || 'audio').replace(/[\\/:*?"<>|]/g, '').slice(0, 60);

                    try {
                        if (command === 'musica') {
                            const mp3Path = `${baseOut}.mp3`;
                            await execFileAsync('yt-dlp', [
                                '--no-playlist',
                                '-x',
                                '--audio-format', 'mp3',
                                '--audio-quality', '128K',
                                '-o', `${baseOut}.%(ext)s`,
                                video.url
                            ], { timeout: 150000 });

                            if (!fs.existsSync(mp3Path)) {
                                throw new Error('No se generó el MP3');
                            }

                            const sizeMb = fs.statSync(mp3Path).size / (1024 * 1024);
                            if (sizeMb > 24) {
                                limpiarArchivoSeguro(mp3Path);
                                return sock.sendMessage(from, { text: '⚠️ El audio pesa más de 24 MB y WhatsApp lo rechaza.' }, { quoted: m });
                            }

                            await sock.sendMessage(from, {
                                audio: fs.readFileSync(mp3Path),
                                mimetype: 'audio/mpeg',
                                ptt: false,
                                fileName: `${safeTitle}.mp3`
                            }, { quoted: m });
                            limpiarArchivoSeguro(mp3Path);
                        } else {
                            const mp4Path = `${baseOut}.mp4`;
                            await execFileAsync('yt-dlp', [
                                '--no-playlist',
                                '-f', 'best[ext=mp4][filesize<25M]/best[ext=mp4]/best',
                                '--merge-output-format', 'mp4',
                                '-o', mp4Path,
                                video.url
                            ], { timeout: 180000 });

                            if (!fs.existsSync(mp4Path)) {
                                throw new Error('No se generó el MP4');
                            }

                            await sock.sendMessage(from, {
                                video: fs.readFileSync(mp4Path),
                                mimetype: 'video/mp4',
                                caption: `🎬 *${video.title}*`
                            }, { quoted: m });
                            limpiarArchivoSeguro(mp4Path);
                        }
                    } catch (err) {
                        limpiarArchivoSeguro(`${baseOut}.mp3`);
                        limpiarArchivoSeguro(`${baseOut}.mp4`);
                        console.error('❌ Error descargando media:', err.message);
                        await sock.sendMessage(from, {
                            text: '⚠️ No se pudo descargar en este servidor (YouTube bloqueó la IP de Railway o falta yt-dlp/ffmpeg).'
                        }, { quoted: m });
                    }
                    return;
                }

                // --------------------------------------------------
                // .reporte (AVISA EN GRUPO Y SIGUE EN PRIVADO)
                // --------------------------------------------------
                if (command === 'reporte') {
                    const plataformaInicial = args.join(' ').trim();
                    const primerPaso = plataformaInicial ? 'fechaCompra' : 'plataforma';

                    reportesPendientes.set(reporteKey, {
                        paso: primerPaso,
                        origenGrupo: isGroup ? from : null,
                        plataforma: plataformaInicial || '',
                        fechaCompra: '',
                        fechaFalla: '',
                        correo: '',
                        contrasena: '',
                        whatsappContacto: '',
                        falla: '',
                        creadoEn: Date.now()
                    });

                    const msgPrivado =
                        `🛠️ *REPORTE DE CUENTA / REPOSICIÓN*\n\n` +
                        (plataformaInicial
                            ? `📺 Plataforma: *${plataformaInicial}*\n\n📅 *Paso 2 de 7:* ¿Cuál fue la *fecha de compra*?\n(Ejemplo: \`15/12/2026\`)`
                            : `📺 *Paso 1 de 7:* ¿Cuál es el *nombre de la plataforma* que falla?\n(Ejemplo: \`Netflix\`, \`Disney+\`, \`Max\`, etc.)`) +
                        `\n\n(Escribe *CANCELAR* en cualquier momento para salir.)`;

                    if (isGroup) {
                        await sock.sendMessage(from, {
                            text: '📩 Te estamos ayudando, revisa el chat privado que te he enviado para completar tu reporte y proteger tus datos.'
                        }, { quoted: m });
                    }

                    try {
                        await sock.sendMessage(sender, { text: msgPrivado });
                    } catch (errPriv) {
                        console.error('❌ Error enviando chat privado de reporte:', errPriv);
                        reportesPendientes.delete(reporteKey);
                        if (isGroup) {
                            await sock.sendMessage(from, {
                                text: '⚠️ No pude enviarte mensaje privado. Escríbeme primero en privado con *.reporte* para proteger tus datos.'
                            }, { quoted: m });
                        }
                    }
                    return;
                }

                if (command === 'cancelar') {
                    if (reportesPendientes.delete(reporteKey)) {
                        await sock.sendMessage(from, { text: '❌ Reporte cancelado.' }, { quoted: m });
                    } else {
                        await sock.sendMessage(from, { text: 'No tienes ningún reporte activo.' }, { quoted: m });
                    }
                    return;
                }

                if (command === 'setadmin') {
                    if (isGroup) {
                        return sock.sendMessage(from, { text: '⚠️ Usa *.setadmin <numero>* en chat privado.' }, { quoted: m });
                    }
                    if (!esOwnerPrivado()) return;
                    const numero = (args[0] || sender.split('@')[0]).replace(/\D/g, '');
                    if (numero.length < 10) {
                        return sock.sendMessage(from, { text: '❌ Número inválido. Ejemplo: *.setadmin 522872998892*' }, { quoted: m });
                    }
                    db.adminJid = `${numero}@s.whatsapp.net`;
                    saveDB(db);
                    await sock.sendMessage(from, { text: `✅ Admin privado configurado: ${db.adminJid}` }, { quoted: m });
                    return;
                }

                // --------------------------------------------------
                // COMANDOS DINÁMICOS
                // --------------------------------------------------
                if (command === 'crearcmd' || command === 'setcmd' || command === 'editcmd') {
                    if (!(await isAdmin())) return;
                    const nombre = sanitizarNombreComando(args[0]);
                    if (!nombre) {
                        return sock.sendMessage(from, {
                            text: '❌ Nombre inválido (no uses `*`). Ejemplo: *.crearcmd netflix Cuenta demo...*'
                        }, { quoted: m });
                    }
                    if (COMANDOS_RESERVADOS.has(nombre)) {
                        return sock.sendMessage(from, { text: `❌ El comando *${nombre}* es reservado.` }, { quoted: m });
                    }

                    const textoNuevo = args.slice(1).join(' ').trim();
                    const buffer = await descargarImagen(m);
                    const imgPath = path.join(DATA_DIR, `custom_${nombre}.jpg`);
                    const existente = db.comandosCustom[nombre];

                    if (command === 'editcmd' && !existente) {
                        return sock.sendMessage(from, { text: `❌ El comando *.${nombre}* no existe.` }, { quoted: m });
                    }
                    if (!textoNuevo && !buffer && !existente) {
                        return sock.sendMessage(from, { text: `❌ Envía texto o foto para *.${nombre}*.` }, { quoted: m });
                    }
                    if (buffer) fs.writeFileSync(imgPath, buffer);

                    db.comandosCustom[nombre] = {
                        texto: textoNuevo || (existente ? existente.texto : ''),
                        hasImage: buffer ? true : Boolean(existente && existente.hasImage && fs.existsSync(imgPath)),
                        updatedAt: new Date().toISOString()
                    };
                    saveDB(db);
                    await sock.sendMessage(from, {
                        text: `✅ Comando *.${nombre}* ${existente ? 'actualizado' : 'creado'}.`
                    }, { quoted: m });
                    return;
                }

                if (command === 'delcmd' || command === 'borrarcomando') {
                    if (!(await isAdmin())) return;
                    const nombre = sanitizarNombreComando(args[0]);
                    if (!nombre || !db.comandosCustom[nombre]) {
                        return sock.sendMessage(from, { text: '❌ Ese comando personalizado no existe.' }, { quoted: m });
                    }
                    limpiarArchivoSeguro(path.join(DATA_DIR, `custom_${nombre}.jpg`));
                    delete db.comandosCustom[nombre];
                    saveDB(db);
                    await sock.sendMessage(from, { text: `🗑️ Comando *.${nombre}* eliminado.` }, { quoted: m });
                    return;
                }

                if (command === 'cmds' || command === 'listacmd') {
                    const keys = Object.keys(db.comandosCustom || {});
                    if (!keys.length) {
                        return sock.sendMessage(from, { text: '📭 No hay comandos personalizados creados.' }, { quoted: m });
                    }
                    const lista = keys.map(k => `• .${k}${db.comandosCustom[k].hasImage ? ' (con foto)' : ''}`).join('\n');
                    await sock.sendMessage(from, { text: `📌 *Comandos personalizados:*\n${lista}` }, { quoted: m });
                    return;
                }

                // --------------------------------------------------
                // COMANDOS PERSONALIZADOS (PRIORIDAD SOBRE LEGACY)
                // --------------------------------------------------
                if (db.comandosCustom && Object.prototype.hasOwnProperty.call(db.comandosCustom, command)) {
                    const item = db.comandosCustom[command];
                    const imgPath = path.join(DATA_DIR, `custom_${command}.jpg`);
                    if (item.hasImage && fs.existsSync(imgPath)) {
                        await sock.sendMessage(from, { image: fs.readFileSync(imgPath), caption: item.texto || '' }, { quoted: m });
                    } else {
                        await sock.sendMessage(from, { text: item.texto || 'Sin contenido.' }, { quoted: m });
                    }
                    return;
                }

                // --------------------------------------------------
                // COMANDOS EXTRA LEGACY
                // --------------------------------------------------
                const comandosExtra = ['diamantes', 'actas', 'rfc', 'seguidores', 'ofertas', 'certificados', 'infonavit', 'imss'];
                const comandosSetExtra = comandosExtra.map(c => 'set' + c);

                if (comandosExtra.includes(command)) {
                    const text = db.textos[command] || `❌ Sin información para ${command.toUpperCase()}. Usa .set${command} <texto> o .crearcmd ${command} <texto>.`;
                    const imgPath = path.join(DATA_DIR, `img_${command}.jpg`);
                    if (fs.existsSync(imgPath)) {
                        await sock.sendMessage(from, { image: fs.readFileSync(imgPath), caption: text }, { quoted: m });
                    } else {
                        await sock.sendMessage(from, { text }, { quoted: m });
                    }
                    return;
                }

                if (comandosSetExtra.includes(command)) {
                    if (!(await isAdmin())) return;
                    const baseCmd = command.substring(3);
                    const textoNuevo = args.join(' ');
                    if (textoNuevo) db.textos[baseCmd] = textoNuevo;
                    const buffer = await descargarImagen(m);
                    if (buffer) fs.writeFileSync(path.join(DATA_DIR, `img_${baseCmd}.jpg`), buffer);
                    if (!textoNuevo && !buffer && !db.textos[baseCmd]) {
                        return sock.sendMessage(from, { text: `❌ Envía texto o foto.` }, { quoted: m });
                    }
                    saveDB(db);
                    await sock.sendMessage(from, { text: `✅ ${baseCmd.toUpperCase()} actualizado.` }, { quoted: m });
                    return;
                }

                // --------------------------------------------------
                // COMANDOS BASE
                // --------------------------------------------------
                if (command === 'ayuda' || command === 'comandos') {
                    let text = `🤖 *LISTA DE COMANDOS - TIENDA SAMANTHA*\n\n`;
                    text += `👤 *Públicos:*\n• .musica <canción>\n• .video <canción>\n• .reporte [plataforma]\n• .cancelar\n• .menu / .tienda\n• .stock / .saldo / .pago / .soporte\n• .comprar <producto>\n• .cmds / .listacmd\n• .diamantes / .actas / .rfc / .seguidores / .ofertas / .certificados / .infonavit / .imss\n\n`;
                    text += `👑 *Admins:*\n• .crearcmd / .setcmd / .editcmd / .delcmd\n• .setadmin <numero>\n• .recordatorio add|editar|on|off|eliminar / .recordatorios\n• .versaldo / .historial / .addsaldo / .removesaldo\n• .setprecio / .addstock / .delstock / .setpago / .verstock / .editarunidad / .eliminarunidad\n• .ventas / .abrir / .cerrar / .todo / .promocion\n• .welcome / .bye / .setwelcome / .setbye / .expulsar\n• .setdiamantes / .setactas / .setrfc / .setseguidores / .setofertas / .setcertificados / .setinfonavit / .setimss`;
                    await sock.sendMessage(from, { text }, { quoted: m });
                } else if (command === 'soporte') {
                    const adminNum = (ADMIN_JID || db.adminJid || '').split('@')[0];
                    const link = adminNum ? `wa.me/${adminNum}` : 'wa.me/521XXXXXXXXXX';
                    await sock.sendMessage(from, { text: `🛠️ *Soporte - SAMANTHA LA HACKER*\n\n👉 ${link}` }, { quoted: m });
                } else if (command === 'versaldo' || command === 'verbalance') {
                    if (!(await isAdmin())) return;
                    const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    if (!mentioned) return sock.sendMessage(from, { text: '❌ Etiqueta a la persona.' }, { quoted: m });
                    const base = obtenerNumeroBase(mentioned);
                    let userSaldo = 0;
                    for (const key in db.saldos) {
                        if (obtenerNumeroBase(key) === base) { userSaldo = db.saldos[key]; break; }
                    }
                    await sock.sendMessage(from, { text: `💰 @${mentioned.split('@')[0]}: $${userSaldo} MXN`, mentions: [mentioned] }, { quoted: m });
                } else if (command === 'historial' || command === 'compras') {
                    if (!(await isAdmin())) return;
                    const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    if (!mentioned) return sock.sendMessage(from, { text: '❌ Etiqueta a la persona.' }, { quoted: m });
                    const base = obtenerNumeroBase(mentioned);
                    const compras = (db.ventas || []).filter(v => obtenerNumeroBase(v.comprador) === base).slice(-20);
                    if (!compras.length) return sock.sendMessage(from, { text: `📁 Sin compras registradas.`, mentions: [mentioned] }, { quoted: m });
                    let text = `📜 *HISTORIAL*\n\n`;
                    compras.forEach((v, i) => { text += `${i + 1}. ${v.producto.toUpperCase()} - $${v.precio} MXN\n`; });
                    await sock.sendMessage(from, { text, mentions: [mentioned] }, { quoted: m });
                } else if (command === 'expulsar' || command === 'kick') {
                    if (!(await isAdmin())) return;
                    const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    if (!mentioned) return;
                    await sock.groupParticipantsUpdate(from, [mentioned], 'remove');
                    await sock.sendMessage(from, { text: '✅ Usuario expulsado.' }, { quoted: m });
                } else if (command === 'promocion' || command === 'oferta') {
                    if (!(await isAdmin())) return;
                    const promoText = args.join(' ');
                    if (!promoText) return;
                    const metadata = await getCachedGroupMetadata(from);
                    const members = metadata.participants.map(p => p.id);
                    await sock.sendMessage(from, { text: `🚨 *¡NUEVA PROMOCIÓN!*\n\n${promoText}`, mentions: members });
                } else if (command === 'todo' || command === 'todos') {
                    if (!(await isAdmin())) return;
                    const metadata = await getCachedGroupMetadata(from);
                    const members = metadata.participants.map(p => p.id);
                    await sock.sendMessage(from, { text: args.join(' ') || '📣 *¡ATENCIÓN A TODOS!*', mentions: members });
                } else if (command === 'welcome' || command === 'bye') {
                    if (!(await isAdmin())) return;
                    if (!db.grupos[from]) db.grupos[from] = {};
                    const estado = args[0]?.toLowerCase();
                    if (estado === 'on' || estado === 'off') {
                        db.grupos[from][command] = estado === 'on';
                        saveDB(db);
                        await sock.sendMessage(from, { text: `✅ ${command} ${estado}.` }, { quoted: m });
                    }
                } else if (command === 'setwelcome' || command === 'setbye') {
                    if (!(await isAdmin())) return;
                    if (!db.grupos[from]) db.grupos[from] = {};
                    const key = command === 'setwelcome' ? 'welcomeMsg' : 'byeMsg';
                    const filePrefix = command === 'setwelcome' ? 'welcome_' : 'bye_';
                    if (args.length) db.grupos[from][key] = args.join(' ');
                    const buffer = await descargarImagen(m);
                    if (buffer) fs.writeFileSync(path.join(DATA_DIR, `${filePrefix}${from.split('@')[0]}.jpg`), buffer);
                    saveDB(db);
                    await sock.sendMessage(from, { text: '✅ Guardado.' }, { quoted: m });
                } else if (command === 'menu' || command === 'tienda') {
                    let text = `╔══〔 👑 TIENDA SAMANTHA 〕══╗\n\n💰 Saldo: $${db.saldos[sender] || 0} MXN\n\n`;
                    const productos = Object.keys(db.precios);
                    if (!productos.length) text += 'Sin productos.\n';
                    for (const p of productos) {
                        const meses = db.configProductos[p]?.meses || 1;
                        text += `✦ *${p.toUpperCase()}* · $${db.precios[p]} MXN\n   📦 ${(db.stock[p] || []).length} disponibles · ${meses} mes(es)\n\n`;
                    }
                    text += '🛒 Compra con *.comprar producto*\n╚══════════════════╝';
                    await sock.sendMessage(from, { text }, { quoted: m });
                } else if (command === 'saldo') {
                    await sock.sendMessage(from, { text: `💰 Saldo: $${db.saldos[sender] || 0} MXN` }, { quoted: m });
                } else if (command === 'verstock') {
                    if (!esOwnerPrivado()) {
                        return sock.sendMessage(from, {
                            text: '⛔ Este comando solo está disponible en privado para los propietarios autorizados.'
                        }, { quoted: m });
                    }

                    const producto = args[0]?.toLowerCase();
                    const productos = producto ? [producto] : Object.keys(db.stock || {});
                    if (producto && !Object.prototype.hasOwnProperty.call(db.stock || {}, producto)) {
                        return sock.sendMessage(from, { text: '❌ No encontré ese producto en el inventario.' }, { quoted: m });
                    }

                    let salida = '🔐 *INVENTARIO PRIVADO*\\n\\n';
                    for (const p of productos) {
                        const unidades = Array.isArray(db.stock[p]) ? db.stock[p] : [];
                        salida += `📦 *${p.toUpperCase()}* (${unidades.length})\\n`;
                        if (!unidades.length) salida += '   (sin unidades)\\n';
                        unidades.forEach((unidad, i) => {
                            salida += `   ${i + 1}. ${String(unidad)}\\n`;
                        });
                        salida += '\\n';
                    }

                    const partes = salida.match(/[\\s\\S]{1,3500}/g) || ['📭 Inventario vacío.'];
                    for (const parte of partes) {
                        await sock.sendMessage(from, { text: parte }, { quoted: m });
                    }
                } else if (command === 'editarunidad') {
                    if (!esOwnerPrivado()) {
                        return sock.sendMessage(from, {
                            text: '⛔ Este comando solo está disponible en privado para los propietarios autorizados.'
                        }, { quoted: m });
                    }
                    const producto = args[0]?.toLowerCase();
                    const indice = Number(args[1]) - 1;
                    const nuevaUnidad = args.slice(2).join(' ').trim();
                    if (!producto || !Array.isArray(db.stock?.[producto]) ||
                        !Number.isInteger(indice) || indice < 0 ||
                        indice >= db.stock[producto].length || !nuevaUnidad) {
                        return sock.sendMessage(from, {
                            text: 'Uso: .editarunidad producto número nueva_cuenta\\nEjemplo: .editarunidad netflix 2 correo@ejemplo.com:clave'
                        }, { quoted: m });
                    }
                    db.stock[producto][indice] = nuevaUnidad;
                    saveDB(db);
                    await sock.sendMessage(from, {
                        text: `✅ Unidad ${indice + 1} de *${producto}* actualizada.`
                    }, { quoted: m });
                } else if (command === 'eliminarunidad') {
                    if (!esOwnerPrivado()) {
                        return sock.sendMessage(from, {
                            text: '⛔ Este comando solo está disponible en privado para los propietarios autorizados.'
                        }, { quoted: m });
                    }
                    const producto = args[0]?.toLowerCase();
                    const indice = Number(args[1]) - 1;
                    if (!producto || !Array.isArray(db.stock?.[producto]) ||
                        !Number.isInteger(indice) || indice < 0 ||
                        indice >= db.stock[producto].length) {
                        return sock.sendMessage(from, {
                            text: 'Uso: .eliminarunidad producto número\\nEjemplo: .eliminarunidad netflix 2'
                        }, { quoted: m });
                    }
                    db.stock[producto].splice(indice, 1);
                    saveDB(db);
                    await sock.sendMessage(from, {
                        text: `🗑️ Unidad ${indice + 1} eliminada de *${producto}*.`
                    }, { quoted: m });

                    let text = '╔══〔 📦 INVENTARIO 〕══╗\n\n';
                    for (const p of Object.keys(db.precios)) text += `✦ ${p.toUpperCase()} · ${(db.stock[p] || []).length} unidades\n`;
                    text += '\n╚══════════════════╝';
                    await sock.sendMessage(from, { text }, { quoted: m });
                } else if (command === 'pago') {
                    await sock.sendMessage(from, { text: `${db.pago || 'Sin datos bancarios.'}\n\nPAGOS DE TRANSFERENCIAS` }, { quoted: m });
                } else if (command === 'setpago') {
                    if (!(await isAdmin())) return;
                    db.pago = args.join(' ');
                    saveDB(db);
                    await sock.sendMessage(from, { text: '✅ Datos actualizados.' }, { quoted: m });
                } else if (command === 'ventas') {
                    if (!(await isAdmin())) return;
                    const ultimas = (db.ventas || []).slice(-30);
                    if (!ultimas.length) return sock.sendMessage(from, { text: '📈 Sin ventas.' }, { quoted: m });
                    let text = `📈 *VENTAS*\n\n`;
                    ultimas.forEach((v, i) => { text += `${i + 1}. ${v.producto.toUpperCase()} - $${v.precio} MXN\n`; });
                    await sock.sendMessage(from, { text, mentions: ultimas.map(v => v.comprador) }, { quoted: m });
                } else if (command === 'abrir' || command === 'cerrar') {
                    if (!(await isAdmin())) return;
                    await sock.groupSettingUpdate(from, command === 'abrir' ? 'not_announcement' : 'announcement');
                    await sock.sendMessage(from, { text: `✅ Grupo ${command === 'abrir' ? 'abierto' : 'cerrado'}.` }, { quoted: m });
                } else if (command === 'comprar') {
                    const producto = args[0]?.toLowerCase();
                    if (!producto || !db.precios[producto]) {
                        return sock.sendMessage(from, { text: '❌ Producto no válido.' }, { quoted: m });
                    }
                    const precio = db.precios[producto];
                    if ((db.saldos[sender] || 0) < precio) {
                        return sock.sendMessage(from, { text: '❌ Saldo insuficiente.' }, { quoted: m });
                    }
                    if (!db.stock[producto]?.length) {
                        return sock.sendMessage(from, { text: '❌ Agotado.' }, { quoted: m });
                    }

                    const config = db.configProductos[producto] || {};
                    const meses = [1, 3, 6, 9, 12].includes(config.meses) ? config.meses : 1;
                    const dias = Number.isInteger(config.dias) ? config.dias : 3;
                    const fecha = new Date();
                    const vence = sumarMeses(fecha, meses);
                    const aviso = new Date(vence.getTime() - dias * 86400000);
                    const cuentaEntregada = db.stock[producto].shift();
                    const idVenta = require('crypto').randomUUID();
                    const venta = { idVenta, comprador: sender, producto, precio, fecha: fecha.toISOString(), venceEn: vence.toISOString(), avisoEn: aviso.toISOString(), avisoEnviado: false };
                    db.saldos[sender] -= precio;
                    db.ventas.push(venta);
                    saveDB(db);
                    const msgPrivadoCompra = `╔══〔 🧾 COMPROBANTE 〕══╗\n\n📦 Producto: *${producto.toUpperCase()}*\n💵 Monto: $${precio} MXN\n📅 Compra: ${fechaTienda(fecha)}\n🔄 Renovación: ${fechaTienda(vence)}\n⏰ Aviso: ${dias} día(s) antes\n\n🔑 Datos: ${cuentaEntregada}\n\n👑 Gracias por tu compra.\n╚══════════════════╝`;
                    try {
                        await sock.sendMessage(sender, { text: msgPrivadoCompra });
                    } catch (errDm) {
                        const actual = loadDB();
                        const i = actual.ventas.findIndex(v => v.idVenta === idVenta);
                        if (i >= 0) {
                            actual.ventas.splice(i, 1);
                            actual.saldos[sender] = (actual.saldos[sender] || 0) + precio;
                            if (!actual.stock[producto]) actual.stock[producto] = [];
                            actual.stock[producto].unshift(cuentaEntregada);
                            saveDB(actual);
                        }
                        console.error('Error enviando compra:', errDm.message);
                        return sock.sendMessage(from, { text: '⚠️ No pude enviar el comprobante por privado. Escríbeme al DM e intenta de nuevo.', mentions: [sender] }, { quoted: m });
                    }
                    if (isGroup) {
                        await sock.sendMessage(from, {
                            text: `✅ @${sender.split('@')[0]}, tu compra de *${producto.toUpperCase()}* se envió por privado.`,
                            mentions: [sender]
                        }, { quoted: m });
                    }
                } else if (command === 'addsaldo') {
                    if (!(await isAdmin())) return;
                    const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    const monto = parseInt(args[1] || args[0]);
                    if (!mentioned || isNaN(monto)) return;
                    db.saldos[mentioned] = (db.saldos[mentioned] || 0) + monto;
                    saveDB(db);
                    await sock.sendMessage(from, { text: '✅ Saldo actualizado.', mentions: [mentioned] }, { quoted: m });
                } else if (command === 'removesaldo') {
                    if (!(await isAdmin())) return;
                    const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    const monto = parseInt(args[1] || args[0]);
                    if (!mentioned || isNaN(monto)) return;
                    db.saldos[mentioned] = Math.max((db.saldos[mentioned] || 0) - monto, 0);
                    saveDB(db);
                    await sock.sendMessage(from, { text: '✅ Saldo descontado.', mentions: [mentioned] }, { quoted: m });
                } else if (['delproducto', 'renombrar', 'setduracion', 'setaviso'].includes(command)) {
                    if (!(await isAdmin())) return;
                    const p = args[0]?.toLowerCase();
                    const responder = text => sock.sendMessage(from, { text }, { quoted: m });
                    if (!p || !(p in db.precios)) return responder('❌ Producto no encontrado.');
                    if (command === 'delproducto') {
                        delete db.precios[p]; delete db.stock[p]; delete db.configProductos[p];
                        saveDB(db); return responder('✅ Producto, precio y stock eliminados. Historial conservado.');
                    }
                    if (command === 'renombrar') {
                        const nuevo = args[1]?.toLowerCase();
                        if (!nuevo || !/^[a-z0-9_-]+$/.test(nuevo)) return responder('Uso: .renombrar hbo max');
                        if (nuevo in db.precios || nuevo in db.stock) return responder('❌ Ese nombre ya existe.');
                        db.precios[nuevo] = db.precios[p]; db.stock[nuevo] = db.stock[p] || [];
                        if (db.configProductos[p]) db.configProductos[nuevo] = db.configProductos[p];
                        delete db.precios[p]; delete db.stock[p]; delete db.configProductos[p];
                        saveDB(db); return responder(`✅ ${p} → ${nuevo}. Precio y stock conservados.`);
                    }
                    const n = Number(args[1]);
                    if (command === 'setduracion' && ![1, 3, 6, 9, 12].includes(n)) return responder('Uso: .setduracion hbo 3 (1, 3, 6, 9 o 12 meses)');
                    if (command === 'setaviso' && (!Number.isInteger(n) || n < 0 || n > 365)) return responder('Uso: .setaviso hbo 3 (días antes, 0 a 365)');
                    db.configProductos[p] = { ...(db.configProductos[p] || {}), [command === 'setduracion' ? 'meses' : 'dias']: n };
                    saveDB(db); return responder('✅ Configuración guardada para próximas compras.');
                } else if (command === 'addstock') {
                    if (!(await isAdmin())) return;
                    const producto = args[0]?.toLowerCase();
                    const cuenta = args.slice(1).join(' ');
                    if (!producto || !cuenta) return;
                    if (!db.stock[producto]) db.stock[producto] = [];
                    db.stock[producto].push(cuenta);
                    saveDB(db);
                    await sock.sendMessage(from, { text: '✅ Stock actualizado.' }, { quoted: m });
                } else if (command === 'delstock') {
                    if (!(await isAdmin())) return;
                    const producto = args[0]?.toLowerCase();
                    if (!db.stock[producto]) return;
                    db.stock[producto] = [];
                    saveDB(db);
                    await sock.sendMessage(from, { text: '✅ Stock vaciado.' }, { quoted: m });
                } else if (command === 'setprecio') {
                    if (!(await isAdmin())) return;
                    const producto = args[0]?.toLowerCase();
                    const precio = parseInt(args[1]);
                    if (!producto || isNaN(precio)) return;
                    db.precios[producto] = precio;
                    if (!db.stock[producto]) db.stock[producto] = [];
                    saveDB(db);
                    await sock.sendMessage(from, { text: '✅ Precio actualizado.' }, { quoted: m });
                } else if (command === 'recordatorios' || command === 'recordatorio') {
                    if (!(await isAdmin())) {
                        return sock.sendMessage(from, {
                            text: '⛔ Solo administradores pueden usar recordatorios.'
                        }, { quoted: m });
                    }
                    const sub = (args[0] || 'ver').toLowerCase();
                    db.recordatorios = sanitizeRecordatorios(db.recordatorios);

                    const esHoraValida = (h) => /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(h || ''));

                    if (sub === 'ver' || sub === 'lista') {
                        const entries = Object.entries(db.recordatorios);
                        if (!entries.length) {
                            return sock.sendMessage(from, { text: '📭 No hay recordatorios guardados.' }, { quoted: m });
                        }
                        const txt = entries
                            .map(([id, r]) => {
                                const estado = r.activo === false ? '⏸️ Pausado' : '🟢 Activo';
                                const mediaTag = r.mediaType === 'image' ? ' 🖼️' : r.mediaType === 'video' ? ' 🎬' : '';
                                return `• *${id}* | ⏰ ${r.hora || '--:--'}${mediaTag} | ${estado}\n  ${r.texto || '(sin texto)'}`;
                            })
                            .join('\n\n');
                        return sock.sendMessage(from, { text: `⏰ *Recordatorios programados (MX):*\n\n${txt}` }, { quoted: m });
                    }

                    if (sub === 'add' || sub === 'crear') {
                        const id = sanitizarNombreComando(args[1]);
                        const hora = args[2];
                        const texto = args.slice(3).join(' ').trim();
                        const media = await descargarMedia(m);

                        if (!id || !esHoraValida(hora) || (!texto && !media)) {
                            return sock.sendMessage(from, {
                                text: '❌ Uso: *.recordatorio add <id> <HH:MM> <texto>* (puedes adjuntar o responder a una foto/video).\nEjemplo: *.recordatorio add combo1 10:00 Oferta del combo*'
                            }, { quoted: m });
                        }

                        if (media) {
                            const mediaPath = path.join(DATA_DIR, `rec_${id}.${media.ext}`);
                            fs.writeFileSync(mediaPath, media.buffer);
                        }

                        db.recordatorios[id] = {
                            hora,
                            texto: texto || '',
                            destino: from,
                            mediaType: media ? media.tipo : null,
                            mediaFile: media ? `rec_${id}.${media.ext}` : null,
                            activo: true,
                            ultimoEnvioFecha: '',
                            creadoEn: new Date().toISOString()
                        };
                        saveDB(db);
                        return sock.sendMessage(from, {
                            text: `✅ Recordatorio *${id}* guardado.\n⏰ Se enviará diario a las *${hora}* (MX) hasta que lo elimines.`
                        }, { quoted: m });
                    }

                    if (sub === 'editar' || sub === 'edit') {
                        const id = sanitizarNombreComando(args[1]);
                        if (!id || !db.recordatorios[id]) {
                            return sock.sendMessage(from, { text: '❌ Ese ID de recordatorio no existe. Usa *.recordatorios* para verlos.' }, { quoted: m });
                        }

                        const rec = db.recordatorios[id];
                        let resto = args.slice(2);
                        if (resto.length && esHoraValida(resto[0])) {
                            rec.hora = resto.shift();
                            rec.ultimoEnvioFecha = '';
                        }
                        const nuevoTexto = resto.join(' ').trim();
                        if (nuevoTexto) rec.texto = nuevoTexto;

                        const media = await descargarMedia(m);
                        if (media) {
                            if (rec.mediaFile) limpiarArchivoSeguro(path.join(DATA_DIR, rec.mediaFile));
                            const mediaPath = path.join(DATA_DIR, `rec_${id}.${media.ext}`);
                            fs.writeFileSync(mediaPath, media.buffer);
                            rec.mediaType = media.tipo;
                            rec.mediaFile = `rec_${id}.${media.ext}`;
                        }

                        rec.actualizadoEn = new Date().toISOString();
                        saveDB(db);
                        return sock.sendMessage(from, {
                            text: `✏️ Recordatorio *${id}* actualizado.\n⏰ Hora: *${rec.hora}*`
                        }, { quoted: m });
                    }

                    if (sub === 'on' || sub === 'off') {
                        const id = sanitizarNombreComando(args[1]);
                        if (!id) {
                            return sock.sendMessage(from, {
                                text: `❌ Falta el ID.\nEjemplo: *.recordatorio ${sub} combo1*`
                            }, { quoted: m });
                        }
                        if (!db.recordatorios[id]) {
                            return sock.sendMessage(from, {
                                text: `❌ El ID *${id}* no existe. Usa *.recordatorios* para ver los guardados.`
                            }, { quoted: m });
                        }
                        db.recordatorios[id].activo = (sub === 'on');
                        if (sub === 'on') db.recordatorios[id].ultimoEnvioFecha = '';
                        saveDB(db);
                        return sock.sendMessage(from, {
                            text: `✅ Recordatorio *${id}* ${sub === 'on' ? 'reactivado (🟢 Activo)' : 'pausado (⏸️ Pausado)'}.`
                        }, { quoted: m });
                    }

                    if (sub === 'eliminar' || sub === 'del' || sub === 'borrar') {
                        const id = sanitizarNombreComando(args[1]);
                        if (!id || !db.recordatorios[id]) {
                            return sock.sendMessage(from, { text: '❌ Ese ID de recordatorio no existe.' }, { quoted: m });
                        }
                        if (db.recordatorios[id].mediaFile) {
                            limpiarArchivoSeguro(path.join(DATA_DIR, db.recordatorios[id].mediaFile));
                        }
                        delete db.recordatorios[id];
                        saveDB(db);
                        return sock.sendMessage(from, { text: `🗑️ Recordatorio *${id}* eliminado.` }, { quoted: m });
                    }

                    return sock.sendMessage(from, {
                        text: 'ℹ️ Subcomandos: `ver`, `add`, `editar`, `on`, `off`, `eliminar`.'
                    }, { quoted: m });
                }
            } catch (error) {
                console.error('❌ ERROR PROCESANDO MENSAJE:', error);
            }
        });

        botStarting = false;
    } catch (error) {
        botStarting = false;
        lastError = error?.message || String(error);
        botStatus = 'error al iniciar, reintentando...';
        console.error('🔥 ERROR INICIANDO BAILEYS:', error);
        setTimeout(() => { startBot(); }, 10000);
    }
}

startBot();
