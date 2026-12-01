import { Context, type Component, type Fiber } from 'cordis';
import type {
  DeciderService,
  EventRecord,
  LlmService,
} from '@lan-memory/protocol';
import { BaselineRedactor } from './redactor.js';
import { HeuristicDeciderService } from './decider-rules.js';

/**
 * Cordis module augmentation: typed Context services & typed Event bus
 * shared across master, worker-daemon, dsh plugin, and feature plugins.
 */
declare module 'cordis' {
  interface Context {
    redactor: BaselineRedactor;
    decider: DeciderService;
    llm?: LlmService;
    masterLink?: {
      online: boolean;
      masterUrl: string;
    };
  }

  interface Events {
    'kernel/plugin-tripped'(info: PluginTrippedEvent): void;
    'kernel/plugin-mounted'(name: string): void;
    'kernel/plugin-unmounted'(name: string): void;
    'event/capture-pipeline'(
      event: EventRecord,
      next: () => EventRecord
    ): EventRecord;
    'sleep/pre-check'(): Promise<boolean | undefined> | boolean | undefined;
    'release/published'(revision: string): Promise<void> | void;
  }
}

export interface PluginTrippedEvent {
  pluginName: string;
  failureCount: number;
  lastError: string;
  timestamp: string;
}

export interface PluginEntry {
  name: string;
  fiber: Fiber | null;
  status: 'active' | 'tripped' | 'unmounted';
  failureCount: number;
  lastError?: string;
}

export interface KernelOptions {
  /** Hard Core service keys that external plugins are forbidden from replacing/unmounting (C03) */
  protectedServiceKeys?: string[];
  /** Number of consecutive errors before circuit-breaking a peripheral plugin (C04/E15) */
  circuitBreakerThreshold?: number;
  redactor?: BaselineRedactor;
  decider?: DeciderService;
  llm?: LlmService;
}

export interface ProfilePluginSpec {
  name: string;
  enabled: boolean;
  config?: Record<string, unknown>;
}

const DEFAULT_PROTECTED_KEYS = new Set([
  'redactor',
  'auth',
  'storage',
  'publishGate',
]);

/**
 * C03, C04, E13, E15:
 * Protected Cordis micro-kernel host.
 * - Pins immutable Hard Core services (e.g., baseline redactor) so no plugin can disable/replace them.
 * - Wraps peripheral plugin execution in a Fault-Isolated Circuit Breaker that auto-disposes
 *   misbehaving plugins via Cordis reversible LIFO teardown without harming the host or sibling plugins.
 */
export class MemoryKernel {
  public readonly ctx: Context;
  public readonly redactor: BaselineRedactor;
  private readonly protectedKeys: Set<string>;
  private readonly threshold: number;
  private readonly plugins = new Map<string, PluginEntry>();
  private readonly serviceDisposers = new Map<string, () => void>();
  public readonly trippedHistory: PluginTrippedEvent[] = [];

  constructor(options: KernelOptions = {}) {
    this.ctx = new Context();
    this.redactor = options.redactor ?? new BaselineRedactor();
    this.threshold = options.circuitBreakerThreshold ?? 3;
    this.protectedKeys = new Set([
      ...DEFAULT_PROTECTED_KEYS,
      ...(options.protectedServiceKeys ?? []),
    ]);

    // Mount immutable Hard Core baseline redactor
    this.ctx.provide('redactor', this.redactor);

    // Mount default System-1 Decider service (can be hot-swapped to Jev anytime)
    const decider = options.decider ?? new HeuristicDeciderService();
    this.providePluggableService('decider', decider);

    if (options.llm) {
      this.providePluggableService('llm', options.llm);
    }
  }

  /**
   * Guard against plugins attempting to hijack or replace Hard Core services (C03).
   */
  public assertNotProtectedService(serviceName: string): void {
    if (this.protectedKeys.has(serviceName)) {
      throw new Error(
        `Hard Core protection violation (C03): service "${serviceName}" cannot be overwritten or unmounted by plugins`
      );
    }
  }

  /**
   * Hot-swappable service provision (e.g. swapping `decider` from heuristic rules to Jev,
   * or toggling `masterLink` online/offline to trigger Cordis `inject` auto-suspend/resume).
   */
  public providePluggableService<K extends string>(
    name: K,
    service: unknown
  ): void {
    this.assertNotProtectedService(name);
    const prev = this.serviceDisposers.get(name);
    if (prev) {
      prev();
      this.serviceDisposers.delete(name);
    }
    if (service !== undefined) {
      const dispose = this.ctx.provide(name, service);
      this.serviceDisposers.set(name, dispose);
    }
  }

  public revokePluggableService(name: string): void {
    this.assertNotProtectedService(name);
    const prev = this.serviceDisposers.get(name);
    if (prev) {
      prev();
      this.serviceDisposers.delete(name);
    }
  }

