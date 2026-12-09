/**
 * Fracify questions backend: a Google Apps Script web app bound to the club's
 * Google Sheet. The spreadsheet is the only database; questions.html is the
 * client that writes, and the visuals editor reads it to fill the
 * presentation. See the "Meeting questions" section of the README.
 *
 * Deployed with "Execute as: Me" and "Who has access: Anyone", so everything
 * this returns can be read by anyone holding the URL.
 *
 * Sheet "Setkani": one row per meeting - one tile on the page - with a header
 * row, then id (the meeting's date, 2026-12-09), název (its title, "Vánoce"),
 * uzávěrka (deadline, optional) and stav (otevřeno / zavřeno). It is created on
 * first use from what Config and Otazky already hold, and the organiser panel
 * on the page writes it; it never has to be edited by hand.
 * Sheet "Otazky": header row, then timestamp, setkání, jméno, typ, otázka.
 * Sheet "Config": column A a key, column B its value. Only heslo, the panel's
 * password, is still read from it; it is set by hand and never returned.
 *
 * @OnlyCurrentDoc
 */

var CONFIG_SHEET = 'Config';
var QUESTIONS_SHEET = 'Otazky';
var MEETINGS_SHEET = 'Setkani';
var MEETINGS_HEADER = ['id', 'název', 'uzávěrka', 'stav'];

// Stored in the sheet and printed in the export; questions.js maps them to the
// French labels people see. Changing one means changing it there as well.
var TYPES = ['speed-dating', 'téma', 'návrh na debatu'];
var MAX_NAME = 60;
var MAX_QUESTION = 500;
var MAX_TOPIC = 200;
var MAX_BATCH = 20; // questions one person can send in one go
var ADMIN_ACTIONS = ['login', 'saveMeeting', 'deleteMeeting', 'delete'];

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

    /* One name, any number of questions: `questions` is a list of {type,
       text}. A body with a single type and text, as the page sent before, is
       a list of one. Every question is checked before any is written, so a
       batch lands whole or not at all. */
    var name = cleanText(body.name);
    if (!name || name.length > MAX_NAME) return failure('invalid_name');
    var items = Array.isArray(body.questions) ? body.questions : [{ type: body.type, text: body.text }];
    if (!items.length || items.length > MAX_BATCH) return failure('invalid_question');
    var clean = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i] || {};
      var type = String(item.type || '');
      var text = cleanText(item.text);
      if (TYPES.indexOf(type) === -1) return failure('invalid_type');
      if (!text || text.length > MAX_QUESTION) return failure('invalid_question');
      clean.push({ type: type, text: text });
    }

    // The form may have been open for days, so the meeting is checked again
    // here: it may have closed, or been renamed or removed, in the meantime.
    var meeting = findMeeting(readMeetings(), String(body.meeting || ''));
    if (!meeting) return failure('meeting_changed');
    if (!meeting.open) return failure('closed');

    withLock(function () {
      var sheet = questionsSheet();
      var now = new Date();
      clean.forEach(function (q) {
        sheet.appendRow([now, asText(meeting.id), asText(name), asText(q.type), asText(q.text)]);
      });
    });
    var payload = buildPayload();
    payload.added = clean.length;
    return payload;
  });
}

/* Writes queue behind one another. appendRow on its own is safe, but a delete
   checks a row and then removes it by number, and a question appended or
   deleted in between would make it remove the wrong one. */
var lockDepth = 0;

