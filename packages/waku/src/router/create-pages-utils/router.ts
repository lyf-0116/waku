// Import the public API directly; the server barrel would cycle through createPages.
import { defineRouter } from '../define-router.js';
import {
  pathSpecAsString,
  pathSpecToRegExpSource,
} from '../isomorphic-utils/path-spec.js';
import type { PathSpec } from '../isomorphic-utils/path-spec.js';
import { getSliceSlotId } from '../isomorphic-utils/router-protocol.js';
import { createConfigRegistry } from './config-registry.js';
import type { HandlerInterceptor, RuntimeConfig } from './config.js';
import { createRouteResolver } from './route-resolver.js';

type BuildPath =
  Awaited<
    ReturnType<NonNullable<Parameters<typeof defineRouter>[0]['getBuildPaths']>>
  > extends Iterable<infer Path>
    ? Path
    : never;

export function createConfiguredRouter(fns: {
  getConfigs: () => Promise<Iterable<RuntimeConfig>>;
  unstable_skipBuild?: (routePath: string) => boolean;
  unstable_interceptors?: HandlerInterceptor[];
}) {
  const registry = createConfigRegistry(fns.getConfigs);
  const resolver = createRouteResolver(registry);
  const router = defineRouter({
    resolve: resolver.resolve,
    resolveElement: resolver.resolveElement,
    getHas404: async () => registry.has404(),
    getBuildPaths: async () => {
      const targets: BuildPath[] = [];
      for (const config of registry.getAll()) {
        if (config.type === 'slice') {
          continue;
        }
        const isLiteral = config.pathSpec.every(
          (part) => part.type === 'literal',
        );
        const pathname = pathSpecAsString(config.pathSpec);
        if (isLiteral && fns.unstable_skipBuild?.(pathname)) {
          continue;
        }
        if (config.type === 'api') {
          if (isLiteral && config.isStatic) {
            targets.push({
              pathname,
              routerDefinition: (req: Request) =>
                config.handler(req, { params: {} }),
            });
          }
          continue;
        }
        targets.push({
          pathname,
          routerDefinition: await resolver.resolveRoute(config, pathname, ''),
          prerender: isLiteral && config.isStatic,
          prefetchRegExp: pathSpecToRegExpSource(
            config.pathPatternSpec ?? config.pathSpec,
          ),
        });
      }
      return targets;
    },
    getBuildElementIds: async () =>
      Promise.all(
        registry.getAll().flatMap((config) => {
          if (config.type !== 'slice' || !config.isStatic || config.pathSpec) {
            return [];
          }
          const id = getSliceSlotId(config.id);
          return [
            resolver
              .resolveElement(id, { sliceConfig: config })
              .then((source) => ({ id, source: source! })),
          ];
        }),
      ),
    ...(fns.unstable_interceptors && {
      unstable_interceptors: fns.unstable_interceptors,
    }),
    initialize: registry.initialize,
    getPrunableFiles: async () => {
      // A route the build skips is neither prerendered into the static
      // router definition nor element-cached, so requests fall back to
      // runtime rendering and its modules must stay in the server bundle.
      // Mirror the skip check in getBuildPaths exactly.
      const isLiteral = (pathSpec: PathSpec) =>
        pathSpec.every((part) => part.type === 'literal');
      const isBuilt = (pathSpec: PathSpec) =>
        !(
          isLiteral(pathSpec) &&
          fns.unstable_skipBuild?.(pathSpecAsString(pathSpec))
        );
      // A static element's render is cached at build time under its slot id
      // when at least one built route uses the slot.
      const cachedSlotIds = new Set<string>();
      for (const config of registry.getAll()) {
        if (config.type === 'route' && isBuilt(config.pathSpec)) {
          cachedSlotIds.add('root');
          for (const id of Object.keys(config.elements)) {
            cachedSlotIds.add(id);
          }
        }
      }
      const isStaticBySourceFile = new Map<string, boolean>();
      const record = (sourceFile: string | undefined, isStatic: boolean) => {
        if (sourceFile) {
          isStaticBySourceFile.set(
            sourceFile,
            isStatic && (isStaticBySourceFile.get(sourceFile) ?? true),
          );
        }
      };
      for (const config of registry.getAll()) {
        if (config.type === 'route') {
          record(
            config.rootElement.sourceFile,
            config.rootElement.isStatic && cachedSlotIds.has('root'),
          );
          for (const [id, element] of Object.entries(config.elements)) {
            // a page module also holds its route's config, which only the
            // build output of an all-static route can stand in for
            record(
              element.sourceFile,
              id.startsWith('page:')
                ? config.isStatic && isBuilt(config.pathSpec)
                : element.isStatic && cachedSlotIds.has(id),
            );
          }
        } else if (config.type === 'api') {
          // only a literal static api route is emitted as a build file
          record(
            config.sourceFile,
            config.isStatic &&
              isLiteral(config.pathSpec) &&
              isBuilt(config.pathSpec),
          );
        } else {
          record(config.sourceFile, config.isStatic);
        }
      }
      return Array.from(isStaticBySourceFile)
        .filter(([, isStatic]) => isStatic)
        .map(([file]) => file);
    },
  });
  return {
    ...router,
    unstable_getRouterConfigs: async () => registry.getAll(),
  };
}
