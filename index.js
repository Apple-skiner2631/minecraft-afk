require('dotenv').config();
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const mineflayer = require('mineflayer');
const fs = require('fs');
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
const SESSION_SECRET = process.env.SESSION_SECRET || 'minecraft-afk-secret-key-change-me';

if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !OWNER_ID) {
  console.error('Missing DISCORD_TOKEN, DISCORD_CLIENT_ID or OWNER_ID');
  process.exit(1);
}

let bot = null;
let isConnected = false;
let actionInterval = null;
let sneakEnabled = false;
let leftClickEnabled = false;
let rightClickEnabled = false;
let rightHoldEnabled = false;
let blockContainers = false;

const discord = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = [
  new SlashCommandBuilder().setName('join').setDescription('Connect to Minecraft server')
    .addStringOption(o => o.setName('ip').setDescription('Server IP').setRequired(false))
    .addIntegerOption(o => o.setName('port').setDescription('Port').setRequired(false)),
  new SlashCommandBuilder().setName('leave').setDescription('Disconnect'),
  new SlashCommandBuilder().setName('status').setDescription('Bot status'),
  new SlashCommandBuilder().setName('sneak').setDescription('Toggle sneak')
    .addBooleanOption(o => o.setName('enable').setDescription('true/false').setRequired(true)),
  new SlashCommandBuilder().setName('leftclick').setDescription('Left click every 12gt')
    .addBooleanOption(o => o.setName('enable').setDescription('true/false').setRequired(true)),
  new SlashCommandBuilder().setName('rightclick').setDescription('Right click every 6gt')
    .addBooleanOption(o => o.setName('enable').setDescription('true/false').setRequired(true)),
  new SlashCommandBuilder().setName('righthold').setDescription('Right hold')
    .addBooleanOption(o => o.setName('enable').setDescription('true/false').setRequired(true)),
  new SlashCommandBuilder().setName('rightonce').setDescription('Right click once'),
  new SlashCommandBuilder().setName('lookat').setDescription('Set look direction')
    .addNumberOption(o => o.setName('yaw').setDescription('Yaw degrees').setRequired(true))
    .addNumberOption(o => o.setName('pitch').setDescription('Pitch degrees').setRequired(true)),
  new SlashCommandBuilder().setName('chat').setDescription('Send chat')
    .addStringOption(o => o.setName('message').setDescription('Message').setRequired(true)),
].map(c => c.toJSON());

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  try {
    await rest.put(Routes.applicationCommands(DISCORD_CLIENT_ID), { body: commands });
    console.log('Discord commands registered');
  } catch (e) {
    console.error('Register commands failed:', e.message);
  }
}

function createBot(host = MC_HOST, port = MC_PORT) {
  if (bot) { try { bot.quit(); } catch (e) {} bot = null; }
  console.log(`Connecting to ${host}:${port} (${MC_VERSION})...`);
  bot = mineflayer.createBot({
    host, port, version: MC_VERSION, auth: 'microsoft', profilesFolder: PROFILES_FOLDER
  });
  bot.once('spawn', () => {
    isConnected = true;
    console.log(`Spawned as ${bot.username}`);
  });
  bot.on('login', () => console.log('Microsoft login success'));
  bot.on('error', (err) => { console.error('Bot error:', err.message); isConnected = false; });
  bot.on('kicked', (r) => { console.log('Kicked:', r); isConnected = false; stopAllActions(); });
  bot.on('end', () => { isConnected = false; stopAllActions(); });
  bot.on('windowOpen', (win) => {
    if (blockContainers) {
      setTimeout(() => { try { bot.closeWindow(win); } catch (e) {} }, 100);
    }
  });
}

function stopAllActions() {
  if (actionInterval) { clearInterval(actionInterval); actionInterval = null; }
  if (bot && bot.entity) {
    bot.setControlState('sneak', false);
    bot.setControlState('attack', false);
    
  }
  sneakEnabled = leftClickEnabled = rightClickEnabled = rightHoldEnabled = false;
}

function startActionLoop() {
  if (actionInterval) clearInterval(actionInterval);
  let tick = 0;
  actionInterval = setInterval(() => {
    if (!bot || !bot.entity || !isConnected) return;
    tick++;
    bot.setControlState('sneak', sneakEnabled);
    if (leftClickEnabled && tick % 12 === 0) {
      bot.swingArm('right');
      bot.setControlState('attack', true);
      setTimeout(() => { if (bot) bot.setControlState('attack', false); }, 30);
    }
    if (rightClickEnabled && tick % 6 === 0) bot.activateItem();
    if (rightHoldEnabled) bot.activateItem();
  }, 50);
}

