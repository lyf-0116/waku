import {
  unstable_cancelRenderStream as cancelRenderStream,
  unstable_hasRenderCancellationDigest as hasRenderCancellationDigest,
  unstable_isRenderCancellation as isRenderCancellation,
} from 'waku/minimal/server';
import type {
  Unstable_HandleRequest as HandleRequest,
  Unstable_RenderRsc as RenderRsc,
} from 'waku/minimal/server';
import { INTERNAL_ServerRouter } from '../client.js';
import {
  isRoutePath,
  pathnameToRoutePath,
} from '../isomorphic-utils/route-path.js';
import {
  INTENT_ID,
  IS_ORIGIN_ID,
  IS_STATIC_ID,
  ROUTE_ID,
  decodeSliceId,
  encodeRoutePath,
  getRouteSlotId,
  getSliceSlotId,
  parseActionLocation,
  parseRoutePath,
} from '../isomorphic-utils/router-protocol.js';
import { ROUTER_METADATA } from './build-metadata.js';
import { getRouterPrefetchCode } from './client-code.js';
import { createElementCache } from './element-cache.js';
import {
  getNonce,
  getRouteIntent,
  runWithRouteIntentStage,
  setServerFunctionContext,
} from './request-store.js';
import type { ServerFunctionContext } from './request-store.js';
import type {
  Resolve,
  RouterDefinition,
  createRouteEntries,
} from './route-entries.js';
import { getQuery } from './route-entries.js';

type HandlerInput = Parameters<HandleRequest>[0];

const createNotFoundResponse = () =>
  new Response(
    '<!doctype html><html><head><title>Not Found</title></head><body><h1>Not Found</h1></body></html>',
    {
      status: 404,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'private, no-store',
      },
    },
  );

const parseServerFunctionOrigin = (req: Request) => {
  const route = parseActionLocation(req);
  return route
    ? ([
        encodeRoutePath(route.path),
        new URLSearchParams({ query: route.query }),
      ] as const)
    : undefined;
};

