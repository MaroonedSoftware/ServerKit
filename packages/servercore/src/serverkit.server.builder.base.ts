import { Logger, ConsoleLogger } from '@maroonedsoftware/logger';
import { Container, InjectKitRegistry, Registry, InjectKitContainerNoop } from 'injectkit';
import { Settings } from 'luxon';
import { AppConfig } from '@maroonedsoftware/appconfig';
import { ServerkitError } from '@maroonedsoftware/errors';
import type { Server } from 'node:http';
import { ServerKitModule } from './serverkit.module.js';
import { defaultParserMappings, ServerKitParserMapping } from './parsers/serverkit.default.parsers.js';
import { ServerKitBodyParser, ServerKitParserMappings } from './serverkit.bodyparser.js';

/**
 * Default graceful-shutdown grace period, in milliseconds. On SIGINT/SIGTERM the
 * server stops accepting new connections and drains in-flight requests for this
 * long, then force-closes any still-open sockets so `close()` can complete.
 */
export const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;

/** How far past the budget the last-resort exit waits, so a hook's own limit can report first. */
const SHUTDOWN_BACKSTOP_SLACK_MS = 250;

/** Options for {@link ServerKitServerBuilderBase.start}. */
export interface ServerKitStartOptions {
  /**
   * Milliseconds to drain in-flight requests before force-closing lingering
   * sockets on SIGINT/SIGTERM. Defaults to {@link DEFAULT_SHUTDOWN_GRACE_MS}.
   * `0` force-closes immediately. Long-lived connections (SSE streams, idle
   * keep-alive sockets) are always closed once the grace period elapses, so
   * shutdown can never hang regardless of this value.
   */
  shutdownGraceMs?: number;
  /**
   * The most the whole shutdown may take, in milliseconds, from the moment it begins to
   * `process.exit()`: one budget for the drain and every hook, not one per hook, because a platform's
   * kill deadline covers them all. A hook that overruns is abandoned so the next can run, hooks left
   * with nothing are skipped, and a last-resort timer exits regardless. Unset means no limit.
   */
  shutdownBudgetMs?: number;
  /**
   * Turn an `uncaughtException` or `unhandledRejection` into a logged, orderly close that exits with
   * code 1, instead of Node's immediate exit with connections open and buffers unflushed.
   * Off by default, because an app may have its own handlers.
   */
  gracefulCrash?: boolean;
  /**
   * What a `start` hook that throws does to the server. By default (`true`) it is closed the way a
   * `SIGTERM` closes it, `shutdown` hooks included, and the process exits with code 1: a server whose
   * wiring is half done must not take requests. Set `false` to leave it listening and handle the
   * rejection of {@link ServerKitServerBuilderBase.start} yourself.
   */
  closeOnStartFailure?: boolean;
}

/** What took a server down through {@link ServerKitServerBuilderBase.crash}. */
export type ServerKitCrashKind = 'uncaughtException' | 'unhandledRejection' | 'startFailed' | 'requiredReadyFailed';

/**
 * The framework-neutral server lifecycle every ServerKit adapter runs: dependency registration,
 * body-parser setup, module `setup` / `start` / `ready` / `shutdown` hooks, signal handling, and
 * bounded graceful shutdown of the underlying Node `http.Server`.
 *
 * An adapter subclasses this and implements {@link listen}, which binds its framework's server
 * and resolves with the Node `http.Server` handle. Everything else — the hook ordering, the
 * lifecycle {@link AbortSignal}, the grace-period drain, `process.exit()` on completion — is
 * shared, so a Koa app and a Fastify app shut down identically.
 *
 * Construction sets Luxon's default zone to UTC and installs a {@link InjectKitContainerNoop}
 * placeholder; lifecycle methods that need the real container throw until {@link setup} has run.
 */
export abstract class ServerKitServerBuilderBase {
  protected readonly registry: InjectKitRegistry;

  protected container: Container = new InjectKitContainerNoop();
  protected modules: ServerKitModule[] = [];
  protected logger: Logger = new ConsoleLogger();

