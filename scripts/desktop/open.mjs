// The picker passes a folder as data. It is never pasted into a shell command.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realpathSync, statSync } from 'node:fs';
import { resolve, parse } from 'node:path';
const here = fileURLToPath(new URL('.', import.meta.url));
function pick() {
  const options = { encoding: 'utf8', cwd: here, stdio: ['inherit', 'pipe', 'inherit'] };
  if (process.platform === 'darwin') return execFileSync('/usr/bin/osascript', ['-e',
    'try\nreturn POSIX path of (choose folder with prompt "Choose a website folder you trust. A project may run its own startup script.")\non error number -128\nreturn ""\nend try'], options);
  if (process.platform === 'win32') return execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command',
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $d=New-Object Windows.Forms.FolderBrowserDialog; $d.Description='Choose a website folder you trust. A project may run its own startup script.'; $d.ShowNewFolderButton=$false; if ($d.ShowDialog() -eq 'OK') { [Console]::Write($d.SelectedPath) }"], options);
  return execFileSync('wish', [resolve(here, 'pick.tcl')], options);
}
try {
  if (Number(process.versions.node.split('.')[0]) < 20) throw Error('Install Node.js 20 or newer and open Pagemancer again.');
  const folder = (process.argv[2] ?? pick()).replace(/\r?\n$/, '');
  if (!folder) process.exit(0);
  const dir = realpathSync(folder);
  if (!statSync(dir).isDirectory() || dir === parse(dir).root || dir === realpathSync(here)) throw Error('Choose the folder containing your website.');
  process.chdir(dir);
  const cli = new URL('./dist/cli.mjs', import.meta.url);
  process.argv = [process.execPath, fileURLToPath(cli), 'start', dir];
  await import(cli.href);
} catch (e) {
  console.error(e.code === 'ENOENT' ? 'Check that the folder still exists. On Linux, install Tk for the folder picker.' : e.message);
  console.error('You can also open Edit offline.html in this folder to edit a copy.');
  process.exitCode = 1;
}
