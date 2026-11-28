// イケメンカッパ通話アプリ(フロントエンド)
// 返答は基本的に録音セリフ(public/lines.json)。想定外の話題だけ AI(/api/chat)に任せる。
// 音声認識: Web Speech API (SpeechRecognition) / 録音がないセリフ: speechSynthesis で代読

const $ = (sel) => document.querySelector(sel);

const AVATAR_SVG = `
<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="イケメンカッパ">
  <defs>
    <radialGradient id="skin" cx="50%" cy="40%" r="60%">
      <stop offset="0%" stop-color="#8fe3b8"/><stop offset="100%" stop-color="#3fae84"/>
    </radialGradient>
    <linearGradient id="hair" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1d5f63"/><stop offset="100%" stop-color="#0e3a40"/>
    </linearGradient>
    <radialGradient id="dish" cx="40%" cy="35%" r="70%">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#bfe8f2"/>
    </radialGradient>
  </defs>
  <ellipse cx="100" cy="190" rx="70" ry="30" fill="#2b8a6a"/>
  <rect x="86" y="140" width="28" height="30" rx="10" fill="#3fae84"/>
  <ellipse cx="100" cy="105" rx="52" ry="58" fill="url(#skin)"/>
  <path d="M46 92 C40 50 70 30 100 32 C135 30 162 52 154 96 C146 74 132 64 118 62 C122 74 112 84 96 88 C102 76 98 68 92 64 C76 70 62 80 46 92 Z" fill="url(#hair)"/>
  <ellipse cx="100" cy="38" rx="38" ry="11" fill="url(#dish)" stroke="#9fd3df" stroke-width="2"/>
  <ellipse cx="88" cy="35" rx="10" ry="3" fill="#fff" opacity=".9"/>
  <path d="M66 104 Q78 96 90 103" stroke="#123" stroke-width="3" fill="none" stroke-linecap="round"/>
  <path d="M110 103 Q122 96 134 104" stroke="#123" stroke-width="3" fill="none" stroke-linecap="round"/>
  <path d="M70 112 Q79 107 88 112 Q79 117 70 112 Z" fill="#0d2b2e"/>
  <path d="M112 112 Q121 107 130 112 Q121 117 112 112 Z" fill="#0d2b2e"/>
  <circle cx="81" cy="111" r="1.6" fill="#fff"/><circle cx="123" cy="111" r="1.6" fill="#fff"/>
  <path d="M100 116 L97 128 L102 128" stroke="#2c8a66" stroke-width="2" fill="none" stroke-linecap="round"/>
  <path d="M88 140 Q100 147 114 139" stroke="#1d5a45" stroke-width="3" fill="none" stroke-linecap="round"/>
  <ellipse cx="70" cy="128" rx="7" ry="4" fill="#ff9aa8" opacity=".35"/>
  <ellipse cx="130" cy="128" rx="7" ry="4" fill="#ff9aa8" opacity=".35"/>
</svg>`;

const MALE_VOICE = /otoya|ichiro|keita|hattori|takumi|daichi|naoki|male|男性/i;

const state = {
  active: false,
  muted: false,
  busy: false, // 返答中(再生中・AI生成中)
  messages: [], // AI に渡す会話履歴
  lines: null,
  aiCount: 0,
  fallbackIndex: 0,
  recognition: null,
  listening: false,
  abort: null,
  speakQueue: 0,
  streamDone: true,
  hangupAfterSpeak: false,
  timerId: null,
  startedAt: 0,
  voice: null,
  player: new Audio(),
  audioUrls: new Map(), // セリフの audio → 実際に見つかったファイル(無ければ null)
};

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

init();

async function init() {
  // 同じSVGを複数置くとグラデーションIDが衝突するので、要素ごとにIDを変える
  document.querySelectorAll("[data-avatar]").forEach((el, i) => {
    el.innerHTML = AVATAR_SVG.replace(/id="(\w+)"/g, `id="$1-${i}"`).replace(/url\(#(\w+)\)/g, `url(#$1-${i})`);
  });
  try {
    state.lines = await (await fetch("lines.json", { cache: "no-cache" })).json();
  } catch {
    state.lines = { name: "蒼河", greeting: [{ text: "もしもし、蒼河だ。" }], lines: [], fallback: [{ text: "もう一度言ってくれるかい?" }] };
  }
  for (const line of state.lines.lines) line._keys = line.keywords.map(normalize);
  document.querySelectorAll("[data-name]").forEach((el) => (el.textContent = state.lines.name));
  document.querySelectorAll("[data-title]").forEach((el) => (el.textContent = state.lines.title || ""));

  if (!SR) $("#support-warning").hidden = false;
  pickVoice();
  speechSynthesis.addEventListener?.("voiceschanged", pickVoice);

  $("#btn-call").addEventListener("click", startCall);
  $("#btn-hangup").addEventListener("click", hangUp);
  $("#btn-mute").addEventListener("click", toggleMute);
  $("#btn-text").addEventListener("click", () => {
    $("#text-form").classList.toggle("show");
    $("#text-input").focus();
  });
  $("#text-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("#text-input").value.trim();
    if (!text) return;
    $("#text-input").value = "";
    userSaid(text);
  });
}

// ---------- セリフ選び ----------
// カタカナ→ひらがな、全角半角・空白・記号をそろえて比較する
function normalize(s) {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s、。,.!?!?ー〜~]/g, "");
}

