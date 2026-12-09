/**
 * ACNABIN Task Tracker - daily Supabase backup to Google Drive.
 *
 * Runs in your own Google account (script.google.com). Once a day it reads
 * every table from Supabase and saves one zip of JSON files to a Drive
 * folder, then deletes backups older than KEEP_DAYS. Emails you on failure.
 *
 * Besides the TABLES list below, it also asks Supabase for its table list and
 * backs up any new table it finds (except short-lived login tokens in
 * SKIP_TABLES), so a table added later is not missed. SUMMARY.txt in each zip
 * lists every table, its row count, and any table that was not found.
 *
 * Setup:
 *   1. script.google.com -> New project -> paste this file.
 *   2. Project Settings (gear) -> Script Properties -> add:
 *        SUPABASE_URL          https://<project-ref>.supabase.co
 *        SUPABASE_SERVICE_KEY  the SECRET key (Supabase -> Project Settings -> API Keys)
 *        BACKUP_FOLDER_ID      (optional) Drive folder id; created automatically if empty
 *        KEEP_DAYS             (optional) default 30
 *   3. Run `runBackup` once (approve the permissions), then run
 *      `installDailyTrigger` once to schedule it every night.
 *
 * The secret key bypasses all database security: keep it only in Script
 * Properties, never in this code or anywhere public.
 */

var TABLES = [
  // Users and login
  'users',
  'user_credentials',
  'user_personal_info',
  'user_queries',
  'user_login_logs',
  // Tasks and clients
  'clients',
  'tasks',
  'task_requests',
  'task_history',
  'notifications',
  'manager_client_access',
  'manager_student_access',
  // Manpower and staff
  'manpower',
  'manpower_access',
  'manpower_salary',
  'client_manpower_remarks',
  'staff_records',
  'staff_import_log',
  'exam_leaves',
  // Monthly Cost
  'staff_monthly_cost',
  'monthly_cost_requests',
  'monthly_cost_forms',
  // Proposals
  'proposals',
  'proposal_access',
  'proposal_attachments',
  'proposal_settings',
  // Invoices
  'invoices',
  'invoice_access',
  'invoice_attachments',
  'invoice_settings',
  // Firm costing, tender agent, settings
  'firm_costing',
  'firm_costing_settings',
  'tender_agent_access',
  'tab_access_mode',
  'tab_access_users',
  'tab_access_except',
  'app_flags',
  'email_log'
];

// Short-lived login/reset tokens: no use in a restore, so never copied to Drive.
var SKIP_TABLES = ['user_sessions', 'password_reset_tokens', 'tender_agent_bridge_tokens'];

var PAGE_SIZE = 1000;
var FOLDER_NAME = 'ACNABIN Task Tracker Backups';

function runBackup() {
  var props = PropertiesService.getScriptProperties();
  try {
    var url = requireProp_(props, 'SUPABASE_URL').replace(/\/+$/, '');
    var key = requireProp_(props, 'SUPABASE_SERVICE_KEY');
    var keepDays = Number(props.getProperty('KEEP_DAYS') || 30);
    if (!(keepDays >= 1)) keepDays = 30;
    var folder = getBackupFolder_(props);

    var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd_HHmm');
    var blobs = [];
    var summary = ['Backup ' + stamp, ''];
    var missing = [];
    var tables = TABLES.slice();
    var extra = discoverTables_(url, key).filter(function (t) {
      return tables.indexOf(t) === -1 && SKIP_TABLES.indexOf(t) === -1;
    });
    tables = tables.concat(extra);

    tables.forEach(function (table) {
      var rows = fetchTable_(url, key, table);
      if (rows === null) {
        missing.push(table);
        summary.push(table + ': skipped (table not found)');
        return;
      }
      blobs.push(Utilities.newBlob(JSON.stringify(rows, null, 2), 'application/json', table + '.json'));
      summary.push(table + ': ' + rows.length + ' rows' + (extra.indexOf(table) !== -1 ? '  (new, not in TABLES list)' : ''));
    });
    blobs.push(Utilities.newBlob(summary.join('\n'), 'text/plain', 'SUMMARY.txt'));

    var name = 'acnabin-backup-' + stamp + '.zip';
    var zip = Utilities.zip(blobs, name);
    folder.createFile(zip);
    deleteOldBackups_(folder, keepDays, name);
    Logger.log('Backup saved: ' + name + '\n' + summary.join('\n'));
    if (missing.length) Logger.log('Not found (check the TABLES list): ' + missing.join(', '));
  } catch (err) {
    var me = Session.getEffectiveUser().getEmail();
    if (me) {
      MailApp.sendEmail(me, 'ACNABIN backup FAILED', 'The daily Supabase backup failed:\n\n' + (err && err.stack || err));
    }
    throw err;
  }
}

