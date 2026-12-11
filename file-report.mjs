#!/usr/bin/env node
/**
 * file-report.mjs — Weekly unemployment work-search report (Vermont DOL form)
 *
 * Lists every application that turned Applied inside a date window, one block per
 * employer, in the order of the Vermont weekly-claim form fields. Read-only:
 * it never writes the tracker and never touches the state site.
 *
 * Sources:
 *   - applications.md          employer, position, notes (method hint), status
 *   - status-log.tsv           the date each row turned Applied (the tracker's
 *                              `date` column is the evaluation date, not this)
 *   - data/employer-contacts.tsv  phone + address cache, one row per company:
 *                              company\tphone\taddress\tsource\tchecked\tstatus
 *                              status: ok | partial | not-found. Maintained by
 *                              the `file` procedure in modes/_custom.md.
 *
 * Phone/address are never invented: a company with no cache row prints
 * "NOT FOUND — check manually" and is listed under `needsLookup` in --json.
 * The Result field is left to the filer; the tracker status is shown as a hint.
 *
 * Usage:
 *   node file-report.mjs                 most recent completed Sunday–Saturday week
 *   node file-report.mjs --from YYYY-MM-DD [--to YYYY-MM-DD]
 *   node file-report.mjs --json          machine-readable (adds needsLookup)
 */
import assert from 'assert';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { isMainModule } from './lib/is-main-module.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { loadCanonicalStates, normalizeCompany } from './tracker-utils.mjs';
import { parseTrackerRows, parseStatusLog, foldObservations } from './funnel-velocity.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const DAY_MS = 86400000;
const NOT_FOUND = 'NOT FOUND — check manually';

/** @param {Date} d @returns {string} YYYY-MM-DD (UTC) */
const iso = (d) => d.toISOString().slice(0, 10);

/** @param {string} s YYYY-MM-DD @returns {string} MM/DD/YYYY, the form's date style */
const usDate = (s) => `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}`;

/**
 * Resolve the filing window. Default: the most recently completed Sunday–Saturday
 * week (Vermont weekly claims cover the week that just ended).
 *
 * @param {{from?: string, to?: string}} opts - `--from` [`--to`] overrides the default.
 * @param {Date} today - Injected so tests do not depend on the clock.
 * @returns {{from: string, to: string}} Inclusive YYYY-MM-DD bounds.
 */
export function resolveWindow({ from, to }, today = new Date()) {
  if (from) return { from, to: to || iso(today) };
  // getUTCDay(): Sunday = 0. Days back to the last Saturday is 1 on Sunday ... 7 on Saturday.
  const lastSat = new Date(today.getTime() - ((today.getUTCDay() + 1) % 7 || 7) * DAY_MS);
  return { from: iso(new Date(lastSat.getTime() - 6 * DAY_MS)), to: iso(lastSat) };
}

const JOB_BOARDS = /linkedin|indeed|glassdoor|ziprecruiter|wellfound|instahyre|cutshort|naukri|internshala/i;

/**
 * Map tracker notes to the Vermont form's "Method of Contact" dropdown wording.
 * Applications through an employer's own ATS (Ashby, Greenhouse...) are
 * "Application Submitted on Employer Website/Kiosk"; a named job board is
 * "Online Job Board". With no channel in the notes it defaults to the employer
 * website — career-ops applies direct at the employer, never via an aggregator.
 * The channel is appended as a hint when the notes name it.
 *
 * @param {string} notes
 * @returns {string}
 */
export function methodFromNotes(notes) {
  const m = /applied via ([A-Za-z][\w .-]*?)(?=[.;,]|\s+(?:with|CV)\b|$)/i.exec(notes || '');
  const channel = m ? m[1].trim() : '';
  const method = JOB_BOARDS.test(channel) ? 'Online Job Board' : 'Application Submitted on Employer Website/Kiosk';
  return channel ? `${method} (${channel})` : method;
}

/**
 * Parse the employer-contacts cache.
 *
 * @param {string} content - TSV text; a leading `company\t…` header and `#` lines are skipped.
 * @returns {Map<string, {phone: string, address: string, source: string, status: string}>}
 *   Keyed by normalizeCompany(company).
 */
export function parseContacts(content) {
  const map = new Map();
  for (const line of String(content || '').replace(/\r/g, '').split('\n')) {
    if (!line.trim() || line.startsWith('#') || line.startsWith('company\t')) continue;
    const [company, phone = '', address = '', source = '', , status = 'ok'] = line.split('\t').map(c => c.trim());
    map.set(normalizeCompany(company), { phone, address, source, status });
  }
  return map;
}

/**
 * Build the report entries for a window.
 *
 * @param {{trackerContent: string, logContent: string, contactsContent: string, states: object[], from: string, to: string}} input
 * @returns {object[]} One entry per application first marked Applied in the window, oldest first.
 */
