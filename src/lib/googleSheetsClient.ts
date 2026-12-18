export class GoogleAuthExpiredError extends Error {
  constructor(message = "Google Sign-In သက်တမ်းကုန်သွားပါသည်။ ထပ်မံ Sign in ဝင်ပေးပါ။") {
    super(message);
    this.name = "GoogleAuthExpiredError";
  }
}

export interface TeamRowInput {
  name: string;
  burmese: string;
  aliases: string[];
}

export interface DirectSheetSaveResult {
  spreadsheetId: string;
  spreadsheetTitle: string;
  spreadsheetUrl: string;
  addedTeams: number;
  addedAliases: number;
}

const TABS = {
  leagues: { title: "Leagues", headers: ["league", "leagueAliases"] },
  teams: { title: "Teams", headers: ["league", "name"] },
  aliases: { title: "Aliases", headers: ["league", "team", "alias"] },
} as const;

const SPREADSHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

function norm(value: unknown): string {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function keyOf(value: unknown): string {
  return norm(value).toLocaleLowerCase();
}

export function extractSpreadsheetId(input: string): string {
  const trimmed = String(input || "").trim();
  if (!trimmed) return "";
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{15,})/);
  if (urlMatch?.[1]) return urlMatch[1];
  if (/^[a-zA-Z0-9-_]{15,}$/.test(trimmed)) return trimmed;
  return "";
}

async function sheetsFetch<T = any>(
  url: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });

  const data: any = await response.json().catch(() => ({}));
  if (response.status === 401) {
    throw new GoogleAuthExpiredError();
  }
  if (!response.ok) {
    const apiMessage = String(data?.error?.message || "").trim();
    if (response.status === 403) {
      throw new Error(
        apiMessage
          ? `Google Sheet ရေးခွင့် မရှိပါ — ${apiMessage}`
          : "ဒီ Google Sheet ကို ဖတ်/ရေးခွင့် မရှိပါ။ သင့် Google Account ဖြင့် ဖွင့်ထား/Share ထားသော Sheet ဖြစ်ကြောင်း စစ်ပါ။"
      );
    }
    if (response.status === 404) {
      throw new Error("Google Sheet ကို ရှာမတွေ့ပါ။ Sheet လိပ်စာ (URL) ကို ပြန်စစ်ပါ။");
    }
    throw new Error(apiMessage || `Google Sheets API error (HTTP ${response.status}).`);
  }
  return data as T;
}