  /**
   * Aborted the moment the server starts winding down — on `SIGINT`/`SIGTERM`, or when
   * {@link shutdown} is called directly. Doubles as the "are we stopping?" flag and as the
   * cooperative-cancellation signal handed to every `start` and `ready` hook and to anything
   * holding a socket open; see {@link lifecycleSignal}.
   */
  private readonly lifecycle = new AbortController();

  /** True once {@link shutdown} has started its pass over the hooks, making it idempotent. */
  private shuttingDown = false;

  /** True while {@link runReady} is mid-flight, so {@link shutdown} knows whether to wait for it. */
  private readyRunning = false;

  /** Settles once the `start` hooks have stopped running; set only while they are, for {@link shutdown}. */
  private startPhase: Promise<void> | undefined;

  /** Grace period for the socket drain and the wait for `start` and `ready` hooks; set by {@link start}. */
  private shutdownGraceMs = DEFAULT_SHUTDOWN_GRACE_MS;

  /** The limit on the whole shutdown; set by {@link start}. */
  private shutdownBudgetMs: number | undefined;

  /** When the shutdown budget runs out. Set as shutdown begins, and only under a budget. */
  private shutdownDeadline: number | undefined;

  /** The last-resort exit, cancelled when the orderly one gets there first. */
  private shutdownBackstop: NodeJS.Timeout | undefined;

  /** Starts the graceful close; set by {@link start}, once there is a socket to close. */
  private closeServer: (() => void) | undefined;

  // Declared before `readyPromise` on purpose: the executor below runs synchronously
  // during field initialization, so this is assigned by the time the promise exists.
  private resolveReady!: () => void;
  private readonly readyPromise = new Promise<void>(resolve => {
    this.resolveReady = resolve;
  });

  constructor() {
    Settings.defaultZone = 'utc';

    this.registry = new InjectKitRegistry();
  }

  /**
   * Registers core dependencies, runs each module's `setup` hook, and builds the DI container.
   *
   * Registers the {@link Logger} and {@link AppConfig} instances, wires the body parsers from
   * `parserMappings`, awaits every module's optional `setup` hook, gives the adapter a last
   * word via {@link finalizeRegistry}, then builds the container. Must run before {@link start}
   * or {@link shutdown}.
   *
   * @param config - Application configuration, registered and passed to each module's `setup` hook.
   * @param logger - Logger registered in the container and used for lifecycle logging.
   * @param modules - Modules whose `setup`/`start`/`ready`/`shutdown` hooks run across the server lifecycle.
   * @param parserMappings - MIME-subtype-to-parser mappings to register; defaults to {@link defaultParserMappings}.
   * @returns The built container.
   */
  public async setup(
    config: AppConfig,
    logger: Logger,
    modules: ServerKitModule[],
    parserMappings: Record<string, ServerKitParserMapping> = defaultParserMappings,
  ): Promise<Container> {
    this.registry.register(Logger).useInstance(logger);
    this.registry.register(AppConfig).useInstance(config);

    this.setupParsers(this.registry, parserMappings);
    this.modules = modules;
    this.logger = logger;

    for (const module of this.modules) {
      if (module.setup) {
        this.logger.info(`Setting up ${module.name}`);
        await module.setup(this.registry, config);
      }
    }

    this.finalizeRegistry(this.registry);

    this.container = this.registry.build();
    return this.container;
  }

  /**
   * Called by {@link setup} after every module's `setup` hook has run and before the container
   * is built. An adapter overrides it to register defaults a module did not supply — checked
   * with `registry.isRegistered` so a module's own registration always wins. The base
   * registers nothing.
   *
   * @param registry - The registry about to be built.
   */
  protected finalizeRegistry(_registry: Registry): void {
    // Adapters register their defaults here.
  }

