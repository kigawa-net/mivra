import { Icon } from './Icon';

const REPO_URL = 'https://github.com/kigawa-net/mivra';

const POINTS = [
  {
    title: '運用の軽さ',
    body: 'Cloudflare Workers 上で動きます。サーバーの起動・監視・証明書更新は不要です。',
  },
  {
    title: '持ち出せる',
    body: 'AGPL-3.0 の OSS です。.eml で全メールを書き出せて、自前ホストにも移せます。',
  },
  {
    title: '招待制',
    body: '公開サインアップはありません。管理者の招待とログインが必要です。',
  },
];

/**
 * Public landing page shown at "/" when there is no session.
 * Kept intentionally small and static so it renders without any API access.
 */
export function Landing() {
  return <main className="welcome landing">
    <span className="welcome-badge"><Icon name="mail" size={28} /></span>
    <p className="eyebrow">WELCOME TO MIVRA</p>
    <h1>メールを、ひとつの場所に。</h1>
    <p className="landing-lead">
      ブラウザだけで使える Web メールです。インストール不要、送信取消、Web Push。
      メールは <code>.eml</code> でいつでも持ち出せます。
    </p>
    <img className="landing-shot" src="/og.png" alt="Mivra のタイトル画像" width={1200} height={630} />
    <ul className="landing-points">
      {POINTS.map((point) => <li key={point.title}>
        <strong>{point.title}</strong>
        <span>{point.body}</span>
      </li>)}
    </ul>
    <div className="landing-actions">
      <a className="primary" href="/auth/login">ログイン</a>
      <a className="landing-link" href={REPO_URL} target="_blank" rel="noreferrer">ソースコード（GitHub）</a>
    </div>
    <p className="muted">
      Mivra is an open-source (AGPL-3.0) webmail running on Cloudflare Workers.
      Access is invite-only; there is no public sign-up.
    </p>
  </main>;
}
