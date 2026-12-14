// date_parse.js - converts dates exactly as written in an email ("令和9年3月20日", "4 Feb 2027", "2027年3月1日までに")
// into YYYY-MM-DD with the project's tested parser (src/Parser.js). Ambiguous or relative dates return null.
// Reads JSON lines {id, text, received_at} on stdin, writes {id, value, asap}.
const readline = require('readline');
const path = require('path');
const { parseDateInfo, normalizeText } = require(path.join(__dirname, '..', 'src', 'Parser.js'));

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const e = JSON.parse(line);
  // Drop phrases around the date that the LLM may copy too ("までに", "納品希望").
  const text = normalizeText(e.text || '').replace(/(までに|までで|までにお願い.*|納品希望|頃)$/, '').trim();
  const r = parseDateInfo(text, e.received_at ? new Date(e.received_at) : undefined);
  process.stdout.write(JSON.stringify({ id: e.id, value: r.value, asap: r.asap }) + '\n');
});
