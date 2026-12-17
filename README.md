# ⚽ Football Odds Matcher

**ဘော်လုံးပွဲ ကြေးတိုက်စစ်စနစ်** — Local ကြေးစာရွက် (ကြေးရိုက်စာရွက်) နှင့် Online Website ကြေးများကို
AI ဖြင့် ဖတ်ပြီး တိုက်စစ်စစ်ဆေးပေးသော စနစ်။

ပုံ သို့မဟုတ် စာသား တင်လိုက်ရုံဖြင့် ကြေးဇယားကို အလိုအလျောက် ဖတ်ပေးပြီး
Home/Away နှစ်ဖက်လုံး၏ **Handicap**, **Body 1**, **Body 2**, **G ↑**, **G ↓** ကို သီးသန့် ကော်လံများအဖြစ် ခွဲထုတ်ပြပေးသည်။
ထို့နောက် ကြေးပြောင်းလဲမှုများကို ခြေရာခံပြီး နှစ်ဖက် ကြေးကို တိုက်စစ်နိုင်သည်။

---

## ✨ အင်္ဂါရပ်များ

| အင်္ဂါရပ် | ရှင်းလင်းချက် |
|---|---|
| 🔍 **AI ဖြင့် စာရွက်ဖတ်ခြင်း** | ကြေးစာရွက်/Website screenshot ကို ပုံတင်ရုံဖြင့် ဇယားအဖြစ် ပြောင်းပေးသည် |
| 📊 **ခွဲထုတ်ထားသော ကော်လံများ** | `G ↑ \| Body 1 \| Home \| time \| Away \| Body 2 \| G ↓` — စာရွက်ရိုက်ပုံအတိုင်း ဘယ်→ညာ |
| ↑ **အပေါ်အသင်း မှတ်သားခြင်း** | `↑` က အပေါ်အသင်းဘက်တွင် ရှိသည် — Home ဆိုရင် နာမည်ရှေ့၊ Away ဆိုရင် Body 2 ဂဏန်းရှေ့ |
| 💰 **ကြေးပြောင်းလဲမှု ခြေရာခံခြင်း** | "မူလကြေး သိမ်းမည်" → ပြန်စကန် → ပြောင်းသွားသော ကြေးကို ခြစ်ပြီး အနီဖြင့် ပြ |
| ⚡ **Scan Speed ရွေးချယ်မှု** | `fast` / `balanced` / `accurate` — အမြန်နှုန်းနှင့် တိကျမှု ချိန်ညှိနိုင်သည် |
| 🔁 **Model Fallback** | Model တစ်ခု မရရင် နောက်တစ်ခုသို့ အလိုအလျောက် ကူးပြောင်း (parallel hedging) |
| 🌓 **Dark / Light Theme** | အလင်းရောင် အခြေအနေအလိုက် ပြောင်းနိုင်သည် |
| 🌐 **ဘာသာစကား ၂ မျိုး** | မြန်မာ / English |
| 💾 **Browser တွင် သိမ်းဆည်းမှု** | ဇယား၊ ကြေးမှတ်တမ်း၊ Settings များ localStorage တွင် ကျန်သည် |
| 🏷️ **အသင်းစာရင်း AI အကြံပြုမှု** | အင်္ဂလိပ်နှင့် မြန်မာအမည်များ ထုတ်ပေးပြီး မသိမ်းမီ ကိုယ်တိုင်ပြင်ဆင်နိုင်သည် |
| ✅ **အတည်ပြုပြီးမှ Sheet သိမ်းခြင်း** | လျှို့ဝှက်အတည်ပြုသော့နှင့် ထပ်မံအတည်ပြုပြီးမှသာ Google Sheet သို့ ပို့သည် |
| 🔐 **Local-first** | ကြေးဒေတာများ server/database သို့ မသိမ်းပါ |

---

## 📋 ကြေးစာရွက် ဖတ်နည်း

