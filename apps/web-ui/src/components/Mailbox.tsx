import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, type DraftMail, type Label, type Mail, type Mailbox as MailboxInfo, type User } from '../api/client';
import { composeDraftFrom, draftFromMessage } from '../draft-copy';
import { formatBytes, listDate, senderLabel } from '../format';
import { formatSnooze } from '../snooze';
import { useResource } from '../hooks/useResource';
import { usePushSubscription } from '../hooks/usePushSubscription';
import { AutoReply } from './AutoReply';
import { CommandPalette, type PaletteAction } from './CommandPalette';
import { Compose, type ComposeDraft } from './Compose';
import { Highlight } from './Highlight';
import { FOLDERS } from '../folders';
import { FilterSettings } from './FilterSettings';
import { WorkflowSettings } from './WorkflowSettings';
import { Icon } from './Icon';
import { MessageView } from './MessageView';
import { ScheduledSends } from './ScheduledSends';
import { ShortcutsHelp } from './ShortcutsHelp';
import { SwipeRow } from './SwipeRow';
import { nextThemeMode, readThemeMode, setThemeMode } from '../theme';

/** Refresh cadence. Visible tabs poll every minute; a hidden tab polls rarely. */
const POLL_MS = 60_000;
const HIDDEN_POLL_MS = 5 * 60_000;

