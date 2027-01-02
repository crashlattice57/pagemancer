import { useEffect, useRef, useState } from 'preact/hooks';
import { get, patch, post, type ChangeRequest } from '../api.ts';
import { takeAsk } from '../ask.ts';
import { pageName } from '../lib.ts';
import { routeTitle } from '../lib.ts';
import { loadSite, toast, useStore } from '../store.ts';
import { Btn, Field, timeAgo } from '../ui.tsx';

function RequestRow({ request, page, owner }: { request: ChangeRequest; page?: string; owner: boolean }) {
  const [status, setStatus] = useState(request.status);
  const [busy, setBusy] = useState(false);
  const open = status === 'open';

  async function toggle() {
    const next = open ? 'done' : 'open';
    setBusy(true);
    try {
      await patch(`requests/${encodeURIComponent(request.id)}`, { status: next });
      setStatus(next);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="item" style="align-items:flex-start;flex-wrap:wrap;overflow-wrap:anywhere">
      <div class="grow col" style="flex-basis:280px;gap:6px">
        <div class="row wrap">
          <span class={open ? 'pill warn' : 'pill ok'}>{open ? 'Open' : 'Done'}</span>
          {request.page && <b class="small">{page || request.page}</b>}
        </div>
        <p style="white-space:pre-wrap">{request.text}</p>
        <p class="small muted">{request.from} · {timeAgo(request.createdAt)}</p>
      </div>
      {owner && <Btn icon={open ? 'check' : 'undo'} busy={busy} onClick={toggle}>{open ? 'Mark done' : 'Reopen'}</Btn>}
    </div>
  );
}

export function RequestsScreen() {
  const { boot, site, siteLoading } = useStore((s) => s);
  const [requests, setRequests] = useState<ChangeRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const earlier = useRef<HTMLElement>(null);
  const pages = new Map<string, string>([...(site?.pages.map((p) => [p.path, pageName(p)] as const) ?? []), ...(site?.routes?.map((r) => [r.url, routeTitle(r.url, [r])] as const) ?? [])]);
  // Opened from words on a page: the page and what is known about them are filled in, and the new words go first.
  useEffect(() => {
    const ask = takeAsk();
    if (!ask) return;
    setPage(ask.page);
    setText(ask.text);
    setTimeout(() => {
      const gap = ask.text.indexOf('\n\n') + 2;
      field.current?.focus();
      field.current?.setSelectionRange(gap > 1 ? gap : ask.text.length, gap > 1 ? gap : ask.text.length);
    }, 0);
  }, []);

  async function load() {
    setLoading(true);
    try {
      const data = await get<{ requests: ChangeRequest[] }>('requests');
      setRequests(data.requests.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      setFailed(false);
    } catch (e) {
      setFailed(true);
      toast((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []);

  async function send() {
    setBusy(true);
    try {
      const { request } = await post<{ request: ChangeRequest }>('requests', { page, text: text.trim() });
      setRequests((prev) => [request, ...prev]);
      setPage('');
      setText('');
      toast('Sent.');
      if (failed) void load();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div class="page-head">
        <div style="overflow-wrap:anywhere">
          <h1>Ask for a change</h1>
          <p>Need something you cannot change yourself, like a new section or a different layout? Describe it here.{boot?.brand.name && ` ${boot.brand.name} will take it from there.`}</p>
        </div>
        <div class="row">
          <Btn icon="down" onClick={() => earlier.current?.scrollIntoView({ block: 'start' })}>Earlier requests</Btn>
        </div>
      </div>
      <form class="card pad col" style="gap:16px" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Field label="Page (optional)" for="sa-request-page">
          <select id="sa-request-page" class="select" aria-label="Page" disabled={!site || busy} value={page} onChange={(e) => setPage(e.currentTarget.value)}>
            <option value="">All pages</option>
            {page && !pages.has(page) ? <option value={page}>{page}</option> : null}
            {Array.from(pages, ([path, name]) => <option key={path} value={path}>{name}</option>)}
          </select>
          {!site && !siteLoading && <Btn onClick={() => loadSite()}>Reload pages</Btn>}
        </Field>
        <Field label="What should change?">
          <textarea class="textarea" aria-label="What should change?" ref={field} required maxLength={4000} rows={text.includes('\n') ? 9 : 4} disabled={busy} value={text} onInput={(e) => setText(e.currentTarget.value)} />
        </Field>
        <div class="row between wrap">
          <span class="small muted num">{text.length} / 4000</span>
          <Btn type="submit" kind="primary" busy={busy} disabled={loading || !text.trim()}>Send request</Btn>
        </div>
      </form>
      <section class="card" ref={earlier} style="scroll-margin-top:76px">
        <div class="card-head"><h2>Earlier requests</h2>{!loading && !failed && <span class="pill num">{requests.length}</span>}</div>
        {loading ? <div class="empty"><span class="spin" /></div> : failed ? (
          <div class="empty">
            <h2>Couldn’t load earlier requests</h2><p>Try loading the list again.</p>
            <Btn onClick={load} disabled={busy}>Try again</Btn>
          </div>
        ) : requests.length ? (
          <div class="list">
            {requests.map((r) => <RequestRow key={r.id} request={r} page={pages.get(r.page)} owner={boot?.user?.role === 'owner'} />)}
          </div>
        ) : (
          <div class="empty">
            <h2>No requests yet</h2><p>You can follow each request here after you send it.</p>
            <Btn onClick={() => field.current?.focus()}>Write a request</Btn>
          </div>
        )}
      </section>
    </>
  );
}
