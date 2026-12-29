require('dotenv').config();
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const mineflayer = require('mineflayer');
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');
const fetch = require('node-fetch');

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const OWNER_ID = process.env.OWNER_ID;
const MC_HOST = process.env.MC_HOST || 'localhost';
const MC_PORT = parseInt(process.env.MC_PORT || '25565');
const MC_VERSION = process.env.MC_VERSION || '1.21.11';
const PROFILES_FOLDER = process.env.PROFILES_FOLDER || './profiles';
const BASE_URL = process.env.BASE_URL || 'https://minecraft-afk-lnnr.onrender.com';
const SESSION_SECRET = process.env.SESSION_SECRET || 'minecraft-afk-secret-change-me';
const STORAGE_CHANNEL_ID = process.env.STORAGE_CHANNEL_ID || '';

if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !OWNER_ID) {
  console.error('Missing DISCORD_TOKEN / DISCORD_CLIENT_ID / OWNER_ID');
  process.exit(1);
}

let bot = null;
let isConnected = false;
let actionTimer = null;
let sneakOn = false;
let leftClickOn = false;
let rightClickOn = false;
let rightHoldOn = false;
let blockContainers = true;
let leftClickCounter = 0;
let rightClickCounter = 0;

if (!fs.existsSync(PROFILES_FOLDER)) fs.mkdirSync(PROFILES_FOLDER, { recursive: true });

const discord = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages] });

const commands = [
  new SlashCommandBuilder().setName('join').setDescription('連線伺服器')
    .addStringOption(o => o.setName('ip').setDescription('伺服器 IP').setRequired(false))
    .addIntegerOption(o => o.setName('port').setDescription('埠號').setRequired(false)),
  new SlashCommandBuilder().setName('leave').setDescription('斷線'),
  new SlashCommandBuilder().setName('status').setDescription('查看狀態'),
  new SlashCommandBuilder().setName('sneak').setDescription('開關蹲下')
    .addBooleanOption(o => o.setName('enable').setDescription('true=開 false=關').setRequired(true)),
  new SlashCommandBuilder().setName('leftclick').setDescription('左鍵連點每12gt')
    .addBooleanOption(o => o.setName('enable').setDescription('true=開 false=關').setRequired(true)),
  new SlashCommandBuilder().setName('rightclick').setDescription('右鍵連點每6gt')
    .addBooleanOption(o => o.setName('enable').setDescription('true=開 false=關').setRequired(true)),
  new SlashCommandBuilder().setName('righthold').setDescription('右鍵長按')
    .addBooleanOption(o => o.setName('enable').setDescription('true=開 false=關').setRequired(true)),
  new SlashCommandBuilder().setName('rightonce').setDescription('右鍵點一次'),
  new SlashCommandBuilder().setName('lookat').setDescription('設定視角')
    .addNumberOption(o => o.setName('yaw').setDescription('偏航角 度').setRequired(true))
    .addNumberOption(o => o.setName('pitch').setDescription('俯仰角 度').setRequired(true)),
  new SlashCommandBuilder().setName('chat').setDescription('遊戲內說話')
    .addStringOption(o => o.setName('message').setDescription('要說的內容').setRequired(true)),
].map(c => c.toJSON());

async function registerCommands() {
  try {
    const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
    await rest.put(Routes.applicationCommands(DISCORD_CLIENT_ID), { body: commands });
    console.log('Discord commands registered');
  } catch (e) {
    console.error('Register failed:', e.message);
  }
}

function safeControl(name, state) {
  try {
    if (bot && bot.entity) bot.setControlState(name, state);
  } catch (e) {}
}

function stopActions() {
  if (actionTimer) { clearInterval(actionTimer); actionTimer = null; }
  safeControl('sneak', false);
  sneakOn = leftClickOn = rightClickOn = rightHoldOn = false;
  leftClickCounter = rightClickCounter = 0;
}

