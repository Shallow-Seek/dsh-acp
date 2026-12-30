/**
 * The seam to the hosting dsh: the oldest release this build supports, and how
 * the ACP routes are admitted on the shared web server. Host-version-specific
 * code belongs here so a dsh upgrade has one place to look.
 */
import type { WebAuthRequest, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

/** The oldest dsh release line with every API this build calls. */
export const MINIMUM_LINE = '0.3'

/**
 * Why this build cannot run on a host version, or `undefined` when it can.
 *
 * There is deliberately no upper bound: a newer dsh is assumed to work until
 * something proves otherwise, and web admission fails closed either way (see
 * {@link mountAcpRoutes}). Raise the minimum only when the code starts to need
 * a newer API.
 */
export function hostProblem(version: string | undefined): string | undefined {
  const match = /^(\d+)\.(\d+)\./.exec(version ?? '')
  if (match === null) return undefined
  const [major, minor] = [Number(match[1]), Number(match[2])]
  const [minMajor, minMinor] = MINIMUM_LINE.split('.').map(Number) as [number, number]
  if (major > minMajor || (major === minMajor && minor >= minMinor)) return undefined
  return `needs dsh ${MINIMUM_LINE} or newer, but this is dsh ${version}; upgrade dsh or install an older dsh-acp-server`
}

/** Version of the dsh core packages this plugin actually resolved. */
export async function resolvedHostVersion(): Promise<string | undefined> {
  try {
    const specifier = '@deepseek-ai/dsh-agent/package.json'
    const manifest = await import(specifier, { with: { type: 'json' } }) as { default?: { version?: unknown } }
    return typeof manifest.default?.version === 'string' ? manifest.default.version : undefined
  } catch {
    return undefined
  }
}

const digest = (value: string) => createHash('sha256').update(value).digest()

/** Whether the request carries exactly the configured ACP bearer token. */
export function hasBearer(headers: WebAuthRequest['headers'], token: string | undefined): boolean {
  if (token === undefined || token.length === 0) return false
  const value = headers instanceof Headers ? headers.get('authorization') : headers.authorization
  return typeof value === 'string' && timingSafeEqual(digest(value), digest(`Bearer ${token}`))
}

const HEALTH_PATH = '/acp/healthz'

/**
 * Register the ACP routes on the shared web server.
 *
 * The host owns admission: every route needs its normal sign-in, except a
 * request with the exact ACP bearer token (non-browser clients) and the
 * liveness probe. The host still applies its Host/Origin check to those.
 *
 * The handler re-checks for an authenticated Peer or the token, so a host
 * that ignores the `auth` declaration refuses requests instead of exposing
 * operator access.
 * @returns a disposer for all routes.
 */
export function mountAcpRoutes(
  webServer: Pick<WebServer, 'register'>,
  token: string | undefined,
  handle: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): () => void {
  const dispose = ['/acp', '/acp/stream', HEALTH_PATH].map((path) => webServer.register({
    kind: 'exact',
    path,
    auth: (request) => path === HEALTH_PATH || hasBearer(request.headers, token) ? 'anonymous' : 'required',
    handler: (req, res, peer) => {
      if (path !== HEALTH_PATH && peer === undefined && !hasBearer(req.headers, token)) {
        res.writeHead(401).end('unauthorized')
        return
      }
      return handle(req, res)
    },
  }))
  return () => {
    for (const stop of dispose) stop()
  }
}
