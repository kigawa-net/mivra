import type { IconName } from './components/Icon';

/** Mailbox folders in sidebar order, shared by the list and the reader. */
export const FOLDERS: { key: string; label: string; icon: IconName; empty: string; virtual?: boolean }[] = [
  { key: 'inbox', label: '受信トレイ', icon: 'inbox', empty: '新しいメールはまだ届いていません。' },
  { key: 'sent', label: '送信済み', icon: 'sent', empty: '送信したメールがここに表示されます。' },
  { key: 'drafts', label: '下書き', icon: 'drafts', empty: '保存した下書きはまだありません。' },
  { key: 'snoozed', label: 'スヌーズ', icon: 'clock', empty: 'スヌーズ中のメールはありません。', virtual: true },
  { key: 'archive', label: 'アーカイブ', icon: 'archive', empty: 'アーカイブしたメールはまだありません。' },
  { key: 'junk', label: '迷惑メール', icon: 'junk', empty: '迷惑メールは届いていません。' },
  { key: 'trash', label: 'ゴミ箱', icon: 'trash', empty: 'ゴミ箱は空です。' },
];
