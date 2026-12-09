/* Settings shared by the two pages. questions.js sends and reads the meeting
 * questions here; app.js only ever reads them, when the organiser imports a
 * meeting's questions into the presentation slides.
 *
 * The /exec URL from Deploy > Manage deployments in the Apps Script editor.
 * Editing a deployment keeps the URL; a new deployment gets a new one, and
 * this is the one line that has to follow it. */
window.FRACIFY_QUESTIONS_API = 'https://script.google.com/macros/s/AKfycbzzQzWGVWQr5OLinH1P9y1-pYG73vVt3yis-g7obPp0m8med7kUIKy6_LZ4s2YpbVjQAA/exec';
