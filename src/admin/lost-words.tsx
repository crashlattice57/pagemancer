/** Words that could not be put back by themselves after a code change. Shown until the person discards them. */
import { fileLabel, routeTitle } from './lib.ts';
import { discardLost } from './live-store.ts';
import { toast, useStore } from './store.ts';
import { Btn, copyText } from './ui.tsx';

export function LostNotice() {
  const lost = useStore((s) => s.lost);
  const routes = useStore((s) => s.site?.routes);
  if (!lost.length) return null;
  /** The page a file makes, or the part of the site it holds when it is on several pages. */
  const place = (file: string) => {
    const made = (routes || []).filter((r) => r.file === file);
    return made.length === 1 ? routeTitle(made[0].url, made) : fileLabel(file);
  };
  return (
    <>
      {lost.map((w) => (
        <div key={w.id} class="banner lost-words" role="status">
          <span><b>{place(w.file)}:</b> the site's code changed, and your words could not be put back in their place. Copy them, then make the change again.</span>
          <blockquote>{w.words}</blockquote>
          <div class="row wrap" style="gap:6px">
            <Btn
              size="sm"
              onClick={async () => {
                if (await copyText(w.words)) toast('Copied.');
                else toast('Your words could not be copied. Select them in the notice and copy them from there.', 'error');
              }}
            >
              Copy my words
            </Btn>
            <Btn size="sm" kind="quiet" class="danger" onClick={() => discardLost(w.id)}>Discard</Btn>
          </div>
        </div>
      ))}
    </>
  );
}