  /**
   * Registers the body parser and its per-MIME-subtype parser mappings on the given registry.
   *
   * Binds {@link ServerKitBodyParser} as a singleton, then for each mapping registers the parser
   * class (if not already registered) and its optional options instance. Idempotent per parser and
   * options id, so overlapping mappings do not double-register.
   *
   * @param registry - The InjectKit registry to register parsers on.
   * @param parserMappings - MIME-subtype-to-parser mappings to wire up.
   */
  protected setupParsers(registry: Registry, parserMappings: Record<string, ServerKitParserMapping>): void {
    registry.register(ServerKitBodyParser).useClass(ServerKitBodyParser).asSingleton();

    const parserMappingsRegistration = registry.register(ServerKitParserMappings).useMap(ServerKitParserMappings);
    for (const [key, value] of Object.entries(parserMappings)) {
      parserMappingsRegistration.set(key, value.parser);
      if (!registry.isRegistered(value.parser)) {
        registry.register(value.parser).useClass(value.parser).asSingleton();
      }
      if (value.options && !registry.isRegistered(value.options.id)) {
        registry.register(value.options.id).useInstance(value.options.instance);
      }
    }
  }

  /**
   * Binds the adapter's server to `port` and resolves with the Node `http.Server` once it is
   * listening (rejecting if the bind fails). `signal` is the listen signal: aborting it must make
   * the framework call `server.close()`, which is how {@link gracefulClose} stops accepting new
   * connections. Attach the framework's own error/warn reporting here, routed through
   * {@link onErrorListener} and {@link onWarnListener}.
   *
   * @param port - TCP port to listen on (`0` selects an ephemeral port).
   * @param signal - Aborted by the shutdown signal handlers to close the listener.
   * @returns The listening Node HTTP server.
   */
  protected abstract listen(port: number, signal: AbortSignal): Promise<Server>;

  /**
   * Starts listening on the given port, then runs each module's `start` hook.
   *
   * Binds the socket via {@link listen}, wires the `close` event to {@link shutdown} and the
   * `SIGINT`/`SIGTERM` handlers to {@link gracefulClose}, then awaits every module's optional
   * `start` hook in registration order. A `start` hook that throws rejects this method, logs the
   * error, and closes the server, unless `closeOnStartFailure` is `false`. The close is already
   * running when the rejection reaches the caller and ends in `process.exit()` with code 1, so catch
   * the rejection: left unhandled, it makes Node exit before the `shutdown` hooks have run.
   *
   * When shutdown begins while the hooks are running (a `SIGTERM` mid-boot), the ones not yet
   * started are skipped, a rejection from the one in flight is logged, and this method resolves
   * with the closing server.
   *
   * Once the server reports ready, the `ready` phase is kicked off without being awaited, so
   * background work never delays boot or this method's return; see {@link runReady} and
   * {@link whenReady}.
   *
   * @param port - TCP port to listen on (`0` selects an ephemeral port).
   * @param options - Shutdown tuning; see {@link ServerKitStartOptions}.
   * @returns The underlying Node HTTP server instance.
   * @throws {ServerkitError} If called before {@link setup} has built the container.
   */
  public async start(port: number, options: ServerKitStartOptions = {}): Promise<Server> {
    this.assertInitialized();

    this.shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
    this.shutdownBudgetMs = options.shutdownBudgetMs;

    const controller = new AbortController();
    const serverInstance = await this.listen(port, controller.signal);

    serverInstance.on('close', () => {
      void this.shutdown();
    });

    this.closeServer = () => this.gracefulClose(serverInstance, controller, this.shutdownGraceMs);

    process
      .once('SIGINT', () => {
        this.logger.info('SIGINT received');
        this.closeServer?.();
      })
      .once('SIGTERM', () => {
        this.logger.info('SIGTERM received');
        this.closeServer?.();
      });

    if (options.gracefulCrash) {
      process
        .on('uncaughtException', error => this.crash('uncaughtException', error))
        .on('unhandledRejection', reason => this.crash('unhandledRejection', reason));
    }

    const hooks = this.runStart();
    this.startPhase = hooks.then(
      () => undefined,
      () => undefined,
    );
    try {
      await hooks;
    } catch (err) {
      if (options.closeOnStartFailure !== false) this.crash('startFailed', err);
      throw err;
    } finally {
      this.startPhase = undefined;
    }

    if (!this.lifecycle.signal.aborted) {
      this.logger.info(`Server is running on port ${port}`);
    }
    // Also when shutting down: it runs no hook then, but it is what resolves `whenReady`.
    void this.runReady();

    return serverInstance;
  }

