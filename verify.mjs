import fs from 'node:fs';
const spec = fs.readFileSync('dahl-keypool-BUILD.md', 'utf8');
const re = /^## [\d.]+ `([^`]+)`[\s\S]*?^```[a-z]*\r?\n([\s\S]*?)^```\s*$/gm;
let m, n = 0, bad = 0;
while ((m = re.exec(spec))) {
  const [, file, body] = m; n++;
  let actual = '';
  try { actual = fs.readFileSync(file, 'utf8'); } catch { console.log(`MISSING ${file}`); bad++; continue; }
  if (actual === body) { console.log(`same   ${file}`); continue; }
  bad++;
  console.log(`DIFF   ${file}  (${actual.length}b vs spec ${body.length}b)`);
  fs.writeFileSync(`${file}.spec`, body);
}
console.log(`\n${n} checked, ${bad} differ`);