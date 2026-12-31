/** Shared contracts between the server core, the storage backends and the state stores. */

export type Role = 'owner' | 'editor';

export interface SiteConfig {
  /** Shown in the admin. */
  siteName: string;
  /** Folder inside the repository that holds the site's files ("." for the repository root). */
  root: string;
  /** Glob-like patterns (relative to root) for pages people can edit. */
  pages: string[];
  /** Patterns that are never listed or editable. */
  exclude: string[];
  /** Folder (relative to root) where uploaded images go. */
  mediaDir: string;
  /** Other folders (relative to root) to show in the media library. */
  mediaExtraDirs: string[];
  /** True when /about is served from about.html. */
  cleanUrls: boolean;
  /** Public address of the site. Empty means "the address the admin is opened on". */
  liveUrl: string;
  /** Discover additional pages from a sitemap, relative to the visitor site. */
  sitemap?: boolean | string;
  /** Where the admin is mounted. */
  basePath: string;
  storage:
    | { type: 'local'; remote?: string; branch?: string }
    | { type: 'github'; repo: string; branch: string; apiUrl?: string };
  /** Where users, invites and requests are kept. "file" needs a writable folder, "branch" keeps them on a Git branch. */
  state: { type: 'file'; dir?: string } | { type: 'branch'; branch?: string };
  /** White-label details for whoever built the site. */
  brand: { name: string; url: string; logo: string; accent: string; supportEmail: string };
  /** What people with the editor role may do. Owners can do everything. */
  editor: { structure: boolean; pages: boolean; seo: boolean; media: boolean };
  /** Script hosts that are not loaded inside the editor preview (visitor tracking and the like). */
  blockInEditor: string[];
  /** Called with a JSON body when something happens (publish, invite, change request). */
  webhook: string;
  /** How the commits are made and pushed. */
  git: {
    /** True to push a developer's own unpushed work in the folder along with the next publish. */
    pushCodeUpdates: boolean;
    /** False to leave the line `Published-with: Pagemancer <version>` out of the commits. */
    publishedWith?: boolean;
  };
  /** Groups of pages made from a template, such as blog posts. */
  collections: CollectionConfig[];
}

export interface CollectionConfig {
  /** Label, such as "Blog posts". */
  name: string;
  /** Folder (relative to root) that holds the pages. */
  dir: string;
  /** Page to copy when making a new one. Empty means "the newest page in the folder". */
  template: string;
}

export interface FileEntry {
  /** Path relative to the site root, with forward slashes. */
  path: string;
  /** Git blob id of the content. */
  sha: string;
  size: number;
}

export interface Change {
  path: string;
  /** New text content. */
  content?: string;
  /** New binary content. */
  base64?: string;
  delete?: boolean;
  /** Blob id the change was based on. null means "the file must not exist yet". undefined skips the check. */
  baseSha?: string | null;
}

export interface Author {
  name: string;
  email: string;
}

export interface CommitInfo {
  id: string;
  message: string;
  author: string;
  email: string;
  /** ISO time. */
  date: string;
  /** True when the change was published from the admin, false when it came from code. */
  viaEditor: boolean;
  files: { path: string; status: 'added' | 'modified' | 'removed' }[];
}

/**
 * Why a saved change has not reached the publishing branch: someone changed the same lines there, it could not be reached,
 * or a developer has changes in this folder that they have not pushed and that would go out with it.
 */
export type NotSent = 'conflict' | 'unreachable' | 'developer';

export interface CommitResult {
  commit?: string;
  /** Set when the change is saved here but could not be pushed. It is sent again on a later sync. */
  notSent?: NotSent;
  /** Set only after confirming every file is already served to visitors. */
  live?: boolean;
  /** Files that changed underneath the person, with what they hold now. */
  conflicts?: { path: string; sha: string | null }[];
}

export interface Storage {
  /** Short provider name for the settings screen. */
  kind: string;
  /** Current commit id, or '' for a folder with no history yet. */
  head(): Promise<string>;
  /** Every file under the site root. */
  list(): Promise<FileEntry[]>;
  /** File content now, or at an older commit. null when it does not exist. */
  read(path: string, ref?: string): Promise<{ bytes: Uint8Array; sha: string } | null>;
  /** Write several files as one commit. Nothing is written when any base id is out of date. */
  commit(input: { message: string; author: Author; changes: Change[] }): Promise<CommitResult>;
  /** Newest first. Only commits that touched the site root. */
  history(opts: { path?: string; limit: number; skip?: number }): Promise<CommitInfo[]>;
  /** Undo one commit with a new commit. */
  revert(id: string, author: Author): Promise<{ commit?: string; conflict?: boolean; notSent?: NotSent }>;
  /**
   * The files one commit changed, read from Git by its exact id. Empty when the commit is not part of the published history.
   * A file outside the site root is listed with a path that starts with "../".
   */
  filesOf?(id: string): Promise<CommitInfo['files']>;
  /** Bring in what others pushed, when that needs nothing but moving forward. Never commits, pushes or rewrites anything, so a page that is only opened may call it. */
  refresh?(): Promise<void>;
  /** Commit what was changed in the folder outside the admin, so History is complete. */
  snapshot?(): Promise<void>;
  /** Bring in changes made elsewhere and send what is waiting. It can commit and push, so only something the person pressed may call it. `caughtUp` means it sent changes an earlier push could not, and `commit` is the one it sent. */
  sync(): Promise<{ caughtUp?: boolean; commit?: string } | void>;
  /** True while a saved change is waiting to reach the publishing branch. */
  notSent?(): boolean;
  /** Get ready to read these files. Lets a remote store fetch them together instead of one by one. */
  warm?(paths: string[]): Promise<void>;
}

export interface StateStore {
  get<T>(key: string): Promise<T | null>;
  /** Read, change and write back as one step. Return undefined from fn to leave the value alone. */
  update<T>(key: string, fn: (cur: T | null) => T | undefined): Promise<T | null>;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** scrypt hash, hex. Empty until the person sets a password from their invite. */
  hash: string;
  salt: string;
  createdAt: string;
  lastLoginAt: string;
  /** Bumped to sign the person out everywhere. */
  tokenVersion: number;
  /** One-time link token (sha256 hex) for an invite or a password reset, with its expiry. */
  linkHash: string;
  linkExpires: string;
}

export interface ChangeRequest {
  id: string;
  from: string;
  page: string;
  text: string;
  createdAt: string;
  status: 'open' | 'done';
}

/** What the editor knows about its own copy, for a note somebody chooses to write. Never anything about the site or the person. */
export interface About {
  version: string;
  /** What the site is built with, in plain words. */
  framework: string;
  system: string;
  /** The first number of the Node.js version. */
  node: string;
}

export interface Env {
  /** Signs session cookies. */
  secret: string;
  /** Lets the first person create the owner account. */
  setupCode: string;
  githubToken: string;
}