export function buildReport({ trackerContent, logContent, contactsContent, states, from, to }) {
  const rows = new Map(parseTrackerRows(trackerContent).map(r => [r.num, r]));
  const timelines = foldObservations(parseStatusLog(logContent, states).observations);
  const contacts = parseContacts(contactsContent);
  const entries = [];
  for (const [num, timeline] of timelines) {
    const applied = timeline.find(o => o.to === 'Applied' && o.date >= from && o.date <= to);
    const row = rows.get(num);
    if (!applied || !row) continue;
    const c = contacts.get(normalizeCompany(row.company));
    entries.push({
      num,
      employer: row.company,
      position: row.role,
      phone: c?.phone || NOT_FOUND,
      address: c?.address || NOT_FOUND,
      contactSource: c?.source || '',
      lookupStatus: c ? c.status : 'missing',
      date: applied.date,
      method: methodFromNotes(row.notes),
      trackerStatus: row.status,
    });
  }
  return entries.sort((a, b) => a.date.localeCompare(b.date) || a.num - b.num);
}

/**
 * Render entries as one text block per employer, in the form's field order.
 *
 * @param {object[]} entries - From buildReport().
 * @param {{from: string, to: string}} win
 * @returns {string}
 */
export function render(entries, win) {
  const out = [`Work search contacts ${usDate(win.from)} – ${usDate(win.to)}: ${entries.length}`, ''];
  entries.forEach((e, i) => {
    const flag = e.lookupStatus === 'partial' ? '  (partial lookup — verify)' : '';
    out.push(
      `${i + 1}/${entries.length}  ${e.employer}  (#${e.num})`,
      `  Position:        ${e.position}`,
      `  Phone:           ${e.phone}${flag}`,
      `  Address:         ${e.address}`,
      `  Date of Contact: ${usDate(e.date)}`,
      `  Method:          ${e.method}`,
      `  Result:          — you pick (tracker says: ${e.trackerStatus})`,
      '',
    );
  });
  return out.join('\n').trimEnd();
}

/** Smallest check that fails if the window, method or cache parsing breaks. */
function selftest() {
  const sun = new Date('2026-10-18T12:00:00Z'); // a Sunday
  assert.deepEqual(resolveWindow({}, sun), { from: '2026-10-11', to: '2026-10-17' });
  assert.deepEqual(resolveWindow({}, new Date('2026-10-24T12:00:00Z')), { from: '2026-10-11', to: '2026-10-17' }); // Saturday: week not over yet
  assert.deepEqual(resolveWindow({ from: '2026-10-12' }, sun), { from: '2026-10-12', to: '2026-10-18' });
  assert.equal(methodFromNotes('2026-10-12: Applied via Ashby. CV: x'), 'Application Submitted on Employer Website/Kiosk (Ashby)');
  assert.equal(methodFromNotes('Applied 2026-10-15 with tailored CV'), 'Application Submitted on Employer Website/Kiosk');
  assert.equal(methodFromNotes('Applied via LinkedIn.'), 'Online Job Board (LinkedIn)');
  assert.equal(parseContacts('company\tphone\n# c\nAcme Inc\t555\t1 Main St\turl\t2026-10-19\tpartial').get(normalizeCompany('Acme Inc')).status, 'partial');
  console.log('file-report selftest ok');
}

function main() {
  const args = process.argv.slice(2);
  validateFlags(args, ['--selftest', '--from', '--to', '--json', '--help', '-h'],
    'Usage: node file-report.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--json] [--selftest]',
    { valueFlags: ['--from', '--to'], requireOperand: true });
  if (args.includes('--selftest')) return selftest();
  const val = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args[i + 1]; };
  const win = resolveWindow({ from: val('--from'), to: val('--to') });

  const trackerPath = resolveTrackerPath(getCareerOpsRoot());
  if (!existsSync(trackerPath)) {
    console.error(`Tracker not found at ${trackerPath}. Run from the checkout that holds your data, or set CAREER_OPS_ROOT.`);
    process.exit(1);
  }
  const dataDir = dirname(trackerPath);
  const read = (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : '');

  const entries = buildReport({
    trackerContent: readFileSync(trackerPath, 'utf-8'),
    logContent: read(join(dataDir, 'status-log.tsv')),
    contactsContent: read(join(dataDir, 'employer-contacts.tsv')),
    states: loadCanonicalStates(join(CODE_ROOT, 'templates/states.yml')),
    ...win,
  });

  if (args.includes('--json')) {
    const needsLookup = [...new Set(entries.filter(e => e.lookupStatus === 'missing').map(e => e.employer))];
    console.log(JSON.stringify({ window: win, count: entries.length, needsLookup, entries }, null, 2));
  } else {
    console.log(render(entries, win));
  }
}

if (isMainModule(import.meta.url)) main();
