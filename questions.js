/* Fracify questions: collects the questions for the club's next meeting.
 *
 * The backend is apps-script/Code.gs, a Google Apps Script web app in front of
 * a Google Sheet. Which meeting is current, and whether it is open, is decided
 * there from the sheet's Config tab, so a new meeting needs no change here.
 */

// The /exec URL from Deploy > Manage deployments in the Apps Script editor.
var QUESTIONS_API_URL = 'https://script.google.com/macros/s/AKfycbxIsRcI4axz8U9bvzrIVuxCSU5uxwqOWMRomnYyss6k8BfkcJ9URjzt1rNK9Ff4CqJnnA/exec';

(function () {
  'use strict';

  // Deliberately outside app.js's fracify.v1. prefix: when storage runs out,
  // app.js clears every other key under that prefix to make room for a draft.
  var NAME_KEY = 'fracify.questions.name';
  var PASSWORD_KEY = 'fracify.questions.password';

  // value is what the sheet stores and the export prints (see TYPES in
  // Code.gs); label is what people read.
  var TYPES = [
    { value: 'speed-dating', label: 'Speed dating' },
    { value: 'téma', label: 'Thème' },
    { value: 'návrh na debatu', label: 'Proposition de débat' }
  ];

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
    meeting_changed: 'La séance a changé entre-temps. Vérifiez la séance ci-dessus, puis renvoyez votre question.',
    setup: 'Le tableau des questions est mal configuré. Prévenez l’organisateur.',
    bad_request: 'L’envoi a été refusé. Rechargez la page et réessayez.',
    server: 'Le serveur a rencontré un problème. Réessayez dans un instant.'
  };

  var ADMIN_MESSAGES = {
    wrong_password: 'Mot de passe incorrect.',
    no_password: 'Aucun mot de passe n’est défini : ajoutez la ligne « heslo » à la feuille Config.',
    invalid_meeting: 'Indiquez la date de la séance.',
    invalid_topic: 'Le thème est trop long.',
    invalid_deadline: 'La date limite n’est pas valide.',
    row_changed: 'La liste a changé entre-temps. Vérifiez-la, puis réessayez.'
  };
  // A code the panel does not know usually means Code.gs was not redeployed.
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

  // What a datetime-local input expects, in the browser's own time zone.
  function toLocalInput(iso) {
    var d = new Date(iso);
    function pad(n) { return String(n).padStart(2, '0'); }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // Meeting ids are free text in the sheet; a date gets written out properly.
  function formatMeeting(id) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(id);
    if (!m) return id;
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('fr-FR', {
      day: 'numeric', month: 'long', year: 'numeric'
    });
  }

  function questionCount(n) {
    return n + (n > 1 ? ' questions' : ' question');
  }

  /* ---------------------------------------------------------------- network */

  function parseResponse(res) {
    return res.json();
  }

  function fetchData() {
    return fetch(QUESTIONS_API_URL, { cache: 'no-store' }).then(parseResponse);
  }

  // text/plain keeps this a "simple" request. application/json would trigger a
  // CORS preflight, and an Apps Script web app cannot answer OPTIONS.
  function postJson(body) {
    return fetch(QUESTIONS_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(parseResponse);
  }

  /* -------------------------------------------------------------- rendering */

  var ui = {
    notice: $('#notice'),
    meeting: $('#q-meeting'),
    loading: $('#q-loading'),
    closed: $('#q-closed'),
    form: $('#q-form'),
    name: $('#q-name'),
    types: $('#q-types'),
    text: $('#q-text'),
    counter: $('#q-counter'),
    trap: $('#q-trap'),
    send: $('#q-send'),
    status: $('#q-status'),
    success: $('#q-success'),
    current: $('#q-current'),
    currentExport: $('#q-current-export'),
    archive: $('#q-archive'),
    admin: $('#admin'),
    logout: $('#q-logout'),
    login: $('#q-login'),
    password: $('#q-password'),
    loginSend: $('#q-login-send'),
    settings: $('#q-settings'),
    setMeeting: $('#q-set-meeting'),
    setTopic: $('#q-set-topic'),
    setDeadline: $('#q-set-deadline'),
    setOpen: $('#q-set-open'),
    setClosed: $('#q-set-closed'),
    settingsSend: $('#q-settings-send'),
    adminStatus: $('#q-admin-status'),
    adminSuccess: $('#q-admin-success')
  };

  // data is the backend's last answer; password is set while logged in.
  var state = { meeting: '', data: null, password: '', settingsFilled: false };

  function showNotice(message) {
    ui.notice.textContent = message;
    show(ui.notice, true);
  }

  function buildTypeChoices() {
    TYPES.forEach(function (type) {
      var label = make('label', 'q-type');
      var input = make('input');
      input.type = 'radio';
      input.name = 'q-type';
      input.value = type.value;
      label.appendChild(input);
      label.appendChild(make('span', null, type.label));
      ui.types.appendChild(label);
    });
  }

  function selectedType() {
    var checked = ui.types.querySelector('input:checked');
    return checked ? checked.value : '';
  }

  function updateCounter() {
    ui.counter.textContent = ui.text.value.length + ' / ' + ui.text.maxLength;
  }

  function renderMeeting(config) {
    var parts = [];
    if (config.meeting) {
      var title = formatMeeting(config.meeting);
      parts.push((title === config.meeting ? 'Séance : ' : 'Séance du ') + title);
    }
    if (config.topic) parts.push('Thème : ' + config.topic);
    if (config.deadline && config.open) {
      parts.push('Date limite : ' + new Date(config.deadline).toLocaleString('fr-FR', {
        dateStyle: 'long', timeStyle: 'short'
      }));
    }
    ui.meeting.textContent = parts.join(' · ');
    show(ui.meeting, parts.length > 0);
  }

  function renderForm(data) {
    var config = data.config;
    ui.name.maxLength = data.limits.name;
    ui.text.maxLength = data.limits.question;
    updateCounter();
    show(ui.loading, false);
    show(ui.form, config.open);
    show(ui.closed, !config.open);
    ui.closed.textContent = CLOSED_MESSAGES[config.closedReason] || CLOSED_MESSAGES.closed;
  }

  /* One block per type, in the form's order. A type edited by hand in the sheet
     lands under "Autres" rather than disappearing. */
  function buildGroups(questions, meeting) {
    var wrap = make('div', 'q-groups');
    var known = TYPES.map(function (type) { return type.value; });
    var groups = TYPES.map(function (type) {
      return {
        label: type.label,
        items: questions.filter(function (q) { return q.type === type.value; })
      };
    });
    groups.push({
      label: 'Autres',
      items: questions.filter(function (q) { return known.indexOf(q.type) === -1; })
    });

    groups.forEach(function (group) {
      if (!group.items.length) return;
      var block = make('div', 'q-group');
      var title = make('h3', 'group-title', group.label);
      title.appendChild(make('span', 'group-count', String(group.items.length)));
      block.appendChild(title);

      var list = make('ul', 'q-list');
      group.items.forEach(function (q) {
        var item = make('li', 'q-item');
        item.appendChild(make('p', 'q-item-text', q.text));
        item.appendChild(make('p', 'q-item-author', q.name));
        if (state.password && q.row) item.appendChild(buildDeleteButton(q, meeting));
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
      return [q.type, q.name.replace(/\|/g, '/'), q.text].map(function (part) {
        return part.replace(/\s+/g, ' ').trim();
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

  function renderCurrent(questions) {
    clear(ui.current);
    clear(ui.currentExport);
    if (!questions.length) {
      ui.current.appendChild(make('p', 'muted q-empty', 'Aucune question pour l’instant.'));
      return;
    }
    ui.current.appendChild(buildGroups(questions, state.meeting));
    ui.currentExport.appendChild(buildExportButton(questions));
  }

  function renderArchive(archive) {
    clear(ui.archive);
    if (!archive.length) {
      ui.archive.appendChild(make('p', 'muted q-empty', 'Rien dans les archives pour l’instant.'));
      return;
    }
    archive.forEach(function (meeting) {
      var details = make('details', 'q-archive-item');
      var summary = make('summary');
      summary.appendChild(make('span', 'q-archive-name', formatMeeting(meeting.meeting)));
      summary.appendChild(make('span', 'group-count', questionCount(meeting.questions.length)));
      details.appendChild(summary);

      var body = make('div', 'q-archive-body');
      body.appendChild(buildExportButton(meeting.questions));
      body.appendChild(buildGroups(meeting.questions, meeting.meeting));
      details.appendChild(body);
      ui.archive.appendChild(details);
    });
  }

  function render(data) {
    state.data = data;
    state.meeting = data.config.meeting;
    renderMeeting(data.config);
    renderForm(data);
    renderCurrent(data.questions);
    renderArchive(data.archive);
    renderAdmin();
  }

  function showLoadError(err) {
    console.error('Could not read the questions. Check that QUESTIONS_API_URL ends in /exec ' +
      'and that the deployment has "Who has access: Anyone".', err);
    show(ui.loading, false);
    show(ui.meeting, false);
    showNotice('Impossible de charger les questions. Vérifiez votre connexion, puis rechargez la page.');
  }

  function load() {
    return fetchData().then(function (data) {
      if (!data.ok) {
        console.error('Questions backend said:', data.error, data.detail);
        show(ui.loading, false);
        show(ui.meeting, false);
        showNotice(ERROR_MESSAGES[data.error] || ERROR_MESSAGES.server);
        return;
      }
      show(ui.notice, false);
      render(data);
    }).catch(showLoadError);
  }

  /* ------------------------------------------------------------- submitting */

  function showError(message) {
    ui.status.textContent = message;
    show(ui.status, true);
    show(ui.success, false);
  }

  function submit(event) {
    event.preventDefault();
    show(ui.status, false);
    show(ui.success, false);

    var name = ui.name.value.trim();
    var type = selectedType();
    var text = ui.text.value.trim();
    if (!name) return showError(ERROR_MESSAGES.invalid_name);
    if (!type) return showError(ERROR_MESSAGES.invalid_type);
    if (!text) return showError(ERROR_MESSAGES.invalid_question);

    ui.send.disabled = true;
    ui.send.textContent = 'Envoi…';

    postJson({
      meeting: state.meeting,
      name: name,
      type: type,
      text: text,
      honeypot: ui.trap.value
    }).then(function (data) {
      if (!data.ok) {
        console.error('Questions backend said:', data.error, data.detail);
        showError(ERROR_MESSAGES[data.error] || ERROR_MESSAGES.server);
        // What was typed stays in the form, so it can be sent again.
        if (data.error === 'closed' || data.error === 'meeting_changed') return load();
        return;
      }
      writeStored(NAME_KEY, name);
      ui.text.value = '';
      render(data);
      ui.success.textContent = 'Merci, votre question a bien été envoyée.';
      show(ui.success, true);
    }).catch(function (err) {
      // The row may have been written even though the answer never arrived, so
      // refresh the list: the author can see whether it needs sending again.
      console.error(err);
      showError('L’envoi n’a pas abouti. Vérifiez la liste ci-dessous : si votre question n’y est pas, réessayez.');
      return load();
    }).then(function () {
      ui.send.disabled = false;
      ui.send.textContent = 'Envoyer';
    });
  }

  /* -------------------------------------------------------------- organiser */

  /* The panel only appears at questions.html#admin, or in a browser that is
     already logged in. The backend checks the password on every action; this
     is only about not showing a login box to every member. */
  function renderAdmin() {
    var loggedIn = !!state.password;
    show(ui.admin, loggedIn || location.hash === '#admin');
    show(ui.login, !loggedIn);
    show(ui.settings, loggedIn);
    show(ui.logout, loggedIn);
    // Once only: a later refresh must not overwrite what is being typed.
    if (loggedIn && state.data && !state.settingsFilled) fillSettings(state.data.config);
  }

  function fillSettings(config) {
    ui.setMeeting.value = /^\d{4}-\d{2}-\d{2}$/.test(config.meeting) ? config.meeting : '';
    ui.setTopic.value = config.topic;
    ui.setDeadline.value = config.deadline ? toLocalInput(config.deadline) : '';
    ui.setOpen.checked = config.enabled !== false;
    ui.setClosed.checked = config.enabled === false;
    state.settingsFilled = true;
  }

  function showAdminMessage(error, success) {
    ui.adminStatus.textContent = error || '';
    ui.adminSuccess.textContent = success || '';
    show(ui.adminStatus, !!error);
    show(ui.adminSuccess, !!success);
  }

  function logOut() {
    state.password = '';
    state.settingsFilled = false;
    writeStored(PASSWORD_KEY, '');
    if (state.data) render(state.data);
    else renderAdmin();
  }

  // Shared by every panel action. Resolves to the new data, or to null once the
  // failure has been reported in the panel.
  function adminRequest(body) {
    body.password = body.password || state.password;
    return postJson(body).then(function (data) {
      if (data.ok) return data;
      console.error('Questions backend said:', data.error, data.detail);
      if (data.error === 'wrong_password') logOut();
      showAdminMessage(ADMIN_MESSAGES[data.error] || ADMIN_FALLBACK);
      if (data.error === 'row_changed') load();
      return null;
    }).catch(function (err) {
      console.error(err);
      showAdminMessage('Le serveur ne répond pas. Vérifiez la page, puis réessayez.');
      return null;
    });
  }

  function submitLogin(event) {
    event.preventDefault();
    var password = ui.password.value;
    if (!password) return showAdminMessage(ADMIN_MESSAGES.wrong_password);
    showAdminMessage();
    ui.loginSend.disabled = true;
    adminRequest({ action: 'login', password: password }).then(function (data) {
      ui.loginSend.disabled = false;
      if (!data) return;
      state.password = password;
      ui.password.value = '';
      writeStored(PASSWORD_KEY, password);
      render(data);
    });
  }

  function submitSettings(event) {
    event.preventDefault();
    if (!ui.setMeeting.value) return showAdminMessage(ADMIN_MESSAGES.invalid_meeting);
    showAdminMessage();
    ui.settingsSend.disabled = true;
    adminRequest({
      action: 'config',
      meeting: ui.setMeeting.value,
      topic: ui.setTopic.value,
      deadline: ui.setDeadline.value,
      open: ui.setOpen.checked
    }).then(function (data) {
      ui.settingsSend.disabled = false;
      if (!data) return;
      render(data);
      fillSettings(data.config);
      showAdminMessage('', 'Enregistré.');
    });
  }

  function buildDeleteButton(q, meeting) {
    var button = make('button', 'btn btn-ghost btn-small q-item-delete', 'Supprimer');
    button.type = 'button';
    button.onclick = function () {
      if (!window.confirm('Supprimer cette question ?\n\n' + q.text)) return;
      button.disabled = true;
      adminRequest({ action: 'delete', row: q.row, meeting: meeting, text: q.text }).then(function (data) {
        button.disabled = false;
        if (!data) return;
        showAdminMessage();
        render(data);
      });
    };
    return button;
  }

  /* ------------------------------------------------------------------- boot */

  function boot() {
    buildTypeChoices();
    ui.name.value = readStored(NAME_KEY);
    state.password = readStored(PASSWORD_KEY);
    ui.text.addEventListener('input', updateCounter);
    ui.form.addEventListener('submit', submit);
    ui.login.addEventListener('submit', submitLogin);
    ui.settings.addEventListener('submit', submitSettings);
    ui.logout.addEventListener('click', logOut);
    window.addEventListener('hashchange', renderAdmin);
    renderAdmin();

    if (!QUESTIONS_API_URL) {
      console.error('QUESTIONS_API_URL is empty: paste the web app URL at the top of questions.js.');
      show(ui.loading, false);
      show(ui.meeting, false);
      showNotice('La collecte des questions n’est pas encore configurée.');
      return;
    }
    load();
  }

  boot();
})();