  /**
   * Mounts a peripheral Cordis plugin with Hard Core guard + Fault Isolation (C03 & C04).
   */
  public async mountPlugin<T = unknown>(
    name: string,
    component: Component<T>,
    config?: T
  ): Promise<PluginEntry> {
    // Reject plugins explicitly declaring `provide` for a Hard Core protected key (C03)
    const declaredProvides =
      typeof component === 'object' || typeof component === 'function'
        ? (component as { provide?: string | string[] }).provide
        : undefined;
    if (declaredProvides) {
      const list = Array.isArray(declaredProvides)
        ? declaredProvides
        : [declaredProvides];
      for (const key of list) {
        this.assertNotProtectedService(key);
      }
    }

    if (this.plugins.has(name)) {
      await this.unmountPlugin(name);
    }

    const entry: PluginEntry = {
      name,
      fiber: null,
      status: 'active',
      failureCount: 0,
    };
    this.plugins.set(name, entry);

    // Create a guarded child context proxy that blocks overwriting protected services
    const guardedProvide = this.ctx.provide.bind(this.ctx);
    const protectedSet = this.protectedKeys;
    const origSet = this.ctx.set.bind(this.ctx);

    try {
      const wrappedComponent: Component<T> = {
        name,
        inject: (component as { inject?: Record<string, unknown> | string[] })
          .inject,
        apply: (pluginCtx: Context, cfg: T) => {
          // Non-mutating Proxy guard: blocks overwriting Hard Core services without mutating shared ReflectService (C03)
          const guardedCtx = new Proxy(pluginCtx, {
            get(target, prop, receiver) {
              if (prop === 'provide') {
                return (key: string, val?: unknown) => {
                  if (protectedSet.has(key)) {
                    throw new Error(
                      `Hard Core protection violation (C03): plugin "${name}" cannot override "${key}"`
                    );
                  }
                  return target.provide(key, val);
                };
              }
              if (prop === 'set') {
                return (key: string, val: unknown) => {
                  if (protectedSet.has(key)) {
                    throw new Error(
                      `Hard Core protection violation (C03): plugin "${name}" cannot mutate "${key}"`
                    );
                  }
                  return target.set(key, val);
                };
              }
              const value = Reflect.get(target, prop, receiver);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });

          if (typeof component === 'function') {
            return (component as (c: Context, cfg: T) => unknown)(
              guardedCtx,
              cfg
            );
          }
          return (component as { apply: (c: Context, cfg: T) => unknown }).apply(
            guardedCtx,
            cfg
          );
        },
      };

      void guardedProvide;
      void origSet;

      const fiber = this.ctx.use(wrappedComponent, config as T);
      entry.fiber = fiber;
      await fiber;
      this.ctx.emit('kernel/plugin-mounted', name);
      return entry;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      entry.failureCount = this.threshold;
      entry.lastError = msg;
      entry.status = 'tripped';
      if (entry.fiber) {
        await entry.fiber.dispose().catch(() => {});
        entry.fiber = null;
      }
      const tripped: PluginTrippedEvent = {
        pluginName: name,
        failureCount: entry.failureCount,
        lastError: msg,
        timestamp: new Date().toISOString(),
      };
      this.trippedHistory.push(tripped);
      this.ctx.emit('kernel/plugin-tripped', tripped);
      // Re-throw ONLY Hard Core security violations so callers/tests know it was blocked
      if (msg.includes('Hard Core protection violation')) {
        throw err;
      }
      return entry;
    }
  }

  /**
   * Executes a peripheral plugin action inside circuit breaker protection (C04 / E15).
   * After `threshold` consecutive failures, automatically unmounts the plugin (LIFO cleanup)
   * and returns `fallback` without crashing the daemon.
   */
  public async invokeSafely<R>(
    pluginName: string,
    fn: () => Promise<R> | R,
    fallback: R
  ): Promise<R> {
    const entry = this.plugins.get(pluginName);
    if (entry && entry.status === 'tripped') {
      return fallback;
    }
    try {
      const result = await fn();
      if (entry) entry.failureCount = 0;
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (entry) {
        entry.failureCount += 1;
        entry.lastError = msg;
        if (entry.failureCount >= this.threshold) {
          entry.status = 'tripped';
          if (entry.fiber) {
            await entry.fiber.dispose().catch(() => {});
            entry.fiber = null;
          }
          const tripped: PluginTrippedEvent = {
            pluginName,
            failureCount: entry.failureCount,
            lastError: msg,
            timestamp: new Date().toISOString(),
          };
          this.trippedHistory.push(tripped);
          this.ctx.emit('kernel/plugin-tripped', tripped);
        }
      }
      return fallback;
    }
  }

  public async unmountPlugin(name: string): Promise<void> {
    const entry = this.plugins.get(name);
    if (!entry) return;
    if (entry.fiber) {
      await entry.fiber.dispose().catch(() => {});
      entry.fiber = null;
    }
    entry.status = 'unmounted';
    this.ctx.emit('kernel/plugin-unmounted', name);
  }

  /**
   * E13: Declaratively assemble a node's plugin profile from config.
   */
  public async loadProfile(
    specs: ProfilePluginSpec[],
    catalog: Record<string, Component<any>>
  ): Promise<PluginEntry[]> {
    const results: PluginEntry[] = [];
    for (const spec of specs) {
      if (!spec.enabled) continue;
      const comp = catalog[spec.name];
      if (!comp) {
        throw new Error(`Profile references unknown plugin: "${spec.name}"`);
      }
      const entry = await this.mountPlugin(spec.name, comp, spec.config);
      results.push(entry);
    }
    return results;
  }

  public getPluginStatus(name: string): PluginEntry | undefined {
    return this.plugins.get(name);
  }

  public listPlugins(): Array<Omit<PluginEntry, 'fiber'>> {
    return [...this.plugins.values()].map(({ fiber: _f, ...rest }) => rest);
  }

  public async shutdown(): Promise<void> {
    const names = [...this.plugins.keys()].reverse();
    for (const name of names) {
      await this.unmountPlugin(name);
    }
    for (const dispose of this.serviceDisposers.values()) {
      dispose();
    }
    this.serviceDisposers.clear();
  }
}
