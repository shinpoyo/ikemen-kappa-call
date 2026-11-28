// public/lines.json から録音台本(docs/録音台本.md)を作ります。
// 使い方: npm run daihon
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const data = JSON.parse(readFileSync("public/lines.json", "utf8"));
const MANIFEST = "public/voices/generated.json";
const generated = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};
const EXTS = [".mp3", ".m4a", ".wav"];
const find = (audio) =>
  (/\.\w+$/.test(audio) ? [audio] : EXTS.map((e) => audio + e)).find((c) => existsSync(`public/${c}`));
const rows = [];
const add = (group, keywords, reply) => {
  const file = reply.audio && find(reply.audio);
  rows.push({ group, keywords, ...reply, status: !file ? "⬜" : generated[file] ? "🤖" : "🎙️" });
};

data.greeting.forEach((r) => add("第一声", "(電話がつながった時)", r));
data.lines.forEach((l) => l.replies.forEach((r) => add(l.id, l.keywords.join("、"), r)));
data.fallback.forEach((r) => add("相づち", "(どれにも当てはまらない時)", r));

const recorded = rows.filter((r) => r.status === "🎙️").length;
const synth = rows.filter((r) => r.status === "🤖").length;
const md = [
  "# 録音台本",
  "",
  `${data.name}のセリフ一覧です。録音したら \`public/\` 以下の「ファイル」の場所に、mp3 / m4a / wav のどれかで置いてください(例: \`voices/hello-1.m4a\`)。`,
  "音声がないセリフは、ブラウザの読み上げ音声で代わりに再生されます。",
  "",
  `🎙️ 自分で録音: ${recorded} / 🤖 合成音声: ${synth} / ⬜ まだ: ${rows.length - recorded - synth}(全 ${rows.length})`,
  "",
  "| | 場面 | 反応する言葉 | セリフ | ファイル |",
  "|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.status} | ${r.group} | ${r.keywords} | ${r.text} | \`${r.audio}\` |`),
  "",
  "このファイルは `npm run daihon` で作り直せます。",
  "",
].join("\n");
writeFileSync("docs/録音台本.md", md);
console.log(`docs/録音台本.md を作りました(録音 ${recorded} / 合成 ${synth} / 全 ${rows.length})`);
