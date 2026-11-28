# イケメンカッパに電話 📞

清流のイケメンカッパ「蒼河(そうが)」と、電話のように声で会話できる Web アプリです。

| 発信画面 | 通話中 |
|---|---|
| <img src="docs/screenshot-idle.png" width="240"> | <img src="docs/screenshot-call.png" width="240"> |

## しくみ

1. ブラウザのマイクで話す(Web Speech API の音声認識、日本語)
2. サーバーが Claude API(`claude-opus-5-5`)にキャラ設定つきで送信し、返答をストリーミング受信
3. 返答を文ごとにブラウザの音声合成で読み上げ、読み終わったら自動で次の発話を聞き取り

マイクが使えない環境では「文字」ボタンから文字入力でも話せます。

## 動かし方

Node.js 22.9 以上が必要です。

```bash
npm install
cp .env.example .env   # ANTHROPIC_API_KEY を書き込む
npm start              # http://localhost:3000 を開く
```

API キーなしで画面だけ試すときは `KAPPA_MOCK=1 npm start`(決まった返答を返します)。

### 対応ブラウザ

- 音声認識: Chrome(PC / Android)、Safari(iOS / macOS)
- スマホから試す場合、マイクは HTTPS か localhost でしか使えません。PC で起動してスマホから使うときは、ngrok などで HTTPS 化してください。

## キャラクターを変える

`character.js` の名前・性格・第一声を書き換えると反映されます。

## 環境変数

| 変数 | 説明 | 既定値 |
|---|---|---|
| `ANTHROPIC_API_KEY` | Claude API キー | (必須) |
| `KAPPA_MODEL` | 使うモデル | `claude-opus-5-5` |
| `PORT` | ポート番号 | `3000` |
| `KAPPA_MOCK` | `1` で API を呼ばないモック動作 | なし |

## ファイル構成

```
server.js        Express サーバー(/api/chat で Claude の返答を SSE 配信)
character.js     キャラ設定(システムプロンプト・第一声)
public/          通話画面(HTML / CSS / JS)
WORK_LOG.md      作業履歴
```