function startLoop() {
  if (actionTimer) clearInterval(actionTimer);
  actionTimer = setInterval(() => {
    if (!bot || !bot.entity || !isConnected) return;
    safeControl('sneak', sneakOn);

    if (leftClickOn) {
      leftClickCounter++;
      if (leftClickCounter >= 12) {
        leftClickCounter = 0;
        try {
          bot.swingArm('right');
          const entity = bot.entityAtCursor(3.5);
          if (entity && entity.type !== 'object') {
            bot.attack(entity, true);
          } else {
            const block = bot.blockAtCursor(4);
            if (block && block.name !== 'air') {
              bot.dig(block, true).catch(() => {});
            }
          }
        } catch (e) {}
      }
    }

    if (rightClickOn) {
      rightClickCounter++;
      if (rightClickCounter >= 6) {
        rightClickCounter = 0;
        try {
          const block = bot.blockAtCursor(4);
          if (block && block.name !== 'air') {
            bot.activateBlock(block).catch(() => { try { bot.activateItem(false); } catch (e2) {} });
          } else {
            bot.activateItem(false);
          }
        } catch (e) {}
      }
    }

    if (rightHoldOn) {
      try {
        const block = bot.blockAtCursor(4);
        if (block && block.name !== 'air') {
          bot.activateBlock(block).catch(() => { try { bot.activateItem(false); } catch (e2) {} });
        } else {
          bot.activateItem(false);
        }
      } catch (e) {}
    }
  }, 50);
}

function ensureLoop() {
  if (sneakOn || leftClickOn || rightClickOn || rightHoldOn) startLoop();
  else {
    if (actionTimer) { clearInterval(actionTimer); actionTimer = null; }
    safeControl('sneak', false);
  }
}


async function loadProfilesFromDiscord() {
  if (!STORAGE_CHANNEL_ID || !discord.isReady()) return;
  try {
    const ch = await discord.channels.fetch(STORAGE_CHANNEL_ID);
    if (!ch) return;
    const messages = await ch.messages.fetch({ limit: 20 });
    const mine = messages.find(m =>
      m.author.id === discord.user.id &&
      m.attachments.size > 0 &&
      [...m.attachments.values()].some(a => a.name === 'afk-profiles.json')
    );
    if (!mine) {
      console.log('No saved profile in storage channel');
      return;
    }
    const att = [...mine.attachments.values()].find(a => a.name === 'afk-profiles.json');
    const res = await fetch(att.url);
    const data = await res.json();
    if (!fs.existsSync(PROFILES_FOLDER)) fs.mkdirSync(PROFILES_FOLDER, { recursive: true });
    for (const [name, body] of Object.entries(data)) {
      fs.writeFileSync(path.join(PROFILES_FOLDER, name), body, 'utf8');
    }
    console.log('Loaded profiles from Discord storage channel');
  } catch (e) {
    console.error('Load profiles failed:', e.message);
  }
}

async function saveProfilesToDiscord() {
  if (!STORAGE_CHANNEL_ID || !discord.isReady()) return;
  try {
    if (!fs.existsSync(PROFILES_FOLDER)) return;
    const files = fs.readdirSync(PROFILES_FOLDER);
    if (files.length === 0) return;
    const data = {};
    for (const name of files) {
      const fp = path.join(PROFILES_FOLDER, name);
      if (fs.statSync(fp).isFile() && name !== 'afk-profiles.json') {
        data[name] = fs.readFileSync(fp, 'utf8');
      }
    }
    const tmp = path.join(PROFILES_FOLDER, 'afk-profiles.json');
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    const ch = await discord.channels.fetch(STORAGE_CHANNEL_ID);
    if (!ch) return;
    const messages = await ch.messages.fetch({ limit: 20 });
    const existing = messages.find(m =>
      m.author.id === discord.user.id &&
      (m.content === 'AFK_PROFILE' || m.content.startsWith('AFK_PROFILE'))
    );
    if (existing) {
      await existing.edit({
        content: 'AFK_PROFILE',
        files: [{ attachment: tmp, name: 'afk-profiles.json' }]
      });
      console.log('Updated profiles in Discord storage channel');
    } else {
      await ch.send({ content: 'AFK_PROFILE', files: [{ attachment: tmp, name: 'afk-profiles.json' }] });
      console.log('Saved profiles to Discord storage channel');
    }
    try { fs.unlinkSync(tmp); } catch (e) {}
  } catch (e) {
    console.error('Save profiles failed:', e.message);
  }
}

