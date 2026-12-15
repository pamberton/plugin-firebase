import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'

export const APP_HOSTING_PASSTHROUGH_ENV = [
  'FIREBASE_APP_HOSTING',
  'X_GOOGLE_TARGET_PLATFORM',
  'BUILDER_OUTPUT',
] as const

export interface PruneAppHostingBuildOptions {
  appDir?: string
  dryRun?: boolean
  env?: Record<string, string | undefined>
  extraPaths?: string[]
  nextDir?: string
  pruneNodeModules?: boolean
  prunePnpmStore?: boolean
  workspaceRoot?: string
}

export interface PruneAppHostingBuildResult {
  pruned: string[]
  skipped: boolean
  standaloneServerPath?: string
}

function isStrictlyInside(target: string, parent: string): boolean {
  const parentWithSep = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`
  return target !== parent && target.startsWith(parentWithSep)
}

function isInsideOrEqual(target: string, parent: string): boolean {
  return target === parent || isStrictlyInside(target, parent)
}

function overlapsProtectedPath(target: string, protectedPath: string): boolean {
  return (
    target === protectedPath ||
    isStrictlyInside(target, protectedPath) ||
    isStrictlyInside(protectedPath, target)
  )
}

function toPosixRelative(workspaceRoot: string, target: string): string {
  return path.relative(workspaceRoot, target).split(path.sep).join('/')
}

/**
 * Returns `true` when running inside a Firebase App Hosting Cloud Build (`FIREBASE_APP_HOSTING=1`).
 */
export function isAppHostingBuild(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.FIREBASE_APP_HOSTING === '1'
}

/**
 * Strict three-marker Cloud Native Buildpacks (CNB) guard ensuring workspace pruning
 * only runs inside managed Firebase App Hosting builds (`b/432285470` workaround).
 */
export function shouldPruneAppHostingBuild(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    env.FIREBASE_APP_HOSTING === '1' &&
    env.X_GOOGLE_TARGET_PLATFORM === 'fah' &&
    Boolean(env.BUILDER_OUTPUT)
  )
}

/**
 * Prunes build-only caches and duplicate `node_modules` after `next build` inside Firebase App Hosting
 * while verifying standalone + static outputs exist before deleting anything.
 */
export function pruneAppHostingBuild(
  options: PruneAppHostingBuildOptions = {},
): PruneAppHostingBuildResult {
  const env = options.env ?? process.env
  if (!shouldPruneAppHostingBuild(env)) {
    return {
      pruned: [],
      skipped: true,
    }
  }

  const workspaceRoot = path.resolve(
    /*turbopackIgnore: true*/ options.workspaceRoot ?? process.cwd(),
  )
  const appDir = options.appDir ? path.resolve(workspaceRoot, options.appDir) : workspaceRoot
  if (!isInsideOrEqual(appDir, workspaceRoot)) {
    throw new Error(
      `Refusing to prune outside workspaceRoot: appDir "${appDir}" is outside "${workspaceRoot}".`,
    )
  }

  const nextDir = path.resolve(appDir, options.nextDir || '.next')
  if (!isStrictlyInside(nextDir, workspaceRoot)) {
    throw new Error(
      `Refusing to prune outside workspaceRoot: nextDir "${nextDir}" must be strictly inside "${workspaceRoot}".`,
    )
  }

  const standaloneDir = path.join(nextDir, 'standalone')
  const relAppDir = path.relative(workspaceRoot, appDir)
  const serverCandidates =
    relAppDir && relAppDir !== '.'
      ? [path.join(standaloneDir, relAppDir, 'server.js'), path.join(standaloneDir, 'server.js')]
      : [path.join(standaloneDir, 'server.js')]

  const standaloneServerPath = serverCandidates.find((candidate) => existsSync(candidate))
  if (!standaloneServerPath) {
    const expectedList = serverCandidates
      .map((candidate) => toPosixRelative(workspaceRoot, candidate))
      .join(' or ')
    throw new Error(
      `Cannot prune App Hosting build: missing standalone server output (${expectedList}). Ensure Next.js standalone output is enabled or generated before pruning.`,
    )
  }

  const staticDir = path.join(nextDir, 'static')
  if (!existsSync(staticDir)) {
    throw new Error(
      `Cannot prune App Hosting build: missing static output (${toPosixRelative(workspaceRoot, staticDir)}).`,
    )
  }

  // Put node_modules last so a CLI invocation executing from node_modules finishes cleanly.
  const orderedCandidates: string[] = [
    path.join(nextDir, 'cache'),
    path.join(nextDir, 'server'),
    path.join(nextDir, 'diagnostics'),
    path.join(nextDir, 'types'),
    ...(options.prunePnpmStore !== false ? [path.join(workspaceRoot, '.pnpm-store')] : []),
    ...(options.extraPaths ?? []).map((entry) => path.resolve(workspaceRoot, entry)),
    ...(options.pruneNodeModules !== false
      ? [
          ...(appDir !== workspaceRoot ? [path.join(appDir, 'node_modules')] : []),
          path.join(workspaceRoot, 'node_modules'),
        ]
      : []),
  ]

  const targets: string[] = []
  const seen = new Set<string>()
  for (const candidate of orderedCandidates) {
    if (!seen.has(candidate)) {
      seen.add(candidate)
      targets.push(candidate)
    }
  }

  for (const target of targets) {
    if (!isStrictlyInside(target, workspaceRoot)) {
      throw new Error(
        `Refusing to prune path outside workspaceRoot: "${target}" is outside "${workspaceRoot}".`,
      )
    }
    if (overlapsProtectedPath(target, standaloneDir) || overlapsProtectedPath(target, staticDir)) {
      throw new Error(
        `Refusing to prune protected Next.js output path: "${toPosixRelative(workspaceRoot, target)}" overlaps standalone or static assets.`,
      )
    }
  }

  const pruned: string[] = []
  for (const target of targets) {
    if (!existsSync(target)) {
      continue
    }
    if (!options.dryRun) {
      rmSync(target, { force: true, recursive: true })
    }
    pruned.push(toPosixRelative(workspaceRoot, target))
  }

  return {
    pruned,
    skipped: false,
    standaloneServerPath: toPosixRelative(workspaceRoot, standaloneServerPath),
  }
}
