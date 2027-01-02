require('dotenv').config();
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const mineflayer = require('mineflayer');
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');
const fetch = require('node-fetch');
const Vec3 = require('vec3');

function fromNotchianYaw(deg) {
  return Math.PI - (Number(deg) * Math.PI / 180);
}
function fromNotchianPitch(deg) {
  return -(Number(deg) * Math.PI / 180);
}
function toNotchianYaw(rad) {
  let d = (Math.PI - rad) * 180 / Math.PI;
  d = ((d % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return Math.round(d * 10) / 10;
}
function toNotchianPitch(rad) {
  return Math.round((-(rad) * 180 / Math.PI) * 10) / 10;
}


function env(name, fallback) {
  const v = process.env[name];
  if (v == null || v === '') return fallback;
  return String(v).trim();
}
const DISCORD_TOKEN = env('DISCORD_TOKEN');
const DISCORD_CLIENT_ID = env('DISCORD_CLIENT_ID');
const DISCORD_CLIENT_SECRET = env('DISCORD_CLIENT_SECRET');
const OWNER_ID = env('OWNER_ID');
const MC_HOST = env('MC_HOST', 'localhost');
const MC_PORT = parseInt(env('MC_PORT', '25565'), 10);
const MC_VERSION = env('MC_VERSION', '1.21.11');
const PROFILES_FOLDER = env('PROFILES_FOLDER', './profiles');
const BASE_URL = env('BASE_URL', 'https://minecraft-afk-lnnr.onrender.com').replace(/\/$/, '');
const SESSION_SECRET = env('SESSION_SECRET', 'minecraft-afk-secret-change-me');
const STORAGE_CHANNEL_ID = env('STORAGE_CHANNEL_ID', '');

if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !OWNER_ID) {
  console.error('Missing DISCORD_TOKEN / DISCORD_CLIENT_ID / OWNER_ID');
  process.exit(1);
}

let bot = null;
let isConnected = false;
let actionTimer = null;
let sneakOn = false;
let leftClickOn = false;
let leftHoldOn = false;
let rightClickOn = false;
let rightHoldOn = false;
let blockContainers = false;
let leftClickCounter = 0;
let rightClickCounter = 0;
let lockLook = false;
let lockYaw = 0;
let lockPitch = 0;
let moveDir = null;
let autoRefill = true;
let toolProtect = true;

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
  new SlashCommandBuilder().setName('lefthold').setDescription('左鍵長按(只打實體不挖方塊)')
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
  new SlashCommandBuilder().setName('north').setDescription('往北走'),
  new SlashCommandBuilder().setName('south').setDescription('往南走'),
  new SlashCommandBuilder().setName('east').setDescription('往東走'),
  new SlashCommandBuilder().setName('west').setDescription('往西走'),
  new SlashCommandBuilder().setName('forward').setDescription('往前走（目前面向）'),
  new SlashCommandBuilder().setName('back').setDescription('往後走'),
  new SlashCommandBuilder().setName('stop').setDescription('停止移動'),
  new SlashCommandBuilder().setName('refill').setDescription('自動補貨開關')
    .addBooleanOption(o => o.setName('enable').setDescription('true=開 false=關').setRequired(true)),
  new SlashCommandBuilder().setName('toolprotect').setDescription('工具防爆開關')
    .addBooleanOption(o => o.setName('enable').setDescription('true=開 false=關').setRequired(true)),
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
  sneakOn = leftClickOn = leftHoldOn = rightClickOn = rightHoldOn = false;
  moveDir = null;
  safeControl('forward', false);
  leftClickCounter = rightClickCounter = 0;
}

function startLoop() {
  if (actionTimer) clearInterval(actionTimer);
  actionTimer = setInterval(() => {
    if (!bot || !bot.entity || !isConnected) return;
    safeControl('sneak', sneakOn);
    safeControl('forward', false);
    safeControl('back', false);
    safeControl('left', false);
    safeControl('right', false);
    if (moveDir === 'north') {
      try { bot.look(Math.PI, lockLook ? lockPitch : (bot.entity.pitch || 0), true); } catch (e) {}
      safeControl('forward', true);
    } else if (moveDir === 'south') {
      try { bot.look(0, lockLook ? lockPitch : (bot.entity.pitch || 0), true); } catch (e) {}
      safeControl('forward', true);
    } else if (moveDir === 'west') {
      try { bot.look(Math.PI / 2, lockLook ? lockPitch : (bot.entity.pitch || 0), true); } catch (e) {}
      safeControl('forward', true);
    } else if (moveDir === 'east') {
      try { bot.look(-Math.PI / 2, lockLook ? lockPitch : (bot.entity.pitch || 0), true); } catch (e) {}
      safeControl('forward', true);
    } else if (moveDir === 'forward') {
      safeControl('forward', true);
    } else if (moveDir === 'back') {
      safeControl('back', true);
    }
    if (autoRefill || toolProtect) {
      try { doRefillAndToolProtect(); } catch (e) {}
    }

    function doAttack() {
      try {
        const entity = bot.entityAtCursor(3.5);
        if (entity && entity.type === 'player') {
          bot.swingArm('right');
          return;
        }
        if (entity && entity.pos,
    lookition) {
          bot.attack(entity, true);
          return;
        }
        bot.swingArm('right');
      } catch (e) {
        try { bot.swingArm('right'); } catch (e2) {}
      }
    }

    if (leftClickOn) {
      leftClickCounter++;
      if (leftClickCounter >= 12) {
        leftClickCounter = 0;
        doAttack();
      }
    }

    if (leftHoldOn) {
      doAttack();
    }

    async function doRightClick() {
      try {
        safeControl('sneak', sneakOn);
        const hit = raycastHit(4.5);
        const block = hit && hit.block ? hit.block : bot.blockAtCursor(4.5);
        if (block && block.name !== 'air' && block.name !== 'cave_air') {
          // sneak or holding placeable => place against the block under crosshair
          // otherwise open/activate (chest, dispenser, etc.)
          if (sneakOn || isPlaceableItem(bot.heldItem)) {
            await placeAgainstBlock(block, hit);
          } else {
            await activateBlockNoLook(block);
          }
        } else {
          try { bot.activateItem(false); } catch (e) {}
        }
      } catch (e) {
        console.error('doRightClick:', e.message);
        try { bot.activateItem(false); } catch (e4) {}
      }
    }

    if (rightClickOn) {
      rightClickCounter++;
      if (rightClickCounter >= 6) {
        rightClickCounter = 0;
        doRightClick();
      }
    }

    if (rightHoldOn) {
      doRightClick();
    }
  }, 50);
}

