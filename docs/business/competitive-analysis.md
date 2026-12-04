# Mivra 競合調査（2026-12）

> 目的: Mivra（Cloudflare + SES のマルチテナント Webmail）が実際に勝てる相手・負ける相手を明確にする。
> 価格は 2026-12 時点の公開情報。為替は 1 USD = 155 円で概算。税・条件は各社で異なるため目安。

---

## 1. 結論（先に）

1. **一般の中小企業向け「メールサーバー」として勝つのは無理がある。**
   - Mivra は IMAP/SMTP・カレンダー・スパム/ウイルス対策・モバイルアプリを持たない。
   - 同価格帯以下に、IMAP 付きの国内共用サーバー（実質 88〜177 円/box）と Zoho 無料枠（5 ユーザー）がある。
2. **価格が「デッドゾーン」にいる。**
   - 5 box で月 4,000 円（800 円/box）は、ConoHa/Xserver の「1 サーバー月 1,000 円・アドレス無制限」より高く、Google/Microsoft より安いが機能は少ない。
3. **勝てるのは次の 2 つだけ。**
   - **代理店・ホワイトラベル**（マルチテナント管理・監査ログ・API に価値を感じる買い手）
   - **Web メールだけで完結する限定ニッチ**（IMAP/カレンダー不要、管理者の統制を重視）
4. このため低手間プランも「一般 SMB への直接販売」ではなく、**代理店 1 社への提供**に寄せるべき。

---

## 2. 市場のレイヤー

| レイヤー | 代表 | 買い手の動機 |
| --- | --- | --- |
| 大手スイート | Google Workspace / Microsoft 365 | メール + カレンダー + ファイル + 会議をまとめたい |
| 国内メール専用・共用サーバー | さくら / お名前 / ConoHa / Xserver / KAGOYA | 安く独自ドメインメール。IMAP 必須 |
| 海外メール専用 | Fastmail / Proton / Migadu / Purelymail | プライバシー・独自ドメイン・IMAP |
| OSS セルフホスト | mailcow / Mailu / Stalwart / iRedMail | 自前運用・コスト削減・データ管理 |
| 受信/送信 API | SES / SendGrid / Postmark / Resend | アプリへの組み込み（メールボックス不要） |
| **Mivra** | — | マルチテナント Webmail 基盤（IMAP なし） |

---

## 3. 競合一覧

### 3.1 大手スイート（日本の法人価格）

| サービス | 価格（1 ユーザー/月） | 容量 | IMAP/標準アプリ | カレンダー | 備考 |
| --- | --- | --- | --- | --- | --- |
| Google Workspace Business Starter | 約 760〜950 円 | 30 GB | ○ | ○ | Drive/Meet/Gemini |
| Microsoft 365 Business Basic（Teams なし） | 約 809 円 | 50 GB | ○（Exchange） | ○ | 2026-07 値上げ後 |
| Microsoft 365 Business Basic（Teams あり） | 約 1,049 円 | 50 GB | ○ | ○ | 同上 |
| Zoho Mail Free | 0 円（5 ユーザーまで） | 5 GB | ✕（Web/アプリのみ） | △ | 1 ドメイン限定。**最大の価格破壊** |
| Zoho Mail Premium | 約 570 円 | 50 GB 前後 | ○ | ○ | 年契約 |

### 3.2 国内メール専用・共用サーバー

| サービス | 価格 | 容量/アドレス | IMAP | 特徴 |
| --- | --- | --- | --- | --- |
| さくらのメールボックス | 88 円/box〜（長期一括） | プラン次第 | ○ | 最安。UI は最小限 |
| お名前メール | 177 円/box〜 | 数 GB | ○ | ドメイン会社の付帯 |
| ConoHa WING | 968 円/サーバー〜 | **アドレス無制限** | ○ | 20 人なら実質 48 円/box |
| エックスサーバー | 約 990 円/サーバー〜 | **アドレス無制限**、20 GB/box | ○ | 同上 |
| KAGOYA MAIL | 2,640〜3,300 円/サーバー〜 | 容量課金・ユーザー無制限 | ○ | 国産・SLA・SPF/DKIM/DMARC |
| CPI ビジネス | 約 4,840 円/月〜 | 容量課金 | ○ | SLA 100% を掲げる |

### 3.3 海外メール専用（日本からも利用可）

| サービス | 価格 | 容量 | IMAP | 特徴 |
| --- | --- | --- | --- | --- |
| Fastmail Standard | $5/user（年払い）≒775 円 | 60 GB | ○（JMAP） | カレンダー・高速 UI |
| Proton Mail Essentials | $6.99/user ≒1,080 円 | 15 GB | △（Bridge 経由） | プライバシー |
| Migadu Mini | $9/アカウント/月 ≒1,400 円 | 30 GB 共有 | ○ | **メールボックス/ドメイン無制限** |
| Purelymail | 約 $10/年 ≒1,550 円 | 小容量 | ○ | 極端に安い |
| MXroute | 年額の定額 | 容量制 | ○ | 上級者向け |

