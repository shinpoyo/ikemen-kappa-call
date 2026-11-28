// public/lines.json から録音台本(docs/録音台本.md)を作ります。
// 使い方: npm run daihon
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const data = JSON.parse(readFileSync("public/lines.json", "utf8"));
const rows = [];
const add = (group, keywords, reply) =>
  rows.push({ group, keywords, ...reply, done: reply.audio && existsSync(`public/${reply.audio}`) });

data.greeting.forEach((r) => add("第一声", "(電話がつながった時)", r));
data.lines.forEach((l) => l.replies.forEach((r) => add(l.id, l.keywords.join("、"), r)));
data.fallback.forEach((r) => add("相づち", "(どれにも当てはまらない時)", r));

const done = rows.filter((r) => r.done).length;
const md = [
  "# 録音台本",
  "",
  `${data.name}のセリフ一覧です。録音したら \`public/\` 以下の「ファイル」の場所に置いてください。`,
  "録音がないセリフは、ブラウザの読み上げ音声で代わりに再生されます。",
  "",
  `録音済み: ${done} / ${rows.length}`,
  "",
  "| | 場面 | 反応する言葉 | セリフ | ファイル |",
  "|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.done ? "✅" : "⬜"} | ${r.group} | ${r.keywords} | ${r.text} | \`${r.audio}\` |`),
  "",
  "このファイルは `npm run daihon` で作り直せます。",
  "",
].join("\n");
writeFileSync("docs/録音台本.md", md);
console.log(`docs/録音台本.md を作りました(録音済み ${done} / ${rows.length})`);
