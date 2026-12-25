import { useState } from 'preact/hooks';
import type { Impact } from '../engine/impact-scope.ts';
import { routeTitle } from './lib.ts';
import { useStore } from './store.ts';

/** Page names can repeat on location pages. Keep the address alongside each name. */
export function ScopeNotice({ scope, label }: { scope: Impact; label?: string }) {
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(30);
  const routes = useStore((s) => s.site?.routes);
  const { kind, pages, generated } = scope;
  const prefix = label ? label + ' · ' : '';
  if (kind === 'page') return <span class="small muted">{prefix}This page only</span>;
  const title = kind === 'unknown' ? 'Other pages may use this too' : generated ? 'Shared template' : 'Shared content';
  return (
    <div class="banner" style="padding:8px 10px;font-size:13px;overflow-wrap:anywhere">
      <b>{prefix}{title}</b>
      <div>Publishing changes this everywhere it appears.</div>
      {pages.length > 0 && (
        <details style="margin-top:4px" onToggle={e => setExpanded(e.currentTarget.open)}>
          <summary style="cursor:pointer;font-weight:560">
            {pages.length === 1 ? 'See the page we found' : 'See ' + pages.length + ' pages that may change'}
          </summary>
          {expanded ? (
            <ul style="margin:6px 0 0;padding:0;list-style:none;max-height:140px;overflow:auto">
              {pages.slice(0, limit).map(url => <li key={url}>{routeTitle(url, routes)} <span style="opacity:0.8">({url})</span></li>)}
              {pages.length > limit ? <li><button type="button" class="btn sm" onClick={() => setLimit(limit + 50)}>Show more pages</button></li> : null}
            </ul>
          ) : null}
        </details>
      )}
    </div>
  );
}