  /**
   * Runs each module's `start` hook in registration order, stopping once shutdown has begun. A hook
   * that rejects after that was most likely told to by the signal, so it is logged, not thrown.
   */
  private async runStart(): Promise<void> {
    for (const module of this.modules) {
      if (this.lifecycle.signal.aborted) return;
      if (!module.start) continue;

      this.logger.info(`Starting ${module.name}`);
      try {
        await module.start(this.container, this.lifecycle.signal);
      } catch (err) {
        if (!this.lifecycle.signal.aborted) throw err;
        this.onErrorListener(err);
      }
    }
  }

  /**
   * Resolves once the `ready` phase has finished, i.e. after every module's `ready` hook has
   * settled and `Boot complete` is logged. Useful for tests and for callers that need to wait
   * for background startup work rather than just the socket being bound.
   *
   * A failing `ready` hook does not prevent this from resolving — hooks are fault-isolated. It
   * does *not* resolve if a `start` hook throws: boot failed, so there is no ready state to
   * await. That is intentional.
   *
   * @returns A promise that settles when the ready phase completes.
   */
  public whenReady(): Promise<void> {
    return this.readyPromise;
  }

  /**
   * The lifecycle {@link AbortSignal}, aborted as soon as the server starts winding down.
   *
   * The same signal every `start` and `ready` hook receives, exposed for wiring into things
   * constructed outside a module hook — chiefly long-lived responses, which must be told to
   * unwind or they hold `server.close()` open until the grace period force-closes them:
   *
   * ```typescript
   * builder.setupRoutes([serverFeedRouter({ policy: 'ops.feed.read', signal: builder.lifecycleSignal })]);
   * ```
   *
   * Available from construction, so routes can be wired before {@link setup} or {@link start}.
   */
  public get lifecycleSignal(): AbortSignal {
    return this.lifecycle.signal;
  }

  /**
   * Marks the server as winding down, aborting the lifecycle signal. Idempotent, and called from
   * both entry points — a signal handler via {@link gracefulClose}, or {@link shutdown} directly.
   */
  private beginShutdown(): void {
    if (this.lifecycle.signal.aborted) return;
    this.lifecycle.abort();
    if (this.shutdownBudgetMs === undefined) return;

    const budgetMs = this.shutdownBudgetMs;
    this.shutdownDeadline = Date.now() + budgetMs;
    // What the per-hook limit cannot reach: a socket that never closes, a `ready` hook ignoring the
    // signal. Unref'd, so it never holds up an exit that is already happening.
    this.shutdownBackstop = setTimeout(() => {
      this.logger.warn(`Shutdown budget of ${budgetMs}ms spent; exiting`);
      process.exit();
    }, budgetMs + SHUTDOWN_BACKSTOP_SLACK_MS).unref();
  }

  /**
   * Starts an orderly close, as `SIGTERM` does: stop listening, drain requests, run the `shutdown`
   * hooks in reverse order, exit. Unlike {@link shutdown}, which runs the hooks with requests still
   * arriving, this is safe to call from application code. A no-op before {@link start} has bound the
   * socket and once shutdown has begun.
   */
  public close(): void {
    if (this.lifecycle.signal.aborted) return;
    this.closeServer?.();
  }

  /**
   * Records why the process is going down, marks the exit as failing, and starts one {@link close}.
   * A failure on the way down is logged and changes nothing: the close is already running, and this
   * may be the same fault surfacing again.
   *
   * @param kind - What failed.
   * @param reason - The error or rejection reason.
   */
  protected crash(kind: ServerKitCrashKind, reason: unknown): void {
    this.logger.error(reason instanceof Error ? reason : new Error(String(reason)), { crash: kind });
    process.exitCode = 1;
    this.close();
  }

