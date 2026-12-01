import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type Contact } from '../api/client';

/** Personal address book editor shown in the account settings panel. */
export function ContactBook() {
  const [items, setItems] = useState<Contact[]>([]);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api.contacts().then(setItems, (err) => setError(err instanceof Error ? err.message : '連絡先を読み込めませんでした。'));
  }, []);
  useEffect(() => { void load(); }, [load]);

  function add(event: FormEvent) {
    event.preventDefault();
    setError('');
    api.addContact(email.trim(), name.trim() || null)
      .then(() => { setEmail(''); setName(''); load(); })
      .catch((err) => setError(err instanceof Error ? err.message : '追加できませんでした。'));
  }

  function remove(id: string) {
    setError('');
    api.deleteContact(id)
      .then(() => load())
      .catch((err) => setError(err instanceof Error ? err.message : '削除できませんでした。'));
  }

  return <section className="contact-book">
    <h4>連絡先</h4>
    <form className="contact-form" onSubmit={add}>
      <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required placeholder="name@example.com" aria-label="連絡先のメール" />
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="名前（任意）" aria-label="連絡先の名前" />
      <button type="submit">追加</button>
    </form>
    {error && <p className="error" role="alert">{error}</p>}
    <ul className="contact-list">
      {items.map((contact) => <li key={contact.id}>
        <span>{contact.name ? `${contact.name} <${contact.email}>` : contact.email}</span>
        <button type="button" aria-label={`${contact.email} を削除`} onClick={() => remove(contact.id)}>×</button>
      </li>)}
    </ul>
    {items.length === 0 && <p className="muted">まだ連絡先がありません。</p>}
  </section>;
}
