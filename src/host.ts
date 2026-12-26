/**
 * The seam to the hosting dsh: which releases this build supports, and how
 * the ACP routes are admitted on the shared web server. Host-version-specific
 * code belongs here so a dsh upgrade has one place to look.
 */
import type { WebAuthRequest, WebServer } from '@deepseek-ai/dsh-host-webserver'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

/** The dsh release line this build is compiled and tested against. */
export const SUPPORTED_LINE = '0.3'

export type HostSupport =
  | { kind: 'supported' }
  | { kind: 'untested'; message: string }
  | { kind: 'unsupported'; message: string }

/**
 * Classify a host version. Older lines lack APIs this build calls, so they
 * are refused; newer ones may work and only warn (web admission fails closed
 * either way, see {@link mountAcpRoutes}).
 */
export function hostSupport(version: string | undefined): HostSupport {
  const match = /^(\d+)\.(\d+)\./.exec(version ?? '')
  if (match === null) return { kind: 'untested', message: `could not read the dsh version; this build is tested with dsh ${SUPPORTED_LINE}.x` }
  const [major, minor] = [Number(match[1]), Number(match[2])]
  const [wantMajor, wantMinor] = SUPPORTED_LINE.split('.').map(Number) as [number, number]
  if (major === wantMajor && minor === wantMinor) return { kind: 'supported' }
  const older = major < wantMajor || (major === wantMajor && minor < wantMinor)
  return older
    ? { kind: 'unsupported', message: `needs dsh ${SUPPORTED_LINE}.x, but this is dsh ${version}; upgrade dsh or install an older dsh-acp-server` }
    : { kind: 'untested', message: `dsh ${version} is newer than the tested ${SUPPORTED_LINE}.x line; ACP may misbehave` }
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