function findLine(text) {
  const t = normalize(text);
  return state.lines.lines.find((line) => line._keys.some((k) => k && t.includes(k)));
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function nextFallback() {
  const list = state.lines.fallback;
  return list[state.fallbackIndex++ % list.length];
}

// ---------- 再生 ----------
// 拡張子なしの audio(例: "voices/hello-1")は mp3 → m4a → wav の順に探す
const AUDIO_EXTS = [".mp3", ".m4a", ".wav"];

async function resolveAudio(audio) {
  if (!audio) return null;
  if (state.audioUrls.has(audio)) return state.audioUrls.get(audio);
  const candidates = /\.\w+$/.test(audio) ? [audio] : AUDIO_EXTS.map((e) => audio + e);
  let found = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: "HEAD" });
      if (res.ok) {
        found = url;
        break;
      }
    } catch {}
  }
  state.audioUrls.set(audio, found);
  return found;
}

// 録音ファイルを再生。無い・再生できない場合は読み上げ音声で代用する
async function say(reply) {
  setCaption(reply.text);
  setStatus("話しています");
  state.messages.push({ role: "assistant", content: reply.text });

  state.speakQueue++;
  setSpeaking(true);
  const url = await resolveAudio(reply.audio);
  if (!state.active) return;
  const player = state.player;
  let finished = false;
  const done = (failed) => {
    if (finished) return;
    finished = true;
    player.onended = player.onerror = null;
    if (failed) {
      state.audioUrls.set(reply.audio, null);
      speak(reply.text); // 先に代わりを積んでから終了処理
    }
    finishOne();
  };
  if (!url) return done(true);
  player.onended = () => done(false);
  player.onerror = () => done(true);
  player.src = url;
  player.play().catch(() => done(true));
}

function pickVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang?.replace("_", "-").startsWith("ja"));
  state.voice = voices.find((v) => MALE_VOICE.test(v.name)) || voices[0] || null;
}

function speak(text) {
  const clean = text.replace(/[*#_`>~|]/g, "").trim();
  if (!clean) return;
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = "ja-JP";
  if (state.voice) u.voice = state.voice;
  // 男性の声がない環境でも少し低めの落ち着いた声に
  u.pitch = state.voice && MALE_VOICE.test(state.voice.name) ? 0.95 : 0.7;
  u.rate = 1.05;
  state.speakQueue++;
  setSpeaking(true);
  let finished = false;
  u.onend = u.onerror = () => {
    if (finished) return;
    finished = true;
    finishOne();
  };
  speechSynthesis.speak(u);
}

function finishOne() {
  state.speakQueue = Math.max(0, state.speakQueue - 1);
  if (state.speakQueue === 0) setSpeaking(false);
  maybeFinishTurn();
}

function stopAllAudio() {
  speechSynthesis.cancel();
  state.player.onended = state.player.onerror = null;
  state.player.pause();
  state.speakQueue = 0;
  setSpeaking(false);
}

function setSpeaking(on) {
  $("#ripple").classList.toggle("on", on);
}

// ---------- 音声認識(ブラウザ内で処理、サーバー通信なし) ----------
function startListening() {
  if (!SR || !state.active || state.muted || state.busy || state.listening) return;
  const rec = new SR();
  rec.lang = "ja-JP";
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = "";
  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    $("#you").textContent = finalText + interim;
  };
  rec.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      setStatus("マイクが使えません。文字で話しかけてください");
      $("#text-form").classList.add("show");
      state.muted = true;
    }
  };
  rec.onend = () => {
    state.listening = false;
    state.recognition = null;
    if (rec.aborted) return;
    if (finalText.trim()) userSaid(finalText.trim());
    else setTimeout(startListening, 200); // 無音で終わったら聞き直す
  };
  try {
    rec.start();
    state.recognition = rec;
    state.listening = true;
    setStatus("聞いています…");
  } catch {
    state.listening = false;
  }
}

function stopListening() {
  try {
    if (state.recognition) state.recognition.aborted = true;
    state.recognition?.abort();
  } catch {}
  state.recognition = null;
  state.listening = false;
}

// ---------- 会話 ----------
async function userSaid(text) {
  if (!state.active || state.hangupAfterSpeak) return;
  stopListening();
  stopAllAudio();
  state.abort?.abort();

  $("#you").textContent = text;
  state.messages.push({ role: "user", content: text });
  state.busy = true;

  // 1. キーワードに合う録音セリフがあればそれを返す
  const line = findLine(text);
  if (line) {
    if (line.hangup) state.hangupAfterSpeak = true;
    state.streamDone = true;
    return say(pick(line.replies));
  }

  // 2. 想定外の話題は、許可されていれば AI に任せる
  const ai = state.lines.ai || {};
  if (ai.enabled && state.aiCount < (ai.maxPerCall ?? 5)) {
    state.aiCount++;
    const ok = await askAI();
    if (ok || !state.active) return;
  }

  // 3. それ以外は相づちの録音セリフ
  state.streamDone = true;
  say(nextFallback());
}