  /**
   * Runs each module's `ready` hook in registration order, after the server has reported ready.
   *
   * Kicked off un-awaited by {@link start}, so slow background work (pollers, schedulers, cache
   * warms, outbound connections) neither delays boot nor blocks the modules registered after it.
   * Each hook receives the lifecycle {@link AbortSignal} so an in-flight hook can unwind when
   * shutdown begins. A hook that throws is logged and the remaining modules still run. Stops
   * early once {@link shutdown} has begun, and always resolves {@link whenReady} so callers
   * cannot hang.
   */
  private async runReady(): Promise<void> {
    this.readyRunning = true;
    try {
      for (const module of this.modules) {
        if (this.lifecycle.signal.aborted) break;
        if (!module.ready) continue;

        this.logger.info(`Ready ${module.name}`);
        try {
          await module.ready(this.container, this.lifecycle.signal);
        } catch (err) {
          if (module.readyRequired) this.crash('requiredReadyFailed', err);
          else this.onErrorListener(err);
        }
      }

      if (!this.lifecycle.signal.aborted) {
        this.logger.info('Boot complete');
      }
    } finally {
      this.readyRunning = false;
      this.resolveReady();
    }
  }

  /**
   * Gives an in-flight `start` or `ready` hook a bounded window to unwind before the `shutdown`
   * hooks run.
   *
   * Aborting the lifecycle signal only helps hooks that honour it, and tearing a service down
   * while its own hook is still mid-flight races start-up against shutdown. So shutdown waits
   * here, but never indefinitely: a hook that ignores the signal is abandoned once the grace
   * period elapses, and shutdown proceeds. Returns immediately when neither phase is running,
   * which is the common case. The two never run at once, and no `ready` hook runs after a `start`
   * phase that was interrupted, so there is at most one wait.
   */
  private async awaitBootPhases(): Promise<void> {
    const running = this.startPhase ?? (this.readyRunning ? this.readyPromise : undefined);
    if (!running) return;
    const phase = this.startPhase ? 'Start' : 'Ready';

    const abandoned = Symbol('abandoned');
    const waitMs = Math.min(this.shutdownGraceMs, this.budgetRemainingMs() ?? this.shutdownGraceMs);
    const deadline = new Promise<typeof abandoned>(resolve => {
      setTimeout(() => resolve(abandoned), waitMs).unref();
    });

    if ((await Promise.race([running, deadline])) === abandoned) {
      this.logger.warn(`${phase} phase did not unwind within ${waitMs}ms; shutting down anyway`);
      // Don't wait again on a subsequent shutdown: we have already given up on this hook.
      this.readyRunning = false;
    }
  }

  /**
   * Stops the server on a shutdown signal without hanging on long-lived connections.
   *
   * Aborting the listen signal makes the framework call `server.close()`, but `close()` only
   * emits its `close` event (which runs the module {@link shutdown} hooks and exits) once
   * **every** open connection has ended. A long-lived SSE stream or an idle HTTP keep-alive
   * socket never ends on its own, so `close()` would wait forever and the process would keep its
   * port bound. This closes idle sockets immediately, then force-closes any still-active ones
   * after a grace period so in-flight requests get a chance to drain first while the default can
   * never hang.
   *
   * The lifecycle signal is aborted here rather than in {@link shutdown}, because `shutdown` runs
   * off the socket's `close` event — which cannot fire until those long-lived connections have
   * ended. Anything holding a socket open (an SSE stream wired to {@link lifecycleSignal}) has to
   * be told to unwind *now*, at the signal, or it would only ever hear about shutdown after being
   * force-closed.
   *
   * @param serverInstance - The Node HTTP server returned by {@link listen}.
   * @param controller - The abort controller wired to the listen signal.
   * @param graceMs - Milliseconds to drain in-flight requests before force-closing.
   */
  private gracefulClose(serverInstance: Server, controller: AbortController, graceMs: number): void {
    this.beginShutdown();
    controller.abort();
    serverInstance.closeIdleConnections();

    if (graceMs <= 0) {
      serverInstance.closeAllConnections();
      return;
    }

    // Don't let the drain timer itself keep the event loop alive: once the last
    // socket closes on its own, close() completes and the process can exit early.
    setTimeout(() => serverInstance.closeAllConnections(), graceMs).unref();
  }

