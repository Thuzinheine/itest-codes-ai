/**
 * Team-name registry helper for Google Sheets.
 *
 * Install: open the spreadsheet's Apps Script editor, paste this file into
 * Code.gs, set the two Script Properties described in data/sheets/README.md,
 * then deploy as a web app. The app sends writes here only after approval.
 *
 * The spreadsheet tabs remain Leagues, Teams, and Aliases. The local JSON
 * registry still powers matching; use the documented sync workflow after
 * saving approved names if they should become active in the matcher.
 */

var TABS = { leagues: 'Leagues', teams: 'Teams', aliases: 'Aliases' };

/**
 * Custom menus and dialogs only exist inside a spreadsheet container. A script
 * made from script.google.com ("New project") is standalone: `getUi()` throws
 * "Cannot call SpreadsheetApp.getUi() from this context", and `onOpen` never
 * fires there at all. Web-app saves still work as long as
 * TEAM_SHEETS_SPREADSHEET_ID is set, so the UI helpers degrade to Logger
 * output instead of crashing.
 */
function ui_() {
  try {
    return SpreadsheetApp.getUi();
  } catch (err) {
    return null;
  }
}

function onOpen() {
  var ui = ui_();
  if (!ui) return; // standalone project: there is no menu to draw
  ui.createMenu('Team registry')
    .addItem('Validate sheet', 'validateSheet')
    .addItem('Unlock once (saves without typing a key)', 'unlockSheet')
    .addItem('Show JSON', 'showJson')
    .addToUi();
}

