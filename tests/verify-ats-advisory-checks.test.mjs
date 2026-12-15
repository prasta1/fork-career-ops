// tests/verify-ats-advisory-checks.test.mjs — the two advisory checks from
// #9315: date-format consistency and contact-line glyphs.
//
// Both checks report issues WITHOUT contributing to the 0-100 score, so every
// fixture here also pins the score-stability contract: an advisory finding
// never moves the number, and neither check alone can fail the isPass gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditAts, isPass, DEFAULT_MIN_SCORE } from '../verify-ats.mjs';
import { findDateRanges, datePointFormat, splitDateRange } from '../lib/cv-date-ranges.mjs';

// A clean single-column CV in the audit-ats-check-scope style. Dates are
// uniform "Mon YYYY"; the contact line is plain text.
const CLEAN = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>body{font-family:Arial}</style></head><body>
<h1>Jane Doe</h1><p><a href="mailto:jane@example.com">jane@example.com</a> Tel: +1 415 555 0100</p>
<div class="section"><div class="section-title">Work Experience</div>
<p>Staff Engineer, Acme Corp (Jan 2020 - Mar 2023). Built and operated the core payments platform, reducing incident rates and improving deployment cadence across multiple engineering teams.</p>
<p>Senior Engineer, Globex (Jun 2018 - Dec 2019). Shipped the observability stack used by every product team.</p></div>
<div class="section"><div class="section-title">Education</div><p>B.S. Computer Science, State University, Sep 2014 - May 2018. Graduated with honors.</p></div>
<div class="section"><div class="section-title">Skills</div><p>Python, Kubernetes, Docker, PostgreSQL, distributed systems, CI/CD pipelines.</p></div>
</body></html>`;

const byId = (result) => Object.fromEntries(result.issues.map((i) => [i.id, i]));
const ids = (result) => result.issues.map((i) => i.id);

test('a uniform "Mon YYYY" CV trips neither advisory check and scores as before', () => {
  const result = auditAts(CLEAN);
  assert.equal(ids(result).includes('date-format-consistency'), false);
  assert.equal(ids(result).includes('contact-glyphs'), false);
  // 95 is what upstream/main scores this structure (no bonus headings, no
  // phone-missing info): the advisory checks must not move that number.
  assert.equal(result.score, 95);
});

test('mixed date formats across entries are flagged, naming the formats seen', () => {
  const mixed = CLEAN
    .replace('Jun 2018 - Dec 2019', '2018-06 - 2019-12')
    .replace('Sep 2014 - May 2018', '2014 - 2018');
  const result = byId(auditAts(mixed));
  const issue = result['date-format-consistency'];
  assert.ok(issue, 'mixed formats must be flagged');
  assert.equal(issue.severity, 'warning');
  assert.match(issue.message, /month-year/);
  assert.match(issue.message, /year-month/);
  assert.match(issue.message, /bare-year/);
  // The recommendation and the reliability claim stay attached.
  assert.match(issue.message, /Mon YYYY/);
});

test("the quoted two-digit year form is a third format bucket", () => {
  const quoted = CLEAN.replace('Jun 2018 - Dec 2019', "June '18 - Dec '19");
  const result = byId(auditAts(quoted));
  assert.match(result['date-format-consistency'].message, /month-yy/);
});

test('bare-year ranges only are valid and not flagged', () => {
  const bare = CLEAN
    .replace('Jan 2020 - Mar 2023', '2020 - 2023')
    .replace('Jun 2018 - Dec 2019', '2018 - 2019')
    .replace('Sep 2014 - May 2018', '2014 - 2018');
  const result = auditAts(bare);
  assert.equal(ids(result).includes('date-format-consistency'), false);
});

test('an open "Present" endpoint shares the word bucket and does not force a warning', () => {
  const openEnded = CLEAN.replace('Jan 2020 - Mar 2023', 'Jan 2020 - Present');
  const result = auditAts(openEnded);
  assert.equal(ids(result).includes('date-format-consistency'), false);
});

test('CJK and Arabic-Indic dates are outside the grammar and never flagged', () => {
  const ja = CLEAN.replace('Jan 2020 - Mar 2023', '2020年1月 - 2023年3月');
  assert.equal(ids(auditAts(ja)).includes('date-format-consistency'), false);
  const ar = CLEAN.replace('Jan 2020 - Mar 2023', '٢٠٢٠ - ٢٠٢٣');
  assert.equal(ids(auditAts(ar)).includes('date-format-consistency'), false);
});

test('an advisory finding alone never fails the gate and never moves the score', () => {
  const mixed = CLEAN.replace('Jun 2018 - Dec 2019', '2018-06 - 2019-12');
  const result = auditAts(mixed);
  assert.equal(result.score, 95, 'a warning must not move the structural score');
  assert.ok(isPass(result, DEFAULT_MIN_SCORE), 'warning-only CV passes the default gate');
  assert.ok(ids(result).includes('date-format-consistency'));
});

test('a phone glyph in the contact line is flagged; the same glyph outside the contact line is not', () => {
  const glyph = CLEAN.replace('Tel: +1 415 555 0100', '☎ +1 415 555 0100');
  const result = byId(auditAts(glyph));
  const issue = result['contact-glyphs'];
  assert.ok(issue, 'a contact-line glyph must be flagged');
  assert.equal(issue.severity, 'warning');
  assert.match(issue.message, /☎/);
  assert.match(issue.message, /plain text/);

  // Same glyph, but in a hobbies paragraph far from the contact anchor:
  // nobody's parse risk, so no finding.
  const hobby = CLEAN.replace(
    '<p>Python, Kubernetes, Docker, PostgreSQL, distributed systems, CI/CD pipelines.</p>',
    '<p>Python, Kubernetes, Docker, PostgreSQL, distributed systems, CI/CD pipelines.</p><p>Hobbies: hiking, ☕, stargazing.</p>',
  );
  assert.equal(ids(auditAts(hobby)).includes('contact-glyphs'), false);
});

test('an emoji in the contact line is flagged', () => {
  const emoji = CLEAN.replace('Tel: +1 415 555 0100', '📞 +1 415 555 0100');
  assert.ok(ids(auditAts(emoji)).includes('contact-glyphs'));
});

test('accented Latin, CJK, Arabic and Cyrillic near the contact line never trip the glyph check', () => {
  const scripts = CLEAN
    .replace('Jane Doe', 'José García, 田中太郎, محمد, Иван Петров')
    .replace('Tel: +1 415 555 0100', 'Teléfono: +1 415 555 0100 · 東京オフィス · +49 30 000 000')
    .replace('State University', 'Université de Paris, München Üniversitesi');
  const result = auditAts(scripts);
  assert.equal(ids(result).includes('contact-glyphs'), false, JSON.stringify(result.issues));
  assert.equal(ids(result).includes('date-format-consistency'), false);
});

test('a CV with no reachable contact anchor skips the glyph scan entirely', () => {
  const noContact = CLEAN.replace(/<p><a href[^]*?0100<\/p>/, '<p>nowhere</p>');
  const result = auditAts(noContact);
  assert.equal(ids(result).includes('contact-glyphs'), false);
  // The email-missing critical still fires; the advisory check adds nothing.
  assert.ok(ids(result).includes('email-missing'));
});

// ── The shared grammar itself ────────────────────────────────────────

test('datePointFormat buckets the forms the check names', () => {
  assert.equal(datePointFormat('Jan 2020'), 'month-year');
  assert.equal(datePointFormat('June, 2022'), 'month-year');
  assert.equal(datePointFormat('Jun. 2022'), 'month-year');
  assert.equal(datePointFormat('06/2022'), 'numeric');
  assert.equal(datePointFormat('06.2022'), 'numeric');
  assert.equal(datePointFormat('2018-06'), 'year-month');
  assert.equal(datePointFormat('2018.06'), 'year-month');
  assert.equal(datePointFormat("Jan '19"), 'month-yy');
  assert.equal(datePointFormat('2019'), 'bare-year');
  assert.equal(datePointFormat('Present'), 'word');
  assert.equal(datePointFormat('ongoing'), 'word');
  assert.equal(datePointFormat('2020年1月'), null, 'CJK numerals are outside the grammar');
  assert.equal(datePointFormat('٢٠١٩'), null, 'Arabic-Indic digits are outside the grammar');
});

test('findDateRanges matches the forms ats-payload.mjs always accepted', () => {
  // Same fixtures ats-payload.mjs's self-test has pinned since the grammar
  // existed — the move to lib/ must not change what it matches.
  assert.equal(findDateRanges('June 2022 - Present').length, 1);
  assert.equal(findDateRanges('06/2018 - 09/2020').length, 1);
  assert.equal(findDateRanges('2016 - 2019, 2021 - Present').length, 2);
  assert.equal(findDateRanges('Jan 2016 to Dec 2018 and Mar 2021 until Present').length, 2);
  assert.equal(findDateRanges('2019年 - 現在').length, 0);
  // The ISO-ish form the original grammar missed (#9315's own example).
  assert.equal(findDateRanges('2018-06 - 2019-12').length, 1);
  assert.equal(findDateRanges("June '18 - Dec '19").length, 1);
});

test('splitDateRange splits on dashes and separator words', () => {
  assert.deepEqual(splitDateRange('Jan 2020 - Mar 2023'), { left: 'Jan 2020', right: 'Mar 2023' });
  assert.deepEqual(splitDateRange('2016 to 2019'), { left: '2016', right: '2019' });
  assert.deepEqual(splitDateRange('Jun 2018 until Present'), { left: 'Jun 2018', right: 'Present' });
});

test('each issue carries an id and a valid scope', () => {
  const mixed = CLEAN.replace('Jun 2018 - Dec 2019', '2018-06 - 2019-12')
    .replace('Tel: +1 415 555 0100', '☎ +1 415 555 0100');
  for (const issue of auditAts(mixed).issues) {
    assert.ok(issue.id, `an issue has no id: ${issue.message}`);
    assert.ok(['structural', 'content'].includes(issue.scope), `${issue.id}: scope is ${JSON.stringify(issue.scope)}`);
  }
});
