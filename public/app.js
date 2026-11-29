// イケメンカッパ通話アプリ(フロントエンド)
// 返答は基本的に録音セリフ(public/lines.json)。想定外の話題だけ AI(/api/chat)に任せる。
// 音声認識: Web Speech API (SpeechRecognition) / 録音がないセリフ: speechSynthesis で代読

const $ = (sel) => document.querySelector(sel);

const EXPRESSIONS = ["normal", "happy", "shy", "gentle", "talking"];
const MEMORY_KEY = "ikemen-kappa-memory-v1";
const CHAT_KEY = "ikemen-kappa-chat-v1";

const MALE_VOICE = /otoya|ichiro|keita|hattori|takumi|daichi|naoki|male|男性/i;

const state = {
  active: false,
  muted: false,
  busy: false, // 返答中(再生中・AI生成中)
  messages: [], // AI に渡す会話履歴
  memory: "", // 前回までの通話の記憶(localStorage)
  lines: null,
  aiCount: 0,
  fallbackIndex: 0,
  recognition: null,
  listening: false,
  abort: null,
  speakQueue: 0,
  audioGen: 0, // 再生キャンセル検知用の世代番号
  streamDone: true,
  hangupAfterSpeak: false,
  timerId: null,
  exprTimerId: null,
  startedAt: 0,
  voice: null,
  player: new Audio(),
  audioUrls: new Map(), // セリフの audio → 実際に見つかったファイル(無ければ null)
  chatMessages: [], // チャット履歴({ role, content, expr, time })
  chatBusy: false,
  chatAiCount: 0,
  chatAbort: null,
};

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

init();

