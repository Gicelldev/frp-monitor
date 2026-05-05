const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
require('dotenv').config();

// ─── CONFIG ────────────────────────────────────────────────────────────────
const BOT_TOKEN   = process.env.BOT_TOKEN;
const CHAT_ID     = process.env.CHAT_ID;
const FRP_URL     = process.env.FRP_URL || 'http://43.133.139.179:7500';
const FRP_USER    = process.env.FRP_USER || '';
const FRP_PASS    = process.env.FRP_PASS || '';
const POLL_MS     = parseInt(process.env.POLL_MS || '15000'); // default 15 detik

// ─── INIT ───────────────────────────────────────────────────────────────────
const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// Simpan state terakhir untuk deteksi perubahan
let lastState = {}; // { proxyName: 'online'|'offline' }
let monitorInterval = null;
let isMonitoring = false;

// ─── HELPERS ────────────────────────────────────────────────────────────────
function getAxiosConfig() {
  const cfg = { timeout: 8000 };
  if (FRP_USER && FRP_PASS) {
    cfg.auth = { username: FRP_USER, password: FRP_PASS };
  }
  return cfg;
}

async function fetchServerInfo() {
  const res = await axios.get(`${FRP_URL}/api/serverinfo`, getAxiosConfig());
  return res.data;
}