export function Mailbox({ mailboxes, user }: { mailboxes: MailboxInfo[]; user: User }) {
  const { mailboxId, messageId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const folder = FOLDERS.some(item => item.key === params.get('folder')) ? params.get('folder')! : 'inbox';
  const currentFolder = FOLDERS.find(item => item.key === folder)!;
  const labelId = params.get('label') || undefined;
  const mailbox = mailboxes.find(item => item.id === mailboxId) ?? mailboxes[0];
  const [composing, setComposing] = useState(false);
  const [autoReplyOpen, setAutoReplyOpen] = useState(false);
  const [reply, setReply] = useState<ComposeDraft | null>(null);
  const [draft, setDraft] = useState<(ComposeDraft & { mailboxMessageId: string }) | null>(null);
  const [revision, setRevision] = useState(0);
  const [older, setOlder] = useState<Mail[]>([]);
  const [hasMore, setHasMore] = useState<boolean | null>(null);
  const [paging, setPaging] = useState(false);
  const [pagingError, setPagingError] = useState('');
  // Search and filters live in the URL so a view can be shared, reloaded, or restored with Back.
  const search = params.get('q') ?? '';
  const unreadOnly = params.get('unread') === '1';
  const starredOnly = params.get('starred') === '1';
  // Memoised so the loader identity stays stable between renders.
  const appliedFilters = useMemo(() => ({
    after: params.get('after') ?? '',
    until: params.get('until') ?? '',
    attachment: params.get('attach') === '1',
  }), [params]);
  const [searchInput, setSearchInput] = useState(search);
  useEffect(() => { setSearchInput(search); }, [search]);
  const [showAdvanced, setShowAdvanced] = useState(Boolean(appliedFilters.after || appliedFilters.until || appliedFilters.attachment));
  const [filterAfter, setFilterAfter] = useState(appliedFilters.after);
  const [filterUntil, setFilterUntil] = useState(appliedFilters.until);
  const [filterAttachment, setFilterAttachment] = useState(appliedFilters.attachment);
  /** Sets or removes URL parameters, keeping the folder and untouched filters. */
  const setQuery = (patch: Record<string, string | null>) => {
    setParams(current => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  };
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const detailRef = useRef<HTMLElement>(null);
  const composeRef = useRef<HTMLDivElement>(null);
  const markedRef = useRef<string | null>(null);
  const lastTopIdRef = useRef<string | null>(null);
  /** A duplicate takes a few round trips; ignore a second click while it runs. */
  const duplicatingRef = useRef(false);
  const [toast, setToast] = useState<{ text: string; undo: { mailIds: string[]; folder: string } | null } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  function showToast(text: string, undo: { mailIds: string[]; folder: string } | null = null, duration = 6000) {
    window.clearTimeout(toastTimer.current);
    setToast({ text, undo });
    toastTimer.current = window.setTimeout(() => setToast(null), duration);
  }
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const [filterSettingsOpen, setFilterSettingsOpen] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Many mailboxes make the sidebar list long; let it be filtered down.
  const [mailboxQuery, setMailboxQuery] = useState('');
  const mailboxListRef = useRef<HTMLElement>(null);
  // On phones the row of list actions collapses into a "⋯" menu so the search
  // field keeps the first screenful for messages.
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const push = usePushSubscription();
  const [notifyPerm, setNotifyPerm] = useState(() =>
    typeof Notification !== 'undefined' && 'permission' in Notification ? Notification.permission : 'unsupported',
  );

  async function enableNotifications() {
    if (typeof Notification === 'undefined') return;
    try {
      const result = await Notification.requestPermission();
      setNotifyPerm(result);
    } catch {
      setNotifyPerm(typeof Notification.permission === 'string' ? Notification.permission : 'denied');
    }
  }

  // Close the collapsed action menu when tapping away or pressing Escape.
  useEffect(() => {
    if (!actionsOpen) return;
    const close = (event: Event) => {
      if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Escape') return;
      if (event.type === 'pointerdown' && actionsRef.current?.contains(event.target as Node)) return;
      setActionsOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [actionsOpen]);

  // Refresh the list every minute, and every five minutes while the tab is
  // hidden (Web Push already covers notifications for a background tab). The
  // interval is the dominant D1 read cost: each cycle re-scans the mailbox for
  // folder counts, and a tab left open all day read ~5M rows a day, which is
  // D1's entire free-tier allowance (2027-01-01). Polling pauses while an editor
  // is open so the reader doesn't lose unsaved work.
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      if (!composing && !reply && !draft) {
        setRevision(value => value + 1);
      }
    };
    const restart = () => {
      window.clearInterval(timer);
      timer = window.setInterval(tick, document.visibilityState === 'hidden' ? HIDDEN_POLL_MS : POLL_MS);
    };
    const onVisibilityChange = () => {
      restart();
      // Coming back to a tab that polled slowly should not show stale mail.
      if (document.visibilityState === 'visible') tick();
    };
    restart();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [composing, reply, draft]);


  const load = useCallback((signal: AbortSignal) => api.messages(mailbox.id, folder, {
    signal,
    q: search || undefined,
    label: labelId,
    unreadOnly,
    starredOnly,
    hasAttachmentOnly: appliedFilters.attachment,
    after: dayBoundaryIso(appliedFilters.after),
    until: dayBoundaryIso(appliedFilters.until, true),
  }), [mailbox.id, folder, revision, search, labelId, unreadOnly, starredOnly, appliedFilters]);
  const { data, loading, error } = useResource(load, `${mailbox.id}:${folder}:${labelId ?? ''}:${search}:${unreadOnly}:${starredOnly}:${appliedFilters.after}:${appliedFilters.until}:${appliedFilters.attachment}`);
  const loadCounts = useCallback((signal: AbortSignal) => api.counts(mailbox.id, signal), [mailbox.id, revision]);
  const { data: counts } = useResource(loadCounts, mailbox.id);
  const loadLabels = useCallback((signal: AbortSignal) => api.labels(mailbox.id, signal), [mailbox.id, revision]);
  const { data: labelsData } = useResource(loadLabels, mailbox.id);
  const labels = labelsData?.items ?? [];
  const activeLabel = labelId ? labels.find(label => label.id === labelId) : undefined;

  // Keep the current mailbox in view inside the sidebar list without moving the page.
  const mailboxKey = mailboxes.map(item => item.id).join(',');
  useEffect(() => {
    const list = mailboxListRef.current;
    const selected = list?.querySelector('.mailbox-link.selected');
    if (!list || !selected) return;
    const listBox = list.getBoundingClientRect();
    const selectedBox = selected.getBoundingClientRect();
    if (selectedBox.top < listBox.top) list.scrollTop += selectedBox.top - listBox.top - 8;
    else if (selectedBox.bottom > listBox.bottom) list.scrollTop += selectedBox.bottom - listBox.bottom + 8;
  }, [mailboxKey, mailboxQuery, sidebarOpen]);

  const mailboxFilter = mailboxQuery.trim().toLowerCase();
  const visibleMailboxes = mailboxFilter
    ? mailboxes.filter(item => item.address.toLowerCase().includes(mailboxFilter))
    : mailboxes;

  // Show the inbox unread count in the tab title.
  const inboxUnread = counts?.inbox ?? 0;
  useEffect(() => {
    document.title = inboxUnread > 0 ? `(${inboxUnread}) mivra` : 'mivra';
    return () => { document.title = 'mivra'; };
  }, [inboxUnread]);

  // Pop a short toast when a refresh brings a new top message into the inbox,
  // and fire an OS notification when permission is granted.
  const topId = data?.items?.[0]?.id ?? null;
  useEffect(() => {
    if (!topId) return;
    if (lastTopIdRef.current && lastTopIdRef.current !== topId && folder === 'inbox' && !search && !unreadOnly) {
      const newest = data?.items?.[0];
      const subject = newest?.subject || '新着メール';
      showToast(`新着: ${subject}`);
      lastTopIdRef.current = topId;
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && newest) {
        try {
          const body = [senderLabel(newest.from_address), mailbox.address].filter(Boolean).join(' ・ ');
          const notification = new Notification(subject, { body: body || undefined, tag: newest.id });
          notification.onclick = () => { window.focus(); notification.close(); };
        } catch {
          // Notification construction can throw in some contexts; the toast already covers it.
        }
      }
    }
    lastTopIdRef.current = topId;
  }, [topId, folder, search, unreadOnly, data, mailbox.address]);

  const composerOpen = composing || reply !== null || draft !== null;
  const loadAliases = useCallback((signal: AbortSignal) => api.aliases(mailbox.id, signal), [mailbox.id, revision, composerOpen]);
  const { data: aliases, error: aliasesError } = useResource(loadAliases, mailbox.id);
  const aliasAddresses = useMemo(() => (aliases ?? []).map((a) => a.source_address), [aliases]);
  const fromOptions = useMemo(() => [mailbox.address, ...aliasAddresses], [mailbox.address, aliasAddresses]);
  const items = [...(data?.items ?? []), ...older];
  const selected = messageId ? items.find(item => item.message_id === messageId) : undefined;
  const selectedLabelIds = selected?.label_ids ? selected.label_ids.split(',').filter(Boolean) : [];
  const selectedIndex = selected ? items.findIndex(item => item.message_id === selected.message_id) : -1;
  // Newer message = previous row in the list; older = next row.
  const openMail = (mail: Mail) => navigate(`/mailboxes/${encodeURIComponent(mailbox.id)}/messages/${encodeURIComponent(mail.message_id)}?folder=${encodeURIComponent(folder)}`);
  const prevMail = selectedIndex > 0 ? items[selectedIndex - 1] : undefined;
  const nextMail = selectedIndex >= 0 && selectedIndex < items.length - 1 ? items[selectedIndex + 1] : undefined;
  const selectedMails = items.filter(item => checked.has(item.id));
  const allSelectedStarred = selectedMails.length > 0 && selectedMails.every(item => item.is_starred);
  const canSend = user.role === 'platform_admin' || mailbox.member_role === 'owner' || mailbox.member_role === 'member';
  const canManage = user.role === 'platform_admin' || user.role === 'tenant_admin' || mailbox.member_role === 'owner';
  const unreadTotal = counts ? Object.values(counts).reduce((total, count) => total + (count || 0), 0) : 0;
  const quotaPercent = mailbox.quota_bytes > 0
    ? Math.min(100, Math.round((mailbox.used_bytes / mailbox.quota_bytes) * 100))
    : 0;
  const quotaFull = mailbox.quota_bytes > 0 && mailbox.used_bytes >= mailbox.quota_bytes;
  const quotaWarning = !quotaFull && quotaPercent >= 90;

  function clearSelection() {
    setChecked(new Set());
  }
  const filterSummary = [
    appliedFilters.after ? `開始 ${appliedFilters.after}` : '',
    appliedFilters.until ? `終了 ${appliedFilters.until}` : '',
    appliedFilters.attachment ? '添付あり' : '',
  ].filter(Boolean).join(' / ');
  function applyAdvanced() {
    clearSelection();
    setOlder([]);
    setHasMore(null);
    setQuery({ after: filterAfter || null, until: filterUntil || null, attach: filterAttachment ? '1' : null });
  }
  function clearAdvanced() {
    setFilterAfter('');
    setFilterUntil('');
    setFilterAttachment(false);
    clearSelection();
    setOlder([]);
    setHasMore(null);
    setQuery({ after: null, until: null, attach: null });
  }
  /** Drops the search box, the toggles and the date/attachment filters in one go. */
  function clearAllFilters() {
    setSearchInput('');
    setFilterAfter('');
    setFilterUntil('');
    setFilterAttachment(false);
    clearSelection();
    setOlder([]);
    setHasMore(null);
    setQuery({ q: null, unread: null, starred: null, after: null, until: null, attach: null });
  }
  async function markAllRead() {
    try {
      await api.readAll(mailbox.id, folder);
      clearSelection();
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
    } catch (err) { setPagingError(err instanceof Error ? err.message : '既読にできませんでした。'); }
  }
  async function bulkRead(isRead: boolean) {
    if (checked.size === 0) return;
    try {
      await api.bulkUpdateRead(mailbox.id, [...checked], isRead);
      clearSelection();
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
    } catch (err) { setPagingError(err instanceof Error ? err.message : '一括更新に失敗しました。'); }
  }
  async function bulkMove(target: string) {
    const ids = [...checked];
    if (ids.length === 0) return;
    setPaging(true);
    setPagingError('');
    try {
      // Small batches keep the API and the UI responsive for larger selections.
      for (let index = 0; index < ids.length; index += 10) {
        await Promise.all(ids.slice(index, index + 10).map(id => api.updateMessage(mailbox.id, id, { folder: target })));
      }
      clearSelection();
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
      showToast(`${ids.length} 件を${FOLDERS.find(item => item.key === target)?.label ?? target}へ移動しました`, { mailIds: ids, folder });
    } catch (err) {
      setPagingError(err instanceof Error ? err.message : '移動に失敗しました。');
      setRevision(value => value + 1);
    } finally { setPaging(false); }
  }
  async function bulkStar(star: boolean) {
    const ids = [...checked];
    if (ids.length === 0) return;
    setPaging(true);
    setPagingError('');
    try {
      for (let index = 0; index < ids.length; index += 10) {
        await Promise.all(ids.slice(index, index + 10).map(id => api.updateMessage(mailbox.id, id, { is_starred: star ? 1 : 0 })));
      }
      clearSelection();
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
    } catch (err) {
      setPagingError(err instanceof Error ? err.message : '一括更新に失敗しました。');
      setRevision(value => value + 1);
    } finally { setPaging(false); }
  }
  async function bulkPurge() {
    const ids = [...checked];
    if (ids.length === 0) return;
    if (!window.confirm(`${ids.length} 件のメールを完全に削除しますか？元に戻せません。`)) return;
    setPaging(true);
    setPagingError('');
    try {
      for (let index = 0; index < ids.length; index += 10) {
        await Promise.all(ids.slice(index, index + 10).map(id => api.deleteMessage(mailbox.id, id)));
      }
      clearSelection();
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
    } catch (err) {
      setPagingError(err instanceof Error ? err.message : '削除に失敗しました。');
      setRevision(value => value + 1);
    } finally { setPaging(false); }
  }
  function toggleCheck(id: string) {
    setChecked(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleCheckAll() {
    setChecked(previous => items.length > 0 && items.every(mail => previous.has(mail.id)) ? new Set() : new Set(items.map(mail => mail.id)));
  }
  async function emptyTrash() {
    if (!window.confirm('ゴミ箱のメールをすべて完全に削除しますか？元に戻せません。')) return;
    try {
      // The API deletes at most 100 messages per call, so keep going while it reports more.
      let deleted = 0;
      let remaining = 0;
      for (let round = 0; round < 10; round += 1) {
        const result = await api.emptyTrash(mailbox.id);
        deleted += result.deleted;
        remaining = result.remaining;
        if (remaining <= 0) break;
      }
      showToast(remaining > 0 ? `ゴミ箱に ${remaining} 件残っています。もう一度実行してください。` : `${deleted} 件を完全に削除しました。`);
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
    } catch (err) { setPagingError(err instanceof Error ? err.message : '削除に失敗しました。'); }
  }
  async function purge(mail: Mail) {
    if (!window.confirm('このメールを完全に削除しますか？元に戻せません。')) return;
    try {
      await api.deleteMessage(mailbox.id, mail.id);
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
    } catch (err) { setPagingError(err instanceof Error ? err.message : '削除に失敗しました。'); }
  }
  /**
   * Reads a stored message back into a draft payload: addresses, subject, bodies and
   * the attachments re-uploaded as base64 for the composer's file picker.
   * `keepThread` reopens a reply in its conversation; a copy of a sent message does not.
   */
  async function loadDraftPayload(messageId: string, keepThread: boolean) {
    const [details, body, htmlBody] = await Promise.all([
      api.details(messageId),
      api.body(messageId, 'text'),
      api.body(messageId, 'html'),
    ]);
    const attachments = await Promise.all(details.attachments
      .filter((attachment) => !attachment.is_inline)
      .map(async (attachment) => ({
        filename: attachment.filename,
        contentType: attachment.content_type || 'application/octet-stream',
        data: await blobToBase64(await api.attachment(messageId, attachment.id)),
      })));
    const fields = draftFromMessage(
      details,
      { text: body.content, html: htmlBody.content || undefined },
      { fallbackFrom: mailbox.address, inReplyTo: keepThread ? details.message.in_reply_to : null },
    );
    return { ...fields, attachments };
  }
  function openComposerWith(fields: DraftMail, mailboxMessageId: string) {
    setComposing(false);
    setReply(null);
    setAutoReplyOpen(false);
    setDraft({ mailboxMessageId, ...composeDraftFrom(fields) });
  }
  async function openDraft(mail: Mail) {
    try {
      const fields = await loadDraftPayload(mail.message_id, true);
      openComposerWith(fields, mail.id);
    } catch (err) { setPagingError(err instanceof Error ? err.message : '下書きを開けませんでした。'); }
  }
  /** Sent message → a new draft with the same content, ready to edit and send again. */
  async function duplicateToDraft() {
    if (!messageId || duplicatingRef.current) return;
    duplicatingRef.current = true;
    setPagingError('');
    try {
      const fields = await loadDraftPayload(messageId, false);
      const created = await api.createDraft(mailbox.id, fields);
      openComposerWith(fields, created.mailboxMessageId);
      setRevision(value => value + 1);
      showToast('下書きを作成しました。宛先と本文を編集して送信できます。', null, 5000);
    } catch (err) {
      setPagingError(err instanceof Error ? err.message : '下書きの作成に失敗しました。');
    } finally {
      duplicatingRef.current = false;
    }
  }
  // resetPaging=false for read/star updates: they don't change the list order, so keep
  // the pages already loaded instead of collapsing the list back to the first page.
  async function act(mail: Mail, patch: { is_read?: number; is_starred?: number; folder?: string; snoozed_until?: string | null }, resetPaging = true) {
    try {
      await api.updateMessage(mailbox.id, mail.id, patch);
      if (resetPaging) {
        setOlder([]);
        setHasMore(null);
      } else {
        // Keep already-loaded pages in sync; only the first page is refetched.
        setOlder(previous => previous.map(item => item.id === mail.id ? { ...item, ...patch } : item));
      }
      setRevision(value => value + 1);
    } catch (err) { setPagingError(err instanceof Error ? err.message : '更新に失敗しました。'); }
  }
  async function moveMail(mail: Mail, target: string) {
    const origin = folder;
    try {
      await api.updateMessage(mailbox.id, mail.id, { folder: target });
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
      showToast(`${FOLDERS.find(item => item.key === target)?.label ?? target}へ移動しました`, { mailIds: [mail.id], folder: origin });
    } catch (err) {
      setPagingError(err instanceof Error ? err.message : '移動に失敗しました。');
      setRevision(value => value + 1);
    }
  }
  async function undoMove(undo: { mailIds: string[]; folder: string }) {
    try {
      for (let index = 0; index < undo.mailIds.length; index += 10) {
        await Promise.all(undo.mailIds.slice(index, index + 10).map(id => api.updateMessage(mailbox.id, id, { folder: undo.folder })));
      }
      setOlder([]);
      setHasMore(null);
      setRevision(value => value + 1);
      showToast(`${FOLDERS.find(item => item.key === undo.folder)?.label ?? undo.folder}に戻しました`);
    } catch (err) {
      setPagingError(err instanceof Error ? err.message : '移動を取り消せませんでした。');
      setRevision(value => value + 1);
    }
  }
  async function moveSelected(target: string) {
    if (!selected) return;
    await moveMail(selected, target);
    navigate(`/mailboxes/${encodeURIComponent(mailbox.id)}?folder=${encodeURIComponent(folder)}`);
  }
  // 直接URL・リロード・履歴操作で詳細を開いた場合も既読にする（一覧クリック時とは別経路）。
  useEffect(() => {
    if (!selected || selected.is_read || folder === 'drafts') return;
    if (markedRef.current === selected.id) return;
    markedRef.current = selected.id;
    void act(selected, { is_read: 1 }, false);
  }, [selected?.id, selected?.is_read]);
  // Start each message at the top of the reader.
  useEffect(() => {
    detailRef.current?.scrollTo({ top: 0 });
  }, [messageId]);
  // Keep the list in sync with the reader when moving with the pager or thread links.
  useEffect(() => {
    if (!messageId || !window.matchMedia('(min-width: 1081px)').matches) return;
    document.querySelector('.message-row.selected')?.scrollIntoView({ block: 'nearest' });
  }, [messageId]);
  // Mail-style shortcuts: j = next (older), k = previous (newer), Esc = back to the list.
  useEffect(() => {
    if (!messageId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      const go = (mail: Mail) => navigate(`/mailboxes/${encodeURIComponent(mailbox.id)}/messages/${encodeURIComponent(mail.message_id)}?folder=${encodeURIComponent(folder)}`);
      if (event.key === 'j' && nextMail) { event.preventDefault(); go(nextMail); }
      else if (event.key === 'k' && prevMail) { event.preventDefault(); go(prevMail); }
      else if (event.key === 'Escape') { event.preventDefault(); navigate(`/mailboxes/${encodeURIComponent(mailbox.id)}?folder=${encodeURIComponent(folder)}`); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [messageId, nextMail, prevMail, mailbox.id, folder, navigate]);
  // On narrow layouts the reader sits below the list, so bring it into view after selecting.
  useEffect(() => {
    if (messageId && window.matchMedia('(max-width: 1080px)').matches) {
      detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      detailRef.current?.focus({ preventScroll: true });
    }
  }, [messageId]);
  async function more() {
    if (paging) return;
    setPaging(true);
    setPagingError('');
    try {
      const page = await api.messages(mailbox.id, folder, {
        before: items[items.length - 1]?.created_at,
        q: search || undefined,
        unreadOnly,
        starredOnly,
        hasAttachmentOnly: appliedFilters.attachment,
        after: dayBoundaryIso(appliedFilters.after),
        until: dayBoundaryIso(appliedFilters.until, true),
      });
      setOlder(previous => [...previous, ...page.items]);
      setHasMore(page.hasMore);
    } catch (err) { setPagingError(err instanceof Error ? err.message : '読み込みに失敗しました。'); }
    finally { setPaging(false); }
  }
  const clearCompose = () => { setComposing(false); setReply(null); setDraft(null); setAutoReplyOpen(false); setScheduledOpen(false); setFilterSettingsOpen(false); setWorkflowOpen(false); setSidebarOpen(false); };
  useEffect(() => {
    if (!composing && !reply && !draft) return;
    composeRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [composing, reply, draft]);
  const selectFolder = (key: string) => {
    clearCompose();
    setOlder([]);
    setHasMore(null);
    clearSelection();
    // Switching folders clears the search and filters, like a normal mail client.
    setParams({ folder: key });
  };
  const selectLabel = (id: string) => {
    clearCompose();
    setOlder([]);
    setHasMore(null);
    setSearchInput('');
    clearSelection();
    // Labels keep the folder but reset the current search and toggles.
    setParams(id === labelId ? { folder } : { folder, label: id });
  };
  async function toggleSelectedLabel(label: Label) {
    if (!selected) return;
    const next = new Set(selectedLabelIds);
    if (next.has(label.id)) next.delete(label.id);
    else next.add(label.id);
    try {
      await api.setMessageLabels(mailbox.id, selected.id, [...next]);
      setRevision(value => value + 1);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ラベルを更新できませんでした。', null, 4000);
    }
  }
  const openCompose = () => { clearCompose(); setComposing(true); };
  const paletteActions: PaletteAction[] = [
    { id: 'compose', label: '新しいメール', hint: 'c', keywords: 'compose new 作成', run: openCompose },
    { id: 'search', label: 'メールを検索', hint: '/', keywords: 'search find', run: () => searchRef.current?.focus() },
    ...FOLDERS.map((item) => ({
      id: `folder-${item.key}`,
      label: `${item.label}へ移動`,
      keywords: `folder ${item.key}`,
      run: () => selectFolder(item.key),
    })),
    ...(canManage ? [{
      id: 'auto-reply',
      label: '不在通知を設定',
      keywords: 'vacation autoresponder',
      run: () => { clearCompose(); setAutoReplyOpen(true); },
    }] : []),
    {
      id: 'refresh',
      label: '受信トレイを更新',
      keywords: 'refresh reload',
      run: () => { setOlder([]); setHasMore(null); setRevision(value => value + 1); },
    },
    {
      id: 'theme',
      label: 'テーマを切り替える',
      keywords: 'theme dark light ダーク ライト',
      run: () => setThemeMode(nextThemeMode(readThemeMode())),
    },
    { id: 'shortcuts', label: 'キーボードショートカット', hint: '?', keywords: 'keys help', run: () => setHelpOpen(true) },
  ];

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if (event.key === 'Escape') {
        if (paletteOpen) setPaletteOpen(false);
        else if (helpOpen) setHelpOpen(false);
        else if (workflowOpen) setWorkflowOpen(false);
        else if (filterSettingsOpen) setFilterSettingsOpen(false);
        else if (scheduledOpen) setScheduledOpen(false);
        else if (sidebarOpen) setSidebarOpen(false);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen(value => !value);
        return;
      }
      if (typing || composerOpen || autoReplyOpen || scheduledOpen || filterSettingsOpen || workflowOpen || helpOpen || paletteOpen) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'c') { event.preventDefault(); openCompose(); }
      else if (event.key === '/') { event.preventDefault(); searchRef.current?.focus(); }
      else if (event.key === '?') { event.preventDefault(); setHelpOpen(true); }
      else if (event.key === 'j' || event.key === 'k') {
        if (folder === 'drafts' || items.length === 0) return;
        event.preventDefault();
        const current = items.findIndex(item => item.message_id === messageId);
        const delta = event.key === 'j' ? 1 : -1;
        const next = current < 0 ? 0 : Math.max(0, Math.min(items.length - 1, current + delta));
        const targetMail = items[next];
        if (targetMail) navigate(`/mailboxes/${encodeURIComponent(mailbox.id)}/messages/${encodeURIComponent(targetMail.message_id)}?folder=${encodeURIComponent(folder)}`);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, helpOpen, composerOpen, autoReplyOpen, scheduledOpen, filterSettingsOpen, workflowOpen, sidebarOpen, items, messageId, folder, mailbox.id, navigate]);

  return <>
    {toast && <div className="toast" role="status">{toast.text}{toast.undo && <button type="button" onClick={() => { const undo = toast.undo!; setToast(null); void undoMove(undo); }}>元に戻す</button>}</div>}
    <aside className={sidebarOpen ? 'sidebar open' : 'sidebar'} id="mailbox-sidebar">
      <button type="button" className="sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="メニューを閉じる"><Icon name="close" size={15} /></button>
      <p className="eyebrow">WORKSPACE</p><h2>メールボックス</h2>
      {mailboxes.length > 6 && <div className="mailbox-filter">
        <Icon name="search" size={14} />
        <input value={mailboxQuery} onChange={event => setMailboxQuery(event.target.value)} placeholder="アカウントを絞り込む" aria-label="アカウントを絞り込む" />
        {mailboxQuery && <button type="button" onClick={() => setMailboxQuery('')} aria-label="絞り込みを解除"><Icon name="close" size={13} /></button>}
      </div>}
      <nav className="mailbox-list" ref={mailboxListRef} aria-label="メールボックス">
        {visibleMailboxes.map(item => <Link key={item.id} className={`mailbox-link ${item.id === mailbox.id ? 'selected' : ''}`} title={item.address} to={`/mailboxes/${encodeURIComponent(item.id)}`} aria-current={item.id === mailbox.id ? 'page' : undefined}><span className="at" aria-hidden="true">＠</span>{item.address}</Link>)}
        {visibleMailboxes.length === 0 && <p className="mailbox-empty muted">該当するアカウントがありません。</p>}
      </nav>
      <div className="sidebar-actions">
        <button className="primary compose-button" disabled={!canSend} onClick={() => { setAutoReplyOpen(false); setReply(null); setDraft(null); setComposing(true); }}><Icon name="plus" size={16} />新しいメール</button>
        {canManage && <button type="button" className="auto-reply-button" onClick={() => { clearCompose(); setAutoReplyOpen(true); }}><Icon name="settings" size={14} />不在通知</button>}
      </div>
      {!canSend && <small className="muted">このメールボックスは閲覧専用です。</small>}
      {canSend && <button type="button" className="auto-reply-button" onClick={() => { clearCompose(); setScheduledOpen(true); }}><Icon name="clock" size={14} />送信予約{counts?.scheduled ? ` (${counts.scheduled})` : ''}</button>}
      {canManage && <button type="button" className="auto-reply-button" onClick={() => { clearCompose(); setFilterSettingsOpen(true); }}><Icon name="tag" size={14} />ラベルとフィルタ</button>}
      {canManage && <button type="button" className="auto-reply-button" onClick={() => { clearCompose(); setWorkflowOpen(true); }}><Icon name="settings" size={14} />外部連携</button>}
      <nav className="folders" aria-label="フォルダー">{FOLDERS.map(item => <button
        key={item.key}
        type="button"
        aria-current={item.key === folder && !search ? 'page' : undefined}
        className={item.key === folder && !search ? 'active' : ''}
        onClick={() => selectFolder(item.key)}
      ><Icon name={item.icon} size={16} /><span className="folder-label">{item.label}</span>{counts?.[item.key] ? <span className="badge" aria-label={`未読 ${counts[item.key]} 件`}>{counts[item.key]}</span> : null}</button>)}</nav>
      {labels.length > 0 && <nav className="folders labels-nav" aria-label="ラベル">{labels.map(label => <button
        key={label.id}
        type="button"
        aria-current={label.id === labelId ? 'page' : undefined}
        className={label.id === labelId ? 'active' : ''}
        onClick={() => selectLabel(label.id)}
      ><span className="label-dot" style={{ background: label.color }} aria-hidden="true" /><span className="folder-label">{label.name}</span>{label.message_count ? <span className="badge">{label.message_count}</span> : null}</button>)}</nav>}
      <div className="quota">
        <div className="quota-row"><span>ストレージ</span><span>{quotaPercent}%</span></div>
        <progress className={quotaWarning || quotaFull ? 'quota-danger' : undefined} value={mailbox.used_bytes} max={mailbox.quota_bytes || 1} aria-label="ストレージ使用量" />
        <div className="quota-row"><span>{formatBytes(mailbox.used_bytes)} 使用</span><span>{formatBytes(mailbox.quota_bytes)}</span></div>
      </div>
    </aside>
    <main className={`mail-content${(composing || reply || draft) || autoReplyOpen ? ' composing' : ''}${scheduledOpen || filterSettingsOpen || workflowOpen ? ' panel' : ''}${messageId ? ' reading' : ''}`} id="mail-content" tabIndex={-1}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">YOUR MAIL</p>
          <h1>{search ? `検索: ${search}` : activeLabel ? activeLabel.name : starredOnly ? `${currentFolder.label}・スターのみ` : currentFolder.label}</h1>
          <p className="muted">{mailbox.address}{!search && unreadTotal > 0 ? ` ・ 未読 ${unreadTotal} 件` : ''}{filterSummary ? ` ・ ${filterSummary}` : ''}</p>
          {quotaFull
            ? <p className="quota-alert danger" role="alert">メールボックスがいっぱいです（{quotaPercent}%）。送信するには不要なメールを削除してください。</p>
            : quotaWarning
              ? <p className="quota-alert" role="status">ストレージの空きがわずかです（{quotaPercent}%）。不要なメールを削除してください。</p>
              : null}
        </div>
        <div className="toolbar">
          <form className="search-form" role="search" onSubmit={(e) => { e.preventDefault(); setOlder([]); setHasMore(null); clearSelection(); setQuery({ q: searchInput.trim() || null }); }}>
            <span className="search-field">
              <Icon name="search" size={15} />
              <input ref={searchRef} value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="件名・宛先を検索（from: to: subject:）" aria-label="メールを検索" title="空白区切りで AND。from: to: cc: subject: で対象を絞れます。引用符で語句をまとめられます。" />
            </span>
            <button type="submit" disabled={loading || paging}>検索</button>
            {search && <button type="button" onClick={() => { setSearchInput(''); setQuery({ q: null }); }}><Icon name="close" size={14} />解除</button>}
          </form>
          <button type="button" onClick={() => setShowAdvanced(value => !value)} aria-expanded={showAdvanced} title="日付や添付の有無で絞り込む">詳細検索</button>
          <button type="button" className="actions-toggle" aria-expanded={actionsOpen} aria-haspopup="true" aria-label="その他の操作" onClick={() => setActionsOpen(value => !value)}><Icon name="more" size={18} /></button>
          <div ref={actionsRef} className={`toolbar-actions${actionsOpen ? ' open' : ''}`} onClick={() => setActionsOpen(false)}>
            {!search && !starredOnly && !currentFolder.virtual && <button onClick={() => void markAllRead()} disabled={loading || paging || !counts?.[folder]} title="このフォルダーをすべて既読にする"><Icon name="check" size={15} />すべて既読</button>}
            {folder === 'trash' && <button onClick={() => void emptyTrash()} disabled={loading || paging}><Icon name="trash" size={15} />ゴミ箱を空にする</button>}
            <button disabled={loading || paging} onClick={() => { setOlder([]); setHasMore(null); setRevision(value => value + 1); }} title="最新の状態に更新"><Icon name="refresh" size={15} />更新</button>
            {push.supported && push.vapidKey && (push.subscribed
              ? <button type="button" disabled={push.busy} onClick={() => void push.disable()} title="クリックで閉じたタブへの通知を止める"><Icon name="bell" size={15} />閉じても通知オン</button>
              : <button type="button" disabled={push.busy} onClick={() => void push.enable()} title={push.error || 'タブを閉じても新着メールを OS 通知で受け取る'}><Icon name="bell" size={15} />{push.busy ? '設定中…' : '閉じても通知を受け取る'}</button>)}
            {push.error && !push.subscribed && <small className="muted" role="alert">{push.error}</small>}
            {(!push.supported || !push.vapidKey) && (notifyPerm === 'granted'
              ? <button type="button" disabled title="新着メールの OS 通知はオンです"><Icon name="bell" size={15} />通知オン</button>
              : notifyPerm === 'denied'
                ? <button type="button" disabled title="ブラウザで通知がブロックされています。サイト設定から許可してください"><Icon name="bell" size={15} />通知ブロック中</button>
                : notifyPerm !== 'unsupported' && <button type="button" onClick={() => void enableNotifications()} title="新着メールを OS 通知で受け取る"><Icon name="bell" size={15} />通知を有効にする</button>)}
          </div>
        </div>
      </div>
      {showAdvanced && <div className="advanced-search">
        <label>開始日<input type="date" value={filterAfter} max={filterUntil || undefined} onChange={(event) => setFilterAfter(event.target.value)} /></label>
        <label>終了日<input type="date" value={filterUntil} min={filterAfter || undefined} onChange={(event) => setFilterUntil(event.target.value)} /></label>
        <label className="inline-check"><input type="checkbox" checked={filterAttachment} onChange={(event) => setFilterAttachment(event.target.checked)} />添付あり</label>
        <button type="button" onClick={applyAdvanced}>絞り込む</button>
        <button type="button" onClick={clearAdvanced}>条件をクリア</button>
      </div>}
      {workflowOpen ? <WorkflowSettings
        mailboxId={mailbox.id}
        onClose={() => setWorkflowOpen(false)}
      /> : filterSettingsOpen ? <FilterSettings
        mailboxId={mailbox.id}
        labels={labels}
        onClose={() => setFilterSettingsOpen(false)}
        onChanged={() => setRevision(value => value + 1)}
      /> : scheduledOpen ? <ScheduledSends
        mailboxId={mailbox.id}
        onClose={() => setScheduledOpen(false)}
        onChanged={() => setRevision(value => value + 1)}
      /> : autoReplyOpen ? <AutoReply mailbox={mailbox} onClose={() => setAutoReplyOpen(false)} /> : (composing || reply || draft) ? <div ref={composeRef} className="compose-anchor"><Compose
        mailbox={mailbox}
        fromOptions={fromOptions}
        aliasesError={aliasesError ?? null}
        initial={draft ?? reply ?? undefined}
        title={draft ? '下書き' : reply ? '返信' : undefined}
        draftMailboxMessageId={draft?.mailboxMessageId}
        signature={user.signature}
        onClose={() => { clearCompose(); setRevision(value => value + 1); }}
      /></div> : <div className={`mail-panels${messageId ? ' reading' : ''}`}>
        <section className="message-list" aria-label="メール一覧" aria-busy={loading}>
          <div className="list-toolbar">
            <label className="inline-check"><input type="checkbox" checked={items.length > 0 && items.every(mail => checked.has(mail.id))} onChange={() => toggleCheckAll()} disabled={loading || items.length === 0} aria-label="表示中のメールをすべて選択" />すべて選択</label>
            <label className="inline-check"><input type="checkbox" checked={unreadOnly} onChange={(e) => { clearSelection(); setOlder([]); setHasMore(null); setQuery({ unread: e.target.checked ? '1' : null }); }} />未読のみ</label>
            <label className="inline-check"><input type="checkbox" checked={starredOnly} onChange={(e) => { clearSelection(); setOlder([]); setHasMore(null); setQuery({ starred: e.target.checked ? '1' : null }); }} />スターのみ</label>
            {checked.size > 0 && <span className="bulk-count" role="status">{checked.size}件選択中</span>}
            {checked.size > 0 && <span className="bulk-actions">
              <button type="button" title="選択したメールを既読にする" onClick={() => void bulkRead(true)}>既読</button>
              <button type="button" title="選択したメールを未読にする" onClick={() => void bulkRead(false)}>未読</button>
              <button type="button" title={allSelectedStarred ? '選択したメールのスターを外す' : '選択したメールにスターを付ける'} onClick={() => void bulkStar(!allSelectedStarred)}>{allSelectedStarred ? 'スター解除' : 'スター'}</button>
              {folder === 'trash'
                ? <button type="button" title="選択したメールを完全に削除" onClick={() => void bulkPurge()}>完全に削除</button>
                : <button type="button" title="選択したメールをゴミ箱へ移動" onClick={() => void bulkMove('trash')}>ゴミ箱へ</button>}
              <select
                className="bulk-move"
                aria-label="選択したメールを移動"
                value=""
                disabled={paging}
                onChange={(event) => { if (event.target.value) void bulkMove(event.target.value); }}
              >
                <option value="">移動…</option>
                {FOLDERS.filter(item => item.key !== folder && !item.virtual).map(item => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </select>
              <button type="button" title="選択を解除" onClick={() => clearSelection()}>解除</button>
            </span>}
          </div>
          {folder === 'trash' && <p className="muted retention-note">ゴミ箱のメールは一定期間（既定 30 日）を過ぎると自動的に削除されます。</p>}
          {loading && !data && <div aria-hidden="true">{Array.from({ length: 6 }, (_, index) => <div key={index} className="skeleton-row"><span className="skeleton line-title" /><span className="skeleton line-sub" /></div>)}</div>}
          {loading && <span className="sr-only" role="status">メールを読み込み中…</span>}
          {error && <div className="list-error">
            <p className="error" role="alert">{error}</p>
            <button type="button" disabled={loading} onClick={() => { setOlder([]); setHasMore(null); setRevision(value => value + 1); }}>{loading ? '再読み込み中…' : '再読み込み'}</button>
          </div>}
          {!error && items.length === 0 && (!loading || data) && (() => {
            const advanced = Boolean(appliedFilters.after || appliedFilters.until || appliedFilters.attachment);
            const filtered = Boolean(search || unreadOnly || starredOnly || advanced);
            // Only claim "no stars"/"no unread" when that toggle is the sole reason.
            const onlyStarred = starredOnly && !unreadOnly && !search && !advanced;
            const onlyUnread = unreadOnly && !starredOnly && !search && !advanced;
            const heading = onlyStarred ? 'スター付きのメールはありません'
              : onlyUnread ? '未読のメールはありません'
                : filtered ? '該当するメールがありません'
                  : 'メールはありません';
            const hint = search ? '別のキーワードで検索してみてください。'
              : onlyStarred ? 'メール一覧のスターを付けると、ここに表示されます。'
                : onlyUnread ? 'このフォルダーの未読はすべて既読になっています。'
                  : filtered ? '検索条件や絞り込みが適用されています。'
                    : currentFolder.empty;
            const icon = onlyStarred ? 'star' : filtered ? 'search' : currentFolder.icon;
            return <div className="empty">
              <span className="empty-icon"><Icon name={icon} size={22} /></span>
              <h3>{heading}</h3>
              <p>{hint}</p>
              {filtered && <button type="button" className="empty-clear" onClick={clearAllFilters}>絞り込みを解除</button>}
            </div>;
          })()}
          {items.map(mail => {
            const isSelected = mail.message_id === messageId;
            return <SwipeRow
              key={mail.id}
              onSwipeLeft={folder === 'trash' ? undefined : () => void act(mail, { folder: 'trash' })}
              onSwipeRight={() => void act(mail, { is_starred: mail.is_starred ? 0 : 1 }, false)}
            >
              <div className={`message-row ${isSelected ? 'selected' : ''} ${mail.is_read ? '' : 'unread'}`}>
              <label className="row-check-hit">
                <input className="row-check" type="checkbox" checked={checked.has(mail.id)} onChange={() => toggleCheck(mail.id)} aria-label={`${mail.subject || '（件名なし）'}を選択`} />
              </label>
              <Link className="message-link" aria-label={`${mail.subject || '（件名なし）'}（${mail.is_read ? '既読' : '未読'}）`} to={`/mailboxes/${encodeURIComponent(mailbox.id)}/messages/${encodeURIComponent(mail.message_id)}?folder=${folder}`} aria-current={isSelected ? 'page' : undefined} onClick={(event) => { if (folder === 'drafts') { event.preventDefault(); void openDraft(mail); } }}>
                <span className="unread-dot" aria-hidden="true" />
                <span className="message-main">
                  <span className="message-top"><span className="subject-line"><span className="subject"><Highlight text={mail.subject || '（件名なし）'} query={search} /></span>{mail.attachment_count ? <span className="attachment-flag" title={`添付 ${mail.attachment_count} 件`} aria-label={`添付 ${mail.attachment_count} 件`}><Icon name="paperclip" size={11} />{mail.attachment_count}</span> : null}</span>{mail.snoozed_until ? <span className="snooze-label" title="スヌーズ中"><Icon name="clock" size={10} />{formatSnooze(mail.snoozed_until)}</span> : null}<time dateTime={mail.created_at}>{listDate(mail.created_at)}</time></span>
                  <span className="sender"><Highlight text={senderLabel(mail.from_address)} query={search} /></span>
                </span>
              </Link>
              <div className="message-actions">
                <button type="button" className={mail.is_starred ? 'starred' : ''} aria-pressed={Boolean(mail.is_starred)} aria-label={mail.is_starred ? 'スターを外す' : 'スターを付ける'} title={mail.is_starred ? 'スターを外す' : 'スターを付ける'} onClick={() => void act(mail, { is_starred: mail.is_starred ? 0 : 1 }, false)}><Icon name={mail.is_starred ? 'starFilled' : 'star'} size={15} /></button>
                <button type="button" aria-label={mail.is_read ? '未読にする' : '既読にする'} title={mail.is_read ? '未読にする' : '既読にする'} onClick={() => void act(mail, { is_read: mail.is_read ? 0 : 1 }, false)}><Icon name={mail.is_read ? 'mail' : 'mailOpen'} size={15} /></button>
                {folder === 'trash'
                  ? <button type="button" aria-label="完全に削除" title="完全に削除" onClick={() => void purge(mail)}><Icon name="trash" size={15} /></button>
                  : <span className="move-control" title="フォルダへ移動">
                    <Icon name="move" size={15} />
                    <select
                      aria-label="フォルダへ移動"
                      value=""
                      onChange={(event) => { if (event.target.value) void moveMail(mail, event.target.value); }}
                    >
                      <option value="">移動…</option>
                      {FOLDERS.filter((item) => item.key !== folder && !item.virtual).map((item) => (
                        <option key={item.key} value={item.key}>{item.label}</option>
                      ))}
                    </select>
                  </span>}
              </div>
              </div>
            </SwipeRow>;
          })}
          {data && (hasMore ?? data.hasMore) && <div className="list-footer"><button className="load-more" disabled={paging} onClick={() => void more()}>{paging ? '読み込み中…' : '以前のメールを読み込む'}</button></div>}
          {pagingError && <p className="error" role="alert">{pagingError}</p>}
        </section>
        <section className="message-detail" aria-label="メール本文" ref={detailRef} tabIndex={-1}>
          {messageId && <Link className={`detail-back${selected?.subject ? ' with-subject' : ''}`} to={`/mailboxes/${encodeURIComponent(mailbox.id)}?folder=${folder}`}><Icon name="back" size={15} /><span className="detail-back-label">一覧へ戻る</span>{selected && <>
            <span className={`read-state ${selected.is_read ? 'is-read' : 'is-unread'}`}>{selected.is_read ? '既読' : '未読'}</span>
            <span className="detail-subject">{selected.subject || '（件名なし）'}</span>
          </>}</Link>}
          {messageId ? <MessageView
            key={messageId}
            id={messageId}
            mailboxId={mailbox.id}
            folder={folder}
            selfAddress={mailbox.address}
            aliasAddresses={aliasAddresses}
            isRead={selected?.is_read}
            isStarred={selected?.is_starred}
            labels={labels}
            assignedLabelIds={selectedLabelIds}
            onToggleLabel={(label) => void toggleSelectedLabel(label)}
            rawHref={selected ? `/api/v1/mailboxes/${encodeURIComponent(mailbox.id)}/messages/${encodeURIComponent(selected.id)}/raw` : undefined}
            onToggleRead={() => { if (selected) void act(selected, { is_read: selected.is_read ? 0 : 1 }, false); }}
            onToggleStar={() => { if (selected) void act(selected, { is_starred: selected.is_starred ? 0 : 1 }, false); }}
            onMove={(target) => void moveSelected(target)}
            onDuplicate={folder === 'sent' && messageId && canSend ? () => void duplicateToDraft() : undefined}
            snoozedUntil={selected?.snoozed_until ?? null}
            onSnooze={(until) => {
              if (!selected) return;
              void act(selected, { snoozed_until: until }, true);
              showToast(until ? `スヌーズしました（${formatSnooze(until)}）` : 'スヌーズを解除しました', null, 4000);
            }}
            onReply={(draft) => { setComposing(false); setReply(draft); }}
            onPrev={prevMail ? () => openMail(prevMail) : undefined}
            onNext={nextMail ? () => openMail(nextMail) : undefined}
          /> : <div className="empty reader-placeholder"><span className="empty-icon"><Icon name="mailOpen" size={24} /></span><h2>メールを選択</h2><p>一覧からメールを選んで、内容を確認できます。</p></div>}
        </section>
      </div>}
    </main>
    <nav className={`mobile-nav${composerOpen || autoReplyOpen ? ' hidden' : ''}`} aria-label="クイック操作">
      <button type="button" className={folder === 'inbox' && !starredOnly && !scheduledOpen && !composerOpen ? 'active' : ''} onClick={() => selectFolder('inbox')}>
        <Icon name="inbox" size={19} /><span>受信</span>
      </button>
      <button type="button" className={starredOnly ? 'active' : ''} onClick={() => { setParams({ folder: 'inbox', starred: '1' }); }}>
        <Icon name="star" size={19} /><span>スター</span>
      </button>
      <button type="button" className="mobile-compose" onClick={openCompose} disabled={!canSend}>
        <span className="mobile-fab"><Icon name="plus" size={22} /></span><span>作成</span>
      </button>
      <button type="button" onClick={() => { window.scrollTo({ top: 0, behavior: 'smooth' }); searchRef.current?.focus(); }}>
        <Icon name="search" size={19} /><span>検索</span>
      </button>
      <button type="button" className={scheduledOpen ? 'active' : ''} onClick={() => { clearCompose(); setScheduledOpen(true); }}>
        <Icon name="clock" size={19} /><span>予約</span>
      </button>
      <button type="button" className={sidebarOpen ? 'active' : ''} aria-expanded={sidebarOpen} aria-controls="mailbox-sidebar" onClick={() => { const next = !sidebarOpen; setSidebarOpen(next); if (next) window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
        <Icon name="menu" size={19} /><span>フォルダ</span>
      </button>
    </nav>
    <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} actions={paletteActions} />
    <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
  </>;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

/** JST date input → ISO bound; `endExclusive` adds a day so the end date is inclusive. */
function dayBoundaryIso(value: string, endExclusive = false): string | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00+09:00`);
  if (Number.isNaN(date.getTime())) return undefined;
  if (endExclusive) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString();
}
