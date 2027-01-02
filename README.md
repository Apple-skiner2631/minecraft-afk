# Minecraft AFK Bot（Render Web Service + Cron Job）

用 Discord 斜線指令控制正版 Microsoft 帳號掛機機器人。  
部署方式：**Web Service + Cron Job**（用 Cron 定期 ping 防止休眠）

適用版本：Minecraft Java Edition **1.21.x / 26.1**

**v2.1.1**：修正蹲下對準發射器右鍵連點時，無法在發射器斜下方泥土上放置樹苗的問題（改用真實視線 raycast 計算點擊面與游標位置）。

---

## 一、準備 Discord 機器人

1. 到 [Discord Developer Portal](https://discord.com/developers/applications) 建立新 Application
2. 左側 **Bot** → 新增 Bot → 複製 **Token**（`DISCORD_TOKEN`）
3. 左側 **OAuth2 → General** → 複製 **Client ID**（`DISCORD_CLIENT_ID`）
4. OAuth2 → URL Generator：
   - Scopes 勾選 `bot` + `applications.commands`
   - Bot Permissions 勾選 `Send Messages`、`Use Slash Commands`
   - 產生邀請連結，把機器人邀請到你的伺服器
5. 開啟 Discord 開發者模式，右鍵自己的頭像 → 複製 ID（`OWNER_ID`）

---

## 二、環境變數（Render 要設定的）

| 變數名稱            | 必填 | 說明                                      | 範例                     |
|---------------------|------|-------------------------------------------|--------------------------|
| `DISCORD_TOKEN`     | ✅   | Discord 機器人 Token                      | `MTIz...`                |
| `DISCORD_CLIENT_ID` | ✅   | Discord 應用程式 Client ID                | `123456789012345678`     |
| `OWNER_ID`          | ✅   | 只有這個 Discord 使用者能下指令           | `987654321098765432`     |
| `MC_HOST`           | ✅   | 你的 Minecraft 伺服器 IP 或域名           | `play.myserver.com`      |
| `MC_PORT`           | 建議 | 端口（預設 25565）                        | `25565`                  |
| `MC_VERSION`        | 建議 | 遊戲版本                                  | `26.1`                   |
| `PROFILES_FOLDER`   | 可選 | token 快取資料夾                          | `./profiles`             |

> **重要**：Token 絕對不要寫進 GitHub 公開倉庫，全部放在 Render Environment Variables。

---

## 三、部署方式：Web Service + Cron Job

### 1. 建立 Web Service

1. 把本資料夾推上 GitHub
2. Render → **New → Web Service**
3. 連接 GitHub repo
4. 設定：
   - **Runtime**：Node
   - **Build Command**：`npm install`
   - **Start Command**：`npm start`
   - **Instance Type**：Free（或付費）
5. 填入上面所有環境變數
6. 建立並部署
7. 部署完成後記下你的服務網址，例如：`https://your-bot-xxxx.onrender.com`

### 2. 建立 Cron Job（防止休眠）

Render 免費 Web Service 閒置約 15 分鐘會休眠，導致 Discord 與 Minecraft 斷線。  
用 Cron Job 定期 ping 來保持清醒：

1. Render → **New → Cron Job**
2. 設定：
   - **Name**：`keepalive-bot`
   - **Schedule**：`*/10 * * * *`（每 10 分鐘執行一次，可改成 `*/5 * * * *`）
   - **Command**：
     ```bash
     curl -s https://你的服務網址.onrender.com/keepalive
     ```
3. 建立

這樣 Cron 會定期打 `/keepalive` 端點，讓 Web Service 不會休眠。

---

## 四、第一次 Microsoft 登入

1. 部署後到 Web Service 的 **Logs**
2. Discord 輸入 `/join`
3. 日誌會出現 device code
4. 瀏覽器打開 https://microsoft.com/link 輸入代碼，用正版帳號登入
5. 成功後機器人進服

---

## 五、Discord 指令一覽（全部只有你能看見）

| 指令 | 功能說明 |
|------|----------|
| `/join [ip] [port]` | 讓機器人連線到 Minecraft 伺服器（可選填 IP 與端口） |
| `/leave` | 斷開與伺服器的連線 |
| `/status` | 查看目前連線狀態、座標、朝向與各動作開關 |
| `/sneak true/false` | 開關**持續蹲下** |
| `/leftclick true/false` | 開關左鍵連點（每 **12 Game Tick** ≈ 0.6 秒） |
| `/rightclick true/false` | 開關右鍵連點（每 **6 Game Tick** ≈ 0.3 秒） |
| `/righthold true/false` | 開關**右鍵長按** |
| `/rightonce` | **立刻右鍵點一下** |
| `/lookat yaw pitch` | 設定朝向（Yaw 偏航角 + Pitch 俯仰角，單位：度） |
| `/chat 訊息` | 讓機器人在遊戲內發送聊天訊息 |

所有回覆都是 ephemeral（只有你能看見）。

### 朝向角度說明（/lookat）
- **Yaw**：0° = 南，90° = 西，-90° = 東，±180° = 北
- **Pitch**：-90° = 正上方，0° = 水平，90° = 正下方

---

## 六、可用 HTTP 端點

| 路徑 | 說明 |
|------|------|
| `GET /` | 回傳目前狀態（JSON） |
| `GET /health` | 健康檢查 |
| `GET /keepalive` | 給 Cron Job 用來防止休眠 |

---

## 七、注意事項

- 免費 Web Service + Cron 的組合可以運作，但穩定性比 Background Worker 差一點（偶爾還是可能休眠或重啟）。
- 如果預算允許，建議改回 **Background Worker**（不需要 Cron，更穩定）。
- Render 免費方案檔案系統不持久，重啟後可能需要重新 Microsoft 登入。
- 連點功能在有反作弊的伺服器可能被偵測，請自行測試。
