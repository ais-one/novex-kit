// ? caution - avoid name clashes with native JS libraries, other libraries, other globals
import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { match } from 'path-to-regexp';
import * as authService from '../auth/jwt.ts';
import * as shutdown from '../errors/shutdown.ts';
import { healthRouter } from '../health/router.ts';
import { logger, loggerMiddleware } from '../logger.ts';
import * as services from '../services/index.ts';
import { requestIdMiddleware } from './requestId.ts';

type OriginMatcher = ((origin: string) => boolean) & { source: string };

const escapeRe = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/**
 * Parse CORS origins from a comma-separated string, an array, or an array whose items are
 * themselves comma-separated. Supports "*" and single-label wildcards like https://*.example.com
 */
function parseOrigins(raw: unknown): OriginMatcher[] {
  const items = (Array.isArray(raw) ? raw : [raw])
    .flatMap(item => String(item ?? '').split(','))
    .map(o => o.trim())
    .filter(Boolean)
    // drop unresolved placeholders like "${CORS_ORIGIN_X}" left by the config loader
    .filter(o => !/^\$\{.*\}$/.test(o));

  if (items.length === 0) {
    logger.warn('[cors] no allowed origins configured; all cross-origin requests will be rejected');
  }

  return [...new Set(items)].map(entry => {
    let fn: (origin: string) => boolean;
    if (entry === '*') {
      fn = () => true;
    } else if (!entry.includes('*')) {
      fn = o => o === entry;
    } else {
      // https://*.example.com -> matches exactly one subdomain label
      const re = new RegExp(`^${escapeRe(entry).replace(/\\\*/g, '[^.]+')}$`);
      fn = o => re.test(o);
    }
    return Object.assign(fn, { source: entry });
  });
}

/**
 * Bootstrap the Express app: registers security, CORS, body parsing middleware and starts services.
 * @returns The configured Express app, the express module, and the underlying HTTP(S) server.
 */