async function init() {
  // 表情差分を先読みして重ねておき、opacity で滑らかに切り替える
  const idleAvatar = $("#screen-idle [data-avatar]");
  if (idleAvatar) {
    idleAvatar.innerHTML = `<img src="images/normal.jpg" alt="蒼河" class="active" />`;
  }
  const callAvatar = $("#screen-call [data-avatar]");
  if (callAvatar) {
    callAvatar.innerHTML = EXPRESSIONS.map(
      (expr) =>
        `<img src="images/${expr}.jpg" alt="蒼河" data-expr="${expr}" class="${expr === "normal" ? "active" : ""}" />`,
    ).join("");
  }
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
  $("#btn-chat").addEventListener("click", openChat);
  $("#btn-chat-back").addEventListener("click", closeChat);
  $("#btn-chat-to-call").addEventListener("click", () => {
    state.chatAbort?.abort();
    startCall();
  });
  $("#btn-chat-clear").addEventListener("click", clearChat);
  $("#chat-chips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-chip]");
    if (chip) sendChat(chip.dataset.chip);
  });
  $("#chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("#chat-input").value.trim();
    if (!text) return;
    $("#chat-input").value = "";
    sendChat(text);
  });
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
async function say(reply, fallbackExpression) {
  setCaption(reply.text);
  setStatus("話しています");
  setExpression(reply.expression || fallbackExpression || guessExpression(reply.text));
  state.messages.push({ role: "assistant", content: reply.text });

  const gen = state.audioGen;
  state.speakQueue++;
  setSpeaking(true);
  const url = await resolveAudio(reply.audio);
  if (!state.active || gen !== state.audioGen) return;
  const player = state.player;
  let finished = false;
  const done = (failed) => {
    if (finished || gen !== state.audioGen) return;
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
  if (state.speakQueue === 0) {
    setSpeaking(false);
    scheduleNormalExpression();
  }
  maybeFinishTurn();
}

function stopAllAudio() {
  state.audioGen++;
  speechSynthesis.cancel();
  state.player.onended = state.player.onerror = null;
  state.player.pause();
  state.speakQueue = 0;
  setSpeaking(false);
}

function setSpeaking(on) {
  $("#ripple").classList.toggle("on", on);
}

// ---------- 表情 ----------
function setExpression(name) {
  clearTimeout(state.exprTimerId);
  state.exprTimerId = null;
  const expr = EXPRESSIONS.includes(name) ? name : "normal";
  document.querySelectorAll("#screen-call [data-avatar] img").forEach((img) => {
    img.classList.toggle("active", img.dataset.expr === expr);
  });
}

function scheduleNormalExpression(delay = 1200) {
  clearTimeout(state.exprTimerId);
  state.exprTimerId = setTimeout(() => {
    if (state.speakQueue === 0) setExpression("normal");
  }, delay);
}

// AI 返答など expression 未指定のテキストから自然な表情を推測する
function guessExpression(text) {
  if (/好き|愛し|照れ|秘密|熱く/.test(text)) return "shy";
  if (/ごめん|寂し|疲れ|無理|心配|大丈夫|おやすみ|休んで|冷やさ/.test(text)) return "gentle";
  if (/嬉しい|笑|ありがとう|きゅうり|元気|待ってた|きらめ/.test(text)) return "happy";
  return "talking";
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
    return say(pick(line.replies), line.expression);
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
      body: JSON.stringify({ messages: state.messages, memory: state.memory }),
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
          setExpression(guessExpression(reply));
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
  Object.assign(state, {
    active: true,
    muted: false,
    messages: [],
    memory: formatMemory(loadMemory()),
    aiCount: 0,
    speakQueue: 0,
    hangupAfterSpeak: false,
  });
  $("#btn-mute").classList.remove("on");
  $("#you").textContent = "";
  setCaption("");
  setExpression("normal");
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
  saveMemory();
  state.active = false;
  state.hangupAfterSpeak = false;
  state.abort?.abort();
  stopListening();
  stopAllAudio();
  clearInterval(state.timerId);
  setExpression("normal");
  setStatus("通話終了");
  setTimeout(() => showScreen("idle"), 800);
}

// ---------- 前回の通話の記憶(ブラウザの localStorage に保存) ----------
function loadMemory() {
  try {
    return JSON.parse(localStorage.getItem(MEMORY_KEY) || "null") || { calls: 0, lastMessages: [] };
  } catch {
    return { calls: 0, lastMessages: [] };
  }
}

function saveMemory() {
  if (!state.messages.some((m) => m.role === "user")) return;
  try {
    const prev = loadMemory();
    const lastMessages = state.messages.slice(-6).map((m) => ({
      role: m.role,
      content: String(m.content || "").slice(0, 120),
    }));
    localStorage.setItem(MEMORY_KEY, JSON.stringify({ calls: prev.calls + 1, lastMessages }));
  } catch {}
}

function formatMemory(mem) {
  if (!mem || !mem.calls || !mem.lastMessages?.length) return "";
  const lines = mem.lastMessages.map((m) => `${m.role === "user" ? "君" : "俺"}: ${m.content}`);
  return `これまで${mem.calls}回通話した。\n前回の会話の抜粋:\n${lines.join("\n")}`;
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

// ---------- チャットモード(LINE 風テキストトーク) ----------
function openChat() {
  state.chatMessages = loadChat();
  if (!state.chatMessages.length) {
    const greet = pick(state.lines.greeting);
    state.chatMessages.push({
      role: "assistant",
      content: greet.text,
      expr: greet.expression || "happy",
      time: nowTime(),
    });
    saveChat();
  }
  renderChat();
  const lastBot = [...state.chatMessages].reverse().find((m) => m.role === "assistant");
  setChatHeaderExpr(lastBot?.expr || "normal");
  $("#chat-status").textContent = "オンライン";
  showScreen("chat");
  scrollChatBottom();
}

function closeChat() {
  state.chatAbort?.abort();
  setChatBusy(false);
  showScreen("idle");
}

function clearChat() {
  state.chatAbort?.abort();
  setChatBusy(false);
  state.chatAiCount = 0;
  try {
    localStorage.removeItem(CHAT_KEY);
  } catch {}
  const greet = pick(state.lines.greeting);
  state.chatMessages = [
    { role: "assistant", content: greet.text, expr: greet.expression || "happy", time: nowTime() },
  ];
  saveChat();
  renderChat();
  setChatHeaderExpr(greet.expression || "happy");
  scrollChatBottom();
}

function renderChat() {
  const log = $("#chat-log");
  log.innerHTML = `<div class="chat-date"><span>今日</span></div>`;
  for (const msg of state.chatMessages) log.appendChild(createBubbleEl(msg));
}

function createBubbleEl(msg) {
  const row = document.createElement("div");
  row.className = `msg ${msg.role}`;
  if (msg.role === "assistant") {
    const img = document.createElement("img");
    const expr = EXPRESSIONS.includes(msg.expr) ? msg.expr : "normal";
    img.className = "msg-avatar";
    img.src = `images/${expr}.jpg`;
    img.alt = state.lines?.name || "蒼河";
    row.appendChild(img);

    const body = document.createElement("div");
    body.className = "msg-body";
    const nameEl = document.createElement("div");
    nameEl.className = "msg-name";
    nameEl.textContent = state.lines?.name || "蒼河";
    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";
    bubble.textContent = msg.content;
    body.appendChild(nameEl);
    body.appendChild(bubble);
    row.appendChild(body);
  } else {
    const bubble = document.createElement("div");
    bubble.className = "msg-bubble";
    bubble.textContent = msg.content;
    row.appendChild(bubble);
  }
  const meta = document.createElement("div");
  meta.className = "msg-meta";
  if (msg.role === "user") {
    const readEl = document.createElement("span");
    readEl.className = "msg-read";
    readEl.textContent = msg.read === false ? "" : "既読";
    meta.appendChild(readEl);
  }
  if (msg.time) {
    const time = document.createElement("span");
    time.className = "msg-time";
    time.textContent = msg.time;
    meta.appendChild(time);
  }
  row.appendChild(meta);
  return row;
}

function setChatHeaderExpr(expr) {
  const safe = EXPRESSIONS.includes(expr) ? expr : "normal";
  const el = $("#chat-header-avatar");
  if (el) el.src = `images/${safe}.jpg`;
}

function setChatBusy(busy) {
  state.chatBusy = busy;
  const btn = $("#chat-form button");
  if (btn) btn.disabled = busy;
  const status = $("#chat-status");
  if (status) status.textContent = busy ? "入力中…" : "オンライン";
}

function scrollChatBottom() {
  const log = $("#chat-log");
  if (log) log.scrollTop = log.scrollHeight;
}

function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function loadChat() {
  try {
    const list = JSON.parse(localStorage.getItem(CHAT_KEY) || "[]");
    return Array.isArray(list) ? list.slice(-60) : [];
  } catch {
    return [];
  }
}

function saveChat() {
  try {
    localStorage.setItem(CHAT_KEY, JSON.stringify(state.chatMessages.slice(-60)));
  } catch {}
}

async function sendChat(text) {
  if (state.chatBusy) return;
  const clean = text.trim();
  if (!clean) return;

  const userMsg = { role: "user", content: clean, time: nowTime(), read: false };
  state.chatMessages.push(userMsg);
  saveChat();
  const userRow = createBubbleEl(userMsg);
  $("#chat-log").appendChild(userRow);
  scrollChatBottom();

  setChatBusy(true);

  // 少し間を置いて「既読」をつける(LINE らしいテンポ)
  await new Promise((r) => setTimeout(r, 180));
  userMsg.read = true;
  const readEl = userRow.querySelector(".msg-read");
  if (readEl) readEl.textContent = "既読";
  saveChat();

  // 入力中インジケーターを表示
  const typingRow = document.createElement("div");
  typingRow.className = "msg assistant";
  typingRow.innerHTML = `<img class="msg-avatar" src="images/talking.jpg" alt="蒼河" /><div class="msg-body"><div class="msg-name">${state.lines?.name || "蒼河"}</div><div class="msg-bubble"><span class="typing-dots"><span></span><span></span><span></span></span></div></div>`;
  $("#chat-log").appendChild(typingRow);
  scrollChatBottom();

  const finishReply = (replyText, expr) => {
    typingRow.remove();
    const safeExpr = EXPRESSIONS.includes(expr) ? expr : guessExpression(replyText);
    const botMsg = { role: "assistant", content: replyText, expr: safeExpr, time: nowTime() };
    state.chatMessages.push(botMsg);
    saveChat();
    $("#chat-log").appendChild(createBubbleEl(botMsg));
    setChatHeaderExpr(safeExpr);
    scrollChatBottom();
    setChatBusy(false);
  };

  // 1. キーワードに合うセリフがあれば自然に少し間を置いて返す
  const line = findLine(clean);
  if (line) {
    const reply = pick(line.replies);
    await new Promise((r) => setTimeout(r, 260));
    return finishReply(reply.text, reply.expression || line.expression);
  }

  // 2. 想定外の話題は許可されていれば AI に任せる
  const ai = state.lines.ai || {};
  if (ai.enabled && state.chatAiCount < (ai.maxPerCall ?? 5)) {
    state.chatAiCount++;
    const aiResult = await askAIChat(typingRow);
    if (aiResult) {
      state.chatMessages.push(aiResult);
      saveChat();
      setChatHeaderExpr(aiResult.expr);
      setChatBusy(false);
      return;
    }
  }

  // 3. それ以外は相づちセリフ
  const fb = nextFallback();
  await new Promise((r) => setTimeout(r, 220));
  finishReply(fb.text, fb.expression);
}

async function askAIChat(typingRow) {
  const controller = new AbortController();
  state.chatAbort = controller;
  let reply = "";
  let bubbleEl = null;
  let avatarEl = null;
  try {
    const apiMessages = state.chatMessages.slice(-20).map((m) => ({ role: m.role, content: m.content }));
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: apiMessages, memory: formatMemory(loadMemory()) }),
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
          const expr = guessExpression(reply);
          if (!bubbleEl) {
            typingRow.innerHTML = "";
            avatarEl = document.createElement("img");
            avatarEl.className = "msg-avatar";
            avatarEl.alt = state.lines?.name || "蒼河";
            const body = document.createElement("div");
            body.className = "msg-body";
            const nameEl = document.createElement("div");
            nameEl.className = "msg-name";
            nameEl.textContent = state.lines?.name || "蒼河";
            bubbleEl = document.createElement("div");
            bubbleEl.className = "msg-bubble";
            body.appendChild(nameEl);
            body.appendChild(bubbleEl);
            typingRow.appendChild(avatarEl);
            typingRow.appendChild(body);
          }
          avatarEl.src = `images/${expr}.jpg`;
          setChatHeaderExpr(expr);
          bubbleEl.textContent = reply;
          scrollChatBottom();
        } else if (ev === "error") {
          throw new Error(data.message);
        }
      }
    }
    if (!reply.trim()) throw new Error("empty");
    const time = nowTime();
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    const timeEl = document.createElement("span");
    timeEl.className = "msg-time";
    timeEl.textContent = time;
    meta.appendChild(timeEl);
    typingRow.appendChild(meta);
    return { role: "assistant", content: reply.trim(), expr: guessExpression(reply), time };
  } catch (err) {
    if (!controller.signal.aborted) console.warn("チャット AI 応答に失敗:", err.message);
    return null;
  } finally {
    if (state.chatAbort === controller) state.chatAbort = null;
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