function ensureLoop() {
  if (sneakOn || leftClickOn || leftHoldOn || rightClickOn || rightHoldOn || moveDir || autoRefill || toolProtect) startLoop();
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



let lastRefillCheck = 0;
function doRefillAndToolProtect() {
  if (!bot || !bot.inventory || !isConnected) return;
  const now = Date.now();
  if (now - lastRefillCheck < 400) return;
  lastRefillCheck = now;
  const held = bot.heldItem;
  const slot = bot.quickBarSlot;

  if (toolProtect && held) {
    let left = null;
    if (typeof held.durabilityUsed === 'number') {
      const maxD = held.maxDurability || (held.stackSize === 1 ? null : null);
      try {
        const md = require('minecraft-data')(bot.version);
        const def = md.itemsByName[held.name.replace('minecraft:', '')];
        const maxDur = held.maxDurability || (def && def.maxDurability) || 0;
        if (maxDur > 0) left = maxDur - held.durabilityUsed;
      } catch (e) {
        if (held.maxDurability) left = held.maxDurability - held.durabilityUsed;
      }
    }
    if (left !== null && left <= 10) {
      const name = held.name;
      for (let i = 9; i < 45; i++) {
        if (i === 36 + slot) continue;
        const it = bot.inventory.slots[i];
        if (!it || it.name !== name) continue;
        let itLeft = 999;
        if (typeof it.durabilityUsed === 'number') {
          try {
            const md = require('minecraft-data')(bot.version);
            const def = md.itemsByName[it.name.replace('minecraft:', '')];
            const maxDur = it.maxDurability || (def && def.maxDurability) || 0;
            if (maxDur > 0) itLeft = maxDur - it.durabilityUsed;
          } catch (e) {}
        }
        if (itLeft > 10) {
          try { bot.equip(it, 'hand'); } catch (e) {}
          return;
        }
      }
    }
  }

  if (autoRefill) {
    if (!held) {
      for (let i = 9; i < 36; i++) {
        const it = bot.inventory.slots[i];
        if (it && it.count > 0) {
          try { bot.equip(it, 'hand'); } catch (e) {}
          return;
        }
      }
      return;
    }
    if (held.count <= 8 && held.stackSize > 1) {
      const name = held.name;
      for (let i = 9; i < 36; i++) {
        const it = bot.inventory.slots[i];
        if (it && it.name === name && it.count > 0) {
          try {
            bot.equip(it, 'hand');
          } catch (e) {}
          return;
        }
      }
    }
  }
}

function patchBotLook(b) {
  if (!b || b._lookPatched) return;
  b._lookPatched = true;
  const origLook = b.look.bind(b);
  const origLookAt = b.lookAt ? b.lookAt.bind(b) : null;
  b.look = async function (yaw, pitch, force) {
    if (lockLook && !moveDir) {
      yaw = lockYaw;
      pitch = lockPitch;
    } else if (lockLook && moveDir) {
      pitch = lockPitch;
    }
    return origLook(yaw, pitch, force);
  };
  if (origLookAt) {
    b.lookAt = async function (point, force) {
      if (lockLook) return;
      return origLookAt(point, force);
    };
  }
}

function isContainerBlock(block) {
  if (!block || !block.name) return false;
  const n = block.name.replace('minecraft:', '');
  return /chest|trapped_chest|barrel|hopper|dropper|dispenser|furnace|smoker|blast_furnace|shulker|ender_chest|brewing|lectern|beacon|enchanting|anvil|crafting_table|loom|smithing|grindstone|stonecutter|cartography|crafter/.test(n);
}

function getLookDirection() {
  if (!bot || !bot.entity) return new Vec3(0, 0, -1);
  const yaw = bot.entity.yaw;
  const pitch = bot.entity.pitch;
  return new Vec3(
    -Math.sin(yaw) * Math.cos(pitch),
    -Math.sin(pitch),
    -Math.cos(yaw) * Math.cos(pitch)
  );
}

/**
 * Minecraft-style DDA voxel raycast from eyes along look.
 * Returns first non-air block, the face the ray entered, and local cursor (0-1).
 */
function getEyeHeight() {
  if (!bot || !bot.entity) return 1.62;
  // Prefer live value from physics (updates when sneaking)
  if (typeof bot.entity.eyeHeight === 'number' && bot.entity.eyeHeight > 0.5) {
    return bot.entity.eyeHeight;
  }
  // Fallback: sneaking pose is shorter
  const sneaking = !!(sneakOn || (bot.getControlState && bot.getControlState('sneak')));
  return sneaking ? 1.27 : 1.62;
}

function raycastHit(maxDistance = 4.5) {
  if (!bot || !bot.entity) return null;
  const eyeH = getEyeHeight();
  const eye = bot.entity.position.offset(0, eyeH, 0);
  const dir = getLookDirection();
  if (dir.x === 0 && dir.y === 0 && dir.z === 0) return null;

  // Prefer engine raycast if it returns a real hit
  try {
    if (bot.world && typeof bot.world.raycast === 'function') {
      const hit = bot.world.raycast(eye, dir, maxDistance);
      if (hit && hit.block && hit.block.name !== 'air') {
        let face = hit.faceVector || hit.face || null;
        if (typeof face === 'number') {
          const faces = [
            new Vec3(0, -1, 0), new Vec3(0, 1, 0),
            new Vec3(0, 0, -1), new Vec3(0, 0, 1),
            new Vec3(-1, 0, 0), new Vec3(1, 0, 0)
          ];
          face = faces[face] || new Vec3(0, 1, 0);
        } else if (face && !(face instanceof Vec3)) {
          face = new Vec3(face.x || 0, face.y || 0, face.z || 0);
        }
        if (!face || (face.x === 0 && face.y === 0 && face.z === 0)) {
          face = new Vec3(0, 1, 0);
        }
        let cursor = new Vec3(0.5, 0.5, 0.5);
        const ip = hit.intersect || hit.position;
        if (ip) {
          const bp = hit.block.position;
          cursor = new Vec3(
            Math.max(0, Math.min(1, ip.x - bp.x)),
            Math.max(0, Math.min(1, ip.y - bp.y)),
            Math.max(0, Math.min(1, ip.z - bp.z))
          );
        }
        return { block: hit.block, face, cursor };
      }
    }
  } catch (e) {}

  // DDA through the block grid (same idea as the vanilla client)
  let x = Math.floor(eye.x);
  let y = Math.floor(eye.y);
  let z = Math.floor(eye.z);

  const stepX = dir.x > 0 ? 1 : (dir.x < 0 ? -1 : 0);
  const stepY = dir.y > 0 ? 1 : (dir.y < 0 ? -1 : 0);
  const stepZ = dir.z > 0 ? 1 : (dir.z < 0 ? -1 : 0);

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dir.x) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dir.y) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dir.z) : Infinity;

  let tMaxX = stepX !== 0 ? ((stepX > 0 ? (x + 1 - eye.x) : (eye.x - x)) / Math.abs(dir.x)) : Infinity;
  let tMaxY = stepY !== 0 ? ((stepY > 0 ? (y + 1 - eye.y) : (eye.y - y)) / Math.abs(dir.y)) : Infinity;
  let tMaxZ = stepZ !== 0 ? ((stepZ > 0 ? (z + 1 - eye.z) : (eye.z - z)) / Math.abs(dir.z)) : Infinity;

  let face = new Vec3(0, 1, 0);
  let t = 0;

  for (let i = 0; i < 64; i++) {
    if (t > maxDistance) break;

    // skip the block we start inside
    if (i > 0) {
      const block = bot.blockAt(new Vec3(x, y, z));
      if (block && block.name !== 'air' && block.name !== 'cave_air' && block.name !== 'void_air') {
        // intersection point
        const ix = eye.x + dir.x * t;
        const iy = eye.y + dir.y * t;
        const iz = eye.z + dir.z * t;
        const cursor = new Vec3(
          Math.max(0, Math.min(1, ix - x)),
          Math.max(0, Math.min(1, iy - y)),
          Math.max(0, Math.min(1, iz - z))
        );
        return { block, face, cursor };
      }
    }

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        x += stepX;
        t = tMaxX;
        tMaxX += tDeltaX;
        face = new Vec3(-stepX, 0, 0);
      } else {
        z += stepZ;
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        face = new Vec3(0, 0, -stepZ);
      }
    } else {
      if (tMaxY < tMaxZ) {
        y += stepY;
        t = tMaxY;
        tMaxY += tDeltaY;
        face = new Vec3(0, -stepY, 0);
      } else {
        z += stepZ;
        t = tMaxZ;
        tMaxZ += tDeltaZ;
        face = new Vec3(0, 0, -stepZ);
      }
    }
  }

  // last resort
  const fallback = bot.blockAtCursor(maxDistance);
  if (fallback && fallback.name !== 'air') {
    return { block: fallback, face: new Vec3(0, 1, 0), cursor: new Vec3(0.5, 0.5, 0.5) };
  }
  return null;
}