စာရွက်ပေါ်ရှိ ကော်လံများကို **ဘယ်မှ ညာ** ဖတ်ပါ —

```
┌──────────┬──────────┬──────────┬──────────┬──────────────┬──────────┬──────────┐
│  G ↑     │  Body 1  │  Home    │  time    │  Away        │  Body 2  │  G ↓     │
├──────────┼──────────┼──────────┼──────────┼──────────────┼──────────┼──────────┤
│  3 -50   │  1 -70   │  ↑အယ်ခမာ  │  12:15   │  စတမ်းဂရုပ်    │  1 +50   │  3 +30   │
│  3 -10   │  1 -50   │  ဘီလီစတုန်း │  12:15   │  ပွဲလှ        │ ↑1 +30   │  3 -10   │
└──────────┴──────────┴──────────┴──────────┴──────────────┴──────────┴──────────┘
```

### အဓိက စည်းမျဉ်းများ

1. **ကော်လံအစီအစဉ်** — `G ↑ | Body 1 | Home | time | Away | Body 2 | G ↓`
2. **`Body 1`** က **Home (ဘယ်ဘက်အသင်း)** ၏ Body ကြေး — `↑` ဘယ်ဘက်ရှိလား ညာဘက်ရှိလား မရွေ့ပါ။
3. **`Body 2`** က **Away (ညာဘက်အသင်း)** ၏ Body ကြေး — ဒါလည်း `↑` နေရာနှင့် မသက်ဆိုင်ပါ။
   စာရွက်ပေါ်တွင် **Body ၂ ဖက်လုံး** ကြေးပါသည်။
4. **`↑` က အပေါ်အသင်း** —
   - Home အပေါ်သင်း → `↑` က Home နာမည် **ရှေ့** (ဘယ်ဘက်) တွင် ရှိသည်။
   - Away အပေါ်သင်း → `↑` က Away နာမည်ရှေ့ မဟုတ်ဘဲ **Body 2 ဂဏန်းရှေ့** (ညာဘက်) တွင် ရှိသည်။
   - နှစ်ဖက်လုံး `↑` မပါဘဲ သရေပွဲ (`= -10` / `= -10`) လည်း ရှိနိုင်သည်။
5. **`G ↑`** (ဘယ်ဘက်ဆုံး) က **ဂိုးပေါ် (Goal Over)** လိုင်း ဖြစ်သည်။
6. **`G ↓`** (ညာဘက်ဆုံး) က **ဂိုးအောက် (Goal Under)** လိုင်း ဖြစ်သည်။
   `↑` ဘယ်အသင်းမှာ ရှိလဲဆိုတာနှင့် မသက်ဆိုင်ပါ။
7. **ဗလာအတန်း** — အချို့ပွဲများတွင် `G ↑` နှင့် `G ↓` နှစ်ခုလုံး ဗလာဖြစ်နိုင်သည်။ ဗလာဆိုရင် `""` ပဲ ပြန်ပေးသည်။
8. **သုည-ရေ သင်္ကေတ** — `2 -`, `3 =`, `= -`, `1 =` တို့ကို မဖြုတ်ပစ်ရ။ စာရွက်ပေါ်အတိုင်း ပြန်ပေးသည်။
9. ဤစာရွက်တွင် **Over / Under ကော်လံ မရှိပါ**။

### ကြေးပြောင်းလဲမှု (ည ၅:၃၀ ကျော်ပြီးနောက်)

- **အနီရောင်** = ကြေးအသစ်
- **ခြစ်ထားသော အနက်ရောင်** = ကြေးမူလ (အပြောင်းအလဲမတိုင်မီ)

---

## 🚀 စတင်အသုံးပြုခြင်း

### လိုအပ်ချက်များ

