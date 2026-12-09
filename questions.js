/* Fracify questions: collects the questions for the club's meetings.
 *
 * The backend is apps-script/Code.gs, a Google Apps Script web app in front of
 * a Google Sheet. Every meeting is a row of its Setkani sheet and a tile here:
 * the open ones are shown in full at the top, with the form, and every other
 * one is a tile that opens on its questions. The organiser creates and edits
 * the tiles from this page.
 */

// Set in config.js, which both pages load.
var QUESTIONS_API_URL = window.FRACIFY_QUESTIONS_API || '';

(function () {
  'use strict';

  // Deliberately outside app.js's fracify.v1. prefix, which holds the editor's
  // drafts: the two pages keep their own things apart.
  var NAME_KEY = 'fracify.questions.name';
  var PASSWORD_KEY = 'fracify.questions.password';

  // value is what the sheet stores and the export prints (see TYPES in
  // Code.gs); label is what people read; dot is the slide dot it is marked
  // with - blue, white, red.
  var TYPES = [
    { value: 'speed-dating', label: 'Speed dating', dot: 'is-speed-dating' },
    { value: 'téma', label: 'Thème', dot: 'is-tema' },
    { value: 'návrh na debatu', label: 'Proposition de débat', dot: 'is-debat' }
  ];

  var MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

  var CLOSED_MESSAGES = {
    'no-meeting': 'Aucune séance n’est ouverte pour le moment.',
    'closed': 'Les questions sont fermées pour cette séance.',
    'deadline': 'La date limite est passée : les questions sont fermées pour cette séance.',
    'bad-deadline': 'La date limite de cette séance est mal renseignée. Prévenez l’organisateur.'
  };

  var ERROR_MESSAGES = {
    invalid_name: 'Indiquez votre nom.',
    invalid_type: 'Choisissez un type de question.',
    invalid_question: 'Écrivez votre question.',
    closed: 'Les questions viennent d’être fermées pour cette séance.',
    meeting_changed: 'Cette séance a changé entre-temps. Vérifiez-la, puis renvoyez votre question.',
    setup: 'Le tableau des questions est mal configuré. Prévenez l’organisateur.',
    bad_request: 'L’envoi a été refusé. Rechargez la page et réessayez.',
    server: 'Le serveur a rencontré un problème. Réessayez dans un instant.'
  };

  var ADMIN_MESSAGES = {
    wrong_password: 'Mot de passe incorrect.',
    no_password: 'Aucun mot de passe n’est défini : ajoutez la ligne « heslo » à la feuille Config.',
    invalid_meeting: 'Indiquez la date de la séance.',
    invalid_topic: 'Le titre est trop long.',
    invalid_deadline: 'La date limite n’est pas valide.',
    meeting_exists: 'Il y a déjà une séance à cette date.',
    meeting_not_empty: 'Cette séance a des questions : supprimez-les d’abord, ou fermez-la simplement.',
    row_changed: 'La liste a changé entre-temps. Vérifiez-la, puis réessayez.'
  };
  // A code the page does not know usually means Code.gs was not redeployed.
  var ADMIN_FALLBACK = 'Action impossible. Vérifiez que le script Apps Script est à jour.';

  /* ---------------------------------------------------------------- helpers */

  function $(sel) { return document.querySelector(sel); }

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function show(node, visible) {
    node.classList.toggle('is-hidden', !visible);
  }

  function readStored(key) {
    try {
      return localStorage.getItem(key) || '';
    } catch (err) {
      return '';
    }
  }

  function writeStored(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch (err) { /* the page still works, it just asks again next time */ }
  }

  function typeOf(value) {
    return TYPES.filter(function (type) { return type.value === value; })[0] || null;
  }

  // What a datetime-local input expects, in the browser's own time zone.
  function toLocalInput(iso) {
    var d = new Date(iso);
    function pad(n) { return String(n).padStart(2, '0'); }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function parseDay(id) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(id || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }

  // Meeting ids are dates; one typed by hand in the sheet may be anything.
  function formatMeeting(id) {
    var day = parseDay(id);
    return day
      ? day.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : id;
  }

  function meetingName(meeting) {
    return meeting.title || (parseDay(meeting.id) ? 'Séance du ' + formatMeeting(meeting.id).replace(/^\S+ /, '') : meeting.id);
  }

  function questionCount(n) {
    return n === 0 ? 'aucune question' : n + (n > 1 ? ' questions' : ' question');
  }

  function dateBadge(id) {
    var day = parseDay(id);
    var badge = make('div', 'date-badge' + (day ? '' : ' is-text'));
    badge.setAttribute('aria-hidden', 'true');
    if (day) {
      badge.appendChild(make('b', null, String(day.getDate())));
      badge.appendChild(make('span', null, MONTHS_SHORT[day.getMonth()]));
    } else {
      badge.textContent = id;
    }
    return badge;
  }

  function statusPill(meeting) {
    return make('span', 'status-pill' + (meeting.open ? ' is-open' : ''),
      meeting.open ? 'Questions ouvertes' : 'Fermée');
  }

  /* ---------------------------------------------------------------- network */

  function fetchData() {
    return fetch(QUESTIONS_API_URL, { cache: 'no-store' }).then(function (res) { return res.json(); });
  }

  // text/plain keeps this a "simple" request. application/json would trigger a
  // CORS preflight, and an Apps Script web app cannot answer OPTIONS.
  function postJson(body) {
    return fetch(QUESTIONS_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(function (res) { return res.json(); });
  }

  /* A script deployed before the tiles answers with one current meeting and
     an untitled archive. It is read into the same list, so the page works
     either side of redeploying Code.gs. */
  function meetingsOf(data) {
    if (data.meetings) return data.meetings;
    var list = [];
    var c = data.config || {};
    if (c.meeting) {
      list.push({ id: c.meeting, title: c.topic || '', deadline: c.deadline, enabled: c.enabled,
        open: c.open, closedReason: c.closedReason, questions: data.questions || [] });
    }
    (data.archive || []).forEach(function (old) {
      list.push({ id: old.meeting, title: '', deadline: null, enabled: false, open: false,
        closedReason: 'closed', questions: old.questions });
    });
    return list;
  }

  /* ------------------------------------------------------------------ state */

  var ui = {
    notice: $('#notice'),
    loading: $('#q-loading'),
    home: $('#q-home'),
    featured: $('#q-featured'),
    past: $('#q-past'),
    pastCount: $('#q-past-count'),
    tiles: $('#q-tiles'),
    detail: $('#q-detail'),
    detailBody: $('#q-detail-body'),
    adminBar: $('#q-admin-bar'),
    admin: $('#admin'),
    logout: $('#q-logout'),
    login: $('#q-login'),
    password: $('#q-password'),
    loginSend: $('#q-login-send'),
    loginStatus: $('#q-login-status'),
    dialog: $('#q-meeting-dialog'),
    dialogTitle: $('#q-meeting-dialog-title'),
    meetingForm: $('#q-meeting-form'),
    setMeeting: $('#q-set-meeting'),
    setTopic: $('#q-set-topic'),
    setDeadline: $('#q-set-deadline'),
    setOpen: $('#q-set-open'),
    setClosed: $('#q-set-closed'),
    meetingStatus: $('#q-meeting-status'),
    meetingDelete: $('#q-meeting-delete'),
    meetingCancel: $('#q-meeting-cancel'),
    meetingSave: $('#q-meeting-save')
  };

  /* data is the backend's last answer. flash holds a message to show on a
     meeting's form after the page is drawn again, keyed by meeting id. drafts
     keeps what is being typed into a form across those redraws. */
  var state = { data: null, meetings: [], password: '', flash: {}, drafts: {}, editing: null };

  function showNotice(message) {
    ui.notice.textContent = message;
    show(ui.notice, true);
  }

  function findMeeting(id) {
    return state.meetings.filter(function (m) { return m.id === id; })[0] || null;
  }

  /* -------------------------------------------------------------- rendering */

  // questions.html#s/2026-12-09 opens that meeting; anything else is the home.
  function route() {
    var m = /^#s\/(.+)$/.exec(location.hash);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function render() {
    renderAdmin();
    if (!state.data) return;
    var wanted = route();
    var meeting = wanted ? findMeeting(wanted) : null;
    show(ui.home, !meeting);
    show(ui.detail, !!meeting);
    if (meeting) {
      clear(ui.detailBody);
      ui.detailBody.appendChild(meetingCard(meeting));
      document.title = meetingName(meeting) + ' — Questions du club FRAC';
    } else {
      renderHome();
      document.title = 'Questions des séances — club FRAC';
    }
  }

  function renderHome() {
    show(ui.loading, false);
    clear(ui.featured);
    var open = state.meetings.filter(function (m) { return m.open; });
    open.forEach(function (meeting) { ui.featured.appendChild(meetingCard(meeting)); });
    if (!open.length) {
      var empty = make('div', 'pane q-block');
      empty.appendChild(make('h2', 'q-title', 'Pas de séance ouverte pour le moment'));
      empty.appendChild(make('p', 'muted q-hint',
        'Les questions pour la prochaine séance s’ouvriront ici. En attendant, parcourez celles des séances passées.'));
      ui.featured.appendChild(empty);
    }

    clear(ui.tiles);
    var others = state.meetings.filter(function (m) { return !m.open; });
    if (state.password) ui.tiles.appendChild(newTile());
    others.forEach(function (meeting) { ui.tiles.appendChild(tile(meeting)); });
    ui.pastCount.textContent = String(others.length);
    show(ui.past, others.length > 0 || !!state.password);
  }

  /* A tile: the date as on the Instagram post, the title, and how many
     questions of each type it collected. */
  function tile(meeting) {
    var card = make('a', 'tile');
    card.href = '#s/' + encodeURIComponent(meeting.id);

    var top = make('div', 'tile-top');
    top.appendChild(dateBadge(meeting.id));
    var text = make('div');
    text.appendChild(make('div', 'tile-title', meetingName(meeting)));
    if (meeting.title && parseDay(meeting.id)) text.appendChild(make('div', 'tile-sub', formatMeeting(meeting.id)));
    top.appendChild(text);
    card.appendChild(top);

    var foot = make('div', 'tile-foot');
    foot.appendChild(make('span', null, questionCount(meeting.questions.length)));
    var types = make('span', 'tile-types');
    TYPES.forEach(function (type) {
      var n = meeting.questions.filter(function (q) { return q.type === type.value; }).length;
      if (!n) return;
      var item = make('span');
      item.title = type.label;
      item.appendChild(make('i', 'type-dot ' + type.dot));
      item.appendChild(document.createTextNode(String(n)));
      types.appendChild(item);
    });
    foot.appendChild(types);
    card.appendChild(foot);
    return card;
  }

  function newTile() {
    var card = make('button', 'tile tile-new');
    card.type = 'button';
    card.appendChild(make('b', null, '+'));
    card.appendChild(make('span', null, 'Nouvelle séance'));
    card.onclick = function () { openMeetingDialog(null); };
    return card;
  }

  /* One meeting in full: its head, the form while it is open, and its
     questions grouped by type. */
  function meetingCard(meeting) {
    var card = make('section', 'pane seance');
    card.setAttribute('aria-label', meetingName(meeting));

    var head = make('div', 'seance-head');
    head.appendChild(dateBadge(meeting.id));
    var headText = make('div', 'seance-head-text');
    if (meeting.open) headText.appendChild(make('div', 'seance-kicker', 'Prochaine séance'));
    headText.appendChild(make('h2', 'seance-title', meetingName(meeting)));
    var meta = make('div', 'seance-meta');
    meta.appendChild(statusPill(meeting));
    if (parseDay(meeting.id) && meeting.title) meta.appendChild(make('span', null, formatMeeting(meeting.id)));
    if (meeting.deadline && meeting.open) {
      meta.appendChild(make('span', null, 'Jusqu’au ' + new Date(meeting.deadline).toLocaleString('fr-FR', {
        day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'
      })));
    }
    meta.appendChild(make('span', null, questionCount(meeting.questions.length)));
    headText.appendChild(meta);
    head.appendChild(headText);
    if (state.password) {
      var edit = make('button', 'btn btn-ghost btn-small', 'Modifier');
      edit.type = 'button';
      edit.onclick = function () { openMeetingDialog(meeting); };
      head.appendChild(edit);
    }
    card.appendChild(head);

    var body = make('div', 'seance-body' + (meeting.open ? '' : ' is-single'));
    if (meeting.open) body.appendChild(questionForm(meeting));
    else if (meeting.enabled && meeting.closedReason && meeting.closedReason !== 'closed') {
      var closed = make('div', 'seance-form');
      closed.appendChild(make('div', 'q-closed', CLOSED_MESSAGES[meeting.closedReason]));
      body.appendChild(closed);
      body.classList.remove('is-single');
    }

    var list = make('div', 'seance-list');
    var listHead = make('div', 'seance-list-head');
    var titleWrap = make('div');
    titleWrap.appendChild(make('h3', 'seance-section-title', meeting.open ? 'Déjà proposées' : 'Les questions'));
    if (meeting.open) {
      titleWrap.appendChild(make('p', 'muted q-hint',
        'Jetez-y un œil avant d’envoyer : si votre question y est déjà, inutile de la reposer.'));
    }
    listHead.appendChild(titleWrap);
    if (meeting.questions.length) listHead.appendChild(buildExportButton(meeting.questions));
    list.appendChild(listHead);
    if (meeting.questions.length) {
      list.appendChild(buildGroups(meeting));
    } else {
      list.appendChild(make('p', 'q-empty', 'Aucune question pour l’instant.'));
    }
    body.appendChild(list);
    card.appendChild(body);
    return card;
  }

  /* The form for one open meeting: a name, once, then a block per question
     type, each with as many questions as the person has - a second box comes
     with "+ une autre question" - and one button that sends them all.
     Empty boxes are ignored. Its ids carry the meeting's, so two open
     meetings on one page do not share a label. */
  function questionForm(meeting) {
    var key = meeting.id.replace(/[^\w-]/g, '_');
    var limits = state.data.limits || {};
    var maxText = limits.question || 500;
    var maxBatch = limits.batch || 20;
    var draft = state.drafts[meeting.id] || {};
    var wrap = make('div', 'seance-form');
    wrap.appendChild(make('h3', 'seance-section-title', 'Proposer des questions'));
    wrap.appendChild(make('p', 'muted q-hint',
      'Votre nom une seule fois, puis autant de questions que vous voulez, de chaque type. ' +
      'Une question par case : chacune ira telle quelle sur une diapositive.'));

    var form = make('form', 'fields q-compose');
    form.noValidate = true;

    var nameField = make('div', 'field');
    var nameLabel = make('label', null, 'Votre nom');
    nameLabel.htmlFor = 'q-name-' + key;
    var name = make('input');
    name.type = 'text';
    name.id = nameLabel.htmlFor;
    name.autocomplete = 'name';
    name.maxLength = limits.name || 60;
    name.value = draft.name != null ? draft.name : readStored(NAME_KEY);
    nameField.appendChild(nameLabel);
    nameField.appendChild(name);
    form.appendChild(nameField);

    var boxes = []; // { type, textarea, row }
    var sendLabel = make('span', null, 'Envoyer');

    function filled() {
      return boxes.filter(function (box) { return box.textarea.value.trim(); });
    }
    function remember() {
      var texts = {};
      boxes.forEach(function (box) {
        (texts[box.type] = texts[box.type] || []).push(box.textarea.value);
      });
      state.drafts[meeting.id] = { name: name.value, texts: texts };
    }
    function refresh() {
      var n = filled().length;
      sendLabel.textContent = n > 1 ? 'Envoyer les ' + n + ' questions' : 'Envoyer';
      remember();
    }

    TYPES.forEach(function (type, typeIndex) {
      var block = make('div', 'field q-compose-type');
      var head = make('div', 'q-compose-head');
      head.appendChild(make('i', 'type-dot ' + type.dot));
      head.appendChild(make('span', null, type.label));
      block.appendChild(head);
      var list = make('div', 'q-compose-list');
      block.appendChild(list);

      function addBox(value, focus) {
        var row = make('div', 'q-compose-row');
        var textarea = make('textarea');
        textarea.rows = 2;
        textarea.maxLength = maxText;
        textarea.value = value || '';
        textarea.id = 'q-text-' + key + '-' + typeIndex + '-' + list.children.length;
        textarea.setAttribute('aria-label', type.label + ' — question ' + (list.children.length + 1));
        textarea.placeholder = list.children.length ? 'Une autre question ' + type.label.toLowerCase() + '…'
          : 'Votre question ' + type.label.toLowerCase() + '…';
        var box = { type: type.value, textarea: textarea, row: row };
        var counter = make('span', 'q-compose-count');
        function count() {
          var left = maxText - textarea.value.length;
          counter.textContent = left < 100 ? left + ' caractères restants' : '';
        }
        count();
        textarea.addEventListener('input', function () { count(); refresh(); });
        row.appendChild(textarea);

        // Every box but a type's first can be taken away again.
        if (list.children.length) {
          var remove = make('button', 'q-compose-remove', '×');
          remove.type = 'button';
          remove.setAttribute('aria-label', 'Retirer cette question');
          remove.onclick = function () {
            list.removeChild(row);
            boxes.splice(boxes.indexOf(box), 1);
            refresh();
          };
          row.appendChild(remove);
        }
        row.appendChild(counter);
        list.appendChild(row);
        boxes.push(box);
        if (focus) textarea.focus();
        return box;
      }

      var saved = (draft.texts && draft.texts[type.value]) || [''];
      saved.forEach(function (value) { addBox(value, false); });

      var more = make('button', 'btn-link q-compose-more', '+ une autre question ' + type.label.toLowerCase());
      more.type = 'button';
      more.onclick = function () {
        if (boxes.length >= maxBatch) return fail('Pas plus de ' + maxBatch + ' questions à la fois.');
        addBox('', true);
        refresh();
      };
      block.appendChild(more);
      form.appendChild(block);
    });

    // Hidden from people, tempting to bots. Not display:none, which many bots
    // know to skip.
    var trapWrap = make('div', 'q-trap');
    trapWrap.setAttribute('aria-hidden', 'true');
    var trap = make('input');
    trap.type = 'text';
    trap.tabIndex = -1;
    trap.autocomplete = 'off';
    trap.name = 'website';
    trapWrap.appendChild(trap);
    form.appendChild(trapWrap);

    var submitRow = make('div', 'q-submit');
    var send = make('button', 'btn btn-primary');
    send.type = 'submit';
    send.appendChild(sendLabel);
    submitRow.appendChild(send);
    form.appendChild(submitRow);

    var status = make('p', 'field-warn is-error is-hidden');
    status.setAttribute('role', 'alert');
    var success = make('p', 'q-success is-hidden');
    success.setAttribute('role', 'status');
    form.appendChild(status);
    form.appendChild(success);

    var flash = state.flash[meeting.id];
    if (flash) {
      (flash.error ? status : success).textContent = flash.message;
      show(flash.error ? status : success, true);
      delete state.flash[meeting.id];
    }

    function fail(message) {
      status.textContent = message;
      show(status, true);
      show(success, false);
    }

    name.addEventListener('input', remember);
    refresh();

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      show(status, false);
      show(success, false);
      var author = name.value.trim();
      var questions = filled().map(function (box) {
        return { type: box.type, text: box.textarea.value.trim() };
      });
      if (!author) return fail(ERROR_MESSAGES.invalid_name);
      if (!questions.length) return fail(ERROR_MESSAGES.invalid_question);
      if (questions.length > maxBatch) return fail('Pas plus de ' + maxBatch + ' questions à la fois.');

      send.disabled = true;
      sendLabel.textContent = 'Envoi…';
      sendQuestions(meeting.id, author, questions, trap.value).then(function (data) {
        if (!data.ok) {
          console.error('Questions backend said:', data.error, data.detail);
          // What was typed stays in the form, so it can be sent again.
          if (data.error === 'closed' || data.error === 'meeting_changed') {
            state.flash[meeting.id] = { error: true, message: ERROR_MESSAGES[data.error] };
            return load();
          }
          fail(ERROR_MESSAGES[data.error] || ERROR_MESSAGES.server);
          return null;
        }
        writeStored(NAME_KEY, author);
        state.drafts[meeting.id] = { name: author };
        state.flash[meeting.id] = { message: questions.length > 1
          ? 'Merci, vos ' + questions.length + ' questions ont bien été envoyées.'
          : 'Merci, votre question a bien été envoyée.' };
        accept(data);
        return null;
      }).catch(function (err) {
        // Rows may have been written even though the answer never arrived,
        // so refresh the list: the author can see what still needs sending.
        console.error(err);
        state.flash[meeting.id] = { error: true,
          message: 'L’envoi n’a pas abouti. Vérifiez la liste : ce qui n’y est pas peut être renvoyé.' };
        return load();
      }).then(function () {
        send.disabled = false;
        refresh();
      });
    });

    wrap.appendChild(form);
    return wrap;
  }

  /* All of one person's questions in one request, which the backend writes
     whole or not at all. A script deployed before that reads only a single
     type and text, and answers a list with invalid_type; then they go one by
     one, and whatever was sent before a failure is not sent again. */
  function sendQuestions(meetingId, author, questions, honeypot) {
    return postJson({ meeting: meetingId, name: author, questions: questions, honeypot: honeypot })
      .then(function (data) {
        if (data.ok || data.error !== 'invalid_type' || questions.some(function (q) { return !typeOf(q.type); })) {
          return data;
        }
        var last = null;
        return questions.reduce(function (chain, q) {
          return chain.then(function (previous) {
            if (previous && !previous.ok) return previous;
            return postJson({ meeting: meetingId, name: author, type: q.type, text: q.text, honeypot: honeypot })
              .then(function (answer) { last = answer; return answer; });
          });
        }, Promise.resolve(null)).then(function () { return last; });
      });
  }

  /* One block per type, in the form's order, each marked with its slide dot.
     A type edited by hand in the sheet lands under "Autres". */
  function buildGroups(meeting) {
    var wrap = make('div', 'q-groups');
    var groups = TYPES.map(function (type) {
      return { type: type, items: meeting.questions.filter(function (q) { return q.type === type.value; }) };
    });
    groups.push({
      type: { label: 'Autres', dot: '' },
      items: meeting.questions.filter(function (q) { return !typeOf(q.type); })
    });

    groups.forEach(function (group) {
      if (!group.items.length) return;
      var block = make('div', 'q-group');
      var title = make('h4', 'q-group-title');
      title.appendChild(make('i', 'type-dot ' + group.type.dot));
      title.appendChild(make('span', null, group.type.label));
      title.appendChild(make('span', 'group-count', String(group.items.length)));
      block.appendChild(title);

      var list = make('ul', 'q-list');
      group.items.forEach(function (q) {
        var item = make('li', 'q-item');
        var main = make('div', 'q-item-main');
        main.appendChild(make('p', 'q-item-text', q.text));
        main.appendChild(make('p', 'q-item-author', q.name));
        item.appendChild(main);
        if (state.password && q.row) item.appendChild(buildDeleteButton(q, meeting.id));
        list.appendChild(item);
      });
      block.appendChild(list);
      wrap.appendChild(block);
    });
    return wrap;
  }

  /* typ | jméno | otázka, one per line and grouped by type, ready to paste into
     a chat. Each question is forced onto one line, because the sheet can be
     edited by hand and the format is line-based. */
  function exportText(questions) {
    var known = TYPES.map(function (type) { return type.value; });
    var ordered = TYPES.reduce(function (all, type) {
      return all.concat(questions.filter(function (q) { return q.type === type.value; }));
    }, []).concat(questions.filter(function (q) { return known.indexOf(q.type) === -1; }));

    return ordered.map(function (q) {
      // A | inside a name or a question would read as one more column.
      return [q.type, q.name, q.text].map(function (part) {
        return part.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
      }).join(' | ');
    }).join('\n');
  }

  function buildExportButton(questions) {
    var wrap = make('div', 'q-export');
    var button = make('button', 'btn btn-ghost btn-small', 'Copier en texte');
    button.type = 'button';
    button.title = 'Copie les questions au format « type | nom | question »';
    wrap.appendChild(button);

    button.onclick = function () {
      var text = exportText(questions);
      var copied = navigator.clipboard
        ? navigator.clipboard.writeText(text)
        : Promise.reject(new Error('Clipboard API unavailable'));
      copied.then(function () {
        button.textContent = 'Copié ✓';
        setTimeout(function () { button.textContent = 'Copier en texte'; }, 1800);
      }).catch(function () {
        // No clipboard access: show the text so it can be copied by hand.
        var old = wrap.querySelector('textarea');
        if (old) wrap.removeChild(old);
        var box = make('textarea', 'q-export-text');
        box.readOnly = true;
        box.rows = Math.min(10, questions.length + 1);
        box.value = text;
        wrap.appendChild(box);
        box.select();
      });
    };
    return wrap;
  }

  function accept(data) {
    state.data = data;
    state.meetings = meetingsOf(data);
    show(ui.notice, false);
    render();
  }

  function load() {
    return fetchData().then(function (data) {
      if (!data.ok) {
        console.error('Questions backend said:', data.error, data.detail);
        show(ui.loading, false);
        showNotice(ERROR_MESSAGES[data.error] || ERROR_MESSAGES.server);
        return;
      }
      accept(data);
    }).catch(function (err) {
      console.error('Could not read the questions. Check that FRACIFY_QUESTIONS_API in config.js ' +
        'ends in /exec and that the deployment has "Who has access: Anyone".', err);
      show(ui.loading, false);
      showNotice('Impossible de charger les questions. Vérifiez votre connexion, puis rechargez la page.');
    });
  }

  /* -------------------------------------------------------------- organiser */

  /* The login box only appears at questions.html#admin. Once logged in, the
     page itself becomes the panel: a "Nouvelle séance" tile, "Modifier" on
     every meeting and "Supprimer" on every question. The backend checks the
     password on every action; this is only about what is shown. */
  function renderAdmin() {
    var loggedIn = !!state.password;
    show(ui.adminBar, loggedIn);
    show(ui.admin, !loggedIn && location.hash === '#admin');
  }

  function showLoginError(message) {
    ui.loginStatus.textContent = message || '';
    show(ui.loginStatus, !!message);
  }

  function showMeetingError(message) {
    ui.meetingStatus.textContent = message || '';
    show(ui.meetingStatus, !!message);
  }

  function logOut() {
    state.password = '';
    writeStored(PASSWORD_KEY, '');
    render();
  }

  // Shared by every organiser action. Resolves to the new data, or to null
  // once the failure has been reported through `report`.
  function adminRequest(body, report) {
    body.password = body.password || state.password;
    return postJson(body).then(function (data) {
      if (data.ok) return data;
      console.error('Questions backend said:', data.error, data.detail);
      if (data.error === 'wrong_password' && state.password) logOut();
      report(ADMIN_MESSAGES[data.error] || ADMIN_FALLBACK);
      if (data.error === 'row_changed') load();
      return null;
    }).catch(function (err) {
      console.error(err);
      report('Le serveur ne répond pas. Vérifiez la connexion, puis réessayez.');
      return null;
    });
  }

  function submitLogin(event) {
    event.preventDefault();
    var password = ui.password.value;
    if (!password) return showLoginError(ADMIN_MESSAGES.wrong_password);
    showLoginError();
    ui.loginSend.disabled = true;
    adminRequest({ action: 'login', password: password }, showLoginError).then(function (data) {
      ui.loginSend.disabled = false;
      if (!data) return;
      state.password = password;
      ui.password.value = '';
      writeStored(PASSWORD_KEY, password);
      if (location.hash === '#admin') history.replaceState(null, '', location.pathname + location.search);
      accept(data);
    });
  }

  function openDialog() {
    if (ui.dialog.showModal) ui.dialog.showModal();
    else ui.dialog.setAttribute('open', '');
  }

  function closeDialog() {
    if (ui.dialog.close) ui.dialog.close();
    else ui.dialog.removeAttribute('open');
  }

  // meeting is null for a new tile.
  function openMeetingDialog(meeting) {
    state.editing = meeting;
    showMeetingError();
    ui.dialogTitle.textContent = meeting ? 'Modifier la séance' : 'Nouvelle séance';
    ui.setMeeting.value = meeting && parseDay(meeting.id) ? meeting.id : '';
    ui.setTopic.value = meeting ? meeting.title : '';
    ui.setDeadline.value = meeting && meeting.deadline ? toLocalInput(meeting.deadline) : '';
    var open = meeting ? meeting.enabled !== false : true;
    ui.setOpen.checked = open;
    ui.setClosed.checked = !open;
    show(ui.meetingDelete, !!meeting);
    ui.meetingDelete.disabled = !!(meeting && meeting.questions.length);
    ui.meetingDelete.title = meeting && meeting.questions.length
      ? 'Seule une séance sans questions peut être supprimée.' : '';
    openDialog();
    (meeting ? ui.setTopic : ui.setMeeting).focus();
  }

  function submitMeeting(event) {
    event.preventDefault();
    if (!ui.setMeeting.value) return showMeetingError(ADMIN_MESSAGES.invalid_meeting);
    showMeetingError();
    var original = state.editing ? state.editing.id : '';
    ui.meetingSave.disabled = true;
    adminRequest({
      action: 'saveMeeting',
      original: original,
      meeting: ui.setMeeting.value,
      title: ui.setTopic.value,
      deadline: ui.setDeadline.value,
      open: ui.setOpen.checked
    }, showMeetingError).then(function (data) {
      ui.meetingSave.disabled = false;
      if (!data) return;
      closeDialog();
      // A meeting whose date changed moves to its new address.
      if (original && route() === original && original !== ui.setMeeting.value) {
        location.hash = '#s/' + encodeURIComponent(ui.setMeeting.value);
      }
      accept(data);
    });
  }

  function deleteMeeting() {
    var meeting = state.editing;
    if (!meeting || !window.confirm('Supprimer la séance « ' + meetingName(meeting) + ' » ?')) return;
    ui.meetingDelete.disabled = true;
    adminRequest({ action: 'deleteMeeting', meeting: meeting.id }, showMeetingError).then(function (data) {
      ui.meetingDelete.disabled = false;
      if (!data) return;
      closeDialog();
      if (route() === meeting.id) location.hash = '';
      accept(data);
    });
  }

  function buildDeleteButton(q, meetingId) {
    var button = make('button', 'btn btn-ghost btn-small q-item-delete', 'Supprimer');
    button.type = 'button';
    button.onclick = function () {
      if (!window.confirm('Supprimer cette question ?\n\n' + q.text)) return;
      button.disabled = true;
      adminRequest({ action: 'delete', row: q.row, meeting: meetingId, text: q.text }, showNotice)
        .then(function (data) {
          button.disabled = false;
          if (data) accept(data);
        });
    };
    return button;
  }

  /* ------------------------------------------------------------------- boot */

  function boot() {
    state.password = readStored(PASSWORD_KEY);
    ui.login.addEventListener('submit', submitLogin);
    ui.logout.addEventListener('click', logOut);
    ui.meetingForm.addEventListener('submit', submitMeeting);
    ui.meetingCancel.addEventListener('click', closeDialog);
    ui.meetingDelete.addEventListener('click', deleteMeeting);
    window.addEventListener('hashchange', function () {
      render();
      if (route()) window.scrollTo(0, 0);
    });
    renderAdmin();

    if (!QUESTIONS_API_URL) {
      console.error('FRACIFY_QUESTIONS_API is empty: paste the web app URL into config.js.');
      show(ui.loading, false);
      showNotice('La collecte des questions n’est pas encore configurée.');
      return;
    }
    load();
  }

  boot();
})();
