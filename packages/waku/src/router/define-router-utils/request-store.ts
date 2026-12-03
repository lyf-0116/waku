import { AsyncLocalStorage } from 'node:async_hooks';
import { unstable_createWeakPromise as createWeakPromise } from 'waku/minimal/server';
import type { RouteIntentData } from '../isomorphic-utils/router-protocol.js';

export type HandlerInterceptor = <T>(next: () => Promise<T>) => Promise<T>;

export type ServerFunctionContext = {
  origin: readonly [rscPath: string, rscParams: unknown] | undefined;
  refreshRequested: boolean;
};

/** Which public router API recorded the intent. */
export type RouteIntentSource = 'not-found' | 'redirect';

/** Pipeline segment in which an intent was recorded. */
export type RouteIntentStage = 'interceptor' | 'resolve' | 'action' | 'render';

/** Provenance attached to the first intent recorded for a request. */
export type RouteIntentProvenance = {
  source: RouteIntentSource;
  stage: RouteIntentStage | undefined;
};

export type RouteIntent = {
  promise: PromiseLike<string | undefined>;
  /** The recorded intent data, or undefined until the first successful record. */
  readonly value: RouteIntentData | undefined;
  /** Who recorded the intent and at which pipeline segment. */
  readonly provenance: RouteIntentProvenance | undefined;
  /**
   * Records the first intent for the request. The guard lives here so every
   * recording entry point shares the first-wins and aborted-request rules.
   * A factory is called only when this record wins, letting callers validate
   * derived data lazily. Returns whether the intent was recorded.
   */
  record: (
    intent: RouteIntentData | (() => RouteIntentData),
    source: RouteIntentSource,
  ) => boolean;
};

type RouterStore = {
  req: Request;
  rscPath?: string;
  rscParams?: unknown;
  serverFunction?: ServerFunctionContext | undefined;
  nonce?: string;
  intentStage?: RouteIntentStage | undefined;
  intent?: RouteIntent;
};

const routerStorage = new AsyncLocalStorage<RouterStore>();

const createRouteIntent = (signal: AbortSignal): RouteIntent => {
  const { promise, resolve } = createWeakPromise();
  let value: RouteIntentData | undefined;
  let provenance: RouteIntentProvenance | undefined;
  return {
    promise,
    get value() {
      return value;
    },
    get provenance() {
      return provenance;
    },
    record(intent, source) {
      if (value !== undefined) {
        return false;
      }
      if (signal.aborted) {
        return false;
      }
      const data = typeof intent === 'function' ? intent() : intent;
      value = data;
      provenance = { source, stage: routerStorage.getStore()?.intentStage };
      resolve(JSON.stringify(data));
      return true;
    },
  };
};

export function getRouteIntent() {
  const store = routerStorage.getStore();
  if (!store) {
    throw new Error('Route intent is not available.');
  }
  return (store.intent ??= createRouteIntent(store.req.signal));
}

export function runWithRouterStore<T>(store: RouterStore, fn: () => T): T {
  return routerStorage.run(store, fn);
}

/**
 * Marks the pipeline segment that intent recordings inside `fn` belong to.
 * Nested segments restore the previous marker when they settle, so recordings
 * made between phases keep the enclosing segment's label.
 */
export async function runWithRouteIntentStage<T>(
  stage: RouteIntentStage,
  fn: () => T | Promise<T>,
): Promise<T> {
  const store = routerStorage.getStore();
  const previousStage = store?.intentStage;
  if (store) {
    store.intentStage = stage;
  }
  try {
    return await fn();
  } finally {
    if (store) {
      store.intentStage = previousStage;
    }
  }
}

/**
 * Access the request being handled. Available while the router handles a
 * request or builds a page: in a render, a server function, an API route
 * handler, a handler interceptor, or `unstable_defineRouter`'s `resolve`.
 * Throws if called outside that scope, such as at module scope.
 *
 * `url` is the URL the request was sent to, which is Waku's RSC URL after a
 * client navigation, so read the route with `unstable_parseRouterRequest`. For
 * a server function called from the client, that is the route the call would
 * render again, which the caller chooses, so pass the function any route data
 * it needs as arguments. Inside an API route handler, the handler's own `req`
 * has its pathname relative to the base path and shares this request's body,
 * so read the body from it. A static render runs at build time against a
 * synthetic request, so read request data only in dynamic renders.
 *
 * @example
 * import { getRequest } from 'waku/router/server';
 *
 * const Country = () => {
 *   const country = getRequest().headers.get('cf-ipcountry') ?? 'unknown';
 *   return <p>{country}</p>;
 * };
 */
export function getRequest(): Request {
  const store = routerStorage.getStore();
  if (!store) {
    throw new Error('Request is not available.');
  }
  return store.req;
}

export function setRscPath(rscPath: string) {
  const store = routerStorage.getStore();
  if (store) {
    store.rscPath = rscPath;
  }
}

export function setRscParams(rscParams: unknown) {
  const store = routerStorage.getStore();
  if (store) {
    store.rscParams = rscParams;
  }
}

export function getRscPath(): string | undefined {
  return routerStorage.getStore()?.rscPath;
}

export function getRscParams(): unknown {
  return routerStorage.getStore()?.rscParams;
}

export function setServerFunctionContext(
  context: ServerFunctionContext | undefined,
) {
  const store = routerStorage.getStore();
  if (store) {
    store.serverFunction = context;
  }
}

export function getServerFunctionContext(): ServerFunctionContext {
  const context = routerStorage.getStore()?.serverFunction;
  if (!context) {
    throw new Error('Server function context is not available.');
  }
  return context;
}

/**
 * Set the nonce applied to framework inline scripts for the current request.
 * Call this from a handler interceptor (e.g. bridging a Hono middleware's
 * generated nonce) before rendering.
 */
export function setNonce(nonce: string): void {
  const store = routerStorage.getStore();
  if (store) {
    store.nonce = nonce;
  }
}

export function getNonce(): string | undefined {
  return routerStorage.getStore()?.nonce;
}