- **Node.js 22+** ([nodejs.org](https://nodejs.org) မှ ရယူပါ) — `package.json` ၏ `engines` နှင့် `.nvmrc` တွင် 22 သတ်မှတ်ထားသည်
- **Gemini API Key** ([aistudio.google.com](https://aistudio.google.com/apikey) မှ အခမဲ့ ရယူနိုင်သည်)

### ၁။ Dependency များ ထည့်သွင်းခြင်း

```bash
npm install
```

### ၂။ API Key သတ်မှတ်ခြင်း

Project folder ထဲတွင် `.env` ဖိုင် တစ်ခု ဖန်တီးပါ (`.env.example` ကို ကူးယူနိုင်သည်) —

```bash
cp .env.example .env
```

`.env` ထဲတွင် သင်၏ key ကို ထည့်ပါ —

```env
GEMINI_API_KEY="your-gemini-api-key-here"
```

> 💡 **UI မှလည်း ထည့်နိုင်သည်** — App ဖွင့်ပြီး **Settings → Gemini API Key** တွင်
> key ထည့်၍ သိမ်းဆည်းနိုင်သည်။ ဤနည်းဖြင့် ထည့်လျှင် `.env` မလိုပါ။
>
> 🔁 **OpenRouter connection များစွာ** — **Settings → OpenRouter / Custom** တွင်
> connection တစ်ခုချင်းစီကို **Custom API Key + URL** ထည့် → **Model စာရင်း ဖတ်မည်** →
> model ရွေး → **သိမ်းမည်** ဖြင့် တစ်ခုချင်းစီ သိမ်းပါ။ ပြီးလျှင်
> **"နောက်တစ်ခု ထပ်ထည့်ရန်"** ကို နှိပ်ပြီး နောက် key/URL/model ကို ထပ်ထည့်နိုင်သည်။
> Request တိုင်း connection အလှည့်ကျ စတင်ပြီး key တစ်ခု quota ကုန် / rate-limit /
> invalid ဖြစ်လျှင် နောက်တစ်ခုကို အလိုအလျောက် ကူးသုံးသည်။ Server မှ သုံးလိုလျှင်
> `OPENROUTER_API_KEYS="key1,key2,key3"` ထည့်ပါ။

### ၃။ အလုပ်လုပ်အောင် Run လုပ်ခြင်း

```bash
npm run dev
```

ထို့နောက် **http://localhost:3000** ကို browser တွင် ဖွင့်ပါ။

---

## 📜 အသုံးပြုနိုင်သော Command များ

| Command | လုပ်ဆောင်ချက် |
|---|---|
| `npm run dev` | Development server ကို http://localhost:3000 တွင် ဖွင့်သည် (hot reload) |
| `npm run build` | Production build (`dist/` + `server.js` + `index.server.js`) ကို ဖန်တီးသည် |
| `npm run build:web` | `build` နှင့် တူသည် — Vercel ၏ `buildCommand` က ဤဟာကို ခေါ်သည် |
| `npm start` | Production build ကို run သည် (build လုပ်ပြီးနောက်) |
| `npm run lint` | TypeScript type-check (`tsc --noEmit`) |
| `npm run preview` | Vite preview server |
| `npm run clean` | `dist/`, `server.js`, `index.server.js` ကို ရှင်းလင်းသည် |

### Production Build

```bash
npm run build
npm start
```

---

## ⚙️ Environment Variables

`.env.example` ကို ကြည့်ပါ။

| Variable | မူလတန်ဖိုး | ရှင်းလင်းချက် |
|---|---|---|
| `GEMINI_API_KEY` | — | **Gemini အသုံးပြုရင် မဖြစ်မနေ လိုသည်** |
| `GEMINI_MODELS` | `gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-2.5-flash-lite` | Fallback အစဉ်လိုက် (ပထမ အလုပ်လုပ်သော model ကို သုံး) |
| `SCAN_MODE` | `balanced` | မူလ scan speed (`fast` \| `balanced` \| `accurate`) — UI Settings မှ ပြောင်းနိုင်သည် |
| `SCAN_TIMEOUT_MS` | `50000` | Scan တစ်ခုလုံး၏ အမြင့်ဆုံး အချိန် (model တွေ အားလုံး ပါ) — Vercel ၏ 60s ထက် မကျော်ရပါ |
| `NAME_CHECK_TIMEOUT_MS` | `18000` | Local စာရွက်၏ အသင်းနာမည်ကို ဒုတိယအကြိမ် ဖတ်ရန် အချိန် (0 = ပိတ်) |
| `GEMINI_TIMEOUT_MS` | `60000` | Model တစ်ခုအတွက် အချိန်ကန့်သတ် |
| `SCAN_MODEL_FAILOVER_MS` | `15000` | ဤအချိန်ကျော်လျှင် နောက် model ကို ပြိုင်တွဲ စတင်ခေါ်သည် (အနည်းဆုံး 5000) |
| `SLOW_MODEL_MS` | `15000` | Model တစ်ခု နှေးနေလျှင် နောက်စကန်တွင် ကျော်သည် |
| `OPENROUTER_API_KEY` | — | OpenRouter အသုံးပြုလျှင် သာ (key တစ်ခု) |
| `OPENROUTER_API_KEYS` | — | OpenRouter key များစွာ (ကော်မာဖြင့်) — အလှည့်ကျ + failover |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1/chat/completions` | OpenRouter endpoint |
| `OPENROUTER_MODEL` | `google/gemini-3.8-flash` | OpenRouter model |
| `TEAM_SHEETS_WEB_APP_URL` | — | အတည်ပြုစာရင်း သိမ်းမည့် Apps Script Web App လိပ်စာ |
| `TEAM_SHEETS_WRITE_TOKEN` | — | Sheet အတည်ပြုသော့ — Apps Script Script Property နှင့် တူရမည် |
| `ALLOW_SERVER_API_KEY` | local: `true`, Vercel: `false` | User key မပါလျှင် server `.env` key ကို ခွင့်ပြုမည်/မမည် |
| `ALLOW_PRIVATE_AI_ENDPOINTS` | `false` | localhost/LAN model server ကို ခွင့်ပြုမည်/မမည် |
| `OPENROUTER_ALLOWED_HOSTS` | — | Custom endpoint host allowlist (comma-separated) |
| `MAX_JSON_BODY_SIZE` | `6mb` | Express JSON body limit |
| `PORT` | `3000` | Server port |

### ⚡ Scan Speed Preset များ

| Preset | Models | Thinking | အမြန်နှုန်း | အကြံပြုအသုံး |
|---|---|---|---|---|
| `fast` | lite → 3.6 | minimal | ⚡ အမြန်ဆုံး | ကြေးစာရွက် ရှင်းလင်းပြီး ရှိနေရင် |
| `balanced` | lite → 3.6 → 3.8 | minimal | ⚖️ ဟန်ချက် (မူလ) | နေ့စဉ် အသုံးပြုရန် |
| `accurate` | 3.8 → 3.6 → lite | medium | 🎯 တိကျဆုံး | စာရွက် မှုန်ဝါးရင် |

---

## 🗂️ Project Structure

```
football-odds-matcher-&-comparator/
├── src/
│   ├── App.tsx          # UI တစ်ခုလုံး (ဇယား၊ Settings၊ History၊ Theme)
│   ├── main.tsx         # React entry point
│   └── index.css        # Tailwind + global styles
├── fonts/               # Z06-Walone Myanmar font (Thin / Regular / Bold)
├── data/
│   ├── team-names.txt   # Notepad မှ ပြင်ဆင်ရမည့် အသင်းနာမည်စာရင်း
│   ├── team-names.json  # စစ်ဆေးပြီး app ကဖတ်သည့် registry
│   ├── team-names.schema.json
│   └── sheets/          # အတည်ပြုပြီး Sheet သိမ်းဆည်းရန် Apps Script နှင့် လမ်းညွှန်
├── lib/
│   └── team-names.ts    # registry validator (server နဲ့ CLI အတူသုံး)
├── server.ts            # Express server + AI (Gemini / OpenRouter) API
├── dev-server.ts        # `npm run dev` entry (Vite middleware mode)
├── index.server.ts      # `npm start` entry — compiled to index.server.js
├── scripts/
│   ├── build-server.mjs       # esbuild: server.ts → server.js (bundled)
│   ├── validate-team-names.ts # npm run validate:teams
│   ├── compile-team-names.ts  # TXT → JSON ပြုလုပ်ရန်
│   └── pull-team-names.ts     # ရှိပြီးသား Sheets မှ တစ်ကြိမ်တင်သွင်းရန်
├── api/
│   ├── index.js         # Vercel serverless function entry (imports ../server.js)
│   └── README.md        # Vercel tracer မှတ်ချက်
├── public/              # Static assets (Vite က dist/ သို့ ကူးသည်)
├── index.html           # HTML entry (meta tags, title)
├── vite.config.ts       # Vite + Tailwind config
├── vercel.json          # Vercel deploy config
├── tsconfig.json
├── .env.example         # Environment variable နမူနာ
└── package.json
```

> **မှတ်ချက် — build output:** `server.js`, `index.server.js` နှင့် `dist/` သည်
> `npm run build` က ထုတ်ပေးသော ဖိုင်များဖြစ်ပြီး Git တွင် မပါပါ (`.gitignore`)။
> `npm start` နှင့် Vercel function သည် ထို compiled ဖိုင်များကိုသာ ဖတ်သည်။
> `server.ts` ကို ပြင်ပြီးတိုင်း `npm run build` ပြန်လုပ်ရမည်။

### API Endpoints

| Method | Path | ရှင်းလင်းချက် |
|---|---|---|
| `GET` | `/api/health` | Server အလုပ်လုပ်နေကြောင်း စစ်ဆေးခြင်း (`{"ok":true}`) |
| `GET` | `/api/team-names` | အသင်းနာမည် registry (ETag ပါ၊ မပြောင်းရင် `304`) |
| `POST` | `/api/test-connection` | API key တရားဝင်/မဝင် စမ်းသပ်ခြင်း |
| `POST` | `/api/generate-team-names` | ပြင်ဆင်စစ်ဆေးရန် အင်္ဂလိပ်/မြန်မာ အသင်းစာရင်း အကြံပြုခြင်း (Sheet မရေးပါ) |
| `POST` | `/api/save-team-names` | အတည်ပြုသော့မှန်ကန်မှသာ အတည်ပြုစာရင်းကို Sheet သို့ ပို့ခြင်း |
| `POST` | `/api/scan-sheet` | ကြေးစာရွက် ပုံ/စာသား ဖတ်ပြီး ဇယားဒေတာ ပြန်ပေးခြင်း |
| `POST` | `/api/compare-scanned` | Local နှင့် Online ကြေး တိုက်စစ်ခြင်း |

---

## 📖 အသုံးပြုပုံ — အဆင့်ဆင့်

### ၁။ ကြေးစာရွက် ဖတ်ခြင်း

1. **Scan Result** tab ကို ဖွင့်ပါ
2. **Local Baseline** (ကြေးစာရွက်) သို့မဟုတ် **Online Website** ကို ရွေးပါ
3. ပုံ တင်ပါ သို့မဟုတ် စာသား ရိုက်ထည့်ပါ
4. **Scan** ကို နှိပ်ပါ
5. ရလာသော ဇယားကို စစ်ဆေးပါ — လိုအပ်ရင် **Edit Mode** ဖွင့်ပြီး ပြင်နိုင်သည်

### ၂။ ကြေးပြောင်းလဲမှု ခြေရာခံခြင်း

1. ကြေးစာရွက် ရိုက်ပြီးချိန် (၅:၃၀ မတိုင်မီ) — **မူလကြေး သိမ်းမည်** ကို နှိပ်ပါ
2. ည ၅:၃၀ ကျော်၊ ကြေးပြောင်းပြီးနောက် — **ပြန်စကန်** လုပ်ပါ
3. ပြောင်းသွားသော ကြေးများက **ခြစ်ထားသော မူလကြေး + အနီရောင် ကြေးအသစ်** အဖြစ် အလိုအလျောက် ပြပါမည်

### ၃။ တိုက်စစ်ခြင်း

1. Local နှင့် Online နှစ်ဖက်လုံး စကန်ပြီးပါက
2. **Compare Verified Data** ကို နှိပ်ပါ
3. **Comparison** tab တွင် ကွာဟမှုများကို ကြည့်ပါ

### ၄။ အသင်းနာမည် စီမံခြင်း

အသင်းနာမည်မျက်နှာပြင်တွင် လိဂ်နှင့် ရာသီကိုထည့်ပြီး AI ဖြင့် အင်္ဂလိပ်/မြန်မာစာရင်း ထုတ်နိုင်သည်။ အမည်တိုင်းကို ပြင်ဆင်၊ ဖယ်ရှား၊ အသင်းထပ်ထည့်ပြီး စစ်ဆေးပါ။ **Sheet သိမ်းရန်** ကိုနှိပ်ပြီး လျှို့ဝှက်အတည်ပြုသော့ ထည့်ကာ နောက်ဆုံးအတည်ပြုမှသာ ဂူဂဲလ်စာရင်းဇယားသို့ ရေးမည်။ ချိတ်ဆက်ပြင်ဆင်နည်းကို [`data/sheets/README.md`](data/sheets/README.md) တွင် ဖတ်ပါ။

ပွဲဖတ်စနစ်က စစ်ဆေးပြီးသား `data/team-names.json` ကို ဖတ်နေဆဲဖြစ်သည်။ Sheet ထဲသိမ်းခြင်းတစ်ခုတည်းက JSON ကို မပြောင်းပါ။ အက်ပ်တွင် အသုံးပြုရန် TXT → JSON လုပ်ငန်းစဉ်ကိုလည်း လုပ်ပြီး ထုတ်ဝေပါ။

အခြားနည်းလမ်းအဖြစ် အသင်းနာမည်များကို **Notepad** ဖြင့် `data/team-names.txt` ထဲတွင် ပြင်နိုင်သည်။ လိဂ်တစ်ခုကို `[League name]` ခေါင်းစဉ်ဖြင့် စတင်ပြီး၊ အောက်တစ်ကြောင်းတွင် အသင်းနာမည်များကို ကော်မာဖြင့် ခွဲရေးနိုင်သည်။ အခြားစာလုံးပေါင်းများကို `မန်ယူ | Manchester United; Man Utd` ပုံစံဖြင့် ထည့်ပါ။ အသုံးပြုရန် `#` ကိုဖယ်ပါ။

ပြင်ဆင်ပြီးနောက် project folder ထဲတွင်—

```bash
npm run teams:compile
npm run validate:teams
```

ပထမ command က TXT ကိုစစ်ဆေးပြီး `data/team-names.json` ကို ဖန်တီး/ပြင်ဆင်သည်။ အမှားရှိပါက ရှိပြီးသား JSON ကို မပြောင်းပါ။ TXT နှင့် JSON နှစ်ခုလုံးကို commit/deploy လုပ်ပြီးနောက် App ၏ **Team Names** tab တွင် **Sync now** နှိပ်ပါ။

**Missing Teams** မှ ကူးယူသည့်စာရင်းကို `data/team-names.txt` ထဲသို့ ကူးထည့်ကာ စာရင်းကို ထပ်မံ compile လုပ်နိုင်သည်။

အသေးစိတ် — [`data/README.md`](data/README.md)

---

## 🔒 လုံခြုံရေး မှတ်ချက်

- **API key များကို Git သို့ မတင်ပါနှင့်**။ `.gitignore` တွင် `.env*` ကို
  ပိတ်ထားပြီး `.env.example` ကိုသာ ခွင့်ပြုထားသည်။
- **Deploy လုပ်ထားသော host ပေါ်တွင် server key ကို မူလအားဖြင့် ပိတ်ထားသည်။**
  သင့် `GEMINI_API_KEY` ကို URL သိသူ မည်သူမဆို သုံးနိုင်မည် မဟုတ်ပါ။
  လိုအပ်မှသာ `ALLOW_SERVER_API_KEY=true` သတ်မှတ်ပါ။
- **Custom endpoint များကို SSRF မှ ကာကွယ်ထားသည်** — localhost၊ LAN နှင့်
  cloud metadata (169.254.169.254) လိပ်စာများကို ပိတ်ထားသည်။ Local model
  server (Ollama/LM Studio) သုံးလိုလျှင် `ALLOW_PRIVATE_AI_ENDPOINTS=true` ထည့်ပါ။
- AI route များတွင် **per-IP rate limit** ပါသည် (scan 12/min, compare 20/min, team-list generation 5/min)။
- Sheet ရေးသားမှုအတွက် သီးခြား အတည်ပြုသော့ လိုအပ်သည်။ ထိုသော့ကို `.env` နှင့် Apps Script Script Properties တွင်သာ သိမ်းပါ။
- **API key များကို မူလအားဖြင့် `sessionStorage`** (tab ပိတ်လျှင် ပျောက်) တွင်
  သိမ်းသည်။ Settings → “Remember the API key on this device” ကို ရွေးမှသာ
  `localStorage` ထဲ ရေးသည်။
- ကြေးဒေတာများကို **browser ၏ localStorage** တွင်သာ သိမ်းသည်။
  Server သို့မဟုတ် database သို့ မပို့ပါ။
- ဤ app တွင် **user authentication မပါဝင်ပါ** — အများသုံး deploy လုပ်မည်ဆိုလျှင်
  Vercel Password Protection စသည့် access control ထည့်ရန် အကြံပြုသည်။

---

## 🛠️ နည်းပညာများ

| အလွှာ | နည်းပညာ |
|---|---|
| Frontend | React 19, Vite 8, Tailwind CSS 4, TypeScript 5.8, lucide-react |
| Backend | Node.js, Express 4, TypeScript (tsx) |
| AI | Google Gemini (`@google/genai`) / OpenRouter |
| Storage | Browser localStorage (odds/scans) + JSON registry on server |

---

## ❗ ပြဿနာ ဖြေရှင်းခြင်း (Troubleshooting)

| ပြဿနာ | ဖြေရှင်းနည်း |
|---|---|
| `GEMINI_API_KEY` မရှိ | `Settings → Gemini API Key` တွင် ထည့်ပါ သို့မဟုတ် `.env` ဖန်တီးပါ |
| Scan က အလွန်နှေး | Settings → **Scan Speed** ကို `fast` သို့ ပြောင်းပါ |
| `G ↓` ကော်လံ ဗလာ | စာရွက်ပုံ မှုန်နေလျှင် `accurate` mode သုံးပါ သို့မဟုတ် ရှင်းလင်းသောပုံ တင်ပါ |
| Model 404 error | `GEMINI_MODELS` တွင် ရှိသေးသော model ကို ရွေးပါ ([model list](https://ai.google.dev/gemini-api/docs/models)) |
| Port 3000 အသုံးပြုနေပြီး | `PORT=3001 npm run dev` သို့မဟုတ် `.env` တွင် `PORT` ပြောင်းပါ |
| ဇယား မမြင်ရ | Browser ကို hard refresh (Ctrl+F5) လုပ်ပါ |

---

## 📄 လိုင်စင်

ဤ project ကို ကိုယ်ပိုင် အသုံးပြုရန် ရည်ရွယ်ထားသည်။
"# itest-codes" 
# itestcode
