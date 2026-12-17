/** Title, description and sharing image for one page. Used inside the editor and from the Google screen. */
import { useEffect, useState } from 'preact/hooks';
import { get } from './api.ts';
import { say } from './errors.ts';
import { readHead, writeHead, type HeadFields } from '../engine/head.ts';
import { SourceDoc } from '../engine/source.ts';
import { MediaPicker, fileUrl } from './media-lib.tsx';
import { getState, putDraft, toast, useStore, type Draft } from './store.ts';
import { resolveRef, seoAllowed } from './lib.ts';
import { Btn, Field, Modal } from './ui.tsx';

/** The unpublished version of a page if there is one, otherwise the page as it is on the site. */
export async function loadDraft(path: string): Promise<Draft> {
  const existing = getState().drafts[path];
  if (existing) return existing;
  const f = await get<{ content: string; sha: string }>(`file?path=${encodeURIComponent(path)}`);
  return { path, baseSha: f.sha, baseContent: f.content, content: f.content, updatedAt: Date.now() };
}

export function siteOrigin(): string {
  const boot = getState().boot;
  return boot?.publicUrl || boot?.liveUrl || location.origin;
}

export function PageSettingsForm({ path, url, initial, onSave, busy, onDirty }: { path: string; url: string; initial: HeadFields; onSave: (patch: Partial<HeadFields>) => void; busy?: boolean; onDirty?: (dirty: boolean) => void }) {
  const [v, setV] = useState<HeadFields>(initial);
  const [picking, setPicking] = useState(false);
  const canSeo = useStore((s) => seoAllowed(s.boot));
  useEffect(() => setV(initial), [path, initial.title, initial.description, initial.ogImage, initial.noindex, initial.ogTitle, initial.ogDescription]);
  const dirty = (Object.keys(v) as (keyof HeadFields)[]).some((k) => v[k] !== initial[k]);
  useEffect(() => onDirty?.(dirty), [dirty]);
  const origin = siteOrigin();
  const shown = `${origin.replace(/^https?:\/\//, '')}${url === '/' ? '' : url.replace(/\//g, ' › ')}`;
  const media = useStore((s) => s.site?.media);
  const staged = useStore((s) => s.staged);
  /** The sharing image is written as a full address. When it is one of the site's own files, show the saved copy. */
  const ogPath = (() => {
    if (!v.ogImage) return null;
    const local = resolveRef(path, v.ogImage.replace(origin, ''));
    if (local) return local;
    try {
      const own = decodeURIComponent(new URL(v.ogImage).pathname.replace(/^\/+/, ''));
      return staged[own] || (media || []).some((m) => m.path === own) ? own : null;
    } catch {
      return null;
    }
  })();
  const ogSrc = v.ogImage ? (ogPath ? fileUrl(ogPath) : v.ogImage) : '';

  function save() {
    const patch: Partial<HeadFields> = {};
    for (const k of Object.keys(v) as (keyof HeadFields)[]) if (v[k] !== initial[k]) (patch as any)[k] = v[k];
    onSave(patch);
  }

  return (
    <div class="col" style="gap:16px">
      {!canSeo ? <p class="muted small">You can look at these settings. Only an owner can change them.</p> : null}
      <Field label="Page title" count={v.title.length} max={60} hint="Shown in the browser tab and as the headline on Google.">
        <input class="input" value={v.title} disabled={!canSeo} onInput={(e) => setV({ ...v, title: e.currentTarget.value })} />
      </Field>
      <Field label="Description" count={v.description.length} max={160} hint="One or two sentences Google can show under the headline.">
        <textarea class="textarea" value={v.description} disabled={!canSeo} onInput={(e) => setV({ ...v, description: e.currentTarget.value })} />
      </Field>
      <div>
        <div class="label" style="margin-bottom:6px">On Google</div>
        <div class="serp">
          <div class="u">{shown}</div>
          <div class="t">{v.title || 'This page has no title yet'}</div>
          <div class="d">{v.description || 'Without a description, Google picks some words from the page.'}</div>
        </div>
      </div>
      <div>
        <div class="label" style="margin-bottom:6px">When shared in a message or on social media</div>
        <div class="share">
          <div class="im" style={ogSrc ? `background-image:url("${ogSrc}")` : ''}>{ogSrc ? '' : 'No sharing image'}</div>
          <div class="tx">
            <b>{v.ogTitle || v.title || 'Page title'}</b>
            <span>{v.ogDescription || v.description}</span>
          </div>
        </div>
        {canSeo ? (
          <div class="row wrap" style="gap:6px;margin-top:8px">
            <Btn size="sm" icon="image" onClick={() => setPicking(true)}>{v.ogImage ? 'Change image' : 'Add image'}</Btn>
            {v.ogImage ? <Btn size="sm" kind="quiet" onClick={() => setV({ ...v, ogImage: '' })}>Remove image</Btn> : null}
          </div>
        ) : null}
      </div>
      <label class="check">
        <input type="checkbox" checked={v.noindex} disabled={!canSeo} onChange={(e) => setV({ ...v, noindex: e.currentTarget.checked })} />
        <span>
          <b>Hide this page from Google</b>
          <br />
          <span class="small muted">People with the link can still open it.</span>
        </span>
      </label>
      {canSeo ? (
        <Btn kind="primary" disabled={!dirty} busy={busy} onClick={save}>
          {dirty ? 'Save page settings' : 'No changes to save'}
        </Btn>
      ) : null}
      {picking ? (
        <MediaPicker
          title="Choose a sharing image"
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setV({ ...v, ogImage: `${origin}/${p}` });
            setPicking(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** Page settings as a pop-up that works without opening the editor. Saves into the unpublished changes. */
export function PageSettingsModal({ path, url, onClose }: { path: string; url: string; onClose: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [fields, setFields] = useState<HeadFields | null>(null);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    loadDraft(path)
      .then((d) => {
        setDraft(d);
        setFields(readHead(new SourceDoc(d.content)));
      })
      .catch((e) => setError(say(e)));
  }, [path]);
  return (
    <Modal title="Page settings" onClose={onClose} dirty={dirty}>
      {error ? <p class="error-text">{error}</p> : !draft || !fields ? (
        <div style="display:grid;place-items:center;padding:30px"><span class="spin" /></div>
      ) : (
        <PageSettingsForm
          path={path}
          url={url}
          initial={fields}
          onDirty={setDirty}
          onSave={(patch) => {
            try {
              const doc = new SourceDoc(draft.content);
              writeHead(doc, patch);
              putDraft({ ...draft, content: doc.text });
              toast('Saved. Publish when you are ready.');
              onClose();
            } catch (e) {
              toast(say(e), 'error');
            }
          }}
        />
      )}
    </Modal>
  );
}
