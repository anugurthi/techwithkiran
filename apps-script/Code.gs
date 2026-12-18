/**
 * Job-alert signup backend. Runs free on Google Apps Script and stores
 * subscribers in the Google Sheet it is attached to. No database needed.
 *
 * Setup: see "Job alerts (Google sign-in)" in README.md.
 *
 * Security: the browser sends a Google ID token. This script verifies it with
 * Google, checks it was issued for YOUR client ID and that the email is
 * verified, so nobody can add an email they don't own.
 */
const CLIENT_ID = 'PASTE_YOUR_CLIENT_ID.apps.googleusercontent.com';
const SHEET_NAME = 'Subscribers';

function doGet() { return out({ ok: true, service: 'job-alerts' }); }

function doPost(e) {
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || '{}');
    if (!body.credential || body.consent !== true) return out({ ok: false, error: 'bad_request' });

    const res = UrlFetchApp.fetch(
      'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(body.credential),
      { muteHttpExceptions: true }
    );
    if (res.getResponseCode() !== 200) return out({ ok: false, error: 'invalid_token' });
    const t = JSON.parse(res.getContentText());
    const valid = t.aud === CLIENT_ID && String(t.email_verified) === 'true' && Number(t.exp) * 1000 > Date.now();
    if (!valid || !t.email) return out({ ok: false, error: 'invalid_token' });

    const email = String(t.email).toLowerCase();
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      let sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
      if (!sheet) {
        sheet = SpreadsheetApp.getActiveSpreadsheet().insertSheet(SHEET_NAME);
        sheet.appendRow(['Signed up (UTC)', 'Email', 'Name', 'List', 'Consent']);
        sheet.setFrozenRows(1);
      }
      const last = sheet.getLastRow();
      const emails = last > 1 ? sheet.getRange(2, 2, last - 1, 1).getValues().flat().map(String) : [];
      if (emails.includes(email)) return out({ ok: true, status: 'exists' });
      sheet.appendRow([new Date().toISOString(), email, t.name || '', 'weekly-jobs', 'Agreed to weekly job emails on the signup form']);
      return out({ ok: true, status: 'added' });
    } finally { lock.releaseLock(); }
  } catch (err) {
    return out({ ok: false, error: 'server_error' });
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