// AI に返答を作ってもらい、文ごとに読み上げる。失敗したら false
async function askAI() {
  state.streamDone = false;
  setStatus("考え中…");
  setCaption("");
  const controller = new AbortController();
  state.abort = controller;
  let reply = "";
  let pending = "";
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: state.messages }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const ev = /^event: (.+)$/m.exec(chunk)?.[1];
        const data = JSON.parse(/^data: (.+)$/m.exec(chunk)?.[1] || "{}");
        if (ev === "delta") {
          reply += data.text;
          pending += data.text;
          setStatus("話しています");
          setCaption(reply);
          const m = pending.match(/^[\s\S]*[。!?!?\n]/);
          if (m) {
            speak(m[0]);
            pending = pending.slice(m[0].length);
          }
        } else if (ev === "error") {
          throw new Error(data.message);
        }
      }
    }
    if (pending.trim()) speak(pending);
    if (!reply.trim()) throw new Error("empty");
    state.messages.push({ role: "assistant", content: reply.trim() });
    return true;
  } catch (err) {
    if (!controller.signal.aborted) console.warn("AI 応答に失敗したので録音セリフで返します:", err.message);
    return reply.trim() !== "" && !controller.signal.aborted;
  } finally {
    if (state.abort === controller) state.abort = null;
    state.streamDone = true;
    // 失敗時は呼び出し元が録音セリフで返すので、ここでは聞き取りに戻さない
    if (reply.trim()) maybeFinishTurn();
  }
}

function maybeFinishTurn() {
  if (!state.active || !state.streamDone || state.speakQueue > 0) return;
  if (state.hangupAfterSpeak) return hangUp();
  state.busy = false;
  if (state.muted) setStatus("ミュート中");
  else if (!SR) setStatus("文字で話しかけてください");
  startListening();
}

// ---------- 通話操作 ----------
async function startCall() {
  // iOS Safari 対策: ユーザー操作中に一度だけ音声合成と音声再生を起動しておく
  speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  state.player.src = silentWav();
  state.player.play().catch(() => {});

  showScreen("call");
  Object.assign(state, { active: true, muted: false, messages: [], aiCount: 0, speakQueue: 0, hangupAfterSpeak: false });
  $("#btn-mute").classList.remove("on");
  $("#you").textContent = "";
  setCaption("");
  if (!SR) $("#text-form").classList.add("show");

  setStatus("呼び出し中…");
  $("#timer").textContent = "";
  await ring(2);
  if (!state.active) return;

  state.startedAt = Date.now();
  tickTimer();
  state.timerId = setInterval(tickTimer, 1000);

  state.busy = true;
  state.streamDone = true;
  say(pick(state.lines.greeting));
}

function hangUp() {
  state.active = false;
  state.hangupAfterSpeak = false;
  state.abort?.abort();
  stopListening();
  stopAllAudio();
  clearInterval(state.timerId);
  setStatus("通話終了");
  setTimeout(() => showScreen("idle"), 800);
}

function toggleMute() {
  state.muted = !state.muted;
  $("#btn-mute").classList.toggle("on", state.muted);
  if (state.muted) {
    stopListening();
    if (!state.busy) setStatus("ミュート中");
  } else {
    startListening();
  }
}

// ---------- UI ヘルパー ----------
function showScreen(name) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(`#screen-${name}`).classList.add("active");
}
function setStatus(t) {
  $("#call-status").textContent = t;
}
function setCaption(t) {
  $("#caption").textContent = t;
}
function tickTimer() {
  const s = Math.floor((Date.now() - state.startedAt) / 1000);
  $("#timer").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// 0.1秒の無音 WAV(iOS で音声再生を許可させるため)
function silentWav() {
  const n = 800;
  const b = new Uint8Array(44 + n).fill(128);
  const v = new DataView(b.buffer);
  const str = (o, s) => [...s].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n, true); str(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, "data"); v.setUint32(40, n, true);
  return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
}

// 呼び出し音(WebAudio で生成)
async function ring(times) {
  let ctx;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
  } catch {
    return new Promise((r) => setTimeout(r, 1500));
  }
  for (let i = 0; i < times && state.active; i++) {
    const t = ctx.currentTime;
    for (const [start, end] of [[0, 0.4], [0.6, 1.0]]) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 400;
      gain.gain.setValueAtTime(0.0001, t + start);
      gain.gain.exponentialRampToValueAtTime(0.15, t + start + 0.02);
      gain.gain.setValueAtTime(0.15, t + end - 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + end);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t + start);
      osc.stop(t + end);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  ctx.close();
}
