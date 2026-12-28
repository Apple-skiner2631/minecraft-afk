# Minecraft AFK Bot（Render + Discord 控制）

用 Discord 斜線指令控制正版 Microsoft 帳號掛機機器人。  
支援持續蹲下、左鍵連點（12gt）、右鍵連點（6gt）、右鍵長按、單次右鍵、設定朝向。

適用版本：Minecraft Java Edition **26.3**

---

## 一、準備 Discord 機器人

1. 到 [Discord Developer Portal](https://discord.com/developers/applications) 建立新 Application
2. 左側 **Bot** → 新增 Bot → 複製 **Token**（這就是 `DISCORD_TOKEN`）
3. 左側 **OAuth2 → General** → 複製 **Client ID**（這就是 `DISCORD_CLIENT_ID`）
4. OAuth2 → URL Generator：
   - Scopes 勾選 `bot` + `applications.commands`
   - Bot Permissions 勾選 `Send Messages`、`Use Slash Commands`
   - 產生邀請連結，把機器人邀請到你的伺服器
5. 開啟 Discord 開發者模式，右鍵自己的頭像 → 複製 ID（這就是 `OWNER_ID`）

---

## 二、環境變數（Render 要設定的）

在 Render Dashboard → Background Worker → Environment 新增：

| 變數名稱            | 必填 | 說明                                      | 範例                     |
|---------------------|------|-------------------------------------------|--------------------------|
| `DISCORD_TOKEN`     | ✅   | Discord 機器人 Token                      | `MTIz...`                |
| `DISCORD_CLIENT_ID` | ✅   | Discord 應用程式 Client ID                | `123456789012345678`     |
| `OWNER_ID`          | ✅   | 只有這個 Discord 使用者能下指令           | `987654321098765432`     |
| `MC_HOST`           | ✅   | 你的 Minecraft 伺服器 IP 或域名           | `play.myserver.com`      |
| `MC_PORT`           | 建議 | 端口（預設 25565）                        | `25565`                  |
| `MC_VERSION`        | 建議 | 遊戲版本                                  | `26.3`                   |
| `PROFILES_FOLDER`   | 可選 | token 快取資料夾                          | `./profiles`             |

> **重要**：Token 絕對不要寫進 GitHub 公開倉庫。全部放在 Render 的 Environment Variables。

---

## 三、部署到 Render（Background Worker）

1. 把本資料夾推上 GitHub
2. Render → New → **Background Worker**
3. 連接 GitHub repo
4. 設定：
   - **Build Command**：`npm install`
   - **Start Command**：`npm start`
5. 填入上面所有環境變數
6. 建立並部署

---

## 四、第一次 Microsoft 登入

1. 部署後到 Render **Logs**
2. Discord 輸入 `/join`
3. 日誌會出現 device code
4. 瀏覽器打開 https://microsoft.com/link 輸入代碼，用正版帳號登入
5. 成功後機器人進服，token 會快取

---

## 五、Discord 指令一覽（全部中文說明）

| 指令 | 功能說明 |
|------|----------|
| `/join [ip] [port]` | 讓機器人連線到 Minecraft 伺服器（可選填 IP 與端口） |
| `/leave` | 斷開與伺服器的連線 |
| `/status` | 查看目前連線狀態、座標、朝向與各動作開關 |
| `/sneak true/false` | 開關**持續蹲下** |
| `/leftclick true/false` | 開關左鍵連點（每 **12 Game Tick** ≈ 0.6 秒點一次） |
| `/rightclick true/false` | 開關右鍵連點（每 **6 Game Tick** ≈ 0.3 秒點一次） |
| `/righthold true/false` | 開關**右鍵長按**（持續按住右鍵） |
| `/rightonce` | **立刻右鍵點一下**（單次使用物品／互動） |
| `/lookat yaw pitch` | 設定機器人朝向<br>‧ **yaw**（偏航角）：左右轉頭（度）<br>‧ **pitch**（俯仰角）：上下看（度） |
| `/chat 訊息` | 讓機器人在遊戲內發送聊天訊息 |

**只有 `OWNER_ID` 設定的人可以使用這些指令。**

### 朝向角度說明（/lookat）
- **Yaw（偏航角）**：0° = 南方，90° = 西方，-90° 或 270° = 東方，±180° = 北方
- **Pitch（俯仰角）**：-90° = 正上方，0° = 水平，90° = 正下方

---

## 六、注意事項

- 這是給**你自己的伺服器**使用。
- 必須使用 **Background Worker**，Web Service 會休眠斷線。
- Render 免費方案檔案系統不持久，重啟後可能需要重新 Microsoft 登入。
- 連點功能在有反作弊的伺服器可能被偵測，請自行測試。
