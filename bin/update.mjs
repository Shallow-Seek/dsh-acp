#!/usr/bin/env node
/**
 * Install the newest release of this fork into a dsh profile:
 *
 *   node ~/.dsh/profiles/web/node_modules/dsh-acp-server/bin/update.mjs
 *
 *   --check           only say whether there is a newer release
 *   --version 0.15.0  install that release instead (also to go back)
 *   --profile <name>  the profile to update (default: web)
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { env, exit } from 'node:process'
import { parseArgs } from 'node:util'

const REPO = 'Shallow-Seek/dsh-acp'
const fail = (message) => {
  process.stderr.write(`dsh-acp update: ${message}\n`)
  exit(1)
}

let options
try {
  options = parseArgs({ options: { check: { type: 'boolean' }, version: { type: 'string' }, profile: { type: 'string', default: 'web' } } }).values
} catch (error) {
  fail(error.message)
}
const { check, profile } = options

const profileDir = join(env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', profile)
if (!existsSync(profileDir)) fail(`there is no profile at ${profileDir}`)
const installedVersion = () => {
  try {
    return JSON.parse(readFileSync(join(profileDir, 'node_modules', 'dsh-acp-server', 'package.json'), 'utf8')).version
  } catch {
    return undefined
  }
}

const wanted = options.version?.replace(/^v/, '')
let release
try {
  const response = await fetch(`https://api.github.com/repos/${REPO}/releases/${wanted === undefined ? 'latest' : `tags/v${wanted}`}`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-acp-update' },
    signal: AbortSignal.timeout(20_000),
  })
  if (response.status === 404) fail(wanted === undefined ? 'no release found' : `there is no release ${wanted}`)
  if (!response.ok) fail(`GitHub answered HTTP ${response.status}`)
  release = await response.json()
} catch (error) {
  fail(`cannot reach GitHub (${error.message})`)
}
const target = release.tag_name.replace(/^v/, '')
const asset = release.assets.find((file) => file.name === `dsh-acp-server-${target}.tgz`)
if (asset === undefined) fail(`release ${target} has no package file`)

const before = installedVersion()
if (before === target) {
  process.stdout.write(`dsh-acp-server ${target} is already installed.\n`)
  exit(0)
}
process.stdout.write(`installed: ${before ?? 'none'}, ${wanted === undefined ? 'newest' : 'requested'}: ${target}\n`)
if (check) exit(0)

const result = spawnSync('dsh', ['plugin', '--profile', profile, 'add', asset.browser_download_url], { stdio: 'inherit' })
if (result.error !== undefined) fail(`cannot run dsh (${result.error.message})`)
if (result.status !== 0 || installedVersion() !== target) fail(`installing ${target} failed; ${installedVersion() ?? 'nothing'} is installed`)
process.stdout.write(`\ndsh-acp-server ${target} is installed. Restart the harness to use it: dsh --profile ${profile}\n`)