function ensureLoop() {
  if (sneakEnabled || leftClickEnabled || rightClickEnabled || rightHoldEnabled) startActionLoop();
  else stopAllActions();
}

function getInventoryData() {
  if (!bot || !bot.inventory) return { slots: [], heldItem: null, quickBarSlot: 0 };
  const slots = [];
  for (let i = 0; i < 46; i++) {
    const item = bot.inventory.slots[i];
    slots.push(item ? { slot: i, name: item.name, count: item.count, displayName: item.displayName } : null);
  }
  return {
    slots,
    heldItem: bot.heldItem ? { name: bot.heldItem.name, count: bot.heldItem.count } : null,
    quickBarSlot: bot.quickBarSlot,
    username: bot.username,
    connected: isConnected,
    sneak: sneakEnabled,
    leftClick: leftClickEnabled,
    rightClick: rightClickEnabled,
    rightHold: rightHoldEnabled,
    blockContainers
  };
}

discord.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.user.id !== OWNER_ID) {
    return interaction.reply({ content: 'No permission', flags: 64 });
  }
  const name = interaction.commandName;
  try {
    if (name === 'join') {
      const ip = interaction.options.getString('ip') || MC_HOST;
      const port = interaction.options.getInteger('port') || MC_PORT;
      await interaction.reply({ content: `Connecting to ${ip}:${port}...`, flags: 64 });
      createBot(ip, port);
    } else if (name === 'leave') {
      if (bot) { stopAllActions(); bot.quit(); bot = null; isConnected = false; }
      await interaction.reply({ content: 'Disconnected', flags: 64 });
    } else if (name === 'status') {
      const e = new EmbedBuilder().setTitle('Status').setColor(isConnected ? 0x00ff00 : 0xff0000)
        .addFields(
          { name: 'Connected', value: isConnected ? 'Yes' : 'No', inline: true },
          { name: 'Name', value: bot?.username || '-', inline: true },
          { name: 'Sneak', value: sneakEnabled ? 'On' : 'Off', inline: true },
          { name: 'LeftClick', value: leftClickEnabled ? 'On' : 'Off', inline: true },
          { name: 'RightClick', value: rightClickEnabled ? 'On' : 'Off', inline: true },
          { name: 'RightHold', value: rightHoldEnabled ? 'On' : 'Off', inline: true }
        );
      if (bot?.entity) {
        const p = bot.entity.position;
        e.addFields({ name: 'Pos', value: `${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}` });
      }
      await interaction.reply({ embeds: [e], flags: 64 });
    } else if (name === 'sneak') {
      sneakEnabled = interaction.options.getBoolean('enable');
      if (bot) bot.setControlState('sneak', sneakEnabled);
      ensureLoop();
      await interaction.reply({ content: `Sneak ${sneakEnabled ? 'ON' : 'OFF'}`, flags: 64 });
    } else if (name === 'leftclick') {
      leftClickEnabled = interaction.options.getBoolean('enable');
      ensureLoop();
      await interaction.reply({ content: `LeftClick ${leftClickEnabled ? 'ON' : 'OFF'}`, flags: 64 });
    } else if (name === 'rightclick') {
      rightClickEnabled = interaction.options.getBoolean('enable');
      ensureLoop();
      await interaction.reply({ content: `RightClick ${rightClickEnabled ? 'ON' : 'OFF'}`, flags: 64 });
    } else if (name === 'righthold') {
      rightHoldEnabled = interaction.options.getBoolean('enable');
      if (bot) 
      ensureLoop();
      await interaction.reply({ content: `RightHold ${rightHoldEnabled ? 'ON' : 'OFF'}`, flags: 64 });
    } else if (name === 'rightonce') {
      if (bot && isConnected) { bot.activateItem(); await interaction.reply({ content: 'Right once', flags: 64 }); }
      else await interaction.reply({ content: 'Not connected', flags: 64 });
    } else if (name === 'lookat') {
      const yaw = interaction.options.getNumber('yaw') * Math.PI / 180;
      const pitch = interaction.options.getNumber('pitch') * Math.PI / 180;
      if (bot && isConnected) { bot.look(yaw, pitch, true); await interaction.reply({ content: 'Look set', flags: 64 }); }
      else await interaction.reply({ content: 'Not connected', flags: 64 });
    } else if (name === 'chat') {
      const msg = interaction.options.getString('message');
      if (bot && isConnected) { bot.chat(msg); await interaction.reply({ content: `Sent: ${msg}`, flags: 64 }); }
      else await interaction.reply({ content: 'Not connected', flags: 64 });
    }
  } catch (err) {
    console.error(err);
    try { await interaction.reply({ content: 'Error: ' + err.message, flags: 64 }); } catch (e) {}
  }
});