function withLock(fn) {
  // Already held by this request: creating the meetings sheet can happen
  // inside a write that holds the lock.
  if (lockDepth) return fn();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  lockDepth++;
  try {
    return fn();
  } finally {
    lockDepth--;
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
  if (body.action === 'saveMeeting') return withLock(function () { return saveMeeting(body, zone); });
  if (body.action === 'deleteMeeting') return withLock(function () { return deleteMeeting(body, zone); });
  if (body.action === 'delete') return withLock(function () { return deleteQuestion(body, zone); });
  return buildPayload();
}

/* Creates a meeting - a new tile - or changes one. `original` names the
   meeting being edited and is empty for a new one. Its date is its id, and
   changing the date carries its questions along, so a typo in the date can be
   put right without losing anything. */
function saveMeeting(body, zone) {
  var original = cleanText(body.original);
  var id = cleanText(body.meeting);
  var title = cleanText(body.title);
  var deadline = cleanText(body.deadline);
  if (!id || id.length > MAX_NAME) return failure('invalid_meeting');
  if (title.length > MAX_TOPIC) return failure('invalid_topic');
  if (deadline && !parseDeadline(deadline, zone)) return failure('invalid_deadline');

  var sheet = meetingsSheet();
  var rows = sheet.getDataRange().getValues();
  var target = -1;
  var clash = false;
  for (var i = 1; i < rows.length; i++) {
    var rowId = cellText(rows[i][0], zone);
    if (original && rowId === original) target = i;
    else if (rowId === id) clash = true;
  }
  if (clash) return failure('meeting_exists');
  if (original && target === -1) return failure('row_changed');

  var values = [[asText(id), title ? asText(title) : '', deadline ? asText(deadline) : '',
    body.open ? 'otevřeno' : 'zavřeno']];
  if (target === -1) {
    sheet.appendRow(values[0]);
  } else {
    sheet.getRange(target + 1, 1, 1, 4).setValues(values);
  }

  if (original && original !== id) {
    var questions = questionsSheet();
    var data = questions.getDataRange().getValues();
    for (var r = 1; r < data.length; r++) {
      if (cellText(data[r][1], zone) === original) questions.getRange(r + 1, 2).setValue(asText(id));
    }
  }
  return buildPayload();
}

// Only an empty tile can go: questions are never thrown away with their meeting.
function deleteMeeting(body, zone) {
  var id = cleanText(body.meeting);
  var hasQuestions = readQuestions().some(function (row) { return row.meeting === id; });
  if (hasQuestions) return failure('meeting_not_empty');
  var sheet = meetingsSheet();
  var rows = sheet.getDataRange().getValues();
  for (var i = rows.length - 1; i >= 1; i--) {
    if (cellText(rows[i][0], zone) === id) {
      sheet.deleteRow(i + 1);
      return buildPayload();
    }
  }
  return failure('row_changed');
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

/* Every meeting, newest first, each with its questions. A meeting id that
   only turns up in Otazky - typed there by hand - still gets a tile, closed.

   `config`, `questions` and `archive` repeat the same thing in the shape the
   page had before tiles, for a page that is older than this script. */
function buildPayload() {
  var meetings = readMeetings();
  var byId = {};
  meetings.forEach(function (meeting) {
    meeting.questions = [];
    byId[meeting.id] = meeting;
  });

  readQuestions().forEach(function (row) {
    var meeting = byId[row.meeting];
    if (!meeting) {
      meeting = byId[row.meeting] = {
        id: row.meeting, title: '', deadline: null,
        enabled: false, open: false, closedReason: 'closed', questions: []
      };
      meetings.push(meeting);
    }
    meeting.questions.push({ row: row.row, name: row.name, type: row.type, text: row.text });
  });

  meetings.sort(function (a, b) { return a.id < b.id ? 1 : a.id > b.id ? -1 : 0; });

  var current = meetings.filter(function (m) { return m.open; })[0] || meetings[0] || null;
  return {
    ok: true,
    limits: { name: MAX_NAME, question: MAX_QUESTION, title: MAX_TOPIC, batch: MAX_BATCH },
    meetings: meetings,
    config: current ? {
      meeting: current.id, topic: current.title, deadline: current.deadline,
      enabled: current.enabled, open: current.open, closedReason: current.closedReason
    } : { meeting: '', topic: '', deadline: null, enabled: false, open: false, closedReason: 'no-meeting' },
    questions: current ? current.questions : [],
    archive: meetings.filter(function (m) { return m !== current; })
      .map(function (m) { return { meeting: m.id, questions: m.questions }; })
  };
}

function findMeeting(meetings, id) {
  return meetings.filter(function (m) { return m.id === id; })[0] || null;
}

function readMeetings() {
  var zone = spreadsheet().getSpreadsheetTimeZone();
  return meetingsSheet().getDataRange().getValues().slice(1)
    .map(function (row) {
      var id = cellText(row[0], zone);
      var isOpen = OPEN_WORDS.indexOf(foldText(row[3])) !== -1;
      var hasDeadline = cellText(row[2], zone) !== '';
      var deadline = hasDeadline ? parseDeadline(row[2], zone) : null;

      var reason = null;
      if (!isOpen) reason = 'closed';
      else if (hasDeadline && !deadline) reason = 'bad-deadline';
      else if (deadline && new Date() > deadline) reason = 'deadline';

      return {
        id: id,
        title: cellText(row[1], zone),
        deadline: deadline ? deadline.toISOString() : null,
        enabled: isOpen,
        open: reason === null,
        closedReason: reason
      };
    })
    .filter(function (meeting) { return meeting.id; });
}

function configCells() {
  var cells = {};
  sheetNamed(CONFIG_SHEET).getDataRange().getValues().forEach(function (row) {
    cells[foldText(row[0])] = row[1];
  });
  return cells;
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

/* The meetings sheet, created the first time it is asked for. It starts with
   the meeting Config described before there were tiles - its topic becomes the
   tile's title - and a closed tile for every other meeting Otazky mentions, so
   the archive arrives whole. */
function meetingsSheet() {
  var book = spreadsheet();
  var sheet = book.getSheetByName(MEETINGS_SHEET);
  if (sheet) return sheet;
  return withLock(function () {
    var again = book.getSheetByName(MEETINGS_SHEET);
    if (again) return again;
    var zone = book.getSpreadsheetTimeZone();
    var created = book.insertSheet(MEETINGS_SHEET);
    created.appendRow(MEETINGS_HEADER);
    created.setFrozenRows(1);

    var seen = {};
    var config = configCells();
    var current = cellText(config.setkani, zone);
    if (current) {
      created.appendRow([asText(current), config.tema ? asText(cellText(config.tema, zone)) : '',
        deadlineText(config.uzaverka, zone) ? asText(deadlineText(config.uzaverka, zone)) : '',
        OPEN_WORDS.indexOf(foldText(config.stav)) !== -1 ? 'otevřeno' : 'zavřeno']);
      seen[current] = true;
    }
    readQuestions().forEach(function (row) {
      if (seen[row.meeting]) return;
      seen[row.meeting] = true;
      created.appendRow([asText(row.meeting), '', '', 'zavřeno']);
    });
    return created;
  });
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

// A deadline cell as text parseDeadline reads the same way: a date cell at
// midnight is a date with no time - the end of that day - and stays one.
function deadlineText(value, zone) {
  if (value instanceof Date) {
    var time = Utilities.formatDate(value, zone, 'HH:mm');
    return Utilities.formatDate(value, zone, 'yyyy-MM-dd') + (time === '00:00' ? '' : ' ' + time);
  }
  return cellText(value, zone);
}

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
