import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { self } from './self.ts';
import { applySetup, planSetup, tokenPage, type SetupOptions, type SetupPlan } from './setup.ts';

function describe(plan: SetupPlan) {
  const git = { local: 'Local repository', github: 'GitHub remote found', missing: 'No repository found' };
  console.log('\nSite      ' + plan.label);
  console.log('Host      ' + (plan.host === 'unknown' ? 'Not identified' : plan.host));
  console.log('Git       ' + git[plan.git]);
  console.log('Admin     ' + (plan.mode === 'next' ? 'Next.js route at ' + plan.basePath : plan.mode === 'function' ? 'Function at ' + plan.basePath : 'Standalone server'));
  console.log('Edits     ' + (plan.storage === 'github' ? 'GitHub' : 'Local files'));
  console.log('');
  for (const file of plan.files) console.log(({ keep: 'Keep      ', change: 'Change    ', create: 'Create    ' })[file.action] + file.path);
  for (const message of plan.warnings) console.log('Check     ' + message);
  if (plan.missingEnv.length) console.log('Unset in this shell    ' + plan.missingEnv.join(', '));
  for (const message of plan.blockers) console.log('Fix       ' + message);
}

export async function runWizard(command: 'setup' | 'doctor', args: string[], flags: Record<string, string | boolean>): Promise<number> {
  if (args.length > 1) throw new Error('Choose one site folder.');
  const dir = resolve(args[0] || '.');
  const options: SetupOptions = {};
  for (const [key, value] of Object.entries(flags)) {
    if (['yes', 'json', 'dry-run'].includes(key)) {
      if (value !== true) throw new Error('Use --' + key + ' without a value.');
    } else if (['mode', 'storage', 'host', 'repo', 'branch', 'url'].includes(key)) {
      if (typeof value !== 'string' || !value.trim()) throw new Error('Provide a value for --' + key + '.');
      Object.assign(options, { [key]: value });
    } else throw new Error('Unknown setup option. Run pagemancer help to see the choices.');
  }

  const reviewOnly = command === 'doctor' || !!flags['dry-run'];
  const interactive = !reviewOnly && !flags.yes && !flags.json && process.stdin.isTTY && process.stdout.isTTY;
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  try {
    if (rl) {
      const initial = await planSetup(dir, { ...options, url: undefined });
      console.log('\nFound ' + initial.label + '. You can review all files before setup writes them.');
      async function choose<const T extends string>(question: string, choices: readonly T[], fallback: T): Promise<T> {
        while (true) {
          const answer = (await rl!.question(question + ' (' + choices.join('/') + ') [' + fallback + '] ')).trim().toLowerCase();
          if (!answer) return fallback;
          const value = choices.find(item => item === answer);
          if (value) return value;
          console.log('Choose ' + choices.join(' or ') + '.');
        }
      }
      if (!options.host) options.host = await choose('Where does the site run?', ['server', 'vercel', 'netlify', 'cloudflare', 'unknown'], initial.host);
      if (!options.mode && initial.mode === 'next') {
        options.mode = await choose('Add a Next.js route or use a standalone preview?', ['next', 'standalone'], initial.mode);
      }
      if (!options.storage && !initial.files.some(file => file.path === 'site-admin.config.json' && file.action === 'keep')) {
        const github = options.mode !== 'standalone' && ['vercel', 'netlify', 'cloudflare'].includes(options.host);
        options.storage = await choose('Where should edits go?', ['local', 'github'], github ? 'github' : 'local');
      }
      if (options.storage === 'github') {
        if (!options.repo && initial.git !== 'github') options.repo = (await rl.question('Private repository (owner/name) ')).trim();
        if (!options.branch) options.branch = (await rl.question('Publishing branch (Enter for the detected branch) ')).trim() || undefined;
      }
      if (!options.url) options.url = (await rl.question('Site address to check (Enter to stay offline) ')).trim() || undefined;
    }

    const plan = await planSetup(dir, options);
    if (!flags.json) describe(plan);
    const bad = plan.blockers.length > 0;
    let install = !bad && !reviewOnly && flags.yes === true;
    if (rl && !bad && plan.files.some(file => file.action !== 'keep')) {
      const changes = plan.files.some(file => file.action === 'change');
      install = /^y(es)?$/i.test((await rl.question('\n' + (changes ? 'Write' : 'Create') + ' the listed files? [y/N] ')).trim());
    }
    const token = tokenPage(plan);
    const created = install ? applySetup(plan) : [];
    if (flags.json) console.log(JSON.stringify({ ...plan, created }));
    else {
      if (bad) console.log('\nResolve the items marked Fix and run setup again. No files changed.');
      else {
        if (created.length) console.log('\nSetup wrote ' + created.length + (created.length === 1 ? ' file.' : ' files.'));
        else if (!plan.files.some(file => file.action !== 'keep')) console.log('\nThe files are already in place.');
        else console.log('\nNo files changed. Run ' + self() + ' setup in the project folder and confirm the plan, or add --yes.');
        for (const [index, step] of plan.nextSteps.entries()) console.log((index + 1) + '. ' + step);
        // Only on a person's own screen, never in a log. Nothing keeps a copy.
        if (created.length && plan.storage === 'github' && process.stdout.isTTY) {
          console.log('\nMake the token here. GitHub fills in the form. Under Repository access, choose "Only select repositories" and pick this one:\n  ' + token);
          console.log('\nCopy these two into your host now. They are shown once and saved nowhere.');
          console.log('  SITE_ADMIN_SECRET      ' + randomBytes(32).toString('hex'));
          console.log('  SITE_ADMIN_SETUP_CODE  ' + randomBytes(8).toString('hex'));
        }
      }
    }
    return bad || (command === 'doctor' && plan.missingEnv.length > 0) ? 1 : 0;
  } finally {
    rl?.close();
  }
}
