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

console.log('');
console.log('========================================');
console.log('🤖 BOT TIENDA SAMANTHA LA HACKER');
console.log('========================================');
console.log('📁 DATA_DIR:', DATA_DIR);
console.log('🔐 AUTH_DIR:', AUTH_DIR);
console.log('🗄️ DB_FILE:', DB_FILE);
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
        time: new Date().toISOString()
    });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`🌐 Servidor Express activo en 0.0.0.0:${PORT}`);
});

// ======================================================
// BASE DE DATOS
// ======================================================

function loadDB() {
    if (!fs.existsSync(DB_FILE)) {
        const initialData = { saldos: {}, stock: {}, precios: {}, pago: '', ventas: [], grupos: {}, textos: {} };
        fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
        return initialData;
    }
    try {
        const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
        if (!data.pago) data.pago = '';
        if (!data.ventas) data.ventas = [];
        if (!data.grupos) data.grupos = {};
        if (!data.textos) data.textos = {};
        return data;
    } catch (error) {
        console.error('❌ ERROR LEYENDO db.json:', error);
        return { saldos: {}, stock: {}, precios: {}, pago: '', ventas: [], grupos: {}, textos: {} };
    }
}

function saveDB(data) {
    try {
        fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
    } catch (error) {
        console.error('❌ ERROR GUARDANDO db.json:', error);
    }
}

let reconnectTimer = null;
let botStarting = false;

function scheduleReconnect(delay = 5000) {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        startBot();
    }, delay);
}