export async function createTeamRegistrySpreadsheet(
  accessToken: string,
  title = "Football Team Names Registry"
): Promise<{ spreadsheetId: string; spreadsheetTitle: string; spreadsheetUrl: string }> {
  const created = await sheetsFetch<any>(SPREADSHEETS_API, accessToken, {
    method: "POST",
    body: JSON.stringify({
      properties: { title },
      sheets: [
        { properties: { title: TABS.leagues.title } },
        { properties: { title: TABS.teams.title } },
        { properties: { title: TABS.aliases.title } },
      ],
    }),
  });

  const spreadsheetId = String(created?.spreadsheetId || "");
  if (!spreadsheetId) {
    throw new Error("Google Sheet အသစ် ဖန်တီး၍ မရပါ။");
  }

  await sheetsFetch(
    `${SPREADSHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: "POST",
      body: JSON.stringify({
        valueInputOption: "RAW",
        data: [
          { range: `${TABS.leagues.title}!A1:B1`, values: [TABS.leagues.headers] },
          { range: `${TABS.teams.title}!A1:B1`, values: [TABS.teams.headers] },
          { range: `${TABS.aliases.title}!A1:C1`, values: [TABS.aliases.headers] },
        ],
      }),
    }
  );

  return {
    spreadsheetId,
    spreadsheetTitle: String(created?.properties?.title || title),
    spreadsheetUrl:
      String(created?.spreadsheetUrl || "") ||
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
  };
}

function parseTabRecords(
  values: unknown[][] | undefined,
  tabName: string,
  requiredHeaders: readonly string[]
): { header: string[]; records: Array<Record<string, string>>; needsHeaderWrite: boolean } {
  const rows = Array.isArray(values) ? values : [];
  if (rows.length === 0) {
    return {
      header: requiredHeaders.map((h) => h.toLowerCase()),
      records: [],
      needsHeaderWrite: true,
    };
  }
  const rawHeader = Array.isArray(rows[0]) ? rows[0] : [];
  const header = rawHeader.map((cell) => norm(cell).toLowerCase());
  const nonEmptyHeader = header.some(Boolean);
  if (!nonEmptyHeader && rows.length <= 1) {
    return {
      header: requiredHeaders.map((h) => h.toLowerCase()),
      records: [],
      needsHeaderWrite: true,
    };
  }
  for (const required of requiredHeaders) {
    if (!header.includes(required.toLowerCase())) {
      throw new Error(
        `Google Sheet ရှိ "${tabName}" tab တွင် "${required}" column ခေါင်းစဉ် မပါရှိပါ။`
      );
    }
  }
  const records: Array<Record<string, string>> = [];
  for (let i = 1; i < rows.length; i++) {
    const row = Array.isArray(rows[i]) ? rows[i] : [];
    const hasValue = row.some((cell) => norm(cell) !== "");
    if (!hasValue) continue;
    const record: Record<string, string> = {};
    header.forEach((col, colIdx) => {
      if (col) record[col] = norm(row[colIdx]);
    });
    records.push(record);
  }
  return { header, records, needsHeaderWrite: false };
}

async function appendTabRecords(
  accessToken: string,
  spreadsheetId: string,
  tabTitle: string,
  header: string[],
  records: Array<Record<string, string>>
): Promise<void> {
  if (records.length === 0) return;
  const rows = records.map((record) => header.map((col) => record[col] ?? ""));
  const range = `'${tabTitle.replace(/'/g, "''")}'!A1`;
  await sheetsFetch(
    `${SPREADSHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    accessToken,
    {
      method: "POST",
      body: JSON.stringify({ values: rows }),
    }
  );
}

export async function saveTeamNamesViaGoogleSheetsApi(
  accessToken: string,
  spreadsheetRef: string,
  leagueRaw: string,
  rawTeams: TeamRowInput[]
): Promise<DirectSheetSaveResult> {
  const spreadsheetId = extractSpreadsheetId(spreadsheetRef);
  if (!spreadsheetId) {
    throw new Error(
      "Google Sheet လိပ်စာ (https://docs.google.com/spreadsheets/d/.../edit) ကို မှန်ကန်စွာ ထည့်ပါ။"
    );
  }

  let league = norm(leagueRaw);
  if (!league || league.length > 120 || /^[=+\-@]/.test(league) || !Array.isArray(rawTeams) || rawTeams.length === 0) {
    throw new Error("လိဂ်အမည် သို့မဟုတ် အသင်းစာရင်း မမှန်ပါ။");
  }

  const meta = await sheetsFetch<any>(
    `${SPREADSHEETS_API}/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`,
    accessToken
  );
  const spreadsheetTitle = String(meta?.properties?.title || "Google Sheet");
  const existingTitles = new Set<string>(
    (Array.isArray(meta?.sheets) ? meta.sheets : []).map((s: any) => String(s?.properties?.title || ""))
  );

  const missingTabs = Object.values(TABS).filter((tab) => !existingTitles.has(tab.title));
  if (missingTabs.length > 0) {
    await sheetsFetch(
      `${SPREADSHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      accessToken,
      {
        method: "POST",
        body: JSON.stringify({
          requests: missingTabs.map((tab) => ({
            addSheet: { properties: { title: tab.title } },
          })),
        }),
      }
    );
    await sheetsFetch(
      `${SPREADSHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      accessToken,
      {
        method: "POST",
        body: JSON.stringify({
          valueInputOption: "RAW",
          data: missingTabs.map((tab) => ({
            range: `'${tab.title}'!A1:${String.fromCharCode(64 + tab.headers.length)}1`,
            values: [tab.headers],
          })),
        }),
      }
    );
  }

  const rangesQuery = [
    `${TABS.leagues.title}!A:Z`,
    `${TABS.teams.title}!A:Z`,
    `${TABS.aliases.title}!A:Z`,
  ]
    .map((r) => `ranges=${encodeURIComponent(r)}`)
    .join("&");

  const batch = await sheetsFetch<any>(
    `${SPREADSHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${rangesQuery}`,
    accessToken
  );
  const valueRanges = Array.isArray(batch?.valueRanges) ? batch.valueRanges : [];

  const leaguesData = parseTabRecords(valueRanges[0]?.values, TABS.leagues.title, ["league"]);
  const teamsData = parseTabRecords(valueRanges[1]?.values, TABS.teams.title, ["league", "name"]);
  const aliasesData = parseTabRecords(valueRanges[2]?.values, TABS.aliases.title, [
    "league",
    "team",
    "alias",
  ]);

  const headerUpdates: Array<{ range: string; values: string[][] }> = [];
  if (leaguesData.needsHeaderWrite) {
    headerUpdates.push({ range: `${TABS.leagues.title}!A1:B1`, values: [Array.from(TABS.leagues.headers)] });
  }
  if (teamsData.needsHeaderWrite) {
    headerUpdates.push({ range: `${TABS.teams.title}!A1:B1`, values: [Array.from(TABS.teams.headers)] });
  }
  if (aliasesData.needsHeaderWrite) {
    headerUpdates.push({ range: `${TABS.aliases.title}!A1:C1`, values: [Array.from(TABS.aliases.headers)] });
  }
  if (headerUpdates.length > 0) {
    await sheetsFetch(
      `${SPREADSHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
      accessToken,
      {
        method: "POST",
        body: JSON.stringify({ valueInputOption: "RAW", data: headerUpdates }),
      }
    );
  }

  const requestedLeagueKey = keyOf(league);
  const matchingLeague =
    leaguesData.records.find((row) => {
      if (keyOf(row.league) === requestedLeagueKey) return true;
      return String(row.leaguealiases || "")
        .split(";")
        .some((alias) => keyOf(alias) === requestedLeagueKey);
    }) || null;
  if (matchingLeague) {
    league = norm(matchingLeague.league);
  }
  const leagueKey = keyOf(league);

  const teamByKey: Record<string, string> = Object.create(null);
  const aliasByTeam: Record<string, Record<string, boolean>> = Object.create(null);
  const ownerByKey: Record<string, string> = Object.create(null);

  for (const row of teamsData.records) {
    if (keyOf(row.league) !== leagueKey) continue;
    const k = keyOf(row.name);
    if (!k) continue;
    teamByKey[k] = row.name;
    ownerByKey[k] = k;
  }

  for (const row of aliasesData.records) {
    if (keyOf(row.league) !== leagueKey) continue;
    const teamKey = keyOf(row.team);
    const aliasKey = keyOf(row.alias);
    if (!teamKey || !aliasKey) continue;
    if (!aliasByTeam[teamKey]) aliasByTeam[teamKey] = Object.create(null);
    aliasByTeam[teamKey][aliasKey] = true;
    if (teamByKey[teamKey] && !ownerByKey[aliasKey]) {
      ownerByKey[aliasKey] = teamKey;
    }
  }

  const incomingKeys: Record<string, boolean> = Object.create(null);
  const incomingBurmese: Record<string, boolean> = Object.create(null);
  const cleanTeams = rawTeams.map((item, idx) => {
    const name = norm(item?.name);
    const burmese = norm(item?.burmese);
    const k = keyOf(name);
    const bk = keyOf(burmese);
    if (
      !name ||
      name.length > 120 ||
      !/[A-Za-z]/.test(name) ||
      /^[=+\-@]/.test(name) ||
      !burmese ||
      burmese.length > 120 ||
      !/[\u1000-\u109F]/.test(burmese) ||
      /^[=+\-@]/.test(burmese)
    ) {
      throw new Error(`အတည်ပြုစာရင်း နံပါတ် ${idx + 1} ၏ အင်္ဂလိပ် သို့မဟုတ် မြန်မာအမည် မမှန်ပါ။`);
    }
    if (incomingKeys[k]) throw new Error(`အင်္ဂလိပ်အမည် ထပ်နေသည် — ${name}`);
    if (incomingBurmese[bk]) throw new Error(`မြန်မာအမည် ထပ်နေသည် — ${burmese}`);
    incomingKeys[k] = true;
    incomingBurmese[bk] = true;

    const aliases: string[] = [];
    const seenAliasKeys = new Set<string>([k, bk]);
    for (const rawAlias of item.aliases || []) {
      const alias = norm(rawAlias);
      const ak = keyOf(alias);
      if (!alias || alias.length > 120 || /^[=+\-@]/.test(alias) || seenAliasKeys.has(ak)) continue;
      seenAliasKeys.add(ak);
      aliases.push(alias);
    }
    return { name, key: k, burmese, aliases };
  });

  const resolved = cleanTeams.map((team) => {
    const nameOwner = ownerByKey[team.key];
    const burmeseOwner = ownerByKey[keyOf(team.burmese)];
    if (nameOwner && burmeseOwner && nameOwner !== burmeseOwner) {
      throw new Error(
        `"${team.name}" နှင့် "${team.burmese}" သည် Sheet ထဲတွင် အခြားအသင်းအဖြစ် ရှိနှင့်ပြီးဖြစ်သည်။`
      );
    }
    const owner = nameOwner || burmeseOwner || "";
    const canonical = owner ? teamByKey[owner] : team.burmese;
    return { team, canonical, canonicalKey: keyOf(canonical), isNew: !owner };
  });

  const newTeams: Array<Record<string, string>> = [];
  const newAliases: Array<Record<string, string>> = [];

  for (const item of resolved) {
    if (!item.isNew) continue;
    if (ownerByKey[item.canonicalKey] && ownerByKey[item.canonicalKey] !== item.canonicalKey) {
      throw new Error(`"${item.canonical}" သည် အခြားအသင်းအမည်ခွဲအဖြစ် ရှိနေပြီးသား ဖြစ်သည်။`);
    }
    if (!teamByKey[item.canonicalKey]) {
      newTeams.push({ league, name: item.canonical });
      teamByKey[item.canonicalKey] = item.canonical;
      if (!aliasByTeam[item.canonicalKey]) aliasByTeam[item.canonicalKey] = Object.create(null);
    }
    ownerByKey[item.canonicalKey] = item.canonicalKey;
  }

  for (const item of resolved) {
    const canonicalKey = item.canonicalKey;
    if (!aliasByTeam[canonicalKey]) aliasByTeam[canonicalKey] = Object.create(null);
    const pending = [item.team.name, item.team.burmese, ...item.team.aliases];
    for (const spelling of pending) {
      const sk = keyOf(spelling);
      if (!sk || sk === canonicalKey) continue;
      const owner = ownerByKey[sk];
      if (owner && owner !== canonicalKey) {
        throw new Error(`"${spelling}" သည် အခြားအသင်းတစ်သင်းတွင် ရှိနေပြီးသား ဖြစ်သည်။`);
      }
      ownerByKey[sk] = canonicalKey;
      if (aliasByTeam[canonicalKey][sk]) continue;
      newAliases.push({ league, team: item.canonical, alias: spelling });
      aliasByTeam[canonicalKey][sk] = true;
    }
  }

  if (!matchingLeague) {
    await appendTabRecords(accessToken, spreadsheetId, TABS.leagues.title, leaguesData.header, [
      { league, leaguealiases: "" },
    ]);
  }
  await appendTabRecords(accessToken, spreadsheetId, TABS.teams.title, teamsData.header, newTeams);
  await appendTabRecords(accessToken, spreadsheetId, TABS.aliases.title, aliasesData.header, newAliases);

  return {
    spreadsheetId,
    spreadsheetTitle,
    spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    addedTeams: newTeams.length,
    addedAliases: newAliases.length,
  };
}
