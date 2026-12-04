# illustac-vec-free

イラストAC（ACワークス）の素材を、ログインなしで検索・一覧・ダウンロードするための個人用ビューア。
**依存パッケージなし**（Node 標準モジュールのみ）で、Termux / Linux / **Windows ポータブル** で動きます。

> ⚠️ 2026-12-04 時点: ACワークス社が「セキュリティ調査およびメンテナンスに伴う運営サイト一時停止」を
> 告知しており、`ac-illust.com` / `photo-ac.com` は**全サイトが停止中**（全URLが同じお知らせページを返す）。
> 画像が出ないのは IP ブロックではなく、これが原因です。再開後にそのまま動きます。

## Windows ポータブル版（推奨）

**[Releases](../../releases) から `illustac-vec-free-win64.zip` をダウンロード** → 好きな場所に解凍 → `start.bat` をダブルクリック。

- `node.exe` 同梱なので **Node.js のインストール不要**
- インストール作業なし・レジストリも触らない（フォルダごと削除でアンインストール）
- 起動するとブラウザで `http://localhost:8787/` が開きます

### 自分でビルドする場合

```bash
# node.exe を同梱して dist/ に zip を作る（初回は node.exe を自動ダウンロード）
node scripts/build-win.js
# 手元の node.exe を使う場合
node scripts/build-win.js --node /path/to/node.exe
```

## Termux / Linux / macOS

```bash
git clone <this repo>
cd illustac-vec-free
cp .env.example .env
node src/server.js        # http://localhost:8787
```

## 設定（`.env`）

| 変数 | 既定 | 説明 |
| --- | --- | --- |
| `PORT` | `8787` | 待受ポート |
| `ACCESS_KEY` | 空 | 設定すると UI/API にキーが必要（`x-access-key` ヘッダ or `?key=`） |
| `AUTO_REGISTER` | `1` | 上限時にアカウントを自動登録 |
| `MAX_ACCOUNTS` | `100` | アカウントプールの上限 |
| `AC_ACCOUNTS` | 空 | 既存アカウント `email:password,email2:password2` |

## 構成

```
src/
  ac.js            イラストAC クライアント（検索・詳細・DL・Cookie 管理・自動登録）
  api.js           HTTP API（/api/*）
  core.js          アカウントプール（残数管理・ローテーション）
  server.js        Node 用 HTTP サーバー + 静的配信
  store-file.js    ファイル保存ストア（Windows/ローカル用）
  store.js         抽象ストア
  worker.js        Cloudflare Workers 版エントリ
  worker-static.js 同 静的ファイル埋め込み
public/            PWA（index.html / app.js / styles.css / sw.js / icons）
scripts/
  build-win.js     Windows ポータブル配布物のビルド
  make-zip.js      依存なし ZIP ライタ（deflate。Termux に zip が無くても配布物を作れる）
```

## なぜポータブル版なのか

同じ回線・同じ IP でアクセスが集中すると制限されることがあるため、
回線の異なる PC（Windows）へ簡単に移せる“持ち運べる実行環境”として zip を用意しています。
アカウント（Cookie）や取得履歴は `.data/` に保存され、このフォルダごとコピーすれば引き継げます。

## 注意

- 個人利用のためのツールです。素材のライセンスは配布元（イラストAC / ACワークス）の規約に従ってください。
- 自動登録機能は一時メールサービスを利用します。仕様変更で動かなくなることがあります。
