/**
 * Fracify questions backend: a Google Apps Script web app bound to the club's
 * Google Sheet. The spreadsheet is the only database; questions.js is the only
 * client. See the "Meeting questions" section of the README.
 *
 * Deployed with "Execute as: Me" and "Who has access: Anyone", so everything
 * this returns can be read by anyone holding the URL.
 *
 * Sheet "Config": column A holds a key, column B its value. Row order does not
 * matter. Keys: setkani, tema, uzaverka, stav, written by the organiser panel
 * on the page, and heslo, the panel's password, which is set by hand in the
 * sheet and never returned by any endpoint.
 * Sheet "Otazky": header row, then timestamp, setkání, jméno, typ, otázka.
 *
 * @OnlyCurrentDoc
 */

var CONFIG_SHEET = 'Config';
var QUESTIONS_SHEET = 'Otazky';

// Stored in the sheet and printed in the export; questions.js maps them to the
// French labels people see. Changing one means changing it there as well.
var TYPES = ['speed-dating', 'téma', 'návrh na debatu'];
var MAX_NAME = 60;
var MAX_QUESTION = 500;
var MAX_TOPIC = 200;
var ADMIN_ACTIONS = ['login', 'config', 'delete'];

// Compared after foldText(), so case and diacritics do not matter. Anything
// else in the cell means closed: a typo must not leave the form open.
var OPEN_WORDS = ['otevreno', 'ano', 'open', 'ouvert', 'true'];

/* ---------------------------------------------------------------- endpoints */

function doGet() {
  return respond(buildPayload);
}

// The client posts JSON as text/plain, because a real application/json request
// would trigger a CORS preflight and web apps cannot answer OPTIONS.
function doPost(e) {
  return respond(function () {
    var body;
    try {
      body = JSON.parse(e.postData.contents);
    } catch (err) {
      return failure('bad_request');
    }
    if (!body || typeof body !== 'object') return failure('bad_request');
    if (ADMIN_ACTIONS.indexOf(body.action) !== -1) return handleAdmin(body);

    // Report success so a bot has no reason to try again, and write nothing.
    if (body.honeypot) return buildPayload();

    var name = cleanText(body.name);
    var type = String(body.type || '');
    var text = cleanText(body.text);
    if (!name || name.length > MAX_NAME) return failure('invalid_name');
    if (TYPES.indexOf(type) === -1) return failure('invalid_type');
    if (!text || text.length > MAX_QUESTION) return failure('invalid_question');

    // The form may have been open for days, so the deadline and the meeting
    // are checked again here. A question typed for last month's topic should
    // come back to its author rather than land on a different meeting.
    var config = readConfig();
    if (!config.open) return failure('closed');
    if (String(body.meeting) !== config.meeting) return failure('meeting_changed');

    withLock(function () {
      questionsSheet().appendRow([
        new Date(),
        asText(config.meeting),
        asText(name),
        asText(type),
        asText(text)
      ]);
    });
    return buildPayload();
  });
}

/* Writes queue behind one another. appendRow on its own is safe, but a delete
   checks a row and then removes it by number, and a question appended or
   deleted in between would make it remove the wrong one. */
