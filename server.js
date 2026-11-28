import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { systemPrompt } from "./character.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const client = new Anthropic(); // ANTHROPIC_API_KEY を環境変数から読み込みます
const MODEL = process.env.KAPPA_MODEL || "claude-opus-5-5";
const PORT = Number(process.env.PORT) || 3000;
// KAPPA_AI=off で AI を使わず、録音セリフだけで動かします
const AI_OFF = process.env.KAPPA_AI === "off";
// KAPPA_MOCK=1 で API キーなしでも画面と音声の動作確認ができます
const MOCK = process.env.KAPPA_MOCK === "1";
const MOCK_REPLIES = [
  "へえ、そうなんだ。君の話はいつ聞いても、川のせせらぎみたいに心地いいよ。",
  "俺かい?今日は朝採れのきゅうりを三本も食べたんだ。皿もピカピカさ。",
  "なるほどね。無理はしなくていい。疲れたら、いつでも俺の川辺においで。",
];

app.use(express.json({ limit: "200kb" }));
app.use(express.static(path.join(here, "public")));

// 録音セリフで返せない話題のときだけ呼ばれる。
// 会話履歴を受け取り、カッパの返答を Server-Sent Events でストリーミング返却
app.post("/api/chat", async (req, res) => {
  if (AI_OFF) return res.status(503).json({ error: "AI はオフです" });
  const history = sanitize(req.body?.messages);
  if (!history.length || history[history.length - 1].role !== "user") {
    return res.status(400).json({ error: "messages の最後は user である必要があります" });
  }
  const memory = typeof req.body?.memory === "string" ? req.body.memory.trim().slice(0, 1000) : "";
  const system = memory
    ? `${systemPrompt}\n\n# 前回までの通話の記憶(自然な範囲で覚えておいてよい)\n${memory}`
    : systemPrompt;

  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const controller = new AbortController();
  res.on("close", () => controller.abort());

  if (MOCK) {
    const reply = MOCK_REPLIES[history.length % MOCK_REPLIES.length];
    for (const ch of reply.match(/.{1,6}/gu)) {
      send("delta", { text: ch });
      await new Promise((r) => setTimeout(r, 60));
    }
    send("done", { stop_reason: "end_turn" });
    return res.end();
  }

  try {
    const stream = client.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 1000,
        // 電話なので応答速度を優先
        output_config: { effort: "low" },
        // 安全分類器で拒否された場合はサーバー側で自動的に別モデルへフォールバック
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system,
        messages: history,
      },
      { signal: controller.signal },
    );

    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        send("delta", { text: event.delta.text });
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
      send("delta", { text: "ごめん、その話は俺にはちょっと難しいな。別の話をしようか。" });
    }
    send("done", { stop_reason: final.stop_reason });
  } catch (err) {
    if (controller.signal.aborted) return;
    console.error(err);
    const message =
      err instanceof Anthropic.AuthenticationError || /api ?key|authentication/i.test(String(err?.message))
        ? "APIキーが正しく設定されていません"
        : err instanceof Anthropic.RateLimitError
          ? "混み合っています。少し待ってからもう一度話しかけてください"
          : err instanceof Anthropic.APIConnectionError
            ? "Claude API に接続できませんでした"
            : "エラーが発生しました";
    send("error", { message });
  } finally {
    res.end();
  }
});

function sanitize(messages) {
  if (!Array.isArray(messages)) return [];
  const list = messages
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-40)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  // 第一声(カッパ側)から始まる履歴は、ユーザーの「もしもし」を前に補う
  if (list.length && list[0].role === "assistant") list.unshift({ role: "user", content: "(電話をかけた)もしもし" });
  return list;
}

app.listen(PORT, () => {
  console.log(`イケメンカッパ通話アプリ: http://localhost:${PORT}`);
  if (AI_OFF) console.log("AI オフ(録音セリフのみ)で起動中");
  else if (MOCK) console.log("モックモードで起動中(Claude API は呼びません)");
  else if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN)
    console.warn("注意: ANTHROPIC_API_KEY が未設定です。.env か環境変数で設定してください。");
});
