// lib/cv-date-ranges.mjs — the CV date-range grammar, shared by every reader
// of CV dates (#9315).
//
// Previously this lived in ats-payload.mjs only, to count ranges per entry;
// verify-ats.mjs needed the same grammar to judge whether the formats are
// CONSISTENT across a CV, so it moved here rather than being duplicated. A
// date form one file accepts and the other misses would make the two tools
// disagree about the same document.
//
// One date range: an endpoint, a separator, an endpoint. Endpoint forms cover
// "June 2022", "Jun. 2022", "06/2022", "2022" and the open end ("Present").

/** One endpoint: month-name years, month/year numeric, bare year, or the
 *  open end ("present", "current", …). Matched case-insensitively.
 *  Longer/ambiguous forms come first so the regex engine never settles for
 *  the bare year inside "2018-06" or the month inside "June '18". */
const MONTH_STEM = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATE_POINT = `(?:${MONTH_STEM}\\s*,?\\s*\\d{4}`
  + `|${MONTH_STEM}\\s*'\\d{2}`
  + '|\\d{4}\\s*[-.]\\s*\\d{1,2}'
  + '|\\d{1,2}\\s*[/.]\\s*\\d{4}'
  + '|\\d{4}'
  + '|present|current|now|ongoing|date)';
const DATE_SEPARATOR = '\\s*(?:[-–—]{1,2}|\\bto\\b|\\buntil\\b|\\bthrough\\b)\\s*';

/** Non-overlapping date ranges in a text. A fresh RegExp per call: a
 *  module-level /g regex is stateful and shared state across callers bit
 *  ats-payload.mjs once already. */
export function findDateRanges(text) {
  if (typeof text !== 'string') return [];
  return text.match(new RegExp(`${DATE_POINT}${DATE_SEPARATOR}${DATE_POINT}`, 'gi')) ?? [];
}

/** Count of non-overlapping date ranges in a `dates` string. Kept as the
 *  ats-payload.mjs entry point; findDateRanges().length is the same number. */
export function countDateRanges(dates) {
  return findDateRanges(dates).length;
}

/**
 * Classify one date endpoint into a coarse format bucket. Buckets are what an
 * ATS parser must unify to compute a total-experience figure; two buckets in
 * one CV is the mixed-format risk (#9315).
 *
 *   month-year   "June 2022", "Jun. 2022", "June, 2022"
 *   month-yy     "June '22" (quoted two-digit year; parsed least reliably)
 *   numeric      "06/2022", "06.2022", "6/2022"
 *   year-month   "2018-06", "2018.06" (the ISO-ish form parsers mishandle)
 *   bare-year    "2022"
 *   word         "present", "current", "now", "ongoing", "date"
 *
 * The open end ("Present") is deliberately NOT a format: it is the absence of
 * an endpoint, not a formatting choice, so `Jan 2020 - Present` alongside
 * `Jun 2018 - Dec 2019` is one format in use, not two. Returns 'word' for it
 * so callers that want every endpoint classified still can.
 *
 * Returns the bucket name, or null when `point` is not a date endpoint (CJK
 * numerals, non-Latin month names and other scripts are out of this grammar's
 * scope and yield null, so they never contribute a format of their own).
 * @param {string} point
 * @returns {string|null}
 */
export function datePointFormat(point) {
  if (typeof point !== 'string') return null;
  const p = point.trim().toLowerCase();
  if (/^(?:present|current|now|ongoing|date)$/.test(p)) return 'word';
  if (/'\d{2}$/.test(p)) return 'month-yy';
  if (/^\d{4}\s*[-.]\s*\d{1,2}$/.test(p)) return 'year-month';
  if (/^\d{1,2}\s*[/.]\s*\d{4}$/.test(p)) return 'numeric';
  if (/\d{4}$/.test(p)) {
    // A four-digit year preceded by month letters: "June 2022" vs bare "2022".
    return /[a-z]/.test(p) ? 'month-year' : 'bare-year';
  }
  return null;
}

/**
 * Split a matched range into its two endpoints.
 *
 * A range can carry dashes INSIDE its endpoints ("2018-06 - 2019-12"), so the
 * first dash is not necessarily the separator. Each separator candidate is
 * tried and the first split whose both sides classify as date endpoints wins;
 * the first candidate is the fallback for forms outside the classifier. A
 * fresh regex per call: /g state would leak between calls.
 * @param {string} range
 * @returns {{left: string, right: string}|null}
 */
export function splitDateRange(range) {
  if (typeof range !== 'string') return null;
  const re = /\s*(?:[-–—]{1,2}|\bto\b|\buntil\b|\bthrough\b)\s*/gi;
  let fallback = null;
  let m;
  while ((m = re.exec(range)) !== null) {
    const left = range.slice(0, m.index).trim();
    const right = range.slice(m.index + m[0].length).trim();
    if (!fallback) fallback = { left, right };
    if (datePointFormat(left) !== null && datePointFormat(right) !== null) return { left, right };
  }
  return fallback;
}