async function fetchProxies() {
  const res = await axios.get(`${FRP_URL}/api/proxy/tcp`, getAxiosConfig());
  return res.data.proxies || [];
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function statusEmoji(status) {
  return status === 'online' ? '🟢' : '🔴';
}

function buildStatusMessage(proxies, serverInfo) {
  const online  = proxies.filter(p => p.status === 'online');
  const offline = proxies.filter(p => p.status === 'offline');

  let msg = `📡 *FRP Monitor Dashboard*\n`;
  msg += `\`${FRP_URL}\`\n`;
  msg += `🕐 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}\n`;
  msg += `─────────────────────\n`;

  if (serverInfo) {
    msg += `⚙️ *Server Info*\n`;
    msg += `  • Versi: \`${serverInfo.version}\`\n`;
    msg += `  • Port FRP: \`${serverInfo.bindPort}\`\n`;
    msg += `  • Koneksi aktif: \`${serverInfo.curConns}\`\n`;
    msg += `  • Client terhubung: \`${serverInfo.clientCounts}\`\n`;
    msg += `  • Traffic ↑ \`${formatBytes(serverInfo.totalTrafficIn)}\` ↓ \`${formatBytes(serverInfo.totalTrafficOut)}\`\n`;
    msg += `─────────────────────\n`;
  }

  msg += `🟢 *Online (${online.length})* — 🔴 *Offline (${offline.length})*\n\n`;

  // Tampilkan yang online dulu
  if (online.length > 0) {
    msg += `🟢 *Proxy Online:*\n`;
    for (const p of online) {
      const port = p.conf?.remotePort || '-';
      const conns = p.curConns || 0;
      const trafficIn = formatBytes(p.todayTrafficIn || 0);
      const trafficOut = formatBytes(p.todayTrafficOut || 0);
      const activeTag = conns > 0 ? ` 👤 *DIGUNAKAN*` : '';
      msg += `  📌 \`${p.name}\`${activeTag}\n`;
      msg += `     🔌 Port: \`${port}\`\n`;
      msg += `     🔗 Koneksi: \`${conns}\`\n`;
      msg += `     📊 Traffic: ↑\`${trafficIn}\` ↓\`${trafficOut}\`\n`;
      msg += `     🕐 Start: \`${p.lastStartTime}\`\n\n`;
    }
  }

  // Tampilkan yang offline
  if (offline.length > 0) {
    msg += `🔴 *Proxy Offline:*\n`;
    for (const p of offline) {
      msg += `  ⬜ \`${p.name}\` — last: \`${p.lastCloseTime || '-'}\`\n`;
    }
  }

  return msg;
}

async function checkAndAlert() {
  try {
    const proxies = await fetchProxies();
    const currentState = {};

    for (const p of proxies) {
      currentState[p.name] = p.status;

      const prev = lastState[p.name];

      // Proxy baru muncul dan online
      if (prev === undefined && p.status === 'online') {
        await bot.sendMessage(CHAT_ID,
          `🆕 *Proxy Baru Online!*\n\n` +
          `📌 Nama: \`${p.name}\`\n` +
          `🔌 Port: \`${p.conf?.remotePort || '-'}\`\n` +
          `🕐 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`,
          { parse_mode: 'Markdown' }
        );
      }

      // Status berubah
      if (prev !== undefined && prev !== p.status) {
        const emoji = statusEmoji(p.status);
        const port = p.conf?.remotePort || '-';
        await bot.sendMessage(CHAT_ID,
          `${emoji} *Status Berubah!*\n\n` +
          `📌 Proxy: \`${p.name}\`\n` +
          `🔌 Port: \`${port}\`\n` +
          `📶 Status: \`${prev}\` → \`${p.status}\`\n` +
          `🕐 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`,
          { parse_mode: 'Markdown' }
        );
      }

      // Alert jika ada yang sedang digunakan (curConns > 0)
      const wasActive = lastState[`${p.name}_active`];
      const isActive  = (p.curConns || 0) > 0;
      if (!wasActive && isActive) {
        await bot.sendMessage(CHAT_ID,
          `👤 *RDP Sedang Digunakan!*\n\n` +
          `📌 Proxy: \`${p.name}\`\n` +
          `🔌 Port: \`${p.conf?.remotePort || '-'}\`\n` +
          `🔗 Koneksi aktif: \`${p.curConns}\`\n` +
          `🕐 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`,
          { parse_mode: 'Markdown' }
        );
      }
      if (wasActive && !isActive && p.status === 'online') {
        await bot.sendMessage(CHAT_ID,
          `👋 *RDP Selesai Digunakan*\n\n` +
          `📌 Proxy: \`${p.name}\`\n` +
          `🔌 Port: \`${p.conf?.remotePort || '-'}\`\n` +
          `🕐 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`,
          { parse_mode: 'Markdown' }
        );
      }

      currentState[`${p.name}_active`] = isActive;
    }

    lastState = currentState;
  } catch (err) {
    console.error('[Monitor Error]', err.message);
  }
}

function startMonitor() {
  if (isMonitoring) return false;
  isMonitoring = true;
  monitorInterval = setInterval(checkAndAlert, POLL_MS);
  checkAndAlert(); // langsung cek pertama kali
  return true;
}

function stopMonitor() {
  if (!isMonitoring) return false;
  clearInterval(monitorInterval);
  monitorInterval = null;
  isMonitoring = false;
  lastState = {};
  return true;
}

// ─── COMMANDS ───────────────────────────────────────────────────────────────
bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  await bot.sendMessage(chatId,
    `👋 *FRP Monitor Bot*\n\n` +
    `Monitor realtime proxy FRP kamu!\n\n` +
    `📋 *Commands:*\n` +
    `/status — Lihat status semua proxy\n` +
    `/online — Hanya tampil yang online\n` +
    `/server — Info server FRP\n` +
    `/monitor — Mulai monitoring otomatis\n` +
    `/stop — Stop monitoring otomatis\n` +
    `/help — Bantuan\n\n` +
    `💡 Kirim /monitor untuk mulai dapat notifikasi!`,
    { parse_mode: 'Markdown' }
  );
});

bot.onText(/\/status/, async (msg) => {
  const chatId = msg.chat.id;
  try {
    const [proxies, serverInfo] = await Promise.all([fetchProxies(), fetchServerInfo()]);
    await bot.sendMessage(chatId, buildStatusMessage(proxies, serverInfo), { parse_mode: 'Markdown' });
  } catch (err) {
    await bot.sendMessage(chatId, `❌ Gagal ambil data: \`${err.message}\``, { parse_mode: 'Markdown' });
  }
});

bot.onText(/\/online/, async (msg) => {
  const chatId = msg.chat.id;
  try {
    const proxies = await fetchProxies();
    const online = proxies.filter(p => p.status === 'online');
    if (online.length === 0) {
      return bot.sendMessage(chatId, '🔴 Tidak ada proxy yang online saat ini.');
    }
    let msg2 = `🟢 *Proxy Online (${online.length}):*\n\n`;
    for (const p of online) {
      const port  = p.conf?.remotePort || '-';
      const conns = p.curConns || 0;
      msg2 += `📌 \`${p.name}\`\n`;
      msg2 += `   🔌 Port: \`${port}\` | 👤 Koneksi: \`${conns}\`\n`;
      msg2 += `   ↑\`${formatBytes(p.todayTrafficIn)}\` ↓\`${formatBytes(p.todayTrafficOut)}\`\n\n`;
    }
    await bot.sendMessage(chatId, msg2, { parse_mode: 'Markdown' });
  } catch (err) {
    await bot.sendMessage(chatId, `❌ Error: \`${err.message}\``, { parse_mode: 'Markdown' });
  }
});

