// Style-Bert-VITS2 の API サーバーを使って、まだ録音のないセリフを一括で音声にします。
// 自分で録音したファイルは上書きしません。
//
// 使い方(Style-Bert-VITS2 側で server_fastapi.py を起動しておく):
//   npm run voices -- --model あなたのモデル名
//
// オプション:
//   --url URL          API サーバーの URL(既定: http://127.0.0.1:5000)
//   --model 名前       使うモデル名(model_assets 内のフォルダ名)。省略時は最初のモデル
//   --style 名前       スタイル名(既定: Neutral)
//   --style-weight 数  スタイルの強さ(既定: 1)
//   --length 数        話す速さ。1より大きいとゆっくり(既定: 1)
//   --only id,id       指定したセリフだけ作る(lines.json の id か、greeting / fallback)
//   --force            このスクリプトで作った音声を作り直す(自分の録音は上書きしない)
//   --kappa            少し低く・川辺の残響をつけたカッパ風の声に加工する(ffmpeg が必要)
//   --dry-run          作る予定のセリフを表示するだけ
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const EXTS = [".mp3", ".m4a", ".wav"];
const MANIFEST = "public/voices/generated.json";

const args = parseArgs(process.argv.slice(2));
const baseUrl = (args.url || "http://127.0.0.1:5000").replace(/\/$/, "");
const only = args.only ? new Set(String(args.only).split(",")) : null;

const data = JSON.parse(readFileSync("public/lines.json", "utf8"));
const generated = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};

// セリフを集める
const items = [];
data.greeting.forEach((r) => items.push({ group: "greeting", ...r }));
data.lines.forEach((l) => l.replies.forEach((r) => items.push({ group: l.id, ...r })));
data.fallback.forEach((r) => items.push({ group: "fallback", ...r }));

const hasFfmpeg = commandExists("ffmpeg");
if (args.kappa && !hasFfmpeg) fail("--kappa には ffmpeg が必要です。https://ffmpeg.org/ からインストールしてください。");

const todo = [];
for (const item of items) {
  if (!item.audio) continue;
  if (only && !only.has(item.group)) continue;
  const existing = findExisting(item.audio);
  if (existing && !(args.force && generated[existing])) continue; // 自分の録音・作成済みは飛ばす
  todo.push({ ...item, existing });
}

if (!todo.length) {
  console.log("作る必要のあるセリフはありません(すべて録音または作成済みです)。");
  process.exit(0);
}
console.log(`${todo.length} 件のセリフを音声にします。`);
if (args["dry-run"]) {
  todo.forEach((t) => console.log(`- ${t.audio}: ${t.text}`));
  process.exit(0);
}

await checkServer();

const work = mkdtempSync(path.join(tmpdir(), "kappa-voices-"));
let ok = 0;
try {
  for (const [i, item] of todo.entries()) {
    process.stdout.write(`[${i + 1}/${todo.length}] ${item.audio} … `);
    try {
      const wav = await synthesize(item.text);
      if (item.existing) rmSync(path.join("public", item.existing));
      const outRel = hasFfmpeg ? `${stripExt(item.audio)}.mp3` : `${stripExt(item.audio)}.wav`;
      const out = path.join("public", outRel);
      if (hasFfmpeg) {
        const src = path.join(work, "in.wav");
        writeFileSync(src, wav);
        const filters = args.kappa ? kappaFilter(wav.readUInt32LE(24)) : "anull";
        execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-af", filters, "-codec:a", "libmp3lame", "-q:a", "3", out]);
      } else {
        writeFileSync(out, wav);
      }
      generated[outRel] = { text: item.text, model: args.model || null, style: args.style || "Neutral", kappa: !!args.kappa };
      ok++;
      console.log("OK");
    } catch (err) {
      console.log(`失敗: ${err.message}`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
  writeFileSync(MANIFEST, JSON.stringify(generated, null, 2) + "\n");
}
console.log(`完了: ${ok} / ${todo.length} 件。npm run daihon で録音台本も更新できます。`);

// ---------- 関数 ----------
async function synthesize(text) {
  const q = new URLSearchParams({ text, language: "JP", style: args.style || "Neutral" });
  if (args.model) q.set("model_name", args.model);
  if (args["style-weight"]) q.set("style_weight", args["style-weight"]);
  if (args.length) q.set("length", args.length);
  const res = await fetch(`${baseUrl}/voice?${q}`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.toString("ascii", 0, 4) !== "RIFF") throw new Error("WAV 以外が返ってきました");
  return buf;
}

async function checkServer() {
  try {
    const res = await fetch(`${baseUrl}/models/info`);
    const info = await res.json();
    const names = Object.values(info).map((m) => path.basename(path.dirname(m.model_path || "")));
    console.log(`Style-Bert-VITS2 に接続しました。モデル: ${names.join(", ") || "(なし)"}`);
    if (args.model && names.length && !names.includes(args.model)) {
      fail(`モデル「${args.model}」が見つかりません。--model には上のいずれかを指定してください。`);
    }
  } catch (err) {
    if (err.code === "EXIT") throw err;
    fail(`${baseUrl} に接続できません。Style-Bert-VITS2 で server_fastapi.py を起動しているか確認してください。`);
  }
}

// 少し低くして、川辺のような短い残響をつける
function kappaFilter(sampleRate) {
  const pitch = 0.93;
  return [
    `asetrate=${Math.round(sampleRate * pitch)}`,
    `aresample=${sampleRate}`,
    `atempo=${(1 / pitch).toFixed(4)}`,
    "aecho=0.8:0.6:45|90:0.22|0.12",
    "highpass=f=70",
    "loudnorm=I=-16:TP=-1.5",
  ].join(",");
}

function findExisting(audio) {
  const candidates = /\.\w+$/.test(audio) ? [audio] : EXTS.map((e) => audio + e);
  return candidates.find((c) => existsSync(path.join("public", c))) || null;
}

function stripExt(p) {
  return p.replace(/\.\w+$/, "");
}

function commandExists(cmd) {
  try {
    execFileSync(cmd, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else out[key] = argv[++i];
  }
  return out;
}

function fail(msg) {
  console.error(msg);
  const e = new Error(msg);
  e.code = "EXIT";
  process.exit(1);
}
