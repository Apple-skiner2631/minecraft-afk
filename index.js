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
          const entity = bot.entityAtCursor(4);
          if (entity) bot.attack(entity);
          else {
            const block = bot.blockAtCursor(4);
            if (block) bot.dig(block, true).catch(() => {});
          }
        } catch (e) {}
      }
    }

    if (rightClickOn) {
      rightClickCounter++;
      if (rightClickCounter >= 6) {
        rightClickCounter = 0;
        try { bot.activateItem(false); } catch (e) {}
      }
    }

    if (rightHoldOn) {
      try { bot.activateItem(false); } catch (e) {}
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
    res.json({ ok: true, inv: getInv() });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

app.get('/inventory', requireAuth, (req, res) => {
  res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Inventory Control</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{min-height:100vh;background:linear-gradient(160deg,#0b1426,#132a4a,#0e1c33);font-family:system-ui,sans-serif;color:#d0e4ff;padding:14px}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}
.top h1{font-size:18px;color:#7ec8ff}
.info{font-size:12px;color:#8ab4d4}
a{color:#7ec8ff;text-decoration:none;font-size:12px}
.panel{background:rgba(15,30,55,.55);border:1px solid rgba(80,130,180,.22);border-radius:12px;padding:12px;margin-bottom:12px}
.row{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.btn{padding:7px 12px;border-radius:8px;border:1px solid rgba(100,180,255,.3);background:rgba(30,60,100,.55);color:#c0d8f0;cursor:pointer;font-size:12px}
.btn:hover{background:rgba(50,100,180,.45)}
.btn.on{background:rgba(40,140,80,.45);border-color:#4caf70;color:#a0f0b0}
.btn.red{background:rgba(140,40,40,.45);border-color:#e07070}
.btn.blue{background:rgba(50,80,180,.5);border-color:#7090e0}
.chat{display:flex;gap:6px}
.chat input{flex:1;padding:8px 10px;border-radius:8px;border:1px solid rgba(100,180,255,.3);background:rgba(20,40,70,.8);color:#d0e4ff;font-size:13px;outline:none}
.chat button{padding:8px 14px;border-radius:8px;border:none;background:#5865F2;color:#fff;cursor:pointer}
.label{font-size:11px;color:#6a9cc0;margin:8px 0 4px;text-align:center}
.grid{display:grid;gap:4px;justify-content:center;margin:0 auto 8px}
.grid.main{grid-template-columns:repeat(9,56px)}
.grid.hot{grid-template-columns:repeat(9,56px)}
.grid.armor{grid-template-columns:repeat(5,56px)}
.slot{width:56px;height:56px;background:rgba(20,40,70,.85);border:2px solid rgba(80,130,180,.35);border-radius:6px;display:flex;flex-direction:column;align-items:center;justify-content:center;cursor:pointer;position:relative;font-size:9px;text-align:center;padding:2px;overflow:hidden;word-break:break-all;line-height:1.1}
.slot:hover{border-color:#7ec8ff;transform:scale(1.04)}
.slot.active{border-color:#4caf70;box-shadow:0 0 8px rgba(76,175,112,.45)}
.slot .cnt{position:absolute;bottom:2px;right:4px;font-size:12px;font-weight:700;color:#fff;text-shadow:1px 1px 2px #000}
.status{text-align:center;font-size:12px;color:#6a9cc0;margin-top:8px}
.join-row input{width:140px;padding:6px 8px;border-radius:6px;border:1px solid rgba(100,180,255,.3);background:rgba(20,40,70,.8);color:#d0e4ff;font-size:12px}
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
    <input id="joinIp" placeholder="IP" value="">
    <input id="joinPort" placeholder="Port" value="25565" style="width:70px">
  </div>
  <div class="chat">
    <input id="chatInput" placeholder="聊天或指令..." onkeydown="if(event.key==='Enter')sendChat()">
    <button onclick="sendChat()">Send</button>
  </div>
</div>

<div class="label">Armor</div>
<div class="grid armor" id="armor"></div>
<div class="label">Inventory</div>
<div class="grid main" id="main"></div>
<div class="label">Hotbar</div>
<div class="grid hot" id="hot"></div>
<div class="status" id="status">Loading...</div>

<script>
let inv={};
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
  const main=document.getElementById('main');
  const hot=document.getElementById('hot');
  armor.innerHTML='';main.innerHTML='';hot.innerHTML='';
  [5,6,7,8,45].forEach(i=>armor.appendChild(mk(i)));
  for(let i=9;i<36;i++) main.appendChild(mk(i));
  for(let i=36;i<45;i++) hot.appendChild(mk(i,true));
}
function setBtn(id,lab,on){const el=document.getElementById(id);el.textContent=lab+' '+(on?'ON':'OFF');el.className='btn'+(on?' on':'')}
function mk(i,isHot){
  const d=document.createElement('div');
  d.className='slot'+(isHot&&inv.quickBarSlot===i-36?' active':'');
  const it=inv.slots&&inv.slots[i];
  if(it){
    const n=it.name.replace('minecraft:','');
    d.innerHTML=n+(it.count>1?'<div class="cnt">'+it.count+'</div>':'');
  }
  d.oncontextmenu=e=>{e.preventDefault();click(i,'right')};
  d.onclick=()=>{if(isHot)act('setHotbar',i-36);else click(i,'left')};
  return d;
}
async function click(slot,mouse){
  await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'click',slot,value:mouse})});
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
setInterval(refresh,2000);
</script></body></html>`);
});

app.get('/health', (req, res) => res.send('OK'));
app.get('/keepalive', (req, res) => {
  console.log('[KeepAlive]', new Date().toISOString());
  res.json({ ok: true, connected: isConnected, user: bot?.username || null });
});

app.listen(PORT, () => console.log(`HTTP on port ${PORT}`));
console.log('Bot starting...');
