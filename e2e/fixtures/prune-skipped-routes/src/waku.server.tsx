import { fsRouter } from 'waku';
import adapter from 'waku/adapters/default';

const router = fsRouter(import.meta.glob('./pages/**/*.{tsx,ts}'), {
  unstable_skipBuild: (routePath) => routePath.startsWith('/skipped-'),
});

export default adapter(router);
