// イケメンカッパ通話アプリ(フロントエンド)
// 音声認識: Web Speech API (SpeechRecognition) / 音声合成: speechSynthesis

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

const state = {
  active: false,
  muted: false,
  busy: false, // 返答生成中 or 読み上げ中
  messages: [],
  character: null,
  recognition: null,
  listening: false,
  abort: null,
  speakQueue: 0,
  streamDone: true,
  timerId: null,
  startedAt: 0,
  voice: null,
};

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

init();

async function init() {
  // 同じSVGを複数置くとグラデーションIDが衝突するので、要素ごとにIDを変える
  document.querySelectorAll("[data-avatar]").forEach((el, i) => {
    el.innerHTML = AVATAR_SVG.replace(/id="(\w+)"/g, `id="$1-${i}"`).replace(/url\(#(\w+)\)/g, `url(#$1-${i})`);
  });
  try {
    state.character = await (await fetch("/api/character")).json();
    document.querySelectorAll("[data-name]").forEach((el) => (el.textContent = state.character.name));
    document.querySelectorAll("[data-title]").forEach((el) => (el.textContent = state.character.title));
  } catch {
    state.character = { name: "蒼河", greeting: "もしもし、蒼河だ。" };
  }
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

// ---------- 音声合成 ----------
function pickVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang?.replace("_", "-").startsWith("ja"));
  // 男性っぽい声を優先(環境により名前が異なる)
  const male = /otoya|ichiro|keita|hattori|takumi|daichi|naoki|male|男性/i;
  state.voice = voices.find((v) => male.test(v.name)) || voices[0] || null;
}

function speak(text) {
  const clean = text.replace(/[*#_`>~|]/g, "").trim();
  if (!clean) return;
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = "ja-JP";
  if (state.voice) u.voice = state.voice;
  // 男性の声がない環境でも少し低めの落ち着いた声に
  u.pitch = state.voice && /otoya|ichiro|keita|hattori|takumi|daichi|naoki|male|男性/i.test(state.voice.name) ? 0.95 : 0.7;
  u.rate = 1.05;
  state.speakQueue++;
  setSpeaking(true);
  const done = () => {
    state.speakQueue = Math.max(0, state.speakQueue - 1);
    if (state.speakQueue === 0) setSpeaking(false);
    maybeFinishTurn();
  };
  u.onend = done;
  u.onerror = done;
  speechSynthesis.speak(u);
}

function setSpeaking(on) {
  $("#ripple").classList.toggle("on", on);
}

// ---------- 音声認識 ----------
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
  if (!state.active) return;
  stopListening();
  speechSynthesis.cancel();
  state.speakQueue = 0;
  state.abort?.abort();

  $("#you").textContent = text;
  state.messages.push({ role: "user", content: text });
  state.busy = true;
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
          // 文の区切りごとに読み上げて、待ち時間を短くする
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
    if (reply.trim()) state.messages.push({ role: "assistant", content: reply.trim() });
  } catch (err) {
    if (controller.signal.aborted) return;
    state.messages.pop(); // 失敗した発話は履歴から外す
    setStatus("通話が不安定です");
    setCaption(`(${err.message || "エラー"})`);
  } finally {
    if (state.abort === controller) state.abort = null;
    state.streamDone = true;
    maybeFinishTurn();
  }
}

function maybeFinishTurn() {
  if (!state.active || !state.streamDone || state.speakQueue > 0) return;
  state.busy = false;
  if (state.muted) setStatus("ミュート中");
  else if (!SR) setStatus("文字で話しかけてください");
  startListening();
}

// ---------- 通話操作 ----------
async function startCall() {
  // iOS Safari 対策: ユーザー操作中に一度だけ音声合成を起動しておく
  speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  showScreen("call");
  state.active = true;
  state.muted = false;
  state.messages = [];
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

  const greeting = state.character.greeting;
  state.messages.push({ role: "assistant", content: greeting });
  state.busy = true;
  state.streamDone = true;
  setStatus("話しています");
  setCaption(greeting);
  speak(greeting);
}

function hangUp() {
  state.active = false;
  state.abort?.abort();
  stopListening();
  speechSynthesis.cancel();
  state.speakQueue = 0;
  clearInterval(state.timerId);
  setSpeaking(false);
  setStatus("通話終了");
  setTimeout(() => showScreen("idle"), 600);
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