export function createRequestHandler({
  resolve,
  routeEntries,
  runHandled,
  loadStaticOutput,
}: {
  resolve: Resolve;
  routeEntries: ReturnType<typeof createRouteEntries>;
  runHandled: <T>(req: Request, fn: () => Promise<T>) => Promise<T>;
  loadStaticOutput: (
    loadBuildMetadata: (key: string) => Promise<string | undefined>,
  ) => Promise<void>;
}): HandleRequest {
  const requestElementCache = createElementCache();
  let requestElementCacheInit: Promise<void> | undefined;
  let cachedModuleIdsByPrefetchRegExp: Record<string, string[]> | undefined;

  return async (
    input,
    { renderRsc, renderHtml, renderHtmlFallback, loadBuildMetadata },
  ) => {
    const renderIntentRsc = async (): ReturnType<HandleRequest> => {
      const intent = getRouteIntent();
      const pathname =
        input.type === 'rsc' ? parseRoutePath(input.rscPath) : null;
      if (input.type !== 'rsc' || pathname === null) {
        return renderRsc({ [INTENT_ID]: intent.promise });
      }
      const slotId = getRouteSlotId(pathname);
      return renderRsc(
        {
          ...(await routeEntries.getRouteMetadata(
            pathname,
            getQuery(input.rscParams),
          )),
          [IS_STATIC_ID]: false,
          [slotId]: null,
          [INTENT_ID]: intent.promise,
        },
        { etags: { [slotId]: '' } },
      );
    };
    const handleRequest = async (): ReturnType<HandleRequest> => {
      const intent = getRouteIntent();
      const canHandleRenderCancellation = (error: unknown) =>
        intent.value !== undefined &&
        (isRenderCancellation(error) || hasRenderCancellationDigest(error));
      const renderRscWithIntent: RenderRsc = (elements, options) =>
        renderRsc(
          {
            ...elements,
            ...(intent.value && ROUTE_ID in elements
              ? { [IS_STATIC_ID]: false }
              : {}),
            [INTENT_ID]: intent.promise,
          },
          options,
        );
      requestElementCacheInit ??= (async () => {
        await loadStaticOutput(loadBuildMetadata);
        const cachedElementsMetadata = await loadBuildMetadata(
          ROUTER_METADATA.cachedElements,
        );
        if (cachedElementsMetadata) {
          const cachedElements = JSON.parse(cachedElementsMetadata) as Record<
            string,
            string
          >;
          for (const [cacheId, entry] of Object.entries(cachedElements)) {
            requestElementCache.preload(cacheId, entry);
          }
        }
      })();
      await requestElementCacheInit;
      const getModuleIdsByPrefetchRegExp = async () => {
        if (!cachedModuleIdsByPrefetchRegExp) {
          cachedModuleIdsByPrefetchRegExp = JSON.parse(
            (await loadBuildMetadata(
              ROUTER_METADATA.moduleIdsByPrefetchRegExp,
            )) || '{}',
          );
        }
        return cachedModuleIdsByPrefetchRegExp!;
      };

      // html has to carry every slot, so a client etag must not omit one
      const clientEtags = (input.type !== 'http' && input.etags) || {};
      const runServerFunction = async <T,>(
        fn: () => Promise<T>,
        origin: readonly [rscPath: string, rscParams: unknown] | undefined,
      ) => {
        const context: ServerFunctionContext = {
          origin,
          refreshRequested: false,
        };
        setServerFunctionContext(context);
        let value: T;
        try {
          value = await runWithRouteIntentStage('action', () => fn());
        } finally {
          setServerFunctionContext(undefined);
        }
        const target =
          context.refreshRequested && !intent.value
            ? context.origin
            : undefined;
        const isOrigin = !!target;
        const entries = target
          ? await routeEntries.getEntriesForRoute(
              target[0],
              target[1],
              clientEtags,
              requestElementCache,
            )
          : undefined;
        if (entries === null) {
          console.warn('getEntries returned null');
        }
        return {
          value,
          entries: entries ?? { elements: {}, etags: {} },
          isOrigin,
        };
      };

      const handleRscRequest = async ({
        rscPath,
        rscParams,
      }: Extract<HandlerInput, { type: 'rsc' }>) => {
        const sliceId = decodeSliceId(rscPath);
        if (sliceId !== null) {
          const entries = await routeEntries.getEntriesForElement(
            getSliceSlotId(sliceId),
            requestElementCache,
          );
          if (!entries) {
            return intent.value ? renderIntentRsc() : null;
          }
          return renderRscWithIntent(entries.elements, {
            etags: entries.etags,
          });
        }
        let entries = await routeEntries.getEntriesForRoute(
          rscPath,
          rscParams,
          clientEtags,
          requestElementCache,
        );
        if (!entries && (await routeEntries.has404())) {
          entries = await routeEntries.getEntriesForRoute(
            encodeRoutePath('/404'),
            rscParams,
            clientEtags,
            requestElementCache,
          );
        }
        if (!entries) {
          return intent.value ? renderIntentRsc() : null;
        }
        return renderRscWithIntent(entries.elements, {
          etags: entries.etags,
        });
      };

      const handleCallRequest = async ({
        fn,
        args,
      }: Extract<HandlerInput, { type: 'call' }>) => {
        const { value, entries, isOrigin } = await runServerFunction(
          () => fn(...args),
          parseServerFunctionOrigin(input.req),
        );
        return renderRscWithIntent(
          isOrigin
            ? { ...entries.elements, [IS_ORIGIN_ID]: true }
            : entries.elements,
          { value, etags: entries.etags },
        );
      };

      const handleHttpRequest = async ({
        pathname,
        req,
        tryAction,
      }: Extract<
        HandlerInput,
        { type: 'http' }
      >): ReturnType<HandleRequest> => {
        const query = new URL(req.url).searchParams.toString();
        let formState: unknown;
        // The single builder that turns the recorded intent into the HTTP
        // answer. `renderedPathname` is the route the document was rendered
        // for: a not-found intent re-recorded by the custom `/404` page keeps
        // that rendered document instead of replacing it with the fallback.
        const renderIntentResponse = async (
          renderedPathname?: string,
        ): Promise<Response | undefined> => {
          const requested = intent.value;
          if (!requested) {
            return undefined;
          }
          if (!('location' in requested)) {
            return renderedPathname === '/404'
              ? undefined
              : await renderNotFoundPage();
          }
          const url = new URL(req.url);
          const base = url.pathname.slice(
            0,
            url.pathname.length - pathname.length,
          );
          const target = new URL(requested.location, req.url);
          const location = requested.location.startsWith('/')
            ? base + target.pathname + target.search + target.hash
            : target.href;
          return new Response(null, {
            status: req.method === 'POST' ? 303 : requested.status,
            headers: { location, 'cache-control': 'private, no-store' },
          });
        };
        // Exit 1, before rendering: every intent known before the document
        // render is answered here. No stream has started, so there is nothing
        // to cancel and route elements are not built or cached for it.
        const answerBeforeRender = (renderedPathname?: string) =>
          renderIntentResponse(renderedPathname);
        // Exit 2, after rendering: an intent recorded while the document
        // rendered is only discoverable once `renderHtml` settles. The
        // discarded stream is cancelled with a render-cancellation reason
        // before the replacement answer is returned. Collapsing this check
        // into the pre-render exit would skip the cancellation.
        const answerAfterRender = async (
          response: Response,
          renderedPathname: string,
        ): Promise<Response> => {
          const replacement = await renderIntentResponse(renderedPathname);
          if (!replacement) {
            return response;
          }
          void cancelRenderStream(response.body)?.catch(() => {});
          return replacement;
        };
        const renderPage = async (
          pathname: string,
          status: number,
          routerDefinition?: RouterDefinition,
          action?: NonNullable<typeof tryAction>,
        ): Promise<Response | null> => {
          const routePath = pathnameToRoutePath(pathname);
          const rscPath = encodeRoutePath(routePath);
          const rscParams = new URLSearchParams({ query });
          let entries = await routeEntries.getEntriesForRoute(
            rscPath,
            rscParams,
            clientEtags,
            requestElementCache,
            routerDefinition,
          );
          if (!entries) {
            return (await answerBeforeRender(pathname)) ?? null;
          }
          if (action && !intent.value) {
            const { value, entries: rerendered } = await runServerFunction(
              action,
              [rscPath, rscParams],
            );
            formState = value?.action ? value.formState : undefined;
            entries = {
              elements: { ...entries.elements, ...rerendered.elements },
              etags: { ...entries.etags, ...rerendered.etags },
            };
          }
          const beforeRender = await answerBeforeRender(pathname);
          if (beforeRender) {
            return beforeRender;
          }
          const nonce = getNonce();
          const response = await runWithRouteIntentStage('render', async () =>
            renderHtml(
              await renderRscWithIntent(entries.elements, {
                etags: entries.etags,
              }),
              <INTERNAL_ServerRouter
                route={{ path: routePath, query, hash: '' }}
              />,
              {
                rscPath,
                formState,
                status,
                ...(nonce ? { nonce } : {}),
                unstable_extraScriptContent: getRouterPrefetchCode(
                  await getModuleIdsByPrefetchRegExp(),
                ),
              },
            ),
          );
          const replaced = await answerAfterRender(response, pathname);
          if (replaced !== response) {
            return replaced;
          }
          if (status === 404 && !response.headers.has('cache-control')) {
            response.headers.set('cache-control', 'private, no-store');
          }
          return response;
        };
        const renderNotFoundPage = async (): Promise<Response> => {
          if (await routeEntries.has404()) {
            try {
              const response = await renderPage('/404', 404);
              if (response) {
                return response;
              }
            } catch (error) {
              if (!canHandleRenderCancellation(error)) {
                throw error;
              }
              return (
                (await answerBeforeRender('/404')) ?? createNotFoundResponse()
              );
            }
          }
          return createNotFoundResponse();
        };
        try {
          const beforeResolve = await answerBeforeRender();
          if (beforeResolve) {
            return beforeResolve;
          }
          const routePath = pathnameToRoutePath(pathname);
          const resolved = isRoutePath(routePath)
            ? await runWithRouteIntentStage('resolve', () =>
                resolve(routePath, query),
              )
            : null;
          const afterResolve = await answerBeforeRender();
          if (afterResolve) {
            return afterResolve;
          }
          if (typeof resolved === 'function') {
            const url = new URL(req.url);
            url.pathname = pathname;
            // FIXME: Pass req directly once @hono/node-server forwards duplex.
            // The API handler owns its Response: return it exactly as given
            // and never route it through the intent exits or mark it answered
            // on the shared request path.
            return resolved(new Request(url, new Request(req)));
          }
          if (resolved?.noSsr) {
            const nonce = getNonce();
            return renderHtmlFallback({ ...(nonce ? { nonce } : {}) });
          }
          if (resolved) {
            return await renderPage(pathname, 200, resolved, tryAction);
          }
          return (await routeEntries.has404()) ? renderNotFoundPage() : null;
        } catch (error) {
          if (!canHandleRenderCancellation(error)) {
            throw error;
          }
          return (await answerBeforeRender()) ?? createNotFoundResponse();
        }
      };

      if (input.type === 'http') {
        return handleHttpRequest(input);
      }
      try {
        if (intent.value) {
          return renderIntentRsc();
        }
        if (input.type === 'rsc') {
          return await handleRscRequest(input);
        }
        if (input.type === 'call') {
          return await handleCallRequest(input);
        }
      } catch (error) {
        if (!canHandleRenderCancellation(error)) {
          throw error;
        }
        return renderIntentRsc();
      }
    };
    return runHandled(input.req, handleRequest);
  };
}