function authHeaders_(key) {
  var headers = { apikey: key };
  // New-format keys (sb_secret_...) must not be sent as a Bearer token;
  // legacy service_role JWT keys need it.
  if (key.indexOf('sb_') !== 0) headers.Authorization = 'Bearer ' + key;
  return headers;
}

/** Table names Supabase exposes (best effort; returns [] if it can't tell). */
function discoverTables_(url, key) {
  try {
    var res = UrlFetchApp.fetch(url + '/rest/v1/', {
      headers: Object.assign({ Accept: 'application/openapi+json' }, authHeaders_(key)),
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return [];
    var paths = JSON.parse(res.getContentText()).paths || {};
    return Object.keys(paths)
      .map(function (p) { return p.replace(/^\//, ''); })
      .filter(function (p) { return /^[a-z0-9_]+$/i.test(p) && p.indexOf('rpc') !== 0; })
      .sort();
  } catch (e) {
    Logger.log('Table discovery skipped: ' + e);
    return [];
  }
}

/** Returns all rows of a table, or null if the table doesn't exist. */
function fetchTable_(url, key, table) {
  var headers = authHeaders_(key);
  // Pages need a fixed order, or rows can repeat or go missing between pages.
  var order = '&order=id.asc';
  var all = [];
  for (var offset = 0; ; offset += PAGE_SIZE) {
    var res = UrlFetchApp.fetch(
      url + '/rest/v1/' + table + '?select=*' + order + '&limit=' + PAGE_SIZE + '&offset=' + offset,
      { headers: headers, muteHttpExceptions: true }
    );
    var code = res.getResponseCode();
    var body = res.getContentText();
    if (code === 404 || (code >= 400 && /PGRST205|Could not find the table|relation .* does not exist/i.test(body))) {
      return offset === 0 ? null : all;
    }
    if (code >= 400 && order && /42703|column .*id.* does not exist/i.test(body)) {
      order = ''; // no "id" column (small settings tables): read without a fixed order
      offset -= PAGE_SIZE;
      continue;
    }
    if (code >= 400) {
      throw new Error('Reading "' + table + '" failed (HTTP ' + code + '): ' + body.slice(0, 300));
    }
    var page = JSON.parse(body);
    all = all.concat(page);
    if (page.length < PAGE_SIZE) return all;
  }
}

function getBackupFolder_(props) {
  var id = props.getProperty('BACKUP_FOLDER_ID');
  if (id) return DriveApp.getFolderById(id);
  var existing = DriveApp.getFoldersByName(FOLDER_NAME);
  var folder = existing.hasNext() ? existing.next() : DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('BACKUP_FOLDER_ID', folder.getId());
  return folder;
}

function deleteOldBackups_(folder, keepDays, keepName) {
  var cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    var n = f.getName();
    if (n !== keepName && /^acnabin-backup-.*\.zip$/.test(n) && f.getDateCreated().getTime() < cutoff) {
      f.setTrashed(true);
    }
  }
}

function requireProp_(props, name) {
  var value = props.getProperty(name);
  if (!value) throw new Error('Missing Script Property: ' + name);
  return value.trim();
}

/** Run once: schedules runBackup every night around 2 AM (script time zone). */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runBackup').timeBased().everyDays(1).atHour(2).create();
  Logger.log('Daily backup scheduled for ~2 AM.');
}