function withLock(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function respond(handler) {
  var result;
  try {
    result = handler();
  } catch (err) {
    console.error(err);
    result = failure(err.setup ? 'setup' : 'server', err.setup ? err.message : undefined);
  }
  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function failure(code, detail) {
  return { ok: false, error: code, detail: detail };
}

/* ---------------------------------------------------------------- organiser */

function handleAdmin(body) {
  var zone = spreadsheet().getSpreadsheetTimeZone();
  var password = cellText(configCells().heslo, zone);
  // No password in the sheet means the panel is off, not open to everyone.
  if (!password) return failure('no_password');
  if (String(body.password || '') !== password) {
    Utilities.sleep(1000); // slows down guessing; the endpoint is public
    return failure('wrong_password');
  }
  if (body.action === 'config') return withLock(function () { return saveConfig(body, zone); });
  if (body.action === 'delete') return withLock(function () { return deleteQuestion(body, zone); });
  return buildPayload();
}

function saveConfig(body, zone) {
  var meeting = cleanText(body.meeting);
  var topic = cleanText(body.topic);
  var deadline = cleanText(body.deadline);
  if (!meeting || meeting.length > MAX_NAME) return failure('invalid_meeting');
  if (topic.length > MAX_TOPIC) return failure('invalid_topic');
  if (deadline && !parseDeadline(deadline, zone)) return failure('invalid_deadline');

  writeConfig('setkani', meeting);
  writeConfig('tema', topic);
  writeConfig('uzaverka', deadline);
  writeConfig('stav', body.open ? 'otevřeno' : 'zavřeno');
  return buildPayload();
}

function writeConfig(key, value) {
  var sheet = sheetNamed(CONFIG_SHEET);
  var cell = value ? asText(value) : '';
  var rows = sheet.getDataRange().getValues();
  for (var i = 0; i < rows.length; i++) {
    if (foldText(rows[i][0]) === key) {
      sheet.getRange(i + 1, 2).setValue(cell);
      return;
    }
  }
  sheet.appendRow([key, cell]);
}

// Row numbers shift when a row is removed, so the row must still hold the
// question the organiser was looking at before it is deleted.
function deleteQuestion(body, zone) {
  var sheet = questionsSheet();
  var rows = sheet.getDataRange().getValues();
  var rowNumber = Number(body.row);
  var row = rowNumber >= 2 ? rows[rowNumber - 1] : null;
  if (!row || cellText(row[1], zone) !== String(body.meeting) || cellText(row[4], zone) !== String(body.text)) {
    return failure('row_changed');
  }
  sheet.deleteRow(rowNumber);
  return buildPayload();
}

/* ------------------------------------------------------------------ reading */

function buildPayload() {
  var config = readConfig();
  var byMeeting = {};
  var order = [];

  readQuestions().forEach(function (row) {
    if (!byMeeting[row.meeting]) {
      byMeeting[row.meeting] = { meeting: row.meeting, latest: 0, questions: [] };
      order.push(byMeeting[row.meeting]);
    }
    var bucket = byMeeting[row.meeting];
    bucket.latest = Math.max(bucket.latest, row.time);
    bucket.questions.push({ row: row.row, name: row.name, type: row.type, text: row.text });
  });

  var archive = order
    .filter(function (bucket) { return bucket.meeting !== config.meeting; })
    .sort(function (a, b) { return b.latest - a.latest; })
    .map(function (bucket) { return { meeting: bucket.meeting, questions: bucket.questions }; });

  var current = byMeeting[config.meeting];
  return {
    ok: true,
    config: config,
    limits: { name: MAX_NAME, question: MAX_QUESTION },
    questions: current ? current.questions : [],
    archive: archive
  };
}

function configCells() {
  var cells = {};
  sheetNamed(CONFIG_SHEET).getDataRange().getValues().forEach(function (row) {
    cells[foldText(row[0])] = row[1];
  });
  return cells;
}

// Builds the public view field by field, which is what keeps heslo out of it.
function readConfig() {
  var zone = spreadsheet().getSpreadsheetTimeZone();
  var cells = configCells();

  var meeting = cellText(cells.setkani, zone);
  var isOpen = OPEN_WORDS.indexOf(foldText(cells.stav)) !== -1;
  var hasDeadline = cellText(cells.uzaverka, zone) !== '';
  var deadline = hasDeadline ? parseDeadline(cells.uzaverka, zone) : null;

  var reason = null;
  if (!meeting) reason = 'no-meeting';
  else if (!isOpen) reason = 'closed';
  else if (hasDeadline && !deadline) reason = 'bad-deadline';
  else if (deadline && new Date() > deadline) reason = 'deadline';

  return {
    meeting: meeting,
    topic: cellText(cells.tema, zone),
    deadline: deadline ? deadline.toISOString() : null,
    enabled: isOpen,
    open: reason === null,
    closedReason: reason
  };
}

function readQuestions() {
  var zone = spreadsheet().getSpreadsheetTimeZone();
  return questionsSheet().getDataRange().getValues().slice(1)
    .map(function (row, index) {
      return {
        row: index + 2,
        time: row[0] instanceof Date ? row[0].getTime() : 0,
        meeting: cellText(row[1], zone),
        name: cellText(row[2], zone),
        type: cellText(row[3], zone),
        text: cellText(row[4], zone)
      };
    })
    .filter(function (row) { return row.meeting && row.text; });
}

/* Accepts a real date cell or text in 2026-11-20 18:00 or 20. 11. 2026 18:00
   form. A deadline without a time means the end of that day. A date cell has
   no way to say "no time" - it reads as midnight - so a date cell at midnight
   means the end of the day too. A time that is written out, 00:00 included,
   is taken as written: the organiser panel always sends one, and a deadline
   set to midnight must not move a whole day later. */
function parseDeadline(value, zone) {
  var isCell = value instanceof Date;
  var text = isCell
    ? Utilities.formatDate(value, zone, 'yyyy-MM-dd HH:mm')
    : String(value).trim();

  var iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(text);
  var czech = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(text);
  var parts = iso
    ? { y: iso[1], m: iso[2], d: iso[3], hh: iso[4], mm: iso[5] }
    : czech && { y: czech[3], m: czech[2], d: czech[1], hh: czech[4], mm: czech[5] };
  if (!parts || +parts.m < 1 || +parts.m > 12 || +parts.d < 1 || +parts.d > 31) return null;

  var hours = +(parts.hh || 0);
  var minutes = +(parts.mm || 0);
  if (hours > 23 || minutes > 59) return null;
  var endOfDay = parts.hh === undefined || (isCell && hours === 0 && minutes === 0);
  if (endOfDay) {
    hours = 23;
    minutes = 59;
  }
  var stamp = parts.y + '-' + parts.m + '-' + parts.d + ' ' + hours + ':' + minutes + (endOfDay ? ':59' : ':00');
  return Utilities.parseDate(stamp, zone, 'yyyy-M-d H:m:ss');
}

/* ------------------------------------------------------------------ helpers */

// Sheets turns a typed 2026-11-20 into a Date, in Config and in Otazky alike,
// so a meeting id has to be read back into one stable form or the two sheets
// would stop matching each other.
function cellText(value, zone) {
  if (value instanceof Date) return Utilities.formatDate(value, zone, 'yyyy-MM-dd');
  return value === null || value === undefined ? '' : String(value).trim();
}

// Questions are one line each, which is what keeps the export format simple.
function cleanText(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
}

// The leading apostrophe makes Sheets store the value as literal text. Without
// it a question starting with = would run as a formula in the owner's sheet,
// and a meeting id or an answer like 1/2 would turn into a date or a number.
function asText(value) {
  return "'" + value;
}

function foldText(value) {
  return String(value === null || value === undefined ? '' : value)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase();
}

function spreadsheet() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function questionsSheet() {
  return sheetNamed(QUESTIONS_SHEET);
}

function sheetNamed(name) {
  var sheet = spreadsheet().getSheetByName(name);
  if (!sheet) {
    var err = new Error('Sheet not found: ' + name);
    err.setup = true;
    throw err;
  }
  return sheet;
}
