import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createPages } from '../src/router/create-pages.js';

vi.mock('../src/server.js', () => ({
  deserializeRsc: vi.fn().mockResolvedValue(null),
  serializeRsc: vi.fn().mockResolvedValue(new Uint8Array([1])),
}));

const makeStream = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1]));
      controller.close();
    },
  });

describe('createPages - build-time pruning', () => {
  it('registers source file for each concrete static slug slice', async () => {
    // Regression: createSlice's static-slug branch returned before recording
    // the source file, so concrete slices were never marked prunable.
    const router = createPages(async ({ createSlice }) => {
      createSlice({
        render: 'static',
        id: 'preset/[id]',
        component: () => null,
        staticPaths: ['a', 'b'],
        unstable_sourceFile: 'pages/_slices/preset/[id].tsx',
      } as never);
      return null as never;
    });

    const register = vi.fn();
    await router.handleBuild({
      renderRsc: () => Promise.resolve(makeStream()),
      renderHtml: vi.fn().mockResolvedValue(new Response('<!doctype html>')),
      rscPathToFileName: (rscPath: string) => `dist/${rscPath}.txt`,
      saveBuildMetadata: vi.fn().mockResolvedValue(undefined),
      generateFile: vi.fn().mockResolvedValue(undefined),
      generateDefaultHtml: vi.fn().mockResolvedValue(undefined),
      unstable_registerPrunableFile: register,
    });

    expect(register).toHaveBeenCalledWith('pages/_slices/preset/[id].tsx');
  });

  it('keeps a static layout with staticPaths', async () => {
    const Layout = ({ children }: { children: ReactNode }) => children;
    const router = createPages(async ({ createLayout, createPage }) => [
      createLayout({
        render: 'static',
        path: '/',
        component: Layout,
        unstable_sourceFile: 'pages/_layout.tsx',
      }),
      createLayout({
        render: 'static',
        path: '/[lang]',
        staticPaths: ['en'],
        component: Layout,
        unstable_sourceFile: 'pages/[lang]/_layout.tsx',
      }),
      createPage({
        render: 'dynamic',
        path: '/[lang]/[slug]',
        component: () => null,
      }),
    ]);

    const register = vi.fn();
    await router.handleBuild({
      renderRsc: () => Promise.resolve(makeStream()),
      renderHtml: vi.fn().mockResolvedValue(new Response('<!doctype html>')),
      rscPathToFileName: (rscPath: string) => `dist/${rscPath}.txt`,
      saveBuildMetadata: vi.fn().mockResolvedValue(undefined),
      generateFile: vi.fn().mockResolvedValue(undefined),
      generateDefaultHtml: vi.fn().mockResolvedValue(undefined),
      unstable_registerPrunableFile: register,
    });

    expect(register).toHaveBeenCalledWith('pages/_layout.tsx');
    expect(register).not.toHaveBeenCalledWith('pages/[lang]/_layout.tsx');
  });

  it('keeps files of routes skipped at build time', async () => {
    // Regression: a route skipped via unstable_skipBuild is neither
    // prerendered nor element-cached, so runtime requests render it live.
    // Pruning its modules left the runtime with empty chunk stubs.
    const Layout = ({ children }: { children: ReactNode }) => children;
    const router = createPages(
      async ({ createLayout, createPage }) => [
        createLayout({
          render: 'static',
          path: '/',
          component: Layout,
          unstable_sourceFile: 'pages/_layout.tsx',
        }),
        createLayout({
          render: 'static',
          path: '/skipped-dynamic',
          component: Layout,
          unstable_sourceFile: 'pages/skipped-dynamic/_layout.tsx',
        }),
        createPage({
          render: 'static',
          path: '/',
          component: () => null,
          unstable_sourceFile: 'pages/index.tsx',
        }),
        createPage({
          render: 'static',
          path: '/skipped-static',
          component: () => null,
          unstable_sourceFile: 'pages/skipped-static/index.tsx',
        }),
        createPage({
          render: 'dynamic',
          path: '/skipped-dynamic',
          component: () => null,
          unstable_sourceFile: 'pages/skipped-dynamic/index.tsx',
        }),
      ],
      {
        unstable_skipBuild: (routePath) => routePath.startsWith('/skipped-'),
      },
    );

    const register = vi.fn();
    await router.handleBuild({
      renderRsc: () => Promise.resolve(makeStream()),
      renderHtml: vi.fn().mockResolvedValue(new Response('<!doctype html>')),
      rscPathToFileName: (rscPath: string) => `dist/${rscPath}.txt`,
      saveBuildMetadata: vi.fn().mockResolvedValue(undefined),
      generateFile: vi.fn().mockResolvedValue(undefined),
      generateDefaultHtml: vi.fn().mockResolvedValue(undefined),
      unstable_registerPrunableFile: register,
    });

    // the built route is still pruned
    expect(register).toHaveBeenCalledWith('pages/index.tsx');
    expect(register).toHaveBeenCalledWith('pages/_layout.tsx');
    // the skipped routes render at runtime, so their files must stay
    expect(register).not.toHaveBeenCalledWith('pages/skipped-static/index.tsx');
    expect(register).not.toHaveBeenCalledWith(
      'pages/skipped-dynamic/index.tsx',
    );
    expect(register).not.toHaveBeenCalledWith(
      'pages/skipped-dynamic/_layout.tsx',
    );
  });

  it('prunes a static layout shared by a built route and a skipped route', async () => {
    // The layout's render is cached at build time under its shared slot id
    // through the built route, so the file can still be pruned.
    const Layout = ({ children }: { children: ReactNode }) => children;
    const router = createPages(
      async ({ createLayout, createPage }) => [
        createLayout({
          render: 'static',
          path: '/shared',
          component: Layout,
          unstable_sourceFile: 'pages/shared/_layout.tsx',
        }),
        createPage({
          render: 'dynamic',
          path: '/shared/built',
          component: () => null,
        }),
        createPage({
          render: 'dynamic',
          path: '/shared/skipped',
          component: () => null,
        }),
      ],
      {
        unstable_skipBuild: (routePath) => routePath === '/shared/skipped',
      },
    );

    const register = vi.fn();
    await router.handleBuild({
      renderRsc: () => Promise.resolve(makeStream()),
      renderHtml: vi.fn().mockResolvedValue(new Response('<!doctype html>')),
      rscPathToFileName: (rscPath: string) => `dist/${rscPath}.txt`,
      saveBuildMetadata: vi.fn().mockResolvedValue(undefined),
      generateFile: vi.fn().mockResolvedValue(undefined),
      generateDefaultHtml: vi.fn().mockResolvedValue(undefined),
      unstable_registerPrunableFile: register,
    });

    expect(register).toHaveBeenCalledWith('pages/shared/_layout.tsx');
  });

  it('keeps a static api route that the build does not emit', async () => {
    const router = createPages(
      async ({ createApi }) => [
        createApi({
          render: 'static',
          path: '/emitted.txt',
          method: 'GET',
          handler: async () => new Response('ok'),
          unstable_sourceFile: 'pages/_api/emitted.txt.ts',
        } as never),
        createApi({
          render: 'static',
          path: '/skipped.txt',
          method: 'GET',
          handler: async () => new Response('ok'),
          unstable_sourceFile: 'pages/_api/skipped.txt.ts',
        } as never),
      ],
      {
        unstable_skipBuild: (routePath) => routePath === '/skipped.txt',
      },
    );

    const register = vi.fn();
    await router.handleBuild({
      renderRsc: () => Promise.resolve(makeStream()),
      renderHtml: vi.fn().mockResolvedValue(new Response('<!doctype html>')),
      rscPathToFileName: (rscPath: string) => `dist/${rscPath}.txt`,
      saveBuildMetadata: vi.fn().mockResolvedValue(undefined),
      generateFile: vi.fn().mockResolvedValue(undefined),
      generateDefaultHtml: vi.fn().mockResolvedValue(undefined),
      unstable_registerPrunableFile: register,
    });

    expect(register).toHaveBeenCalledWith('pages/_api/emitted.txt.ts');
    expect(register).not.toHaveBeenCalledWith('pages/_api/skipped.txt.ts');
  });
});