function getLookFace(block) {
  const hit = raycastHit(4.5);
  if (hit && hit.block && block && hit.block.position.equals(block.position)) return hit.face;
  return new Vec3(0, 1, 0);
}


function isContainerLike(block) {
  if (!block || !block.name) return false;
  const n = block.name.replace('minecraft:', '');
  return /^(dispenser|dropper|chest|trapped_chest|barrel|hopper|furnace|smoker|blast_furnace|shulker_box|ender_chest|brewing_stand|lectern|crafter)$/.test(n) ||
    n.endsWith('shulker_box');
}

function isPlantableSurface(block) {
  if (!block || !block.name) return false;
  const n = block.name.replace('minecraft:', '');
  // all common soils + moss etc. for saplings / propagules / bamboo / sugar cane base
  return /^(dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|mud|muddy_mangrove_roots|farmland|moss_block|pale_moss_block|soul_soil|crimson_nylium|warped_nylium)$/.test(n) ||
    n.includes('dirt') || n.endsWith('_nylium');
}

function isReplaceable(block) {
  if (!block) return true;
  const n = (block.name || '').replace('minecraft:', '');
  return n === 'air' || n === 'cave_air' || n === 'void_air' ||
    n === 'water' || n === 'lava' || n === 'short_grass' || n === 'tall_grass' ||
    n === 'fern' || n === 'dead_bush' || n === 'snow' || n === 'vine' ||
    n.includes('sapling') || n.endsWith('_leaves') || n === 'light';
}