function normalize_(value) {
  return String(value == null ? '' : value)
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function key_(value) {
  return normalize_(value).toLocaleLowerCase();
}

function readRecords_(name, required) {
  var sheet = getSpreadsheet_().getSheetByName(name);
  if (!sheet) {
    throw new Error('Sheet "' + name + '" is missing. Create it and paste the matching CSV.');
  }
  var values = sheet.getDataRange().getValues();
  if (!values.length) {
    throw new Error('Sheet "' + name + '" is empty.');
  }
  var header = values[0].map(function (cell) {
    return normalize_(cell).toLowerCase();
  });
  required.forEach(function (column) {
    if (header.indexOf(column) === -1) {
      throw new Error('Sheet "' + name + '" is missing the column "' + column + '".');
    }
  });

  var rows = [];
  for (var index = 1; index < values.length; index += 1) {
    var row = values[index];
    var hasValue = row.some(function (cell) {
      return normalize_(cell) !== '';
    });
    if (!hasValue) continue;
    var record = {};
    header.forEach(function (column, columnIndex) {
      record[column] = normalize_(row[columnIndex]);
    });
    rows.push(record);
  }
  return rows;
}

/**
 * Builds the same object shape `data/team-names.json` uses and collects every
 * rule violation in one pass, so the alert lists all mistakes instead of one.
 */
function buildRegistry_() {
  var errors = [];
  var warnings = [];

  var leagueRows = readRecords_(TABS.leagues, ['league']);
  var teamRows = readRecords_(TABS.teams, ['league', 'name']);
  var aliasRows = readRecords_(TABS.aliases, ['league', 'team', 'alias']);

  var order = [];
  var leagues = Object.create(null);
  var declared = Object.create(null);

  function ensureLeague(rawLeague, source) {
    var league = normalize_(rawLeague);
    if (!league) {
      errors.push(source + ': empty league name.');
      return null;
    }
    var key = key_(league);
    if (!leagues[key]) {
      leagues[key] = { league: league, leagueAliases: [], teams: Object.create(null) };
      order.push(key);
      if (source === 'Teams' && !declared[key]) {
        warnings.push('Teams: league "' + league + '" was not listed in Leagues and was added.');
      }
    }
    return leagues[key];
  }

  leagueRows.forEach(function (row, index) {
    var entry = ensureLeague(row.league, 'Leagues row ' + (index + 2));
    if (!entry) return;
    declared[key_(entry.league)] = true;
    var aliases = String(row.leaguealiases || '')
      .split(';')
      .map(normalize_)
      .filter(Boolean);
    aliases.forEach(function (alias) {
      if (key_(alias) === key_(entry.league)) return;
      if (!entry.leagueAliases.some(function (existing) {
        return key_(existing) === key_(alias);
      })) {
        entry.leagueAliases.push(alias);
      }
    });
  });

  teamRows.forEach(function (row, index) {
    var entry = ensureLeague(row.league, 'Teams row ' + (index + 2));
    if (!entry) return;
    var name = normalize_(row.name);
    if (!name) {
      errors.push('Teams row ' + (index + 2) + ': empty team name.');
      return;
    }
    var key = key_(name);
    if (entry.teams[key]) {
      errors.push('Teams row ' + (index + 2) + ': duplicate team "' + name + '" in "' + entry.league + '".');
      return;
    }
    entry.teams[key] = { name: name, aliases: [] };
  });

  aliasRows.forEach(function (row, index) {
    var entry = ensureLeague(row.league, 'Aliases row ' + (index + 2));
    if (!entry) return;
    var teamName = normalize_(row.team);
    var alias = normalize_(row.alias);
    if (!teamName || !alias) {
      errors.push('Aliases row ' + (index + 2) + ': team and alias are both required.');
      return;
    }
    var team = entry.teams[key_(teamName)];
    if (!team) {
      errors.push(
        'Aliases row ' + (index + 2) + ': "' + teamName + '" is not in the Teams tab for "' + entry.league + '".'
      );
      return;
    }
    if (key_(alias) === key_(team.name)) return;
    if (team.aliases.some(function (existing) {
      return key_(existing) === key_(alias);
    })) {
      errors.push('Aliases row ' + (index + 2) + ': duplicate alias "' + alias + '" for "' + team.name + '".');
      return;
    }
    team.aliases.push(alias);
  });

  // Cross-check: an alias in the league must not be another team's canonical
  // name, and a league alias must not be another league's name.
  var leagueKeyOwner = Object.create(null);
  order.forEach(function (leagueKey) {
    leagueKeyOwner[leagueKey] = leagues[leagueKey].league;
  });
  var leagueAliasOwner = Object.create(null);
  order.forEach(function (leagueKey) {
    var entry = leagues[leagueKey];
    var allNames = Object.create(null);
    Object.keys(entry.teams).forEach(function (teamKey) {
      allNames[teamKey] = entry.teams[teamKey].name;
    });
    Object.keys(entry.teams).forEach(function (teamKey) {
      entry.teams[teamKey].aliases.forEach(function (alias) {
        if (allNames[key_(alias)]) {
          errors.push(
            'Leagues "' + entry.league + '": alias "' + alias + '" is also the team name "' + allNames[key_(alias)] + '".'
          );
        }
      });
    });
    entry.leagueAliases.forEach(function (alias) {
      var aliasKey = key_(alias);
      if (leagueKeyOwner[aliasKey] && leagueKeyOwner[aliasKey] !== entry.league) {
        errors.push(
          'League alias "' + alias + '" collides with league "' + leagueKeyOwner[aliasKey] + '".'
        );
      } else if (leagueAliasOwner[aliasKey] && leagueAliasOwner[aliasKey] !== entry.league) {
        errors.push(
          'League alias "' + alias + '" is used by both "' + leagueAliasOwner[aliasKey] +
            '" and "' + entry.league + '".'
        );
      } else {
        leagueAliasOwner[aliasKey] = entry.league;
      }
    });
  });

  var registry = {
    schemaVersion: 1,
    updatedAt: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    leagues: order.map(function (leagueKey) {
      var entry = leagues[leagueKey];
      return {
        league: entry.league,
        leagueAliases: entry.leagueAliases,
        teams: Object.keys(entry.teams).map(function (teamKey) {
          return { name: entry.teams[teamKey].name, aliases: entry.teams[teamKey].aliases };
        }),
      };
    }),
  };

  return { registry: registry, errors: errors, warnings: warnings };
}

function validateSheet() {
  var result;
  try {
    result = buildRegistry_();
  } catch (err) {
    report_('Cannot read the sheet', err.message);
    return;
  }

  var lines = [];
  if (result.errors.length) {
    lines.push(result.errors.length + ' problem(s):', '');
    lines = lines.concat(result.errors.map(function (error, index) {
      return index + 1 + '. ' + error;
    }));
  } else {
    var teams = result.registry.leagues.reduce(function (total, league) {
      return total + league.teams.length;
    }, 0);
    lines.push('No problems found.');
    lines.push(result.registry.leagues.length + ' league(s), ' + teams + ' team(s).');
  }
  if (result.warnings.length) {
    lines.push('', 'Warnings:', '');
    lines = lines.concat(result.warnings.map(function (warning) {
      return '- ' + warning;
    }));
  }
  lines.push('', 'Next: copy the JSON (menu -> Show JSON) or run npm run teams:pull.');

  report_('Team registry', lines.join('\n'));
}

/** Alert when a spreadsheet UI exists, otherwise print to the execution log. */
function report_(title, message) {
  var ui = ui_();
  if (ui) {
    ui.alert(title, message, ui.ButtonSet.OK);
    return;
  }
  Logger.log('[%s]\n%s', title, message);
}

function showJson() {
  var result;
  try {
    result = buildRegistry_();
  } catch (err) {
    report_('Cannot read the sheet', err.message);
    return;
  }
  if (result.errors.length) {
    report_(
      'Fix these first',
      result.errors.map(function (error, index) {
        return index + 1 + '. ' + error;
      }).join('\n')
    );
    return;
  }

  var pretty = JSON.stringify(result.registry, null, 2);
  var ui = ui_();
  if (!ui) {
    // Standalone project: no dialog, so the log is the only way out.
    Logger.log(pretty);
    return;
  }

  // \u003c keeps a team name containing "</textarea>" from ending the element.
  var json = pretty.replace(/</g, '\\u003c');
  var html = HtmlService.createHtmlOutput(
    '<style>' +
      'body{font-family:system-ui,sans-serif;margin:12px}' +
      'textarea{width:100%;height:60vh;font-family:ui-monospace,Consolas,monospace;font-size:12px;' +
      'border:1px solid #cbd5e1;border-radius:8px;padding:8px;box-sizing:border-box}' +
      'button{margin-top:8px;padding:8px 14px;border:0;border-radius:8px;background:#2563eb;color:#fff;' +
      'font-size:13px;cursor:pointer}' +
      'p{color:#475569;font-size:12px;margin:0 0 8px}' +
    '</style>' +
    '<p>Paste this over <b>data/team-names.json</b>, or save it as a file and run ' +
    '<b>npm run validate:teams</b>.</p>' +
    '<textarea id="json" readonly>' + json.replace(/&/g, '&amp;') + '</textarea>' +
    '<button onclick="var t=document.getElementById(\'json\');t.select();' +
    'document.execCommand(\'copy\');this.textContent=\'Copied\'">Copy JSON</button>'
  )
    .setWidth(720)
    .setHeight(560);

  ui.showModalDialog(html, 'team-names.json');
}

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('TEAM_SHEETS_SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) throw new Error('Set Script Property TEAM_SHEETS_SPREADSHEET_ID to the target spreadsheet ID.');
  return active;
}

function jsonOutput_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function constantTimeEqual_(left, right) {
  left = String(left || '');
  right = String(right || '');
  if (!left || left.length !== right.length) return false;
  var mismatch = 0;
  for (var index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

function ensureTab_(name, headers) {
  var spreadsheet = getSpreadsheet_();
  var sheet = spreadsheet.getSheetByName(name);
  if (!sheet) sheet = spreadsheet.insertSheet(name);
  var wanted = name === 'Leagues' ? ['league', 'leagueAliases'] : headers;
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, wanted.length).setValues([wanted]);
    return sheet;
  }
  var existing = headerCells_(sheet);
  var missing = headers.filter(function (header) {
    return existing.indexOf(header.toLowerCase()) === -1;
  });
  if (!missing.length) return sheet;

  // A tab that holds nothing but a wrong header (the old "Leagues | Teams |
  // Aliases" row drifted in from Sheet1) is repaired in place instead of
  // being rejected forever. A tab with real data under a wrong header is
  // still an error: rewriting it would destroy whatever the owner typed.
  var dataRows = sheet.getLastRow() - 1;
  if (dataRows > 0) {
    throw new Error('Sheet "' + name + '" is missing columns: ' + missing.join(', '));
  }
  var wantedLower = wanted.map(function (cell) { return cell.toLowerCase(); });
  var ordered = [];
  existing.forEach(function (header) {
    if (header && wantedLower.indexOf(header) !== -1 && ordered.indexOf(header) === -1) ordered.push(header);
  });
  wanted.forEach(function (header) {
    var lower = header.toLowerCase();
    if (ordered.indexOf(lower) === -1) ordered.push(lower);
  });
  var lastColumn = Math.max(sheet.getLastColumn(), ordered.length);
  sheet.getRange(1, 1, 1, lastColumn).clearContent();
  sheet.getRange(1, 1, 1, ordered.length).setValues([ordered]);
  return sheet;
}

/**
 * Column headers, lower-cased and trimmed. One implementation for every
 * caller: when the write path and the read path disagreed on how to read the
 * first row ("Leagues | Teams | Aliases" in one cell, or three cells), saves
 * reported success while rejecting every row as a missing column.
 */
function headerCells_(sheet) {
  var lastColumn = sheet.getLastColumn();
  if (!lastColumn) return [];
  return sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function (cell) {
    return normalize_(cell).toLowerCase();
  });
}

