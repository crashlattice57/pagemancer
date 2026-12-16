// The whole admin for this site. On a real project the import is 'pagemancer/vercel'.
import { vercel } from '../../../../dist/vercel.mjs';

export default vercel({
  siteName: 'Three Parks',
  basePath: '/pagemancer',
  root: 'site',
  mediaDir: 'images',
  cleanUrls: true,
  storage: { type: 'github', repo: process.env.SITE_ADMIN_REPO, branch: process.env.SITE_ADMIN_BRANCH || 'main' },
});
