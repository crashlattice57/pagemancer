/** Public entry: everything needed to mount the admin inside your own server. */
export * from './core.ts';
export { Auth } from './server/auth.ts';
export { createLocalStorage } from './server/storage/local.ts';
export { createGitHubStorage } from './server/storage/github.ts';
export { createFileState } from './server/state/file.ts';
export { createBranchState } from './server/state/branch.ts';
export { createSourceReader } from './server/source.ts';
export { ASSETS, VERSION } from './server/assets.gen.ts';
export { loadSite, startServer, readConfig, resolveStatic, CONFIG_FILE } from './adapters/node.ts';
export { toRequest, sendResponse } from './adapters/http.ts';
export { fromConfig } from './adapters/serverless.ts';
export { detect, type Detected } from './cli/detect.ts';
export { routesFromFiles } from './engine/routes.ts';
export { routesFromManifest } from './engine/manifests.ts';