### 3.4 OSS セルフホスト（無料）

| 製品 | ライセンス | IMAP | Webmail | カレンダー | スパム/ウイルス | 運用 |
| --- | --- | --- | --- | --- | --- | --- |
| mailcow | GPL-3.0 | ○ | SOGo | ○（ActiveSync も） | Rspamd/ClamAV | 6 GB RAM、Docker |
| Mailu | MIT | ○ | Roundcube/SnappyMail | △（Radicale 任意） | Rspamd/ClamAV | 1〜3 GB RAM |
| Stalwart | AGPL + 商用 | ○（JMAP） | ✕ | ○ | 内蔵 | 1 バイナリ、一部 Enterprise |
| iRedMail | GPL | ○ | SOGo/Roundcube | ○ | ○ | 単一サーバー |
| Mail-in-a-Box | CC0 | ○ | Roundcube | ○ | SpamAssassin | 単一サーバー |

**重要**: 「無料で IMAP・カレンダー・スパム対策まで揃う」選択肢が存在する。
Mivra が有料で勝つには、**運用・管理・マルチテナント**で差をつけるしかない。

### 3.5 Mivra

| 項目 | Mivra |
| --- | --- |
| 価格（本案） | 500〜1,200 円/box |
| 容量 | 10〜50 GB |
| プロトコル | **Web / REST API のみ（IMAP・SMTP・POP なし）** |
| カレンダー | **なし**（連絡先は個人のアドレス帳のみ） |
| スパム/ウイルス | **なし**（受信は Cloudflare Email Routing 任せ） |
| 管理 | マルチテナント・監査ログ・API・クォータ |
| UI | モダン（検索・スレッド・下書き・添付・Push・自動返信） |
| 運用 | サーバーレス（Cloudflare + SES） |

---

## 4. 価格×機能のポジショニング

```
機能の充実（IMAP・カレンダー・スパム対策）
  ↑
  │  Google / Microsoft / Zoho Premium
  │        （760〜1,049 円/user）
  │
  │  Fastmail / Proton / Migadu
  │        （775〜1,400 円/user）
  │
  │  KAGOYA / CPI（国産・SLA）
  │        （2,640〜4,840 円/サーバー）
  │
  │        ★ Mivra（500〜1,200 円/box）
  │          ※IMAP・カレンダー・スパムなし
  │
  │  さくら / お名前（88〜177 円/box、IMAP あり）
  │  ConoHa / Xserver（1,000 円/サーバー、無制限、IMAP あり）
  │  Zoho Free（0 円、5 ユーザー）
  └────────────────────────────────→ 安さ
```

**Mivra は「安くもなく、高機能でもない」中央の空白にいる。**
この位置を成立させるには、価格以外の価値（管理・監査・API・代理店）が必要。

---

## 5. Mivra の SWOT

### 強み
- マルチテナント / マルチドメインの管理 API と監査ログ
- モダンな Web UI（検索・スレッド・下書き・添付・Push・自動返信・一括操作）
- サーバーレスで原価が極小（約 35 円/box/月）
- 日本語 UI、OSS（AGPL）、セルフホスト可能
- テナント分離・クォータ・送信上限など運用向けの統制

### 弱み
- **IMAP/SMTP/POP 非対応**（スマホ標準メール・Outlook・Thunderbird が使えない）
- **カレンダー/連絡先同期なし**
- **スパム/ウイルス対策なし**（Cloudflare Email Routing の範囲のみ）
- モバイルアプリなし（Web のみ）
- ドメイン検証が手動、課金・セルフサインアップなし
- 実績・SLA・データ所在地の説明が弱い
- Cloudflare / SES への単一依存

### 機会
- 代理店・ホワイトラベル（管理 API と監査ログが刺さる）
- 「Google/Microsoft を避けたい」小規模組織
- Web メールだけで足りる業種（現場・施設・教育の一部）
- メール受信の自動化 API（開発者向け）

### 脅威
- Zoho 無料（5 ユーザー）
- 国内共用サーバーの「アドレス無制限・月 1,000 円」
- mailcow / Mailu の無料セルフホスト
- Google/Microsoft の値下げ・機能追加
- SES の送信評判・Cloudflare Email Routing の制限変更

---

## 6. セグメント別の勝ち負け