function createBot(host, port) {
  if (bot) {
    try { bot.removeAllListeners(); bot.quit(); } catch (e) {}
    bot = null;
  }
  isConnected = false;
  stopActions();
  console.log(`Connecting to ${host}:${port} (${MC_VERSION})...`);

  bot = mineflayer.createBot({
    host,
    port,
    version: MC_VERSION,
    auth: 'microsoft',
    profilesFolder: PROFILES_FOLDER,
    hideErrors: false
  });

  bot.once('spawn', () => {
    isConnected = true;
    console.log(`Spawned as ${bot.username}`);
  });

  bot.on('login', () => {
    console.log('Microsoft login success');
    setTimeout(() => saveProfilesToDiscord(), 2000);
  });

  bot.on('error', (err) => {
    console.error('Bot error:', err.message);
    isConnected = false;
  });

  bot.on('kicked', (reason) => {
    console.log('Kicked:', typeof reason === 'string' ? reason : JSON.stringify(reason));
    isConnected = false;
    stopActions();
  });

  bot.on('end', () => {
    isConnected = false;
    stopActions();
    console.log('Connection ended');
  });

  bot.on('windowOpen', (win) => {
    if (blockContainers) {
      setTimeout(() => {
        try { if (bot && bot.currentWindow) bot.closeWindow(win); } catch (e) {}
      }, 50);
    }
  });
}

function getInv() {
  if (!bot || !bot.inventory) {
    return { slots: [], quickBarSlot: 0, username: null, connected: false, sneak: false, leftClick: false, rightClick: false, rightHold: false, blockContainers, pos: null };
  }
  const slots = [];
  for (let i = 0; i < 46; i++) {
    const it = bot.inventory.slots[i];
    slots.push(it ? { slot: i, name: it.name, count: it.count, displayName: it.displayName || it.name } : null);
  }
  let pos = null;
  if (bot.entity) {
    const p = bot.entity.position;
    pos = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  }
  return {
    slots,
    quickBarSlot: bot.quickBarSlot || 0,
    username: bot.username,
    connected: isConnected,
    sneak: sneakOn,
    leftClick: leftClickOn,
    rightClick: rightClickOn,
    rightHold: rightHoldOn,
    blockContainers,
    pos
  };
}

discord.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.user.id !== OWNER_ID) {
    return interaction.reply({ content: '無權限', flags: 64 });
  }
  const cmd = interaction.commandName;
  try {
    if (cmd === 'join') {
      const ip = interaction.options.getString('ip') || MC_HOST;
      const port = interaction.options.getInteger('port') || MC_PORT;
      await interaction.reply({ content: `連線中 ${ip}:${port}...`, flags: 64 });
      createBot(ip, port);
    } else if (cmd === 'leave') {
      stopActions();
      if (bot) { try { bot.quit(); } catch (e) {} bot = null; }
      isConnected = false;
      await interaction.reply({ content: '已斷線', flags: 64 });
    } else if (cmd === 'status') {
      const e = new EmbedBuilder().setTitle('狀態').setColor(isConnected ? 0x00ff00 : 0xff0000)
        .addFields(
          { name: '連線', value: isConnected ? '是' : '否', inline: true },
          { name: '名稱', value: bot?.username || '-', inline: true },
          { name: '蹲下', value: sneakOn ? '開' : '關', inline: true },
          { name: '左鍵', value: leftClickOn ? '開' : '關', inline: true },
          { name: '右鍵', value: rightClickOn ? '開' : '關', inline: true },
          { name: '長按', value: rightHoldOn ? '開' : '關', inline: true }
        );
      if (bot?.entity) {
        const p = bot.entity.position;
        e.addFields({ name: '座標', value: `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}` });
      }
      await interaction.reply({ embeds: [e], flags: 64 });
    } else if (cmd === 'sneak') {
      sneakOn = interaction.options.getBoolean('enable');
      safeControl('sneak', sneakOn);
      ensureLoop();
      await interaction.reply({ content: `蹲下 ${sneakOn ? '開' : '關'}`, flags: 64 });
    } else if (cmd === 'leftclick') {
      leftClickOn = interaction.options.getBoolean('enable');
      leftClickCounter = 0;
      ensureLoop();
      await interaction.reply({ content: `左鍵連點 ${leftClickOn ? '開' : '關'}`, flags: 64 });
    } else if (cmd === 'rightclick') {
      rightClickOn = interaction.options.getBoolean('enable');
      rightClickCounter = 0;
      ensureLoop();
      await interaction.reply({ content: `右鍵連點 ${rightClickOn ? '開' : '關'}`, flags: 64 });
    } else if (cmd === 'righthold') {
      rightHoldOn = interaction.options.getBoolean('enable');
      ensureLoop();
      await interaction.reply({ content: `右鍵長按 ${rightHoldOn ? '開' : '關'}`, flags: 64 });
    } else if (cmd === 'rightonce') {
      if (bot && isConnected) {
        try { bot.activateItem(false); } catch (e) {}
        await interaction.reply({ content: '右鍵一次', flags: 64 });
      } else await interaction.reply({ content: '未連線', flags: 64 });
    } else if (cmd === 'lookat') {
      const yaw = interaction.options.getNumber('yaw') * Math.PI / 180;
      const pitch = interaction.options.getNumber('pitch') * Math.PI / 180;
      if (bot && isConnected) {
        bot.look(yaw, pitch, true);
        await interaction.reply({ content: '已轉向', flags: 64 });
      } else await interaction.reply({ content: '未連線', flags: 64 });
    } else if (cmd === 'chat') {
      const msg = interaction.options.getString('message');
      if (bot && isConnected) {
        bot.chat(msg);
        await interaction.reply({ content: `已送出: ${msg}`, flags: 64 });
      } else await interaction.reply({ content: '未連線', flags: 64 });
    }
  } catch (err) {
    console.error(err);
    try { await interaction.reply({ content: '錯誤: ' + err.message, flags: 64 }); } catch (e) {}
  }
});

