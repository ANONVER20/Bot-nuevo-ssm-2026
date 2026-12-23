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

// Formatea número internacional (+52... o +1...) para mostrar en reportes
function formatearTelefonoInternacional(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('521') && digits.length === 13) {
        return `+52${digits.slice(3)}`;
    }
    return `+${digits}`;
}

const ADMIN_JID = normalizarNumeroAdmin(process.env.ADMIN_JID || process.env.ADMIN_NUMBER || '');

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
// BASE DE DATOS (ESCRITURA ATÓMICA)
// ======================================================

function defaultDB() {
    return {
        saldos: {},
        stock: {},
        precios: {},
        pago: '',
        ventas: [],
        grupos: {},
        textos: {},
        comandosCustom: {},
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
        return {
            ...base,
            ...data,
            saldos: data.saldos || {},
            stock: data.stock || {},
            precios: data.precios || {},
            ventas: Array.isArray(data.ventas) ? data.ventas : [],
            grupos: data.grupos || {},
            textos: data.textos || {},
            comandosCustom: data.comandosCustom || {},
            adminJid: ADMIN_JID || data.adminJid || ''
        };
    } catch (error) {
        console.error('❌ ERROR LEYENDO db.json:', error);
        return base;
    }
}

function saveDB(data) {
    try {
        const tmpFile = `${DB_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2));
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
    const num = String(jid).split('@')[0].split(':')[0];
    return num.length >= 10 ? num.slice(-10) : num;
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
    'cmds', 'listacmd', 'reporte', 'cancelar', 'setadmin', 'musica', 'video'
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
                    const adminTarget = ADMIN_JID || db.adminJid;
                    if (!adminTarget) return true;
                    return obtenerNumeroBase(sender) === obtenerNumeroBase(adminTarget);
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
                        reporteActual.paso = 'telefono';
                        reportesPendientes.set(reporteKey, reporteActual);
                        await sock.sendMessage(from, {
                            text: '📞 *Paso 6 de 7:* Escribe tu *número de WhatsApp* para contactarte con lada *+52* o *+1*:\n(Ejemplo: `+522941234567` o `+13055550199`)'
                        }, { quoted: m });
                        return;
                    }

                    if (reporteActual.paso === 'telefono') {
                        const digitosTel = texto.replace(/\D/g, '');
                        if (!/^(52\d{10}|521\d{10}|1\d{10})$/.test(digitosTel)) {
                            await sock.sendMessage(from, {
                                text: '⚠️ Número inválido. Escríbelo con *+52* o *+1* (ej. `+522941234567` o `+13055550199`).'
                            }, { quoted: m });
                            return;
                        }

                        reporteActual.telefono = formatearTelefonoInternacional(digitosTel);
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
                                `• *WhatsApp contacto:* ${reporteActual.telefono}\n` +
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
                            const telContactoDigits = String(reporteActual.telefono || '').replace(/\D/g, '');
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
                                `📞 Contacto WhatsApp: ${reporteActual.telefono} (wa.me/${telContactoDigits})\n` +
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
                                    text: `✅ Datos confirmados y enviados a soporte por privado. Te contactaremos al *${reporteActual.telefono}* en cuanto quede tu reposición.`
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
                        const metadata = await getCachedGroupMetadata(from);
                        const myJid = sock.user?.id || sock.authState?.creds?.me?.id;
                        if (myJid && metadata?.participants) {
                            const botBase = obtenerNumeroBase(myJid);
                            const botParticipant = metadata.participants.find(p => obtenerNumeroBase(p.id) === botBase);
                            if (botParticipant && botParticipant.admin !== 'admin' && botParticipant.admin !== 'superadmin') {
                                return;
                            }
                        }
                    } catch (_) {}
                }

                // --------------------------------------------------
                // INICIAR .reporte (EN PRIVADO O DESDE GRUPO)
                // --------------------------------------------------
                if (command === 'reporte') {
                    let origenGrupo = '';
                    if (isGroup) {
                        try {
                            const meta = await getCachedGroupMetadata(from);
                            origenGrupo = meta?.subject || from;
                        } catch (_) {
                            origenGrupo = from;
                        }
                    }

                    reportesPendientes.set(reporteKey, {
                        paso: 'plataforma',
                        origenGrupo,
                        creadoEn: Date.now()
                    });

                    const destinoChat = isGroup ? sender : from;
                    await sock.sendMessage(destinoChat, {
                        text:
                            '🛠️ *Reporte de reposición iniciado*\n\n' +
                            '*Paso 1 de 7:* ¿Qué *plataforma* o servicio presenta falla?\n' +
                            '(Escribe *CANCELAR* en cualquier momento para anular)'
                    });

                    if (isGroup) {
                        await sock.sendMessage(from, {
                            text: '📩 Te envié los pasos de tu reporte por chat privado.'
                        }, { quoted: m });
                    }
                    return;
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
                                '-o', mp4Path,
                                video.url
                            ], { timeout: 150000 });
                            limpiarArchivoSeguro(mp4Path);
                        }
                    } catch (errMedia) {
                        console.error(`❌ Error en .${command}:`, errMedia?.message || errMedia);
                        await sock.sendMessage(from, { text: `❌ No pude procesar el ${command}.` }, { quoted: m });
                    }
                }
            } catch (errMsg) {
                console.error('❌ Error procesando mensaje:', errMsg);
            }
        });

        return sock;
    } catch (err) {
        botStarting = false;
        lastError = err?.message || 'Error al iniciar Baileys';
        console.error('❌ ERROR EN startBot:', err);
        scheduleReconnect(5000);
    }
}

startBot();