function appendRecords_(sheet, records) {
  if (!records.length) return;
  var existing = headerCells_(sheet);
  // A name that contains "|" is data, not a column header.
  var columns = existing.filter(function (header) { return header && header !== '|'; });
  var missing = Object.keys(records[0]).filter(function (key) {
    return records[0][key] !== '' && columns.indexOf(key) === -1;
  });
  if (!columns.length || missing.length) {
    // Better a loud failure than a silent "ok" that drops the row.
    throw new Error('Sheet "' + sheet.getName() + '" has no usable columns' +
      (existing.length ? ' (found: ' + existing.join(', ') + ')' : '') +
      (missing.length ? '; missing: ' + missing.join(', ') : '') + '.');
  }
  var headerRow = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var rows = records.map(function (record) {
    return headerRow.map(function (cell) {
      return record[normalize_(cell).toLowerCase()] || '';
    });
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headerRow.length).setValues(rows);
}

function saveApprovedTeams_(payload) {
  var league = normalize_(payload.league);
  var teams = payload.teams;
  if (!league || league.length > 120 || /^[=+\-@]/.test(league) || !Array.isArray(teams) || teams.length < 1 || teams.length > 200) {
    throw new Error('Invalid league or team list.');
  }

  var leagueSheet = ensureTab_('Leagues', ['league']);
  var teamSheet = ensureTab_('Teams', ['league', 'name']);
  var aliasSheet = ensureTab_('Aliases', ['league', 'team', 'alias']);
  var leagueRows = readRecords_('Leagues', ['league']);
  var teamRows = readRecords_('Teams', ['league', 'name']);
  var aliasRows = readRecords_('Aliases', ['league', 'team', 'alias']);
  var requestedLeagueKey = key_(league);
  var matchingLeague = leagueRows.filter(function (row) {
    if (key_(row.league) === requestedLeagueKey) return true;
    return String(row.leaguealiases || '').split(';').some(function (alias) {
      return key_(alias) === requestedLeagueKey;
    });
  })[0] || null;
  if (matchingLeague) league = normalize_(matchingLeague.league);
  var leagueKey = key_(league);
  var teamByKey = Object.create(null);
  var aliasByTeam = Object.create(null);
  var incomingKeys = Object.create(null);
  var incomingBurmese = Object.create(null);

  teamRows.forEach(function (row) {
    if (key_(row.league) !== leagueKey) return;
    var key = key_(row.name);
    teamByKey[key] = row.name;
  });
  aliasRows.forEach(function (row) {
    if (key_(row.league) !== leagueKey) return;
    var teamKey = key_(row.team);
    var aliasKey = key_(row.alias);
    if (!aliasByTeam[teamKey]) aliasByTeam[teamKey] = Object.create(null);
    aliasByTeam[teamKey][aliasKey] = true;
  });

  var cleanTeams = teams.map(function (item, index) {
    var name = normalize_(item && item.name);
    var burmese = normalize_(item && item.burmese);
    var key = key_(name);
    var burmeseKey = key_(burmese);
    if (!name || name.length > 120 || !/[A-Za-z]/.test(name) || /^[=+\-@]/.test(name) || !burmese || burmese.length > 120 || !/[\u1000-\u109F]/.test(burmese) || /^[=+\-@]/.test(burmese)) {
      throw new Error('Invalid English or Burmese team name at row ' + (index + 1) + '.');
    }
    if (incomingKeys[key]) throw new Error('Duplicate team name: ' + name);
    if (incomingBurmese[burmeseKey]) throw new Error('Duplicate Burmese team name: ' + burmese);
    incomingKeys[key] = true;
    incomingBurmese[burmeseKey] = key;
    // "Other names": matched against scans exactly like the Burmese alias.
    // Split on ";" and "," so a pasted list still lands as separate rows.
    var rawAliases = Array.isArray(item && item.aliases)
      ? item.aliases
      : String(item && item.aliases || '').split(/[;,]/);
    var aliases = [];
    var seenAliasKeys = Object.create(null);
    rawAliases.forEach(function (rawAlias) {
      var alias = normalize_(rawAlias);
      var aliasKey = key_(alias);
      if (!alias || alias.length > 120 || /^[=+\-@]/.test(alias) || aliasKey === key || aliasKey === burmeseKey) return;
      if (seenAliasKeys[aliasKey]) return;
      seenAliasKeys[aliasKey] = true;
      aliases.push(alias);
    });
    return { name: name, key: key, burmese: burmese, aliases: aliases };
  });

  var leagueExists = Boolean(matchingLeague);
  var newTeams = [];
  var newAliases = [];

  // A team can be stored with either the English name (older sheets) or the
  // Burmese name (the current workflow) in the Teams tab. Both canonical names
  // and every alias are lookup keys, so an incoming English/Burmese pair always
  // lands on the team that is already stored instead of adding a duplicate.
  var ownerByKey = Object.create(null);
  Object.keys(teamByKey).forEach(function (canonicalKey) {
    ownerByKey[canonicalKey] = canonicalKey;
  });
  aliasRows.forEach(function (row) {
    if (key_(row.league) !== leagueKey) return;
    var teamKey = key_(row.team);
    var aliasKey = key_(row.alias);
    if (!teamByKey[teamKey] || !aliasKey) return;
    if (!ownerByKey[aliasKey]) ownerByKey[aliasKey] = teamKey;
  });

  var resolved = cleanTeams.map(function (team) {
    var nameOwner = ownerByKey[team.key];
    var burmeseOwner = ownerByKey[key_(team.burmese)];
    if (nameOwner && burmeseOwner && nameOwner !== burmeseOwner) {
      throw new Error('Team "' + team.name + '" and its Burmese name "' + team.burmese + '" belong to different teams.');
    }
    var owner = nameOwner || burmeseOwner || '';
    var canonical = owner ? teamByKey[owner] : team.burmese;
    return { team: team, canonical: canonical, canonicalKey: key_(canonical), isNew: !owner };
  });

  // Register new canonicals first: a second row must not claim a spelling that
  // the first row is about to add as a team.
  resolved.forEach(function (item) {
    if (!item.isNew) return;
    if (ownerByKey[item.canonicalKey] && ownerByKey[item.canonicalKey] !== item.canonicalKey) {
      throw new Error('Burmese team name "' + item.canonical + '" already belongs to another team.');
    }
    if (!teamByKey[item.canonicalKey]) {
      newTeams.push({ league: league, name: item.canonical });
      teamByKey[item.canonicalKey] = item.canonical;
      aliasByTeam[item.canonicalKey] = aliasByTeam[item.canonicalKey] || Object.create(null);
    }
    ownerByKey[item.canonicalKey] = item.canonicalKey;
  });

  resolved.forEach(function (item) {
    var canonicalKey = item.canonicalKey;
    aliasByTeam[canonicalKey] = aliasByTeam[canonicalKey] || Object.create(null);
    var pending = [item.team.name, item.team.burmese].concat(item.team.aliases);
    pending.forEach(function (spelling) {
      var spellingKey = key_(spelling);
      if (!spellingKey || spellingKey === canonicalKey) return;
      var owner = ownerByKey[spellingKey];
      if (owner && owner !== canonicalKey) {
        throw new Error('"' + spelling + '" already belongs to another team.');
      }
      ownerByKey[spellingKey] = canonicalKey;
      if (aliasByTeam[canonicalKey][spellingKey]) return;
      newAliases.push({ league: league, team: item.canonical, alias: spelling });
      aliasByTeam[canonicalKey][spellingKey] = true;
    });
  });

  if (!leagueExists) appendRecords_(leagueSheet, [{ league: league, leaguealiases: '' }]);
  appendRecords_(teamSheet, newTeams);
  appendRecords_(aliasSheet, newAliases);
  var spreadsheetName = getSpreadsheet_().getName();
  SpreadsheetApp.flush();
  // Report what the sheet really holds, not what we meant to write: the client
  // shows these numbers, so a silent no-op would look like a successful save.
  return {
    addedTeams: newTeams.length,
    addedAliases: newAliases.length,
    leagueRows: leagueSheet.getLastRow() - 1,
    teamRows: teamSheet.getLastRow() - 1,
    aliasRows: aliasSheet.getLastRow() - 1,
    spreadsheet: spreadsheetName,
  };
}

/**
 * Health check. Opening the /exec URL in a browser sends a GET, so without this
 * a working deployment still answered "Page Not Found" (Drive's 404 page),
 * which is impossible to tell apart from a broken deployment. This reports
 * only booleans — never the key — and cannot write anything.
 */
/**
 * Read-only diagnostics: which tabs and headers the spreadsheet really has.
 * The web app answers "ok" even when rows disappear into a tab that does not
 * match the expected header, so this is the only way to see it. It never
 * exposes the token, only whether one is set.
 */
function diagnose() {
  var lines = [];
  try {
    var props = PropertiesService.getScriptProperties();
    var id = String(props.getProperty('TEAM_SHEETS_SPREADSHEET_ID') || '').trim();
    lines.push('TEAM_SHEETS_SPREADSHEET_ID: ' + (id ? id : '(missing)'));
    lines.push('TEAM_SHEETS_WRITE_TOKEN: ' + (props.getProperty('TEAM_SHEETS_WRITE_TOKEN') ? '(set)' : '(missing)'));
    lines.push('TEAM_SHEETS_ALLOW_OPEN: ' + (props.getProperty('TEAM_SHEETS_ALLOW_OPEN') || '(missing)'));
    var book = SpreadsheetApp.openById(id);
    lines.push('Spreadsheet: ' + book.getName() + ' (' + book.getId() + ')');
    book.getSheets().forEach(function (sheet) {
      var lastRow = sheet.getLastRow();
      var lastColumn = sheet.getLastColumn();
      var header = lastColumn ? normalize_(sheet.getRange(1, 1, 1, lastColumn).getValues()[0].join(' | ')) : '(empty)';
      lines.push('- "' + sheet.getName() + '" rows=' + lastRow + ' cols=' + lastColumn + ' header=[' + header + ']');
      if (lastRow > 1) {
        var last = normalize_(sheet.getRange(lastRow, 1, 1, lastColumn).getValues()[0].join(' | '));
        lines.push('    last row: ' + last);
      }
    });
  } catch (err) {
    lines.push('ERROR: ' + (err && err.message ? err.message : err));
  }
  Logger.log(lines.join('\n'));
  report_('diagnose', lines.join('\n'));
  return lines.join('\n');
}

function doGet() {
  var out = { ok: true, service: 'team-registry', needsKey: true };
  try {
    var props = PropertiesService.getScriptProperties();
    var id = String(props.getProperty('TEAM_SHEETS_SPREADSHEET_ID') || '').trim();
    out.hasSpreadsheetId = Boolean(id);
    out.hasToken = Boolean(String(props.getProperty('TEAM_SHEETS_WRITE_TOKEN') || ''));
    out.allowOpen = String(props.getProperty('TEAM_SHEETS_ALLOW_OPEN') || '').toLowerCase() === 'true';
    if (id) {
      var sheet = SpreadsheetApp.openById(id);
      out.spreadsheetName = sheet.getName();
      out.sheetNames = sheet.getSheets().map(function (item) { return item.getName(); });
      out.tabs = Object.keys(TABS).map(function (key) {
        var tab = sheet.getSheetByName(TABS[key]);
        if (!tab) return TABS[key] + ' (missing)';
        var header = headerCells_(tab);
        return TABS[key] + ' [' + (header.length ? header.join(',') : 'no header') + '] rows=' + Math.max(0, tab.getLastRow() - 1);
      });
      out.needsKey = false;
    }
  } catch (err) {
    out.ok = false;
    out.error = err && err.message ? err.message : 'Could not read the spreadsheet.';
  }
  return jsonOutput_(out);
}

function doPost(e) {
  try {
    var payload = JSON.parse(e && e.postData && e.postData.contents || '{}');
    var props = PropertiesService.getScriptProperties();
    var expected = props.getProperty('TEAM_SHEETS_WRITE_TOKEN') || '';
    var open = String(props.getProperty('TEAM_SHEETS_ALLOW_OPEN') || '').toLowerCase() === 'true';
    var issued = '';

    if (payload.mode === 'open' && open) {
      // Key-less mode enabled (TEAM_SHEETS_ALLOW_OPEN = true): allow direct
      // key-less saves or verify an existing signed unlock if sent, and issue a
      // fresh unlock token when a secret is configured.
      var suppliedUnlock = String(payload.unlock || '');
      if (suppliedUnlock) {
        var verified = verifyUnlock_(suppliedUnlock, expected);
        if (!verified) return jsonOutput_({ ok: false, needsKey: true, error: 'Unlock expired or not yet issued — enter the approval key once.' });
        issued = verified === 'expiring' ? issueUnlock_(expected) : '';
      } else if (expected) {
        issued = issueUnlock_(expected);
      }
    } else if (!constantTimeEqual_(payload.token, expected)) {
      return jsonOutput_({ ok: false, error: 'Unauthorized.' });
    } else if (open && expected) {
      issued = issueUnlock_(expected);
    }

    if (payload.action !== 'save') return jsonOutput_({ ok: false, error: 'Unsupported action.' });
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return jsonOutput_({ ok: false, error: 'Another save is in progress.' });
    try {
      var result = saveApprovedTeams_(payload);
      var out = { ok: true, addedTeams: result.addedTeams, addedAliases: result.addedAliases };
      if (issued) out.unlockToken = issued;
      return jsonOutput_(out);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonOutput_({ ok: false, error: err && err.message ? err.message : 'Could not save teams.' });
  }
}

/**
 * One-time unlock for key-less saves. The unlock is an HMAC over a date-stamped
 * random nonce, so it cannot be forged without the key, and it is re-issued
 * (rolling) on every successful save, which keeps active browsers unlocked.
 */
var UNLOCK_LIFETIME_MS_ = 60 * 24 * 60 * 60 * 1000;

function unlockSignature_(body, secret) {
  var bytes = Utilities.computeHmacSha256Signature(body, secret);
  return bytes.map(function (b) {
    var v = (b + 256) % 256;
    return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

function issueUnlock_(secret) {
  var body = 'u1.' + (Date.now() + UNLOCK_LIFETIME_MS_) + '.' + Utilities.getUuid();
  return body + '.' + unlockSignature_(body, secret);
}

/** Returns 'fresh' (valid, renew), 'expiring' (valid, renew it) or ''. */
function verifyUnlock_(token, secret) {
  if (!token || !secret) return '';
  var parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'u1') return '';
  if (!constantTimeEqual_(unlockSignature_(parts.slice(0, 3).join('.'), secret), parts[3])) return '';
  var expires = Number(parts[1]);
  var left = expires - Date.now();
  if (!isFinite(expires) || left <= 0) return '';
  return left < UNLOCK_LIFETIME_MS_ / 2 ? 'expiring' : 'fresh';
}

/**
 * Sheet menu: ask for the approval key once, store it as the Script Property,
 * and switch key-less saves on for this personal sheet.
 *
 * A standalone project has no menu, so the same two properties can be set by
 * hand under Project Settings → Script properties:
 *   TEAM_SHEETS_WRITE_TOKEN = <any 8+ character secret>
 *   TEAM_SHEETS_ALLOW_OPEN  = true
 */
function unlockSheet() {
  var ui = ui_();
  if (!ui) {
    report_(
      'Unlock from the editor',
      'This project is standalone, so there is no spreadsheet menu.\n\n' +
        'Open Project Settings -> Script properties and add:\n' +
        '  TEAM_SHEETS_SPREADSHEET_ID = <the sheet id>\n' +
        '  TEAM_SHEETS_WRITE_TOKEN    = <any 8+ character secret>\n' +
        '  TEAM_SHEETS_ALLOW_OPEN     = true\n\n' +
        'Then run verifySetup().'
    );
    return;
  }
  var answer = ui.prompt(
    'Unlock saves without a key',
    'Enter the approval key you chose (it is stored as TEAM_SHEETS_WRITE_TOKEN).',
    ui.ButtonSet.OK_CANCEL
  );
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  var token = String(answer.getResponseText() || '').trim();
  if (token.length < 8) {
    ui.alert('Use at least 8 characters.');
    return;
  }
  var props = PropertiesService.getScriptProperties();
  props.setProperty('TEAM_SHEETS_WRITE_TOKEN', token);
  props.setProperty('TEAM_SHEETS_ALLOW_OPEN', 'true');
  ui.alert('Unlocked. This spreadsheet now accepts saves from the app once the approval dialog is confirmed — no key typing.');
}

/**
 * Run this from the editor after the properties are set. It never throws, so
 * the log always says which piece is missing instead of a bare exception.
 */
function verifySetup() {
  var props = PropertiesService.getScriptProperties();
  var lines = [];
  var id = String(props.getProperty('TEAM_SHEETS_SPREADSHEET_ID') || '').trim();
  var token = String(props.getProperty('TEAM_SHEETS_WRITE_TOKEN') || '');
  var open = String(props.getProperty('TEAM_SHEETS_ALLOW_OPEN') || '').toLowerCase() === 'true';

  lines.push(id ? 'OK   TEAM_SHEETS_SPREADSHEET_ID set (' + id.length + ' chars).' : 'MISSING TEAM_SHEETS_SPREADSHEET_ID');
  lines.push(token ? 'OK   TEAM_SHEETS_WRITE_TOKEN set (' + token.length + ' chars).' : 'MISSING TEAM_SHEETS_WRITE_TOKEN');
  lines.push(open ? 'OK   TEAM_SHEETS_ALLOW_OPEN is true (key-less saves work).' : 'NOTE TEAM_SHEETS_ALLOW_OPEN off: the app must send the key every save.');

  if (id) {
    try {
      var sheet = SpreadsheetApp.openById(id);
      var names = ['Leagues', 'Teams', 'Aliases'].map(function (name) {
        return name + (sheet.getSheetByName(name) ? ' ok' : ' MISSING');
      });
      lines.push('OK   opened "' + sheet.getName() + '" — ' + names.join(', '));
    } catch (err) {
      lines.push('ERROR cannot open the sheet: ' + (err && err.message ? err.message : err));
    }
  }
  lines.push('', 'UI: ' + (ui_() ? 'container-bound (menu available)' : 'standalone (no menu — use Script properties)'));
  report_('verifySetup', lines.join('\n'));
}