| セグメント | 代替手段 | Mivra の勝敗 | 理由 |
| --- | --- | --- | --- |
| 1〜5 人の個人事業主 | Zoho Free / さくら 88 円 | **負け** | 無料〜最安に勝てない |
| 5〜20 人の中小企業（一般） | ConoHa/Xserver / Google | **負け** | IMAP・カレンダー・スパムが無い |
| Outlook/スマホ必須の企業 | Microsoft 365 | **負け** | IMAP/Exchange 不可 |
| Web 制作会社・IT ベンダー（代理店） | 自前 mailcow / 共用サーバー | **勝てる** | 管理 API・監査・マルチテナント |
| Web メールだけでよい現場・施設 | 共用サーバー | **条件付き勝ち** | UI と Push、管理の簡単さ |
| 監査・保存を重視する小規模組織 | Google / 国内専用 | **条件付き勝ち** | 監査ログ・保持。ただし SLA/所在地が課題 |
| 規制産業（医療・金融） | 国内専用・SLA | **負け** | 認証・SLA・データ所在地 |
| 開発者（受信自動化） | SES / Postmark | **条件付き** | API はあるが実績・課金が無い |

---

## 7. 競合が Mivra を代替するシナリオ（失注理由）

1. 「iPhone のメールアプリで見たい」→ IMAP 必須で失注
2. 「カレンダーも一緒に」→ Google/Microsoft へ
3. 「迷惑メールが多い」→ スパム対策が無くクレーム
4. 「5 人までなら無料でいい」→ Zoho Free
5. 「20 人で月 1,000 円の共用サーバーで足りる」→ ConoHa/Xserver
6. 「自前で mailcow を動かす」→ 無料
7. 「SLA と国内データセンターが必要」→ KAGOYA/CPI

**この 7 つのうち 1 つでも該当したら負ける。** 逆に、すべて該当しない顧客だけが対象。

---

## 8. 価格への含意

- 800 円/box は「IMAP 付き共用サーバー」の 5〜16 倍。機能で正当化できない。
- Google/Microsoft より安いが、**カレンダー・IMAP・スパム対策の差**を埋めるほどの差ではない。
- したがって:
  - **box 単価で売らない**。テナント単位・代理店単位の定額にする。
  - 代理店向けは「管理 API・監査・マルチテナント」の価値で 1 テナント月 10,000〜30,000 円。
  - 直接販売するなら、IMAP 不要を承知した顧客に限定し、5 box 4,000 円ではなく「管理込み 1 テナント 9,800 円」など、比較対象を作らない価格にする。

---

## 9. 推奨ポジショニング

**「メールボックスを自社ブランドで運用するための管理基盤」**

- 売り手: Web 制作会社・IT ベンダー・ホスティング事業者
- 買い手の課題: 顧客ごとのメール開設・監査・ quota 管理・移行が面倒
- Mivra の提供: マルチテナント管理、監査ログ、API、モダン UI、低いインフラ原価
- エンドユーザーには「Web メール」として提供（IMAP 不要と明記）
- 価格: 代理店 1 社 年 30 万円 or 1 テナント月 10,000 円〜

**やらない**: 一般 SMB への直接比較広告、Google/Microsoft との機能比較、IMAP 前提の商談。

---

## 10. 監視すべき競合と指標

| 監視対象 | 見るポイント |
| --- | --- |
| Zoho Mail | 無料枠の縮小/拡大、IMAP の扱い |
| Google / Microsoft | 日本価格、Business Starter/Basic の改定 |
| さくら / お名前 / ConoHa | メール無制限・容量・価格 |
| KAGOYA / CPI | SLA・国内 DC・ユーザー無制限の価格 |
| mailcow / Mailu / Stalwart | 新機能（Webmail、マルチテナント） |
| Cloudflare Email Routing | 受信制限・スパム機能・料金 |
| Amazon SES | 送信価格・サンドボックス・評判要件 |

---

## 11. 出典（2026-12 時点）

- Google Workspace 料金: https://workspace.google.co.jp/pricing
- Microsoft 365 法人プラン: https://www.microsoft.com/ja-jp/microsoft-365/business/microsoft-365-plans-and-pricing
- Zoho Mail 料金/無料枠: https://www.zoho.com/mail/zohomail-pricing.html
- さくらのメールボックス: https://rs.sakura.ad.jp/plan/mail/
- お名前メール: https://www.onamae.com/ （料金ガイド記事 2026）
- ConoHa WING: https://www.conoha.jp/pricing/
- エックスサーバー: https://www.xserver.ne.jp/feature/pricing_plan.php
- KAGOYA MAIL: https://cs.kagoya.jp/mail/contract/price-list/
- CPI ビジネスメール: https://www.cpi.ad.jp/ （比較記事 2026）
- Fastmail: https://www.fastmail.com/pricing/
- Proton Mail: https://proton.me/mail/pricing
- Migadu: https://www.migadu.com/pricing/
- Purelymail: https://purelymail.com/
- mailcow: https://docs.mailcow.email/
- Mailu: https://mailu.io/
- Stalwart: https://stalw.art/

> 価格・仕様は変更される。商談前に各社公式で再確認する。