discord.once('ready', async () => {
  console.log(`Discord ready: ${discord.user.tag}`);
  await registerCommands();
});
discord.login(DISCORD_TOKEN);

const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.json());
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 86400000 }
}));

function requireAuth(req, res, next) {
  if (req.session && req.session.userId === OWNER_ID) return next();
  res.redirect('/');
}

app.get('/', (req, res) => {
  if (req.session && req.session.userId === OWNER_ID) return res.redirect('/inventory');
  res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Minecraft AFK Bot</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#0a1628,#1a3a6b,#0d2137);font-family:system-ui,sans-serif;overflow:hidden}
.bg{position:fixed;inset:0;overflow:hidden;z-index:0}
.bg span{position:absolute;width:20px;height:20px;background:rgba(100,180,255,0.15);border-radius:50%;animation:float 12s infinite}
@keyframes float{0%,100%{transform:translateY(0) scale(1);opacity:0.3}50%{transform:translateY(-80px) scale(1.3);opacity:0.7}}
.card{position:relative;z-index:1;background:rgba(15,30,60,0.85);backdrop-filter:blur(20px);border:1px solid rgba(100,180,255,0.25);border-radius:24px;padding:48px 40px;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.5);animation:fadeIn 0.8s ease}
@keyframes fadeIn{from{opacity:0;transform:translateY(30px)}to{opacity:1;transform:translateY(0)}}
h1{color:#7ec8ff;font-size:28px;margin-bottom:8px;letter-spacing:1px}
p{color:#8ab4d4;margin-bottom:32px;font-size:14px}
.btn{display:inline-flex;align-items:center;gap:10px;background:linear-gradient(135deg,#5865F2,#7289DA);color:#fff;border:none;padding:14px 32px;border-radius:12px;font-size:16px;font-weight:600;cursor:pointer;text-decoration:none;transition:all 0.3s;box-shadow:0 4px 20px rgba(88,101,242,0.4)}
.btn:hover{transform:translateY(-2px);box-shadow:0 8px 30px rgba(88,101,242,0.6)}
.btn svg{width:22px;height:22px}
</style></head><body>
<div class="bg">${Array.from({length:20},(_,i)=>`<span style="left:${Math.random()*100}%;top:${Math.random()*100}%;animation-delay:${Math.random()*8}s;width:${10+Math.random()*30}px;height:${10+Math.random()*30}px"></span>`).join('')}</div>
<div class="card">
<h1>Minecraft AFK Bot</h1>
<p>Inventory Control Panel</p>
<a class="btn" href="/auth/discord">
<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.548-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>
Login with Discord
</a>
</div></body></html>`);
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
    if (user.id !== OWNER_ID) return res.send('<h1 style="color:red;text-align:center;margin-top:100px">Access Denied</h1>');
    req.session.userId = user.id;
    req.session.username = user.username;
    res.redirect('/inventory');
  } catch (e) {
    console.error('OAuth error:', e);
    res.redirect('/');
  }
});

app.get('/logout', (req, res) => {
  req.session.destroy();
  res.redirect('/');
});

app.get('/api/inventory', requireAuth, (req, res) => {
  res.json(getInventoryData());
});

app.post('/api/action', requireAuth, async (req, res) => {
  const { type, slot, value } = req.body;
  if (!bot || !isConnected) return res.json({ ok: false, error: 'Not connected' });
  try {
    if (type === 'sneak') {
      sneakEnabled = !!value;
      bot.setControlState('sneak', sneakEnabled);
      ensureLoop();
    } else if (type === 'leftclick') {
      leftClickEnabled = !!value;
      ensureLoop();
    } else if (type === 'rightclick') {
      rightClickEnabled = !!value;
      ensureLoop();
    } else if (type === 'righthold') {
      rightHoldEnabled = !!value;
      ensureLoop();
    } else if (type === 'blockContainers') {
      blockContainers = !!value;
    } else if (type === 'setHotbar') {
      bot.setQuickBarSlot(parseInt(slot));
    } else if (type === 'chat') {
      if (value) bot.chat(String(value));
    } else if (type === 'dropAll') {
      for (let i = 0; i < 46; i++) {
        const item = bot.inventory.slots[i];
        if (item) {
          await bot.tossStack(item);
          await new Promise(r => setTimeout(r, 50));
        }
      }
    } else if (type === 'click') {
      const s = parseInt(slot);
      const mouse = value === 'right' ? 1 : 0;
      await bot.clickWindow(s, mouse, 0);
    } else if (type === 'dropOne') {
      const s = parseInt(slot);
      await bot.clickWindow(s, 0, 0);
      await bot.clickWindow(-999, 0, 0);
    }
    res.json({ ok: true, inv: getInventoryData() });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

app.get('/inventory', requireAuth, (req, res) => {
  res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Inventory Control</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{min-height:100vh;background:linear-gradient(160deg,#0b1426,#132a4a,#0e1c33);font-family:system-ui,sans-serif;color:#d0e4ff;padding:16px}
.header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}
.header h1{font-size:20px;color:#7ec8ff}
.header .info{font-size:12px;color:#8ab4d4}
.controls{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
.btn{padding:7px 14px;border-radius:8px;border:1px solid rgba(100,180,255,0.3);background:rgba(30,60,100,0.6);color:#c0d8f0;cursor:pointer;font-size:12px;transition:all 0.2s}
.btn:hover{background:rgba(50,100,180,0.5);border-color:#7ec8ff}
.btn.on{background:rgba(40,140,80,0.5);border-color:#4caf70;color:#a0f0b0}
.btn.danger{background:rgba(140,40,40,0.5);border-color:#e07070}
.grid{display:grid;grid-template-columns:repeat(9,44px);gap:3px;margin:0 auto 10px;justify-content:center}
.armor-grid{display:grid;grid-template-columns:repeat(5,44px);gap:3px;margin:0 auto 10px;justify-content:center}
.slot{width:44px;height:44px;background:rgba(20,40,70,0.85);border:2px solid rgba(80,130,180,0.35);border-radius:5px;display:flex;align-items:center;justify-content:center;cursor:pointer;position:relative;transition:all 0.12s}
.slot:hover{border-color:#7ec8ff;transform:scale(1.08)}
.slot img{width:32px;height:32px;image-rendering:pixelated;pointer-events:none}
.slot .count{position:absolute;bottom:1px;right:3px;font-size:11px;font-weight:700;color:#fff;text-shadow:1px 1px 2px #000;pointer-events:none}
.slot.active{border-color:#4caf70;box-shadow:0 0 8px rgba(76,175,112,0.5)}
.label{font-size:11px;color:#6a9cc0;margin:8px 0 4px;text-align:center}
.status{font-size:12px;color:#6a9cc0;text-align:center;margin-top:10px}
a.logout{color:#7ec8ff;text-decoration:none;font-size:12px}
.section{background:rgba(15,30,55,0.5);border-radius:12px;padding:12px;margin-bottom:12px;border:1px solid rgba(80,130,180,0.2)}
.chat-box{display:flex;gap:8px;margin-top:8px}
.chat-box input{flex:1;padding:8px 12px;border-radius:8px;border:1px solid rgba(100,180,255,0.3);background:rgba(20,40,70,0.8);color:#d0e4ff;font-size:13px;outline:none}
.chat-box input:focus{border-color:#7ec8ff}
.chat-box button{padding:8px 16px;border-radius:8px;border:none;background:#5865F2;color:#fff;cursor:pointer;font-size:13px}
.armor-label{font-size:9px;color:#5a8ab0;text-align:center}
</style></head><body>
<div class="header">
  <h1>Inventory Control</h1>
  <div><span class="info" id="userInfo"></span> <a class="logout" href="/logout">Logout</a></div>
</div>
<div class="section">
<div class="controls">
  <button class="btn" id="btnSneak" onclick="toggle('sneak')">Sneak OFF</button>
  <button class="btn" id="btnLeft" onclick="toggle('leftclick')">LeftClick OFF</button>
  <button class="btn" id="btnRight" onclick="toggle('rightclick')">RightClick OFF</button>
  <button class="btn" id="btnHold" onclick="toggle('righthold')">RightHold OFF</button>
  <button class="btn" id="btnBlock" onclick="toggle('blockContainers')">BlockCont OFF</button>
  <button class="btn danger" onclick="doAction('dropAll')">Drop All</button>
  <button class="btn" onclick="refresh()">Refresh</button>
</div>
<div class="chat-box">
  <input id="chatInput" placeholder="輸入指令或聊天內容..." onkeydown="if(event.key==='Enter')sendChat()">
  <button onclick="sendChat()">Send</button>
</div>
</div>
<div class="label">Armor (Helmet / Chest / Legs / Boots / Offhand)</div>
<div class="armor-grid" id="armorInv"></div>
<div class="label">Inventory</div>
<div class="grid" id="mainInv"></div>
<div class="label">Hotbar</div>
<div class="grid" id="hotbar"></div>
<div class="status" id="status">Loading...</div>
<script>
let inv = {};
const ICON = (name) => 'https://mc.nerothe.com/img/1.21/' + name.replace('minecraft:','') + '.png';
async function refresh() {
  try {
    const r = await fetch('/api/inventory');
    inv = await r.json();
    render();
  } catch(e) { document.getElementById('status').textContent = 'Error'; }
}
function render() {
  document.getElementById('userInfo').textContent = (inv.username||'-') + (inv.connected?' ●':' ○');
  document.getElementById('status').textContent = inv.connected ? 'Online' : 'Offline';
  setBtn('btnSneak','Sneak',inv.sneak);
  setBtn('btnLeft','LeftClick',inv.leftClick);
  setBtn('btnRight','RightClick',inv.rightClick);
  setBtn('btnHold','RightHold',inv.rightHold);
  setBtn('btnBlock','BlockCont',inv.blockContainers);
  const armor = document.getElementById('armorInv');
  const main = document.getElementById('mainInv');
  const hot = document.getElementById('hotbar');
  armor.innerHTML = ''; main.innerHTML = ''; hot.innerHTML = '';
  // armor slots: 5 helmet, 6 chest, 7 legs, 8 boots, 45 offhand
  [5,6,7,8,45].forEach(i => armor.appendChild(makeSlot(i)));
  for (let i = 9; i < 36; i++) main.appendChild(makeSlot(i));
  for (let i = 36; i < 45; i++) hot.appendChild(makeSlot(i, true));
}
function setBtn(id, label, on) {
  const el = document.getElementById(id);
  el.textContent = label + ' ' + (on ? 'ON' : 'OFF');
  el.className = 'btn' + (on ? ' on' : '');
}
function makeSlot(i, isHotbar) {
  const d = document.createElement('div');
  d.className = 'slot' + (isHotbar && inv.quickBarSlot === i-36 ? ' active' : '');
  const item = inv.slots && inv.slots[i];
  if (item) {
    const img = document.createElement('img');
    img.src = ICON(item.name);
    img.onerror = () => { img.style.display='none'; d.innerHTML = '<span style="font-size:8px">'+item.name.replace('minecraft:','')+'</span>'; };
    d.appendChild(img);
    if (item.count > 1) {
      const c = document.createElement('div');
      c.className = 'count';
      c.textContent = item.count;
      d.appendChild(c);
    }
  }
  d.oncontextmenu = (e) => { e.preventDefault(); clickSlot(i, 'right'); };
  d.onclick = () => { if (isHotbar) doAction('setHotbar', i-36); else clickSlot(i, 'left'); };
  return d;
}
async function clickSlot(slot, mouse) {
  await fetch('/api/action', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'click',slot,value:mouse})});
  setTimeout(refresh, 250);
}
async function doAction(type, slot) {
  await fetch('/api/action', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,slot})});
  setTimeout(refresh, 300);
}
async function toggle(type) {
  const map = {sneak:'sneak',leftclick:'leftClick',rightclick:'rightClick',righthold:'rightHold',blockContainers:'blockContainers'};
  const key = map[type] || type;
  const val = !inv[key];
  await fetch('/api/action', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,value:val})});
  setTimeout(refresh, 200);
}
async function sendChat() {
  const input = document.getElementById('chatInput');
  const msg = input.value.trim();
  if (!msg) return;
  await fetch('/api/action', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'chat',value:msg})});
  input.value = '';
  setTimeout(refresh, 200);
}
refresh();
setInterval(refresh, 2500);
</script></body></html>`);
});

app.get('/health', (req, res) => res.send('OK'));
app.get('/keepalive', (req, res) => {
  console.log('[KeepAlive]', new Date().toISOString());
  res.json({ ok: true, connected: isConnected });
});

app.listen(PORT, () => console.log(`HTTP on port ${PORT}`));

if (!fs.existsSync(PROFILES_FOLDER)) fs.mkdirSync(PROFILES_FOLDER, { recursive: true });
console.log('Bot starting...');