function obtenerNumeroBase(jid) {
    if (!jid) return '';
    const num = jid.split('@')[0].split(':')[0];
    return num.length >= 10 ? num.slice(-10) : num;
}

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
                            await sock.sendMessage(id, { image: { url: imgPath }, caption: text, mentions: [participant] });
                        } else {
                            await sock.sendMessage(id, { text, mentions: [participant] });
                        }
                    }

                    if (action === 'remove' && config.bye) {
                        const text = (config.byeMsg || '¡Adiós @usuario, te extrañaremos!').replace(/@usuario/gi, `@${participant.split('@')[0]}`);
                        const imgPath = path.join(DATA_DIR, `bye_${id.split('@')[0]}.jpg`);
                        if (fs.existsSync(imgPath)) {
                            await sock.sendMessage(id, { image: { url: imgPath }, caption: text, mentions: [participant] });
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
        // LECTURA DE MENSAJES (sin cambios en comandos)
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
                const body = m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || '';
                if (!body.startsWith('.')) return;

                const args = body.slice(1).trim().split(/ +/);
                const command = args.shift().toLowerCase();
                const db = loadDB();

                if (isGroup) {
                    try {
                        const metadata = await sock.groupMetadata(from);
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

                async function isAdmin() {
                    if (!isGroup) return false;
                    try {
                        const metadata = await sock.groupMetadata(from);
                        const senderBase = obtenerNumeroBase(sender);
                        const participant = metadata.participants.find(p => obtenerNumeroBase(p.id) === senderBase);
                        return Boolean(participant && (participant.admin === 'admin' || participant.admin === 'superadmin'));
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

                const comandosExtra = ['diamantes', 'actas', 'rfc', 'seguidores', 'ofertas', 'certificados', 'infonavit', 'imss'];
                const comandosSetExtra = comandosExtra.map(c => 'set' + c);

                if (comandosExtra.includes(command)) {
                    const text = db.textos[command] || `❌ Aún no hay información configurada para *${command.toUpperCase()}*.\n(Un admin debe configurarlo usando *.set${command}*).`;
                    const imgPath = path.join(DATA_DIR, `img_${command}.jpg`);
                    if (fs.existsSync(imgPath)) {
                        await sock.sendMessage(from, { image: { url: imgPath }, caption: text }, { quoted: m });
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
                        return sock.sendMessage(from, { text: `❌ Debes enviar información o una foto. Ejemplo: *.${command} Precios...*` }, { quoted: m });
                    }
                    saveDB(db);
                    await sock.sendMessage(from, { text: `✅ Información de *${baseCmd.toUpperCase()}* actualizada correctamente.` }, { quoted: m });
                    return;
                }

                if (command === 'ayuda' || command === 'comandos') {
                    let text = `🤖 *LISTA DE COMANDOS - TIENDA SAMANTHA*\n\n`;
                    text += `👤 *Comandos Públicos:*\n• *.menu / .tienda*\n• *.stock*\n• *.saldo*\n• *.comprar <producto>*\n• *.pago*\n• *.soporte*\n• *.diamantes / .actas / .rfc / .seguidores / .ofertas / .certificados / .infonavit / .imss*\n\n`;
                    text += `👑 *Admins:*\n• *.versaldo @usuario*\n• *.historial @usuario*\n• *.addsaldo @usuario <cantidad>*\n• *.removesaldo @usuario <cantidad>*\n• *.setprecio <producto> <precio>*\n• *.addstock <producto> <datos>*\n• *.delstock <producto>*\n• *.setpago <info>*\n• *.set<comando> <texto/foto>*\n• *.ventas*\n• *.abrir / .cerrar*\n• *.todo <mensaje>*\n• *.promocion <texto>*\n• *.welcome / .bye <on/off>*\n• *.setwelcome / .setbye <texto/foto>*\n• *.expulsar / .kick @usuario*`;
                    await sock.sendMessage(from, { text }, { quoted: m });
                } else if (command === 'soporte') {
                    await sock.sendMessage(from, { text: `🛠️ *Soporte - SAMANTHA LA HACKER*\n\n👉 wa.me/521XXXXXXXXXX` }, { quoted: m });
                } else if (command === 'versaldo' || command === 'verbalance') {
                    if (!(await isAdmin())) return;
                    const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    if (!mentioned) return sock.sendMessage(from, { text: '❌ Etiqueta a la persona.' }, { quoted: m });
                    const base = obtenerNumeroBase(mentioned);
                    let userSaldo = 0;
                    for (const key in db.saldos) {
                        if (obtenerNumeroBase(key) === base) { userSaldo = db.saldos[key]; break; }
                    }
                    await sock.sendMessage(from, { text: `💰 @${mentioned.split('@')[0]}: *$${userSaldo} MXN*`, mentions: [mentioned] }, { quoted: m });
                } else if (command === 'historial' || command === 'compras') {
                    if (!(await isAdmin())) return;
                    const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
                    if (!mentioned) return sock.sendMessage(from, { text: '❌ Etiqueta a la persona.' }, { quoted: m });
                    const base = obtenerNumeroBase(mentioned);
                    const compras = (db.ventas || []).filter(v => obtenerNumeroBase(v.comprador) === base).slice(-20);
                    if (!compras.length) return sock.sendMessage(from, { text: `📁 Sin compras registradas.`, mentions: [mentioned] }, { quoted: m });
                    let text = `📜 *HISTORIAL*\n\n`;
                    compras.forEach((v, i) => { text += `${i + 1}. *${v.producto.toUpperCase()}* - $${v.precio} MXN\n`; });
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
                    const metadata = await sock.groupMetadata(from);
                    const members = metadata.participants.map(p => p.id);
                    await sock.sendMessage(from, { text: `🚨 *¡NUEVA PROMOCIÓN!*\n\n${promoText}`, mentions: members });
                } else if (command === 'todo' || command === 'todos') {
                    if (!(await isAdmin())) return;
                    const metadata = await sock.groupMetadata(from);
                    const members = metadata.participants.map(p => p.id);
                    await sock.sendMessage(from, { text: args.join(' ') || '📣 *¡ATENCIÓN A TODOS!*', mentions: members }, { quoted: m });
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
                    let text = `🛒 *MENÚ DE TIENDA SAMANTHA*\n\n👤 *Saldo:* $${db.saldos[sender] || 0} MXN\n\n`;
                    const productos = Object.keys(db.precios);
                    if (!productos.length) text += `_Sin productos._\n`;
                    else productos.forEach(p => { text += `• *${p.toUpperCase()}* - $${db.precios[p]} MXN (Stock: ${(db.stock[p] || []).length})\n`; });
                    await sock.sendMessage(from, { text }, { quoted: m });
                } else if (command === 'saldo') {
                    await sock.sendMessage(from, { text: `💰 Saldo: *$${db.saldos[sender] || 0} MXN*` }, { quoted: m });
                } else if (command === 'stock') {
                    let text = `📦 *STOCK:*\n\n`;
                    for (const p in db.precios) text += `• *${p.toUpperCase()}*: ${(db.stock[p] || []).length}\n`;
                    await sock.sendMessage(from, { text }, { quoted: m });
                } else if (command === 'pago') {
                    await sock.sendMessage(from, { text: `${db.pago || 'Sin datos bancarios.'}\n\n*PAGOS DE TRANSFERENCIAS*` }, { quoted: m });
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
                    ultimas.forEach((v, i) => { text += `${i + 1}. *${v.producto.toUpperCase()}* - $${v.precio} MXN\n`; });
                    await sock.sendMessage(from, { text, mentions: ultimas.map(v => v.comprador) }, { quoted: m });
                } else if (command === 'abrir' || command === 'cerrar') {
                    if (!(await isAdmin())) return;
                    await sock.groupSettingUpdate(from, command === 'abrir' ? 'not_announcement' : 'announcement');
                    await sock.sendMessage(from, { text: `✅ Grupo ${command === 'abrir' ? 'abierto' : 'cerrado'}.` }, { quoted: m });
                } else if (command === 'comprar') {
                    const producto = args[0]?.toLowerCase();
                    if (!producto || !db.precios[producto]) return sock.sendMessage(from, { text: '❌ Producto no válido.' }, { quoted: m });
                    const precio = db.precios[producto];
                    if ((db.saldos[sender] || 0) < precio) return sock.sendMessage(from, { text: '❌ Saldo insuficiente.' }, { quoted: m });
                    if (!db.stock[producto]?.length) return sock.sendMessage(from, { text: '❌ Agotado.' }, { quoted: m });
                    db.saldos[sender] -= precio;
                    const cuentaEntregada = db.stock[producto].shift();
                    db.ventas.push({ comprador: sender, producto, precio, fecha: new Date().toISOString() });
                    saveDB(db);
                    await sock.sendMessage(from, { text: `🎉 *¡COMPRA EXITOSA!*\n📦 ${producto.toUpperCase()}\n🔑 ${cuentaEntregada}`, mentions: [sender] }, { quoted: m });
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