  /**
   * Runs each module's `shutdown` hook in reverse registration order, then terminates the process.
   *
   * Reverse order mirrors teardown to setup: a module registered later may depend on one
   * registered earlier (a job runner on its database client, say), so it has to release its
   * resources first, while what it depends on is still alive.
   *
   * A hook that throws is logged and the remaining hooks still run, since they have connections to
   * close and buffers to flush of their own. Under a `shutdownBudgetMs`, a hook still running when
   * the budget is spent is abandoned, and any after it are skipped.
   *
   * Invoked automatically when the server socket closes; can also be called directly. Calls
   * `process.exit()` once all hooks complete.
   *
   * Aborts the lifecycle signal (if a signal handler has not already done so via
   * {@link gracefulClose}), which halts the `start` and `ready` phases: any hook not yet started
   * is skipped, and one already in flight is asked to unwind. {@link awaitBootPhases} then waits a
   * bounded period for it, so a service is not torn down while its own hook is still running. Idempotent — a second call (e.g. an explicit call followed by the socket's
   * `close` event) is a no-op rather than a second pass over the hooks.
   *
   * @throws {ServerkitError} If called before {@link setup} has built the container.
   */
  protected async shutdown(): Promise<void> {
    this.assertInitialized();
    // Tracked separately from the lifecycle signal: SIGINT/SIGTERM abort that signal well before
    // this runs, so an "already aborted?" guard here would skip the hooks entirely.
    if (this.shuttingDown) return;
    this.shuttingDown = true;

    this.beginShutdown();
    this.logger.info('Server closing');
    await this.awaitBootPhases();

    // Copy before reversing: `Array.prototype.reverse` mutates in place, and `this.modules`
    // is the registration order every other phase reads.
    const modulesInReverseOrder = [...this.modules].reverse();

    for (const module of modulesInReverseOrder) {
      if (module.shutdown) {
        await this.runShutdownHook(module);
      }
    }

    this.logger.info('Server closed');

    clearTimeout(this.shutdownBackstop);
    process.exit();
  }

  /** Milliseconds left of the shutdown budget, or `undefined` when there is no budget. */
  private budgetRemainingMs(): number | undefined {
    return this.shutdownDeadline === undefined ? undefined : this.shutdownDeadline - Date.now();
  }

  /** Runs one `shutdown` hook, isolating its failure and holding it to what is left of the budget. */
  private async runShutdownHook(module: ServerKitModule): Promise<void> {
    const remainingMs = this.budgetRemainingMs();
    if (remainingMs !== undefined && remainingMs <= 0) {
      this.logger.warn(`Skipping shutdown of ${module.name}: the budget is spent`);
      return;
    }

    this.logger.info(`Shutting down ${module.name}`);
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>(resolve => {
      if (remainingMs === undefined) return;
      timer = setTimeout(() => {
        this.logger.warn(`Shutdown of ${module.name} was still running when the budget ran out`);
        // A timer can fire just before the clock reaches the deadline, which would leave the next hook
        // a sliver of time and start it. The timer firing is what ends the budget.
        this.shutdownDeadline = -Infinity;
        resolve();
      }, remainingMs);
    });
    try {
      await Promise.race([module.shutdown!(this.container), limit]);
    } catch (err) {
      this.onErrorListener(err);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Guards lifecycle methods against use before {@link setup} has replaced the
   * placeholder {@link InjectKitContainerNoop} with the real built container.
   *
   * @throws {ServerkitError} If the container has not been initialized.
   */
  protected assertInitialized(): void {
    if (this.container instanceof InjectKitContainerNoop) {
      throw new ServerkitError('Container not initialized');
    }
  }

  /** Routes a framework or `ready`-hook error to the lifecycle logger. */
  protected onErrorListener(err: unknown): void {
    this.logger.error(err);
  }

  /** Routes a framework warning (e.g. a synthesised 404) to the lifecycle logger. */
  protected onWarnListener(err: unknown): void {
    this.logger.warn(err);
  }
}
