import { useRef, useState } from 'preact/hooks';
import { fromZip, type Files, type Site } from './archive.ts';
import { delivery, hostingPaths } from './delivery.ts';

type Props = {
  site: Site;
  edits: Files;
  save: (name: string, data: BlobPart) => void;
  back: () => void;
  done: () => void;
};

export function Hosting({ site, edits, save, back, done }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [output, setOutput] = useState<ReturnType<typeof delivery>>();
  const [backup, setBackup] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  async function verify(file: File) {
    setError('');
    setBusy(true);
    setOutput(undefined);
    setConfirmed(false);
    setBackup(false);
    setDownloaded(false);
    try {
      if (file.size > 64 * 1024 * 1024) throw Error('Choose a ZIP smaller than 64 MB.');
      setOutput(delivery(site, edits, await fromZip(new Uint8Array(await file.arrayBuffer()))));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Choose a ZIP of the current website.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main class="project">
      <div class="name">
        <h1>Update a hosted site</h1>
        <button disabled={busy} onClick={back}>
          Back to review
        </button>
      </div>
      <p>For a plain HTML site you already manage in a hosting file manager. Nothing is sent to your host here.</p>
      <h2>1. Check the files you’ll replace</h2>
      <p>
        Download a fresh ZIP of the website folder from your host. Choose it here to compare the home page and each file
        below with your starting copy. This check only covers the ZIP you choose.
      </p>
      <ul>
        {hostingPaths(site, edits).map((p) => (
          <li>
            <code>{p}</code>
          </li>
        ))}
      </ul>
      <input
        type="file"
        accept=".zip"
        hidden
        ref={picker}
        aria-label="Current website ZIP"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) void verify(file);
          e.currentTarget.value = '';
        }}
      />
      <button disabled={busy} class={output ? '' : 'primary'} onClick={() => picker.current?.click()}>
        {busy ? 'Checking…' : 'Check current ZIP'}
      </button>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {output && (
        <>
          <p class="message" role="status">
            The files match. Both downloads contain only the files listed above.
          </p>
          <h2>2. Keep a way back</h2>
          <p>
            Save the original versions somewhere private. To undo this update, put those files back at the same paths.
            Check for newer edits first.
          </p>
          <button
            onClick={() => {
              save('restore-files.zip', output.restore.slice().buffer);
              setBackup(true);
            }}
          >
            Download restore files
          </button>
          {backup && (
            <label>
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.currentTarget.checked)} /> I
              have the restore ZIP and checked the file list.
            </label>
          )}
          <h2>3. Replace only the changed files</h2>
          <p>
            Extract update-files.zip on your device. In your host’s file manager, replace the matching files in the
            folder that holds index.html. Keep all other files. Never use this update for a host that replaces the
            entire site.
          </p>
          <button
            class="primary"
            disabled={!confirmed}
            onClick={() => {
              save('update-files.zip', output.update.slice().buffer);
              done();
              setDownloaded(true);
            }}
          >
            Download update files
          </button>
          {downloaded && (
            <p class="message" role="status">
              Check Downloads for update-files.zip. After uploading the changed files to your host, open the updated pages in a private tab to check them.{' '}
              <a href="https://pagemancer.com/#trial" target="_blank" rel="noreferrer">Tell us how it went (optional)</a>
            </p>
          )}
        </>
      )}
    </main>
  );
}