const preRoute = (opts: { skipBodyParsing?: boolean } = {}) => {
  const DEFAULT_STACK_TRACE_LIMIT = 3; // default limit error stack trace to 3 level
  const { STACK_TRACE_LIMIT = DEFAULT_STACK_TRACE_LIMIT } = process.env;

  // setup stacktrace limit
  Error.stackTraceLimit = Number(STACK_TRACE_LIMIT) || DEFAULT_STACK_TRACE_LIMIT;

  let server: http.Server | https.Server;
  shutdown.setup(
    () => server,
    () => services,
  ); // both resolved lazily — safe to call before server/services exist

  const { HTTPS_PRIVATE_KEY, HTTPS_CERTIFICATE, HTTPS_CA } = process.env;
  const https_opts: https.ServerOptions = {};
  if (HTTPS_CERTIFICATE) https_opts.cert = HTTPS_CERTIFICATE;
  if (HTTPS_PRIVATE_KEY) https_opts.key = HTTPS_PRIVATE_KEY;
  if (HTTPS_CA) https_opts.ca = HTTPS_CERTIFICATE;
  const app = express();
  server = HTTPS_CERTIFICATE ? https.createServer(https_opts, app) : http.createServer(app);

  // intercept upgrades before Express sees them
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, _head: Buffer) => {
    // Let the WS server handle it — do nothing here if services.start sets up WS internally
    // This prevents Express middleware from touching upgrade requests
    if (req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.destroy();
    }
  });

  // SERVICES need server
  services.start(app, server);
  // setup authorization
  const { TOKEN_SERVICE_NAME = '', USER_SERVICE_NAME = '' } = globalThis.__config?.JWT ?? {};
  if (TOKEN_SERVICE_NAME && USER_SERVICE_NAME) {
    authService.setup(TOKEN_SERVICE_NAME, USER_SERVICE_NAME, services.get);
  }

  // must run before loggerMiddleware so every request/response log line carries req.requestId
  app.use(requestIdMiddleware);

  // with timeout handling: socket timeouts, client aborts, close connections, normal responses
  // and prevents duplicate logs
  app.use(loggerMiddleware); // HTTP Request and Websocket Related logging

  // skip middleware for WebSocket upgrade requests
  app.use((req, _res, next) => {
    // if (req.headers.upgrade?.toLowerCase() === 'websocket') return next('route');
    if (req.headers.upgrade?.toLowerCase() === 'websocket') return next(); // let WS server handle it
    next();
  });

  app.use('/health', healthRouter); // Mount before auth middleware — healthchecks must be unprotected

  // ------ SECURITY ------
  try {
    const helmetOptions = globalThis.__config?.HELMET_OPTIONS;
    if (helmetOptions) {
      if (helmetOptions.nosniff) app.use(helmet.noSniff());
      if (helmetOptions.xssfilter) app.use(helmet.xssFilter());
      if (helmetOptions.hideServer) app.use(helmet.hidePoweredBy());
      if (helmetOptions.csp) app.use(helmet.contentSecurityPolicy(helmetOptions.csp));
    }
    // app.use(helmet.noCache())
    // csurf not needed at the moment
  } catch (e) {
    // duplicate logging — the rethrown error is logged by shutdown.ts's uncaughtException handler (or Node's crash output)
    // logger.error('[helmet setup error]', String(e));
    throw new Error('[helmet setup error]', { cause: e });
  }

  // -------- CORS --------
  // Set CORS headers so client is able to communicate with this server
  // `origin` in CORS_OPTIONS may be a comma-separated string, an array, or an array of
  // comma-separated strings. Wildcards like https://*.example.com are supported.
  try {
    const corsOptions = globalThis.__config?.CORS_OPTIONS;

    if (!corsOptions) {
      app.use(cors()); // default { origin: '*' }
    } else if (corsOptions.origin === undefined) {
      app.use(cors(corsOptions)); // no origin configured: let cors apply its default
    } else {
      const allowed = parseOrigins(corsOptions.origin); // runs once at startup, errors caught below
      logger.info('[cors] allowed origins', { origins: allowed.map(m => m.source) });

      app.use(
        cors({
          ...corsOptions,
          origin(requestOrigin, callback) {
            // No Origin header: curl, health checks, server-to-server
            if (!requestOrigin) return callback(null, true);
            // Disallowed origins get no CORS headers (browser blocks it) instead of a 500
            return callback(
              null,
              allowed.some(match => match(requestOrigin)),
            );
          },
        }),
      );
    }
  } catch (e) {
    // duplicate logging — the rethrown error is logged by shutdown.ts's uncaughtException handler (or Node's crash output)
    // logger.error('[cors options error]', String(e));
    throw new Error('[cors options error]', { cause: e });
  }
  // additional response headers if CORS headers are missing
  try {
    const resHeadersAdd = globalThis.__config?.RES_HEADERS_ADD;
    if (Object.keys(resHeadersAdd)?.length) {
      app.use((_req, res, next) => {
        for (const key in resHeadersAdd) {
          if (!res.get(key)) res.set(key, resHeadersAdd[key]);
        }
        next();
      });
    }
  } catch (e) {
    // duplicate logging — the rethrown error is logged by shutdown.ts's uncaughtException handler (or Node's crash output)
    // logger.error('[response headers setup error]', String(e));
    throw new Error('[response headers setup error]', { cause: e });
  }

  // express-limiter, compression, use reverse proxy

  // ------ body-parser and-cookie parser ------
  if (!opts.skipBodyParsing) {
    const { BODYPARSER_JSON, BODYPARSER_URLENCODED, BODYPARSER_RAW_ROUTES = '' } = globalThis.__config;
    // client request body must match request content-type, if applicaion/json, body cannot be null/undefined
    try {
      app.use((req, res, next) => {
        // match on req.path (no query string) so `/webhooks/x?y=1` still counts as a raw route
        const rawMatch = BODYPARSER_RAW_ROUTES?.split(',')?.find((route: string) => match(route)(req.path));
        if (rawMatch) {
          // raw routes - ignore bodyparser json
          next();
        } else {
          express.json({
            ...(BODYPARSER_JSON || { limit: '2mb' }),
            // Capture the raw bytes so webhook signature verification can use them.
            verify: (req: Express.Request & { rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
              req.rawBody = buf;
            },
          })(req, res, next);
        }
      });
      app.use(express.urlencoded(BODYPARSER_URLENCODED || { extended: true, limit: '2mb' })); // https://stackoverflow.com/questions/29175465/body-parser-extended-option-qs-vs-querystring/29177740#29177740
    } catch (e) {
      // duplicate logging — the rethrown error is logged by shutdown.ts's uncaughtException handler (or Node's crash output)
      // logger.error('[bodyparser setup error]', String(e));
      throw new Error('[bodyparser setup error]', { cause: e });
    }
  }
  app.use(cookieParser()); // need this for httpOnly cookie parsing

  // return this // this is undefined...
  return { app, express, server };
};

export default preRoute;