/**
 * When crosshair is on a container/log/etc, find a nearby plantable surface
 * (dirt, coarse dirt, moss, ...) with replaceable block above — the real plant spot.
 */
function findNearbyPlantSpot(fromBlock, maxR = 2) {
  if (!bot || !fromBlock) return null;
  const o = fromBlock.position;
  const candidates = [];
  for (let dy = -2; dy <= 1; dy++) {
    for (let dx = -maxR; dx <= maxR; dx++) {
      for (let dz = -maxR; dz <= maxR; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const pos = o.offset(dx, dy, dz);
        const soil = bot.blockAt(pos);
        if (!isPlantableSurface(soil)) continue;
        const above = bot.blockAt(pos.offset(0, 1, 0));
        if (!isReplaceable(above)) continue;
        // prefer lower and closer to the look direction
        const dist = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
        const score = dist + (dy > 0 ? 2 : 0) + (dy < 0 ? -0.5 : 0);
        candidates.push({ block: soil, score, face: new Vec3(0, 1, 0), cursor: new Vec3(0.5, 1, 0.5) });
      }
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0];
}

function isPlaceableItem(item) {
  if (!item) return false;
  const n = (item.name || '').replace('minecraft:', '');
  if (!n) return false;
  try {
    const md = require('minecraft-data')(bot.version);
    if (md.blocksByName && md.blocksByName[n]) return true;
    if (md.itemsByName && md.itemsByName[n] && md.blocksByName && md.blocksByName[n]) return true;
  } catch (e) {}
  if (n.includes('sapling') || n.includes('torch') || n.includes('seed') || n.includes('propagule')) return true;
  if (n.endsWith('_block') || n.endsWith('_log') || n.endsWith('_planks') || n.endsWith('_wool')) return true;
  return /dirt|cobble|stone|glass|slab|stairs|fence|wall|carpet|button|lever|rail|flower|mushroom|kelp|bamboo|sugar_cane|cactus|obsidian|sand|gravel|netherrack|deepslate|basalt|leaves|moss|sculk|candle|banner|sign|frame|pot|head|skull|concrete|terracotta|ice|snow|clay|sponge|hay|melon|pumpkin|ladder|scaffolding|honey|slime|tnt|piston|observer|dropper|dispenser|hopper|chest|barrel|shulker/.test(n);
}

async function activateBlockNoLook(block) {
  if (!bot || !block) return;
  try {
    await bot.activateBlock(block);
  } catch (e) {
    try { bot.activateItem(false); } catch (e2) {}
  }
}

let placeSeq = 1;

function faceToDirection(face) {
  if (!face) return 1;
  if (face.y > 0) return 1;
  if (face.y < 0) return 0;
  if (face.z < 0) return 2;
  if (face.z > 0) return 3;
  if (face.x < 0) return 4;
  if (face.x > 0) return 5;
  return 1;
}

function sendSneakState(on) {
  safeControl('sneak', !!on);
  try {
    bot._client.write('entity_action', {
      entityId: bot.entity.id,
      actionId: on ? 0 : 1,
      jumpBoost: 0
    });
  } catch (e) {}
}

/**
 * Carpet USE equivalent (client-side):
 * raytrace block + face, then useItemOn = activateBlock / block_place packet.
 * Does NOT wait for blockUpdate (placeBlock waits 5s and feels like "only swing").
 */
async function carpetLikeUseOnBlock(block, forcedFace, forcedCursor) {
  if (!bot || !block) return false;

  let face = forcedFace || new Vec3(0, 1, 0);
  let cursor = forcedCursor || new Vec3(0.5, 0.5, 0.5);

  if (!forcedFace) {
    const hit = raycastHit(4.5);
    if (hit && hit.block && hit.block.position.equals(block.position)) {
      face = hit.face;
      cursor = hit.cursor;
    } else {
      face = getLookFace(block);
    }
  }

  console.log(
    'PLACE face',
    face.x, face.y, face.z,
    'cursor',
    Number(cursor.x).toFixed(2), Number(cursor.y).toFixed(2), Number(cursor.z).toFixed(2),
    'on',
    block.name,
    'at',
    block.position.x, block.position.y, block.position.z
  );

  try {
    if (typeof bot._genericPlace === 'function') {
      await bot._genericPlace(block, face, {
        forceLook: 'ignore',
        swingArm: 'right',
        showHand: true,
        delta: cursor
      });
      return true;
    }
  } catch (e) {
    console.error('_genericPlace:', e.message);
  }

  try {
    await bot.activateBlock(block, face, cursor);
    return true;
  } catch (e) {
    console.error('activateBlock:', e.message);
  }

  let sequence = 0;
  try {
    if (typeof bot._nextSequence === 'function') sequence = bot._nextSequence();
    else sequence = placeSeq++;
  } catch (e) {
    sequence = placeSeq++;
  }
  const direction = faceToDirection(face);
  const payloads = [
    ['block_place', {
      location: block.position,
      direction,
      hand: 0,
      cursorX: cursor.x,
      cursorY: cursor.y,
      cursorZ: cursor.z,
      insideBlock: false,
      sequence,
      worldBorderHit: false
    }],
    ['use_item_on', {
      hand: 0,
      location: block.position,
      direction,
      cursorPos: { x: cursor.x, y: cursor.y, z: cursor.z },
      insideBlock: false,
      sequence
    }]
  ];
  for (const [name, data] of payloads) {
    try {
      bot._client.write(name, data);
      try { bot.swingArm('right'); } catch (e) {}
      return true;
    } catch (e) {
      console.error(name + ' fail:', e.message);
    }
  }
  try { bot.swingArm('right'); } catch (e) {}
  return false;
}

async function placeAgainstBlock(block, hit) {
  if (!bot || !block) return false;
  sendSneakState(true);
  await new Promise((r) => setTimeout(r, 50));

  const held = bot.heldItem;
  const heldName = held ? (held.name || '').replace('minecraft:', '') : '';
  const yaw = bot.entity ? toNotchianYaw(bot.entity.yaw) : '?';
  const pitch = bot.entity ? toNotchianPitch(bot.entity.pitch) : '?';
  console.log(
    'USE',
    heldName || 'empty',
    'on',
    block.name,
    'at',
    block.position.x, block.position.y, block.position.z,
    'sneak=',
    !!bot.getControlState('sneak'),
    'eyeH=',
    getEyeHeight().toFixed(2),
    'look=',
    yaw, pitch
  );

  let target = block;
  let face = hit ? hit.face : null;
  let cursor = hit ? hit.cursor : null;

  // Looking at dispenser/container/log while holding something that plants on soil:
  // place on nearby plantable surface (dirt / coarse dirt / moss / ...) instead.
  // This is the tree-farm case: crosshair on dispenser, sapling goes on the dirt below.
  const plantItem = heldName.includes('sapling') || heldName.includes('propagule') ||
    heldName === 'bamboo' || heldName === 'sugar_cane' || heldName === 'cactus';
  if (plantItem && !isPlantableSurface(block)) {
    const spot = findNearbyPlantSpot(block);
    if (spot) {
      console.log(
        'PLANT_ON',
        spot.block.name,
        'at',
        spot.block.position.x, spot.block.position.y, spot.block.position.z,
        '(was looking at', block.name + ')'
      );
      target = spot.block;
      face = spot.face;
      cursor = spot.cursor;
    }
  }

  const ok = await carpetLikeUseOnBlock(target, face, cursor);
  if (!sneakOn) sendSneakState(false);
  else sendSneakState(true);
  return ok;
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
    patchBotLook(bot);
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


}

function getInv() {
  if (!bot || !bot.inventory) {
    return { slots: [], quickBarSlot: 0, username: null, connected: false, sneak: false, leftClick: false, leftHold: false, rightClick: false, rightHold: false, blockContainers, pos: null };
  }
  const slots = [];
  for (let i = 0; i < 46; i++) {
    const it = bot.inventory.slots[i];
    slots.push(it ? { slot: i, name: it.name, count: it.count, displayName: it.displayName || it.name } : null);
  }
  let pos = null;
  let look = null;
  if (bot.entity) {
    const p = bot.entity.position;
    pos = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    look = { yaw: toNotchianYaw(bot.entity.yaw), pitch: toNotchianPitch(bot.entity.pitch) };
  }
  return {
    slots,
    quickBarSlot: bot.quickBarSlot || 0,
    username: bot.username,
    connected: isConnected,
    sneak: sneakOn,
    leftClick: leftClickOn,
    leftHold: leftHoldOn,
    rightClick: rightClickOn,
    rightHold: rightHoldOn,
    blockContainers,
    lockLook,
    moveDir,
    autoRefill,
    toolProtect,
    pos,
    look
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
      if (leftClickOn) leftHoldOn = false;
      leftClickCounter = 0;
      ensureLoop();
      await interaction.reply({ content: `左鍵連點 ${leftClickOn ? '開' : '關'}`, flags: 64 });
    } else if (cmd === 'lefthold') {
      leftHoldOn = interaction.options.getBoolean('enable');
      if (leftHoldOn) leftClickOn = false;
      ensureLoop();
      await interaction.reply({ content: `左鍵長按 ${leftHoldOn ? '開' : '關'}`, flags: 64 });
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
      const yaw = fromNotchianYaw(interaction.options.getNumber('yaw'));
      const pitch = fromNotchianPitch(interaction.options.getNumber('pitch'));
      if (bot && isConnected) {
        lockYaw = yaw; lockPitch = pitch; lockLook = true;
        bot.look(yaw, pitch, true);
        await interaction.reply({
          content: `已轉向並鎖定視角 (F3: yaw=${toNotchianYaw(yaw)} pitch=${toNotchianPitch(pitch)})`,
          flags: 64
        });
      } else await interaction.reply({ content: '未連線', flags: 64 });
    } else if (cmd === 'north' || cmd === 'south' || cmd === 'east' || cmd === 'west' || cmd === 'forward' || cmd === 'back') {
      moveDir = cmd;
      ensureLoop();
      await interaction.reply({ content: `移動: ${cmd}`, flags: 64 });
    } else if (cmd === 'stop') {
      moveDir = null;
      safeControl('forward', false);
      await interaction.reply({ content: '已停止移動', flags: 64 });
    } else if (cmd === 'refill') {
      autoRefill = interaction.options.getBoolean('enable');
      await interaction.reply({ content: `自動補貨 ${autoRefill ? '開' : '關'}`, flags: 64 });
    } else if (cmd === 'toolprotect') {
      toolProtect = interaction.options.getBoolean('enable');
      await interaction.reply({ content: `工具防爆 ${toolProtect ? '開' : '關'}`, flags: 64 });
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
<title>Minecraft 掛機機器人</title>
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
<div class="card"><h1>Minecraft 掛機機器人</h1><p>背包與控制面板</p>
<a class="btn" href="/auth/discord">使用 Discord 登入</a></div></body></html>`);
});

app.get('/auth/discord', (req, res) => {
  if (!DISCORD_CLIENT_SECRET) return res.status(500).send('未設定 DISCORD_CLIENT_SECRET');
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
  if (!code) {
    console.error('OAuth: missing code', req.query);
    return res.status(400).send('缺少授權 code，請回首頁重試');
  }
  if (!DISCORD_CLIENT_SECRET) {
    return res.status(500).send('未設定 DISCORD_CLIENT_SECRET');
  }
  const redirectUri = `${BASE_URL}/callback`;
  console.log('OAuth token exchange, redirect_uri=', redirectUri);
  try {
    const body = new URLSearchParams({
      client_id: DISCORD_CLIENT_ID,
      client_secret: DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code: String(code),
      redirect_uri: redirectUri
    });
    let tokenData = null;
    let lastRaw = '';
    let lastStatus = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) {
        const wait = Math.min(120, 30 * Math.pow(2, attempt - 1));
        console.log(`OAuth rate-limited, wait ${wait}s (attempt ${attempt + 1}/4)`);
        await new Promise((r) => setTimeout(r, wait * 1000));
      }
      const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json'
        },
        body
      });
      lastStatus = tokenRes.status;
      lastRaw = await tokenRes.text();
      try {
        tokenData = JSON.parse(lastRaw);
      } catch (parseErr) {
        console.error('OAuth token non-JSON status=', lastStatus, 'body=', lastRaw.slice(0, 300));
        tokenData = null;
        break;
      }
      if (tokenData.access_token) break;
      const isRate = lastStatus === 429 || tokenData.error_code === 1015 || tokenData.error_name === 'rate_limited';
      if (!isRate) break;
      console.error('OAuth rate limited:', tokenData.title || tokenData.message || lastStatus);
      tokenData = null;
    }
    if (!tokenData) {
      return res.status(500).send(
        `<h1 style="color:#f66;text-align:center;margin-top:40px">Discord OAuth 失敗</h1>` +
        `<p style="text-align:center;color:#ccc">HTTP ${lastStatus}</p>` +
        `<p style="text-align:center;color:#8ab4d4;max-width:520px;margin:12px auto">` +
        `請確認 Render 環境變數與 Redirect URI。<br>若是限流請等 1～2 分鐘再試。</p>` +
        `<p style="text-align:center"><a href="/" style="color:#7ec8ff">回首頁</a></p>`
      );
    }
    if (!tokenData.access_token) {
      console.error('OAuth no access_token:', tokenData);
      const isRate = lastStatus === 429 || tokenData.error_code === 1015;
      return res.status(isRate ? 429 : 400).send(
        `<h1 style="color:#f66;text-align:center;margin-top:40px">${isRate ? 'Discord 限流中' : '授權失敗'}</h1>` +
        `<p style="text-align:center;color:#8ab4d4;max-width:520px;margin:12px auto">` +
        (isRate
          ? 'Discord Cloudflare 暫時限制請求（Error 1015）。請等待 <b>1～2 分鐘</b>後再點登入，不要連續狂點。'
          : `<pre style="color:#ccc;text-align:left;white-space:pre-wrap">${JSON.stringify(tokenData, null, 2)}</pre>`) +
        `</p><p style="text-align:center"><a href="/" style="color:#7ec8ff">回首頁</a></p>`
      );
    }
    const userRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const user = await userRes.json();
    if (String(user.id) !== String(OWNER_ID)) {
      return res.send('<h1 style="color:#f66;text-align:center;margin-top:80px">拒絕存取</h1>');
    }
    req.session.userId = user.id;
    req.session.username = user.username;
    res.redirect('/inventory');
  } catch (e) {
    console.error('OAuth error:', e);
    res.status(500).send('OAuth 錯誤，請查看伺服器日誌');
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
      if (['sneak','leftclick','lefthold','rightclick','righthold','blockContainers','setHotbar','click','dropAll','chat','rightonce','lookat','lockLook'].includes(type)) {
        return res.json({ ok: false, error: '尚未連線' });
      }
    }
    if (type === 'sneak') { sneakOn = !!value; safeControl('sneak', sneakOn); ensureLoop(); }
    else if (type === 'leftclick') { leftClickOn = !!value; if (value) leftHoldOn = false; leftClickCounter = 0; ensureLoop(); }
    else if (type === 'lefthold') { leftHoldOn = !!value; if (value) leftClickOn = false; ensureLoop(); }
    else if (type === 'rightclick') { rightClickOn = !!value; rightClickCounter = 0; ensureLoop(); }
    else if (type === 'righthold') { rightHoldOn = !!value; ensureLoop(); }
    else if (type === 'blockContainers') { blockContainers = !!value; }
    else if (type === 'setHotbar') { bot.setQuickBarSlot(parseInt(slot)); }
    else if (type === 'rightonce') { try { bot.activateItem(false); } catch (e) {} }
    else if (type === 'chat') { if (value) bot.chat(String(value)); }
    else if (type === 'lookat') {
      const yaw = fromNotchianYaw(value?.yaw || 0);
      const pitch = fromNotchianPitch(value?.pitch || 0);
      lockYaw = yaw; lockPitch = pitch; lockLook = true;
      bot.look(yaw, pitch, true);
    }
    else if (type === 'lockLook') {
      lockLook = !!value;
      if (lockLook && bot.entity) {
        lockYaw = bot.entity.yaw;
        lockPitch = bot.entity.pitch;
      }
    }
    else if (type === 'move') {
      moveDir = value || null;
      if (!moveDir) safeControl('forward', false);
      ensureLoop();
    }
    else if (type === 'refill') { autoRefill = !!value; }
    else if (type === 'toolprotect') { toolProtect = !!value; }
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
<title>背包控制</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{min-height:100vh;background:#121a28;font-family:system-ui,sans-serif;color:#d8e6ff;padding:12px}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}
.top h1{font-size:16px;color:#7ec8ff}
.info{font-size:12px;color:#9bb}
a{color:#7ec8ff;font-size:12px;text-decoration:none}
.panel{background:#17233a;border:1px solid #2a3f63;border-radius:10px;padding:10px;margin-bottom:12px}
.row{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px}
.btn{padding:6px 11px;border-radius:6px;border:1px solid #3a5080;background:#1e2d4a;color:#cde;cursor:pointer;font-size:12px}
.btn:hover{background:#2a4060}
.btn.on{background:#1a5c35;border-color:#3d9a5f;color:#b8f0c8}
.btn.red{background:#5c1a1a;border-color:#a33}
.btn.blue{background:#1a3a6c;border-color:#4a7ad0}
.chat{display:flex;gap:6px}
.chat input{flex:1;padding:7px 10px;border-radius:6px;border:1px solid #3a5080;background:#0f1a30;color:#dde;font-size:13px;outline:none}
.chat button{padding:7px 12px;border-radius:6px;border:none;background:#5865F2;color:#fff;cursor:pointer}
.join-row input{width:130px;padding:5px 8px;border-radius:6px;border:1px solid #3a5080;background:#0f1a30;color:#dde;font-size:12px}
.wrap{max-width:520px;margin:0 auto}
.sec{margin-bottom:10px}
.sec h3{font-size:11px;color:#7a9cc0;margin-bottom:4px;letter-spacing:.3px}
.grid{display:grid;gap:3px}
.g9{grid-template-columns:repeat(9,48px);justify-content:center}
.g5{grid-template-columns:repeat(5,48px);justify-content:center}
.g4{grid-template-columns:repeat(4,48px);justify-content:center}
.slot{width:48px;height:48px;background:#2a3a55;border:2px solid #4a6080;border-radius:4px;position:relative;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:9px;text-align:center;line-height:1.1;color:#e8f0ff;overflow:hidden;word-break:break-all;padding:2px}
.slot:hover{border-color:#8cf;background:#334866}
.slot.active{border-color:#4caf70;box-shadow:0 0 0 1px #4caf70}
.slot.drag-over{border-color:#4af;background:#3a5577}
.slot .cnt{position:absolute;right:3px;bottom:1px;font-size:11px;font-weight:700;color:#fff;text-shadow:0 0 2px #000}
.status{text-align:center;font-size:12px;color:#7a9cc0;margin-top:10px}
#ctx{display:none;position:fixed;z-index:99;background:#1b2436;border:1px solid #4a6080;border-radius:8px;min-width:150px;box-shadow:0 8px 24px rgba(0,0,0,.45);padding:4px 0}
#ctx div{padding:9px 14px;font-size:13px;cursor:pointer;color:#e0eaff}
#ctx div:hover{background:#2a3a55}
</style></head><body>
<div class="top">
  <h1>背包控制</h1>
  <div><span class="info" id="userInfo">-</span> · <a href="/logout">登出</a></div>
</div>
<div class="panel">
  <div class="row">
    <button class="btn blue" onclick="doJoin()">連線</button>
    <button class="btn red" onclick="doLeave()">斷線</button>
    <button class="btn" id="btnSneak" onclick="tog('sneak')">蹲下 關</button>
    <button class="btn" id="btnLeft" onclick="tog('leftclick')">左鍵連點 關</button>
    <button class="btn" id="btnLeftHold" onclick="tog('lefthold')">左鍵長按 關</button>
    <button class="btn" id="btnRight" onclick="tog('rightclick')">右鍵連點 關</button>
    <button class="btn" id="btnHold" onclick="tog('righthold')">右鍵長按 關</button>
    <button class="btn" id="btnLock" onclick="tog('lockLook')">鎖定視角 關</button>
    <button class="btn" id="btnRefill" onclick="tog('refill')">自動補貨 開</button>
    <button class="btn" id="btnTool" onclick="tog('toolprotect')">工具防爆 開</button>
    <button class="btn" onclick="doMove('forward')">前</button>
    <button class="btn" onclick="doMove('back')">後</button>
    <button class="btn" onclick="doMove('north')">北</button>
    <button class="btn" onclick="doMove('south')">南</button>
    <button class="btn" onclick="doMove('east')">東</button>
    <button class="btn" onclick="doMove('west')">西</button>
    <button class="btn red" onclick="doMove(null)">停止</button>
    <button class="btn" onclick="act('rightonce')">右鍵一次</button>
    <button class="btn red" onclick="act('dropAll')">丟棄全部</button>
    <button class="btn" onclick="refresh()">重新整理</button>
  </div>
  <div class="row join-row">
    <input id="joinIp" placeholder="伺服器 IP">
    <input id="joinPort" placeholder="埠" value="25565" style="width:70px">
  </div>
  <div class="chat">
    <input id="chatInput" placeholder="聊天或指令..." onkeydown="if(event.key==='Enter')sendChat()">
    <button onclick="sendChat()">送出</button>
  </div>
</div>
<div class="wrap">
  <div class="sec"><h3>裝備（頭 / 胸 / 腿 / 鞋 / 副手）</h3><div class="grid g5" id="armor"></div></div>
  <div class="sec"><h3>主背包</h3><div class="grid g9" id="main"></div></div>
  <div class="sec"><h3>熱鍵欄（點選切換主手）</h3><div class="grid g9" id="hot"></div></div>
</div>
<div class="status" id="status">載入中...</div>
<div id="ctx"></div>
<script>
let inv={};
let dragFrom=null;
let ctxSlot=null;
const ctxEl=document.getElementById('ctx');
document.addEventListener('click',()=>{ctxEl.style.display='none'});

async function refresh(){
  try{
    const r=await fetch('/api/inventory');
    if(!r.ok) throw new Error('http');
    inv=await r.json();
    render();
  }catch(e){
    document.getElementById('status').textContent='讀取背包失敗';
  }
}
function render(){
  document.getElementById('userInfo').textContent=(inv.username||'-')+(inv.connected?' ●':' ○');
  let st=inv.connected?'已連線':'未連線';
  if(inv.pos) st+=' | '+inv.pos.x+', '+inv.pos.y+', '+inv.pos.z;
  if(inv.look) st+=' | 視角 '+inv.look.yaw+' / '+inv.look.pitch;
  document.getElementById('status').textContent=st;
  setBtn('btnSneak','蹲下',inv.sneak);
  setBtn('btnLeft','左鍵連點',inv.leftClick);
  setBtn('btnLeftHold','左鍵長按',inv.leftHold);
  setBtn('btnRight','右鍵連點',inv.rightClick);
  setBtn('btnHold','右鍵長按',inv.rightHold);
  setBtn('btnLock','鎖定視角',inv.lockLook);
  setBtn('btnRefill','自動補貨',inv.autoRefill);
  setBtn('btnTool','工具防爆',inv.toolProtect);
  fill('armor',[5,6,7,8,45]);
  const mainSlots=[]; for(let i=9;i<36;i++) mainSlots.push(i); fill('main',mainSlots);
  const hotSlots=[]; for(let i=36;i<45;i++) hotSlots.push(i); fill('hot',hotSlots,true);
}
function setBtn(id,lab,on){
  const el=document.getElementById(id);
  if(!el) return;
  el.textContent=lab+' '+(on?'ON':'OFF');
  el.className='btn'+(on?' on':'');
}
function fill(id, slots, isHot){
  const box=document.getElementById(id);
  box.innerHTML='';
  slots.forEach(i=>{
    const d=document.createElement('div');
    d.className='slot'+(isHot&&inv.quickBarSlot===i-36?' active':'');
    d.dataset.slot=i;
    const it=inv.slots&&inv.slots[i];
    if(it){
      d.innerHTML=it.name.replace('minecraft:','')+(it.count>1?'<div class="cnt">'+it.count+'</div>':'');
      d.draggable=true;
    }
    d.ondragstart=e=>{ if(!it){e.preventDefault();return;} dragFrom=i; e.dataTransfer.effectAllowed='move'; };
    d.ondragend=()=>{dragFrom=null};
    d.ondragover=e=>{e.preventDefault();d.classList.add('drag-over')};
    d.ondragleave=()=>d.classList.remove('drag-over');
    d.ondrop=async e=>{
      e.preventDefault(); d.classList.remove('drag-over');
      if(dragFrom===null||dragFrom===i) return;
      try{
        await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'swap',slot:dragFrom,value:i})});
      }catch(err){}
      dragFrom=null;
      setTimeout(refresh,250);
    };
    d.onclick=async ()=>{
      if(isHot){
        try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'setHotbar',slot:i-36})});}catch(e){}
        setTimeout(refresh,200);
      }
    };
    d.oncontextmenu=e=>{
      e.preventDefault();
      ctxSlot=i;
      ctxEl.innerHTML='';
      [['丟出 1 個','dropOne'],['丟出整組','dropStack'],['左鍵點擊','clickLeft'],['右鍵分半','clickRight']].forEach(([t,a])=>{
        const el=document.createElement('div');
        el.textContent=t;
        el.onclick=ev=>{ev.stopPropagation();ctxEl.style.display='none';doCtx(a)};
        ctxEl.appendChild(el);
      });
      ctxEl.style.display='block';
      ctxEl.style.left=Math.min(e.clientX, window.innerWidth-160)+'px';
      ctxEl.style.top=Math.min(e.clientY, window.innerHeight-160)+'px';
    };
    box.appendChild(d);
  });
}
async function doCtx(a){
  if(ctxSlot===null) return;
  const map={dropOne:{type:'dropOne',slot:ctxSlot},dropStack:{type:'dropStack',slot:ctxSlot},clickLeft:{type:'click',slot:ctxSlot,value:'left'},clickRight:{type:'click',slot:ctxSlot,value:'right'}};
  try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(map[a])});}catch(e){}
  setTimeout(refresh,250);
}
async function act(type,slot){
  try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,slot})});}catch(e){}
  setTimeout(refresh,250);
}
async function tog(type){
  const map={sneak:'sneak',leftclick:'leftClick',lefthold:'leftHold',rightclick:'rightClick',righthold:'rightHold',lockLook:'lockLook',refill:'autoRefill',toolprotect:'toolProtect'};
  const val=!inv[map[type]||type];
  try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,value:val})});}catch(e){}
  setTimeout(refresh,150);
}
async function doMove(dir){
  try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'move',value:dir})});}catch(e){}
  setTimeout(refresh,200);
}
async function doJoin(){
  const ip=document.getElementById('joinIp').value.trim()||undefined;
  const port=parseInt(document.getElementById('joinPort').value)||25565;
  try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'join',value:{ip,port}})});}catch(e){}
  setTimeout(refresh,1000);
}
async function doLeave(){
  try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'leave'})});}catch(e){}
  setTimeout(refresh,500);
}
async function sendChat(){
  const el=document.getElementById('chatInput');
  const msg=el.value.trim();
  if(!msg)return;
  try{await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'chat',value:msg})});}catch(e){}
  el.value='';
}
refresh();
setInterval(refresh,3000);
</script></body></html>`);
});

app.get('/health', (req, res) => res.send('OK'));
app.get('/keepalive', (req, res) => {
  console.log('[KeepAlive]', new Date().toISOString());
  res.json({ ok: true, connected: isConnected, user: bot?.username || null });
});

app.listen(PORT, () => console.log(`HTTP on port ${PORT}`));
console.log('Bot starting...');