bot.onText(/\/server/, async (msg) => {
  const chatId = msg.chat.id;
  try {
    const info = await fetchServerInfo();
    const txt =
      `⚙️ *FRP Server Info*\n\n` +
      `📍 URL: \`${FRP_URL}\`\n` +
      `🔢 Versi: \`${info.version}\`\n` +
      `🔌 Bind Port: \`${info.bindPort}\`\n` +
      `🔗 Koneksi aktif: \`${info.curConns}\`\n` +
      `👥 Client terhubung: \`${info.clientCounts}\`\n` +
      `⏱️ Heartbeat timeout: \`${info.heartbeatTimeout}s\`\n` +
      `📊 Total Traffic:\n` +
      `   ↑ IN: \`${formatBytes(info.totalTrafficIn)}\`\n` +
      `   ↓ OUT: \`${formatBytes(info.totalTrafficOut)}\``;
    await bot.sendMessage(chatId, txt, { parse_mode: 'Markdown' });
  } catch (err) {
    await bot.sendMessage(chatId, `❌ Error: \`${err.message}\``, { parse_mode: 'Markdown' });
  }
});

bot.onText(/\/monitor/, async (msg) => {
  const chatId = msg.chat.id;
  const started = startMonitor();
  if (started) {
    await bot.sendMessage(chatId,
      `✅ *Monitoring dimulai!*\n\n` +
      `🔄 Cek setiap \`${POLL_MS / 1000}\` detik\n` +
      `📨 Notifikasi akan dikirim ke chat ini saat:\n` +
      `  • Proxy online/offline\n` +
      `  • RDP mulai/selesai digunakan\n` +
      `  • Proxy baru terdeteksi\n\n` +
      `Ketik /stop untuk berhenti.`,
      { parse_mode: 'Markdown' }
    );
  } else {
    await bot.sendMessage(chatId, '⚠️ Monitor sudah berjalan. Ketik /stop untuk berhenti.');
  }
});

bot.onText(/\/stop/, async (msg) => {
  const chatId = msg.chat.id;
  const stopped = stopMonitor();
  if (stopped) {
    await bot.sendMessage(chatId, '🛑 *Monitoring dihentikan.*', { parse_mode: 'Markdown' });
  } else {
    await bot.sendMessage(chatId, '⚠️ Monitor tidak sedang berjalan. Ketik /monitor untuk mulai.');
  }
});

bot.onText(/\/help/, async (msg) => {
  const chatId = msg.chat.id;
  await bot.sendMessage(chatId,
    `📖 *FRP Monitor Bot — Help*\n\n` +
    `/status — Status lengkap semua proxy\n` +
    `/online — Hanya proxy yang online\n` +
    `/server — Info server FRP\n` +
    `/monitor — Mulai auto-monitoring\n` +
    `/stop — Stop auto-monitoring\n` +
    `/help — Tampilkan bantuan ini\n\n` +
    `⚙️ *Config:*\n` +
    `URL: \`${FRP_URL}\`\n` +
    `Poll: setiap \`${POLL_MS / 1000}\` detik`,
    { parse_mode: 'Markdown' }
  );
});

// ─── START ──────────────────────────────────────────────────────────────────
console.log('🤖 FRP Monitor Bot started...');
console.log(`📡 Monitoring: ${FRP_URL}`);
console.log(`⏱️  Poll interval: ${POLL_MS}ms`);

// Auto-start monitoring saat bot nyala
if (CHAT_ID) {
  startMonitor();
  bot.sendMessage(CHAT_ID,
    `🚀 *FRP Monitor Bot Online!*\n` +
    `🔄 Auto-monitoring aktif (setiap ${POLL_MS / 1000}s)\n` +
    `📡 \`${FRP_URL}\``,
    { parse_mode: 'Markdown' }
  ).catch(() => {});
}
