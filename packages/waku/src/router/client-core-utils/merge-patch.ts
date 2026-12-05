import {
  unstable_combineElements as combineElements,
  unstable_getSlotIds as getSlotIds,
} from 'waku/minimal/client';
import type { RouteProps } from '../isomorphic-utils/route-path.js';
import {
  HAS404_ID,
  IS_STATIC_ID,
  ROUTE_ID,
  getRouteFromElements,
  getRouteSlotId,
  isMetaKey,
} from '../isomorphic-utils/router-protocol.js';
import type { Loaded } from './load.js';
import { isSameRscRoute } from './route-url.js';

type Elements = Readonly<Record<string | symbol, unknown>>;

const removalsByPatch = new WeakMap<Elements, ReadonlySet<string>>();

export const buildMergePatch = (
  outcome: Pick<Loaded, 'route' | 'elements'>,
  current: Elements,
  base: Elements,
  opts: { settled: RouteProps },
): Elements => {
  const { elements } = outcome;
  const responseRoute = getRouteFromElements(elements) ?? outcome.route;
  const routeSlotId = getRouteSlotId(responseRoute.path);
  const rscRouteChanged = !isSameRscRoute(responseRoute, opts.settled);
  // A full route response lists its live slots; slots it omits are gone, not
  // just unchanged. Partial responses carry no list and remove nothing.
  const slotIds = getSlotIds(elements);
  const live = slotIds ? new Set(slotIds) : undefined;
  // A server action can merge newer values while this request waits.
  const patch = combineElements({}, elements, {
    filter: (key) =>
      key === ROUTE_ID ||
      key === HAS404_ID ||
      key === IS_STATIC_ID ||
      (typeof key === 'string' &&
        !(live && !live.has(key)) &&
        ((rscRouteChanged && key === routeSlotId) ||
          (Object.hasOwn(current, key) === Object.hasOwn(base, key) &&
            current[key] === base[key]))),
  });
  if (live) {
    const removals = new Set<string>();
    for (const key of Object.keys(current)) {
      if (isMetaKey(key) || live.has(key)) {
        continue;
      }
      // drop only slots nothing local touched while the fetch waited
      if (Object.hasOwn(base, key) && current[key] === base[key]) {
        removals.add(key);
      }
    }
    if (removals.size) {
      removalsByPatch.set(patch, removals);
    }
  }
  return patch;
};

/**
 * Merges a patch from `buildMergePatch` into `current`, also dropping the
 * slots the response's live list disowned; their etags go with them.
 */
export const applyMergePatch = (
  current: Elements,
  patch: Elements,
): Elements => {
  const removals = removalsByPatch.get(patch);
  if (!removals) {
    return combineElements(current, patch);
  }
  return combineElements(patch, current, {
    filter: (key) =>
      !(key in patch) && (typeof key !== 'string' || !removals.has(key)),
  });
};
