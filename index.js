require('dotenv').config();
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const mineflayer = require('@wp2508/mineflayer');
const fs = require('fs');
const express = require('express');

// ==================== 環境變數 ====================
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const OWNER_ID = process.env.OWNER_ID; // 只有這個 Discord 使用者可以控制
const MC_HOST = process.env.MC_HOST || 'localhost';
const MC_PORT = parseInt(process.env.MC_PORT || '25565');
const MC_VERSION = process.env.MC_VERSION || '26.3';
const PROFILES_FOLDER = process.env.PROFILES_FOLDER || './profiles'; // token 快取位置

if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !OWNER_ID) {
  console.error('❌ 缺少必要環境變數：DISCORD_TOKEN, DISCORD_CLIENT_ID, OWNER_ID');
  process.exit(1);
}

// ==================== 狀態 ====================
let bot = null;
let isConnected = false;
let actionInterval = null;
let sneakEnabled = false;
let leftClickEnabled = false;
let rightClickEnabled = false;
let rightHoldEnabled = false;

// ==================== Discord Client ====================
const discord = new Client({
  intents: [GatewayIntentBits.Guilds]
});

// 註冊斜線指令（全部中文說明）
const commands = [
  new SlashCommandBuilder()
    .setName('join')
    .setDescription('讓機器人連線到 Minecraft 伺服器')
    .addStringOption(opt =>
      opt.setName('ip')
        .setDescription('伺服器 IP 或域名（可選，不填則使用環境變數 MC_HOST）')
        .setRequired(false)
    )
    .addIntegerOption(opt =>
      opt.setName('port')
        .setDescription('伺服器端口（可選，不填則使用環境變數 MC_PORT）')
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('leave')
    .setDescription('斷開與 Minecraft 伺服器的連線'),

  new SlashCommandBuilder()
    .setName('status')
    .setDescription('查看機器人目前狀態、座標與各動作開關'),

  new SlashCommandBuilder()
    .setName('sneak')
    .setDescription('開關持續蹲下')
    .addBooleanOption(opt =>
      opt.setName('enable')
        .setDescription('true = 開啟持續蹲下，false = 關閉')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('leftclick')
    .setDescription('開關左鍵連點（每 12 個 Game Tick 點一次，約 0.6 秒）')
    .addBooleanOption(opt =>
      opt.setName('enable')
        .setDescription('true = 開啟，false = 關閉')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('rightclick')
    .setDescription('開關右鍵連點（每 6 個 Game Tick 點一次，約 0.3 秒）')
    .addBooleanOption(opt =>
      opt.setName('enable')
        .setDescription('true = 開啟，false = 關閉')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('righthold')
    .setDescription('開關右鍵長按（持續按住右鍵）')
    .addBooleanOption(opt =>
      opt.setName('enable')
        .setDescription('true = 開啟長按，false = 關閉')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('rightonce')
    .setDescription('立刻右鍵點一下（單次使用物品 / 互動）'),

  new SlashCommandBuilder()
    .setName('lookat')
    .setDescription('設定機器人朝向（偏航角 Yaw + 俯仰角 Pitch）')
    .addNumberOption(opt =>
      opt.setName('yaw')
        .setDescription('偏航角（Yaw，左右轉頭，單位：度，0 = 南，90 = 西，-90 = 東，±180 = 北）')
        .setRequired(true)
    )
    .addNumberOption(opt =>
      opt.setName('pitch')
        .setDescription('俯仰角（Pitch，上下看，單位：度，-90 = 正上方，0 = 水平，90 = 正下方）')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('chat')
    .setDescription('讓機器人在遊戲內發送聊天訊息')
    .addStringOption(opt =>
      opt.setName('message')
        .setDescription('要說的內容')
        .setRequired(true)
    ),
].map(cmd => cmd.toJSON());

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  try {
    console.log('🔄 正在註冊 Discord 斜線指令...');
    await rest.put(Routes.applicationCommands(DISCORD_CLIENT_ID), { body: commands });
    console.log('✅ Discord 指令註冊成功');
  } catch (err) {
    console.error('❌ 註冊指令失敗:', err);
  }
}

// ==================== Minecraft Bot ====================
function createBot(host = MC_HOST, port = MC_PORT) {
  if (bot) {
    try { bot.quit(); } catch (e) {}
    bot = null;
  }

  console.log(`🚀 正在連線到 ${host}:${port} (版本 ${MC_VERSION})...`);

  const options = {
    host,
    port,
    version: MC_VERSION,
    auth: 'microsoft',
    profilesFolder: PROFILES_FOLDER,
  };

  bot = mineflayer.createBot(options);

  bot.once('spawn', () => {
    isConnected = true;
    console.log(`✅ 已登入遊戲！玩家名稱: ${bot.username}`);
    notifyDiscord(`✅ 機器人已連線並進入伺服器\n玩家: **${bot.username}**\n位置: ${Math.floor(bot.entity.position.x)}, ${Math.floor(bot.entity.position.y)}, ${Math.floor(bot.entity.position.z)}`);
  });

  bot.on('login', () => {
    console.log('🔑 Microsoft 登入成功');
  });

  bot.on('error', (err) => {
    console.error('❌ Bot 錯誤:', err.message);
    isConnected = false;
  });

  bot.on('kicked', (reason) => {
    console.log('⚠️ 被踢出:', reason);
    isConnected = false;
    stopAllActions();
    notifyDiscord(`⚠️ 機器人被踢出伺服器: ${reason}`);
  });

  bot.on('end', () => {
    console.log('🔌 連線結束');
    isConnected = false;
    stopAllActions();
  });
}

// ==================== 動作控制 ====================
function stopAllActions() {
  if (actionInterval) {
    clearInterval(actionInterval);
    actionInterval = null;
  }
  if (bot && bot.entity) {
    bot.setControlState('sneak', false);
    bot.setControlState('attack', false);
    bot.setControlState('use', false);
  }
  sneakEnabled = false;
  leftClickEnabled = false;
  rightClickEnabled = false;
  rightHoldEnabled = false;
}

function startActionLoop() {
  if (actionInterval) clearInterval(actionInterval);

  let tickCounter = 0;
  // 每 50ms ≈ 1 Game Tick（20 TPS）
  actionInterval = setInterval(() => {
    if (!bot || !bot.entity || !isConnected) return;

    tickCounter++;

    // 持續蹲下
    if (sneakEnabled) {
      bot.setControlState('sneak', true);
    } else {
      bot.setControlState('sneak', false);
    }

    // 左鍵連點：每 12 Game Tick
    if (leftClickEnabled && tickCounter % 12 === 0) {
      bot.swingArm('right');
      bot.setControlState('attack', true);
      setTimeout(() => {
        if (bot) bot.setControlState('attack', false);
      }, 30);
    }

    // 右鍵連點：每 6 Game Tick
    if (rightClickEnabled && tickCounter % 6 === 0) {
      bot.activateItem();
    }

    // 右鍵長按
    if (rightHoldEnabled) {
      bot.setControlState('use', true);
    } else if (!rightClickEnabled) {
      bot.setControlState('use', false);
    }
  }, 50);
}

function ensureLoopRunning() {
  if (sneakEnabled || leftClickEnabled || rightClickEnabled || rightHoldEnabled) {
    startActionLoop();
  } else {
    stopAllActions();
  }
}

// ==================== Discord 通知 ====================
function notifyDiscord(content) {
  console.log('[Notify]', content);
}

// ==================== Discord 指令處理 ====================
discord.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  // 權限檢查
  if (interaction.user.id !== OWNER_ID) {
    return interaction.reply({ content: '❌ 你沒有權限使用此機器人。', ephemeral: true });
  }

  const { commandName } = interaction;

  try {
    if (commandName === 'join') {
      const ip = interaction.options.getString('ip') || MC_HOST;
      const port = interaction.options.getInteger('port') || MC_PORT;

      await interaction.reply({ content: `🔄 正在連線到 \`${ip}:${port}\` ...\n如果是第一次 Microsoft 登入，請查看 Render 日誌取得 device code，然後到 https://microsoft.com/link 輸入。`, ephemeral: true });
      createBot(ip, port);
    }

    else if (commandName === 'leave') {
      if (bot) {
        stopAllActions();
        bot.quit();
        bot = null;
        isConnected = false;
        await interaction.reply({ content: '✅ 已斷開連線', ephemeral: true });
      } else {
        await interaction.reply({ content: '目前沒有連線', ephemeral: true });
      }
    }

    else if (commandName === 'status') {
      const embed = new EmbedBuilder()
        .setTitle('機器人狀態')
        .setColor(isConnected ? 0x00ff00 : 0xff0000)
        .addFields(
          { name: '連線狀態', value: isConnected ? '✅ 在線' : '❌ 離線', inline: true },
          { name: '玩家名稱', value: bot?.username || '無', inline: true },
          { name: '持續蹲下', value: sneakEnabled ? '✅ 開啟' : '❌ 關閉', inline: true },
          { name: '左鍵連點 (12gt)', value: leftClickEnabled ? '✅ 開啟' : '❌ 關閉', inline: true },
          { name: '右鍵連點 (6gt)', value: rightClickEnabled ? '✅ 開啟' : '❌ 關閉', inline: true },
          { name: '右鍵長按', value: rightHoldEnabled ? '✅ 開啟' : '❌ 關閉', inline: true },
        );
      if (bot?.entity) {
        const pos = bot.entity.position;
        const yaw = (bot.entity.yaw * 180 / Math.PI).toFixed(1);
        const pitch = (bot.entity.pitch * 180 / Math.PI).toFixed(1);
        embed.addFields(
          { name: '座標', value: `${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)}` },
          { name: '目前朝向', value: `Yaw: ${yaw}°  Pitch: ${pitch}°` }
        );
      }
      await interaction.reply({ embeds: [embed], ephemeral: true });
    }

    else if (commandName === 'sneak') {
      const enable = interaction.options.getBoolean('enable');
      sneakEnabled = enable;
      if (bot) bot.setControlState('sneak', enable);
      ensureLoopRunning();
      await interaction.reply({ content: `持續蹲下已${enable ? '**開啟**' : '**關閉**'}`, ephemeral: true });
    }

    else if (commandName === 'leftclick') {
      const enable = interaction.options.getBoolean('enable');
      leftClickEnabled = enable;
      ensureLoopRunning();
      await interaction.reply({ content: `左鍵連點（每 12 Game Tick）已${enable ? '**開啟**' : '**關閉**'}`, ephemeral: true });
    }

    else if (commandName === 'rightclick') {
      const enable = interaction.options.getBoolean('enable');
      rightClickEnabled = enable;
      ensureLoopRunning();
      await interaction.reply({ content: `右鍵連點（每 6 Game Tick）已${enable ? '**開啟**' : '**關閉**'}`, ephemeral: true });
    }

    else if (commandName === 'righthold') {
      const enable = interaction.options.getBoolean('enable');
      rightHoldEnabled = enable;
      if (bot) bot.setControlState('use', enable);
      ensureLoopRunning();
      await interaction.reply({ content: `右鍵長按已${enable ? '**開啟**' : '**關閉**'}`, ephemeral: true });
    }

    else if (commandName === 'rightonce') {
      if (bot && isConnected) {
        bot.activateItem();
        await interaction.reply({ content: '✅ 已執行一次右鍵', ephemeral: true });
      } else {
        await interaction.reply({ content: '❌ 機器人尚未連線', ephemeral: true });
      }
    }

    else if (commandName === 'lookat') {
      const yawDeg = interaction.options.getNumber('yaw');
      const pitchDeg = interaction.options.getNumber('pitch');

      if (bot && isConnected) {
        // mineflayer 使用弧度
        const yawRad = yawDeg * Math.PI / 180;
        const pitchRad = pitchDeg * Math.PI / 180;
        bot.look(yawRad, pitchRad, true);
        await interaction.reply({ content: `✅ 已設定朝向\n偏航角 (Yaw)：**${yawDeg}°**\n俯仰角 (Pitch)：**${pitchDeg}°**`, ephemeral: true });
      } else {
        await interaction.reply({ content: '❌ 機器人尚未連線', ephemeral: true });
      }
    }

    else if (commandName === 'chat') {
      const msg = interaction.options.getString('message');
      if (bot && isConnected) {
        bot.chat(msg);
        await interaction.reply({ content: `已發送：${msg}`, ephemeral: true });
      } else {
        await interaction.reply({ content: '❌ 機器人尚未連線', ephemeral: true });
      }
    }

  } catch (err) {
    console.error(err);
    const replyContent = '發生錯誤: ' + err.message;
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content: replyContent, ephemeral: true });
    } else {
      await interaction.reply({ content: replyContent, ephemeral: true });
    }
  }
});

// ==================== HTTP Server (給 Render Web Service 用) ====================
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    botConnected: isConnected,
    username: bot?.username || null,
    sneak: sneakEnabled,
    leftClick: leftClickEnabled,
    rightClick: rightClickEnabled,
    rightHold: rightHoldEnabled
  });
});

app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

// 給 Cron Job 用來保持服務不休眠
app.get('/keepalive', (req, res) => {
  console.log(`[KeepAlive] 收到 Cron 請求 ${new Date().toISOString()}`);
  res.status(200).json({ ok: true, time: new Date().toISOString(), connected: isConnected });
});

app.listen(PORT, () => {
  console.log(`🌐 HTTP Server 運行於 port ${PORT}`);
});

discord.once('ready', async () => {
  console.log(`✅ Discord 已登入: ${discord.user.tag}`);
  await registerCommands();
});

discord.login(DISCORD_TOKEN);

// 確保 profiles 資料夾存在
if (!fs.existsSync(PROFILES_FOLDER)) {
  fs.mkdirSync(PROFILES_FOLDER, { recursive: true });
}

console.log('🤖 機器人啟動中...');
console.log('提示：第一次使用 Microsoft 登入時，請查看日誌中的 device code，到 https://microsoft.com/link 輸入。');
