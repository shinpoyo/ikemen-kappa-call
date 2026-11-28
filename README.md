# イケメンカッパに電話 📞

清流のイケメンカッパ「蒼河(そうが)」と、電話のように声で会話できる Web アプリです。

| 発信画面 | 通話中 | チャット |
|---|---|---|
| <img src="docs/screenshot-idle.png" width="200"> | <img src="docs/screenshot-call.png" width="200"> | <img src="docs/screenshot-chat.png" width="200"> |

## しくみ

基本は**録音したセリフ**で会話し、想定外の話題のときだけ AI が答えます。電話モードに加えて、音を出さずに吹き出しで話せる**LINE 風チャットモード**も備えています。

1. ブラウザのマイクで話す(Web Speech API の音声認識。ブラウザ内で処理、サーバー通信なし)
2. 話した言葉に `public/lines.json` のキーワードが含まれていれば、対応する録音セリフを再生し、セリフに合わせて表情を切り替え
3. どれにも当てはまらないときだけ、Claude API(`claude-opus-5-5`)がキャラとして返答して読み上げ(1回の通話で最大5回まで。前回の通話内容もブラウザに記憶)
4. AI が使えない・上限に達した・オフのときは、相づちの録音セリフで返す
5. 「じゃあね」「おやすみ」などで、お別れのセリフのあと自動で電話が切れる

録音ファイルがまだ無いセリフは、ブラウザの読み上げ音声で代わりに再生されます。
マイクが使えない環境や静かな場所では、トップ画面の「チャット」から吹き出しトークで会話できます（履歴はブラウザに保存）。

## セリフと録音

- セリフ・反応するキーワード・録音ファイル名・表情(`expression`)は `public/lines.json` で設定します。上にあるものほど優先されます
- 録音は `public/voices/` に置きます。`lines.json` には拡張子なしで書き、mp3 / m4a / wav のどれを置いても再生されます
- 自分の声を元にした合成音声で未録音のセリフを一括生成できます。手順は [docs/合成音声の作り方.md](docs/合成音声の作り方.md)(`npm run voices`)
- 録音する人向けの台本は [docs/録音台本.md](docs/録音台本.md)。セリフを変えたら `npm run daihon` で作り直せます
- AI を使う回数は `lines.json` の `ai.maxPerCall`、使わない場合は `ai.enabled` を `false` に

AI を完全にオフにすれば `public/` だけで動くので、GitHub Pages などの静的サイトとしても公開できます。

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

- 名前・肩書き・セリフ・表情の紐付け: `public/lines.json`
- 立ち絵・表情差分画像: `public/images/`(`normal` / `happy` / `shy` / `gentle` / `talking`)
- AI が答えるときの性格・口調: `character.js`

## 環境変数

| 変数 | 説明 | 既定値 |
|---|---|---|
| `ANTHROPIC_API_KEY` | Claude API キー | (必須) |
| `KAPPA_MODEL` | 使うモデル | `claude-opus-5-5` |
| `PORT` | ポート番号 | `3000` |
| `KAPPA_AI` | `off` で AI を使わず録音セリフだけで動かす | なし |
| `KAPPA_MOCK` | `1` で API を呼ばないモック動作 | なし |

## ファイル構成

```
server.js        Express サーバー(/api/chat で Claude の返答を SSE 配信)
character.js     AI 用のキャラ設定(システムプロンプト)
public/          通話画面(HTML / CSS / JS)
public/images/   蒼河の立ち絵・表情差分(5種)
public/lines.json  セリフ・キーワード・録音ファイル・表情の対応表
public/voices/   録音ファイル置き場
scripts/         録音台本の生成・合成音声の一括生成スクリプト
WORK_LOG.md      作業履歴
```