async function onDiscordReady() {
  console.log(`Discord ready: ${discord.user.tag}`);
  await registerCommands();
  await loadProfilesFromDiscord();
}
discord.once('clientReady', onDiscordReady);
discord.once('ready', onDiscordReady);
discord.login(DISCORD_TOKEN);

const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.json());
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 60 * 60 * 1000, sameSite: 'lax' }
}));

function requireAuth(req, res, next) {
  if (req.session && req.session.userId === OWNER_ID) return next();
  return res.redirect('/');
}

app.get('/', (req, res) => {
  if (req.session && req.session.userId === OWNER_ID) return res.redirect('/inventory');
  res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Minecraft AFK Bot</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#0a1628,#1a3a6b,#0d2137);font-family:system-ui,sans-serif;overflow:hidden}
.bg{position:fixed;inset:0;z-index:0}
.bg span{position:absolute;border-radius:50%;background:rgba(100,180,255,.12);animation:f 14s infinite}
@keyframes f{0%,100%{transform:translateY(0) scale(1);opacity:.25}50%{transform:translateY(-90px) scale(1.4);opacity:.6}}
.card{position:relative;z-index:1;background:rgba(15,30,60,.88);backdrop-filter:blur(18px);border:1px solid rgba(100,180,255,.25);border-radius:24px;padding:48px 40px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.5);animation:in .7s ease}
@keyframes in{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
h1{color:#7ec8ff;font-size:28px;margin-bottom:8px}
p{color:#8ab4d4;margin-bottom:28px;font-size:14px}
.btn{display:inline-flex;align-items:center;gap:10px;background:linear-gradient(135deg,#5865F2,#7289DA);color:#fff;border:none;padding:14px 32px;border-radius:12px;font-size:16px;font-weight:600;cursor:pointer;text-decoration:none;transition:.25s;box-shadow:0 4px 20px rgba(88,101,242,.4)}
.btn:hover{transform:translateY(-2px);box-shadow:0 8px 28px rgba(88,101,242,.55)}
</style></head><body>
<div class="bg">${Array.from({length:18},()=>`<span style="left:${Math.random()*100}%;top:${Math.random()*100}%;animation-delay:${Math.random()*10}s;width:${12+Math.random()*28}px;height:${12+Math.random()*28}px"></span>`).join('')}</div>
<div class="card"><h1>Minecraft AFK Bot</h1><p>Inventory & Control Panel</p>
<a class="btn" href="/auth/discord">Login with Discord</a></div></body></html>`);
});

app.get('/auth/discord', (req, res) => {
  if (!DISCORD_CLIENT_SECRET) return res.status(500).send('DISCORD_CLIENT_SECRET not set');
  const params = new URLSearchParams({
    client_id: DISCORD_CLIENT_ID,
    redirect_uri: `${BASE_URL}/callback`,
    response_type: 'code',
    scope: 'identify'
  });
  res.redirect(`https://discord.com/api/oauth2/authorize?${params}`);
});

app.get('/callback', async (req, res) => {
  const code = req.query.code;
  if (!code) return res.redirect('/');
  try {
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${BASE_URL}/callback`
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) return res.redirect('/');
    const userRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const user = await userRes.json();
    if (user.id !== OWNER_ID) return res.send('<h1 style="color:#f66;text-align:center;margin-top:80px">Access Denied</h1>');
    req.session.userId = user.id;
    req.session.username = user.username;
    res.redirect('/inventory');
  } catch (e) {
    console.error('OAuth error:', e);
    res.redirect('/');
  }
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.get('/api/inventory', requireAuth, (req, res) => {
  res.json(getInv());
});

app.post('/api/action', requireAuth, async (req, res) => {
  const { type, slot, value } = req.body;
  try {
    if (type === 'join') {
      const ip = value?.ip || MC_HOST;
      const port = value?.port || MC_PORT;
      createBot(ip, port);
      return res.json({ ok: true });
    }
    if (type === 'leave') {
      stopActions();
      if (bot) { try { bot.quit(); } catch (e) {} bot = null; }
      isConnected = false;
      return res.json({ ok: true });
    }
    if (!bot || !isConnected) {
      if (['sneak','leftclick','rightclick','righthold','blockContainers','setHotbar','click','dropAll','chat','rightonce','lookat'].includes(type)) {
        return res.json({ ok: false, error: 'Not connected' });
      }
    }
    if (type === 'sneak') { sneakOn = !!value; safeControl('sneak', sneakOn); ensureLoop(); }
    else if (type === 'leftclick') { leftClickOn = !!value; leftClickCounter = 0; ensureLoop(); }
    else if (type === 'rightclick') { rightClickOn = !!value; rightClickCounter = 0; ensureLoop(); }
    else if (type === 'righthold') { rightHoldOn = !!value; ensureLoop(); }
    else if (type === 'blockContainers') { blockContainers = !!value; }
    else if (type === 'setHotbar') { bot.setQuickBarSlot(parseInt(slot)); }
    else if (type === 'rightonce') { try { bot.activateItem(false); } catch (e) {} }
    else if (type === 'chat') { if (value) bot.chat(String(value)); }
    else if (type === 'lookat') {
      const yaw = (value?.yaw || 0) * Math.PI / 180;
      const pitch = (value?.pitch || 0) * Math.PI / 180;
      bot.look(yaw, pitch, true);
    }
    else if (type === 'dropAll') {
      for (let i = 0; i < 46; i++) {
        const item = bot.inventory.slots[i];
        if (item) {
          try { await bot.tossStack(item); } catch (e) {}
          await new Promise(r => setTimeout(r, 40));
        }
      }
    }
    else if (type === 'click') {
      const s = parseInt(slot);
      const mouse = value === 'right' ? 1 : 0;
      try { await bot.clickWindow(s, mouse, 0); } catch (e) {}
    }
    else if (type === 'swap') {
      const a = parseInt(slot);
      const b = parseInt(value);
      try {
        await bot.clickWindow(a, 0, 0);
        await bot.clickWindow(b, 0, 0);
        await bot.clickWindow(a, 0, 0);
      } catch (e) {}
    }
    else if (type === 'dropOne') {
      const s = parseInt(slot);
      try {
        await bot.clickWindow(s, 0, 0);
        await bot.clickWindow(-999, 0, 0);
      } catch (e) {}
    }
    else if (type === 'dropStack') {
      const s = parseInt(slot);
      const item = bot.inventory.slots[s];
      if (item) {
        try { await bot.tossStack(item); } catch (e) {}
      }
    }
    res.json({ ok: true, inv: getInv() });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

app.get('/inventory', requireAuth, (req, res) => {
  res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Inventory</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{min-height:100vh;background:#1a1a2e;font-family:system-ui,sans-serif;color:#ddd;padding:12px}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px}
.top h1{font-size:16px;color:#7ec8ff}
.info{font-size:12px;color:#9ab}
a{color:#7ec8ff;font-size:12px;text-decoration:none}
.panel{background:#16213e;border:1px solid #2a3a5c;border-radius:10px;padding:10px;margin-bottom:10px}
.row{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px}
.btn{padding:6px 11px;border-radius:6px;border:1px solid #3a5080;background:#1e2d4a;color:#cde;cursor:pointer;font-size:12px}
.btn:hover{background:#2a4060}
.btn.on{background:#1a5c35;border-color:#3d9a5f;color:#b8f0c8}
.btn.red{background:#5c1a1a;border-color:#a33}
.btn.blue{background:#1a3a6c;border-color:#4a7ad0}
.chat{display:flex;gap:6px}.chat input{flex:1;padding:7px 10px;border-radius:6px;border:1px solid #3a5080;background:#0f1a30;color:#dde;font-size:13px;outline:none}
.chat button{padding:7px 12px;border-radius:6px;border:none;background:#5865F2;color:#fff;cursor:pointer;font-size:12px}
.join-row input{width:130px;padding:5px 8px;border-radius:6px;border:1px solid #3a5080;background:#0f1a30;color:#dde;font-size:12px}
.mc{width:max-content;margin:12px auto;background:#c6c6c6;border:3px solid #555;border-radius:2px;padding:10px 12px 12px;box-shadow:inset 2px 2px 0 #fff, inset -2px -2px 0 #555, 4px 4px 0 rgba(0,0,0,.35);image-rendering:pixelated;user-select:none}
.mc-title{font-size:13px;color:#404040;margin-bottom:6px;font-family:monospace}
.mc-top{display:flex;gap:10px;margin-bottom:10px;align-items:flex-start}
.armor{display:flex;flex-direction:column;gap:2px}
.craft-wrap{display:flex;align-items:center;gap:6px;margin-left:8px}
.craft{display:grid;grid-template-columns:repeat(2,40px);gap:2px}
.result{width:40px;height:40px}
.offhand-wrap{margin-left:auto;display:flex;flex-direction:column;align-items:center;gap:2px;font-size:10px;color:#555}
.grid{display:grid;gap:2px}
.grid.main{grid-template-columns:repeat(9,40px);margin:6px 0}
.grid.hot{grid-template-columns:repeat(9,40px)}
.slot{width:40px;height:40px;background:#8b8b8b;border:2px solid;border-color:#373737 #fff #fff #373737;position:relative;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:9px;color:#111;text-align:center;line-height:1.05;overflow:hidden;word-break:break-all;padding:1px}
.slot:hover{outline:1px solid #fff}
.slot.active{outline:2px solid #ff0}
.slot .cnt{position:absolute;right:2px;bottom:1px;font-size:11px;font-weight:700;color:#fff;text-shadow:1px 1px 0 #000, -1px -1px 0 #000}
.slot.drag-over{outline:2px solid #4af;background:#9ab}
.slot.dragging{opacity:.45}
.status{text-align:center;font-size:12px;color:#8ab;margin-top:8px}
#ctx{display:none;position:fixed;z-index:99;background:#2b2b2b;border:1px solid #666;border-radius:6px;min-width:140px;box-shadow:0 6px 20px rgba(0,0,0,.5);padding:4px 0}
#ctx div{padding:8px 14px;font-size:13px;cursor:pointer;color:#eee}
#ctx div:hover{background:#444}
.cursor-item{position:fixed;pointer-events:none;z-index:100;width:36px;height:36px;background:rgba(139,139,139,.9);border:1px solid #333;font-size:9px;display:flex;align-items:center;justify-content:center;text-align:center;color:#111}
</style></head><body>
<div class="top">
  <h1>Inventory Control</h1>
  <div><span class="info" id="userInfo">-</span> · <a href="/logout">Logout</a></div>
</div>
<div class="panel">
  <div class="row">
    <button class="btn blue" onclick="doJoin()">Join</button>
    <button class="btn red" onclick="doLeave()">Leave</button>
    <button class="btn" id="btnSneak" onclick="tog('sneak')">Sneak OFF</button>
    <button class="btn" id="btnLeft" onclick="tog('leftclick')">LeftClick OFF</button>
    <button class="btn" id="btnRight" onclick="tog('rightclick')">RightClick OFF</button>
    <button class="btn" id="btnHold" onclick="tog('righthold')">RightHold OFF</button>
    <button class="btn" id="btnBlock" onclick="tog('blockContainers')">BlockCont ON</button>
    <button class="btn" onclick="act('rightonce')">Use Once</button>
    <button class="btn red" onclick="act('dropAll')">Drop All</button>
    <button class="btn" onclick="refresh()">Refresh</button>
  </div>
  <div class="row join-row">
    <input id="joinIp" placeholder="IP">
    <input id="joinPort" placeholder="Port" value="25565" style="width:70px">
  </div>
  <div class="chat">
    <input id="chatInput" placeholder="聊天或指令..." onkeydown="if(event.key==='Enter')sendChat()">
    <button onclick="sendChat()">Send</button>
  </div>
</div>

<div class="mc">
  <div class="mc-title">Inventory</div>
  <div class="mc-top">
    <div class="armor" id="armor"></div>
    <div class="craft-wrap">
      <div class="craft" id="craft"></div>
      <div style="font-size:18px;color:#555">→</div>
      <div class="slot result" id="craftResult"></div>
    </div>
    <div class="offhand-wrap"><div class="slot" id="offhand"></div>off</div>
  </div>
  <div class="grid main" id="main"></div>
  <div class="grid hot" id="hot"></div>
</div>
<div class="status" id="status">Loading...</div>
<div id="ctx"></div>
<div class="cursor-item" id="cursorItem" style="display:none"></div>

<script>
let inv={};
let dragFrom=null;
let ctxSlot=null;
const cursorEl=document.getElementById('cursorItem');
const ctxEl=document.getElementById('ctx');

document.addEventListener('mousemove',e=>{
  if(cursorEl.style.display==='block'){
    cursorEl.style.left=(e.clientX+12)+'px';
    cursorEl.style.top=(e.clientY+12)+'px';
  }
});
document.addEventListener('click',()=>{ctxEl.style.display='none'});

async function refresh(){
  try{const r=await fetch('/api/inventory');inv=await r.json();render()}catch(e){document.getElementById('status').textContent='Error'}
}
function render(){
  document.getElementById('userInfo').textContent=(inv.username||'-')+(inv.connected?' ●':' ○');
  let st=inv.connected?'Online':'Offline';
  if(inv.pos) st+=' | '+inv.pos.x+', '+inv.pos.y+', '+inv.pos.z;
  document.getElementById('status').textContent=st;
  setBtn('btnSneak','Sneak',inv.sneak);
  setBtn('btnLeft','LeftClick',inv.leftClick);
  setBtn('btnRight','RightClick',inv.rightClick);
  setBtn('btnHold','RightHold',inv.rightHold);
  setBtn('btnBlock','BlockCont',inv.blockContainers);
  const armor=document.getElementById('armor');
  const craft=document.getElementById('craft');
  const main=document.getElementById('main');
  const hot=document.getElementById('hot');
  armor.innerHTML='';craft.innerHTML='';main.innerHTML='';hot.innerHTML='';
  [5,6,7,8].forEach(i=>armor.appendChild(mk(i)));
  [1,2,3,4].forEach(i=>craft.appendChild(mk(i)));
  const cr=document.getElementById('craftResult');
  cr.replaceWith(mk(0,'craftResult'));
  const oh=document.getElementById('offhand');
  const oh2=mk(45);
  oh2.id='offhand';
  oh.replaceWith(oh2);
  for(let i=9;i<36;i++) main.appendChild(mk(i));
  for(let i=36;i<45;i++) hot.appendChild(mk(i,true));
}
function setBtn(id,lab,on){const el=document.getElementById(id);el.textContent=lab+' '+(on?'ON':'OFF');el.className='btn'+(on?' on':'')}
function itemText(it){
  if(!it) return '';
  const n=it.name.replace('minecraft:','');
  return n+(it.count>1?'<div class="cnt">'+it.count+'</div>':'');
}
function mk(i,isHot){
  const d=document.createElement('div');
  d.className='slot'+(isHot===true&&inv.quickBarSlot===i-36?' active':'');
  d.dataset.slot=i;
  const it=inv.slots&&inv.slots[i];
  d.innerHTML=itemText(it);
  d.draggable=!!it;
  d.ondragstart=e=>{
    if(!it){e.preventDefault();return}
    dragFrom=i;
    d.classList.add('dragging');
    e.dataTransfer.effectAllowed='move';
    cursorEl.innerHTML=itemText(it);
    cursorEl.style.display='block';
  };
  d.ondragend=()=>{d.classList.remove('dragging');cursorEl.style.display='none';dragFrom=null};
  d.ondragover=e=>{e.preventDefault();d.classList.add('drag-over')};
  d.ondragleave=()=>d.classList.remove('drag-over');
  d.ondrop=async e=>{
    e.preventDefault();d.classList.remove('drag-over');cursorEl.style.display='none';
    if(dragFrom===null||dragFrom===i) return;
    await swapSlots(dragFrom,i);
    dragFrom=null;
  };
  d.onclick=async e=>{
    if(isHot===true){await act('setHotbar',i-36);return}
  };
  d.oncontextmenu=e=>{
    e.preventDefault();
    ctxSlot=i;
    ctxEl.innerHTML='';
    const items=[
      {t:'丟出 1 個',a:'dropOne'},
      {t:'丟出整組',a:'dropStack'},
      {t:'左鍵點擊',a:'clickLeft'},
      {t:'右鍵分半',a:'clickRight'}
    ];
    items.forEach(x=>{
      const el=document.createElement('div');
      el.textContent=x.t;
      el.onclick=ev=>{ev.stopPropagation();ctxEl.style.display='none';doCtx(x.a)};
      ctxEl.appendChild(el);
    });
    ctxEl.style.display='block';
    ctxEl.style.left=e.clientX+'px';
    ctxEl.style.top=e.clientY+'px';
  };
  return d;
}
async function swapSlots(a,b){
  await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'swap',slot:a,value:b})});
  setTimeout(refresh,200);
}
async function doCtx(a){
  if(ctxSlot===null) return;
  if(a==='dropOne') await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'dropOne',slot:ctxSlot})});
  if(a==='dropStack') await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'dropStack',slot:ctxSlot})});
  if(a==='clickLeft') await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'click',slot:ctxSlot,value:'left'})});
  if(a==='clickRight') await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'click',slot:ctxSlot,value:'right'})});
  setTimeout(refresh,200);
}
async function act(type,slot){
  await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,slot})});
  setTimeout(refresh,250);
}
async function tog(type){
  const map={sneak:'sneak',leftclick:'leftClick',rightclick:'rightClick',righthold:'rightHold',blockContainers:'blockContainers'};
  const val=!inv[map[type]||type];
  await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,value:val})});
  setTimeout(refresh,150);
}
async function doJoin(){
  const ip=document.getElementById('joinIp').value.trim()||undefined;
  const port=parseInt(document.getElementById('joinPort').value)||25565;
  await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'join',value:{ip,port}})});
  setTimeout(refresh,1000);
}
async function doLeave(){
  await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'leave'})});
  setTimeout(refresh,500);
}
async function sendChat(){
  const el=document.getElementById('chatInput');
  const msg=el.value.trim();
  if(!msg)return;
  await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'chat',value:msg})});
  el.value='';
}
refresh();
setInterval(refresh,2500);
</script></body></html>`);
});

app.get('/health', (req, res) => res.send('OK'));
app.get('/keepalive', (req, res) => {
  console.log('[KeepAlive]', new Date().toISOString());
  res.json({ ok: true, connected: isConnected, user: bot?.username || null });
});

app.listen(PORT, () => console.log(`HTTP on port ${PORT}`));
console.log('Bot starting...');
