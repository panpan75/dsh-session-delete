/**
 * Host half of the session-delete bundle.
 *
 * DSH 0.4.0-rc.2 ships `workspaceRegistry.deleteSession()`, but the bundled
 * Workspace controller never exposes it as a Remote. This service adds the
 * missing `workspace/deleteSession` endpoint; the Gateway resolves it through
 * its source-mode fallback because the method carries the standard `@Remote`
 * marker.
 */
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

/** Initializers registered by the manually applied `@Remote` decorator. */
const remoteInitializers = []

/** Apply the standard stage-3 method decorator from plain JavaScript. */
function markRemote(name) {
  const decorator = Remote(name)
  return (method, context) => { decorator(method, context) }
}

class SessionDeleteController extends TypertRemoteService {
  static inject = ['workspaceRegistry']

  constructor(ctx) {
    super(ctx, 'sessionDeleteController', { namespace: 'workspace' })
    for (const initialize of remoteInitializers) initialize.call(this)
  }

  /**
   * Permanently delete one Session together with its subagent and
   * side-conversation descendants, removing stored history and registry
   * references.
   * @param {unknown} request - `{ sessionId: string }`.
   * @returns {Promise<{ sessionIds: string[] }>} deleted ids, root first.
   */
  async deleteSession(request) {
    const sessionId = request !== null && typeof request === 'object' ? request.sessionId : undefined
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new RemoteError(
        'gateway/bad-request',
        'deleteSession: request.sessionId must be a non-empty string',
        {},
      )
    }
    try {
      return { sessionIds: await this.deleteWithRelease(sessionId) }
    } catch (error) {
      throw mapDeleteError(error, sessionId)
    }
  }

  /**
   * The bundled Session controller releases no live Agent on
   * `workspace/session-stop`, so an opened Session still owns its write handle
   * and the registry refuses deletion. Release the live Agent here and retry
   * once; a session owned by another process stays refused.
   * @param {string} sessionId - Session to delete.
   * @returns {Promise<string[]>} deleted ids, root first.
   */
  async deleteWithRelease(sessionId) {
    const attempt = () => this.ctx.workspaceRegistry.deleteSession(sessionId)
    try {
      return [...await attempt()]
    } catch (error) {
      if (error === null || typeof error !== 'object' || error.name !== 'SessionAlreadyOwnedError') throw error
      if (!await releaseLiveAgent(this.ctx, sessionId)) throw error
      return [...await attempt()]
    }
  }
}

/**
 * Dispose the live Agent of one Session, which detaches its Session and closes
 * the persistence write handle. The registry's own stop pass already asked
 * providers to stop running work, so only the Agent scope remains to unwind.
 * @param {object} ctx - Host context.
 * @param {string} sessionId - Session whose Agent to release.
 * @returns {Promise<boolean>} whether a live Agent was found and disposed.
 */
async function releaseLiveAgent(ctx, sessionId) {
  const agents = ctx.get('agents')
  const agent = agents !== null && agents !== undefined && typeof agents.get === 'function'
    ? agents.get(sessionId)
    : undefined
  if (agent === undefined) return false
  try {
    if (agent.status === 'running') agent.cancel({ kind: 'user' })
  } catch {
    // The stop pass already cancelled running work; disposal below still owns teardown.
  }
  // The AgentLoop owns the per-Agent teardown closure as a labeled Cordis
  // effect on its owner context. Dispose that exact effect: it cancels, waits
  // for quiescence, detaches the Agent and Session, closes the write handle,
  // and tears down the Agent scope. The AgentHandle itself belongs to the
  // Session controller and is not exposed anywhere.
  const labels = [`agentLoop.lifecycle(${sessionId})`, `agentLoop.scope(${sessionId})`]
  for (const label of labels) {
    const disposer = findEffectDisposer(ctx, label)
    if (disposer === undefined) continue
    await disposer()
    if (agents.get(sessionId) === undefined) return true
  }
  return false
}

/** Find the Cordis effect disposer carrying one diagnostics label across loaded fibers. */
function findEffectDisposer(ctx, label) {
  const registry = ctx.registry
  if (registry === undefined || registry === null || typeof registry.values !== 'function') return undefined
  for (const runtime of registry.values()) {
    const fibers = runtime !== null && runtime !== undefined ? runtime.fibers : undefined
    if (fibers === undefined || fibers === null || typeof fibers[Symbol.iterator] !== 'function') continue
    for (const fiber of fibers) {
      const found = findEffectInFiber(fiber, label)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/** Find one labeled effect disposer on one fiber. */
function findEffectInFiber(fiber, label) {
  if (fiber === undefined || fiber === null) return undefined
  const disposables = fiber._disposables
  if (disposables === undefined || disposables === null || typeof disposables[Symbol.iterator] !== 'function') {
    return undefined
  }
  for (const candidate of disposables) {
    if (candidate === null || candidate === undefined) continue
    const meta = candidate[EFFECT_SYMBOL]
    if (meta !== null && typeof meta === 'object' && meta.label === label) {
      return typeof candidate === 'function'
        ? candidate
        : (typeof candidate.dispose === 'function' ? () => candidate.dispose() : undefined)
    }
  }
  return undefined
}

/** Cordis registers every effect-label metadata object under this global symbol. */
const EFFECT_SYMBOL = Symbol.for('cordis.effect')

markRemote('deleteSession')(SessionDeleteController.prototype.deleteSession, {
  kind: 'method',
  name: 'deleteSession',
  static: false,
  private: false,
  addInitializer(initialize) {
    remoteInitializers.push(initialize)
  },
  access: undefined,
  metadata: undefined,
})

/** Translate registry failures into coded Remote failures the Client can localize. */
function mapDeleteError(error, sessionId) {
  if (error !== null && typeof error === 'object' && error.name === 'RemoteError') return error
  const name = error !== null && typeof error === 'object' ? error.name : undefined
  const message = error instanceof Error ? error.message : String(error)
  const details = { sessionId }
  const options = { cause: error }
  switch (name) {
    case 'WorkspaceUnknownSessionError':
      return new RemoteError('session/not-found', message, details, options)
    case 'WorkspaceSessionDeleteOriginError':
      return new RemoteError('workspace/session-delete-origin', message, details, options)
    case 'WorkspaceSessionDeleteUnsupportedError':
      return new RemoteError('workspace/session-delete-unsupported', message, details, options)
    case 'WorkspaceSessionReleaseTimeoutError':
      return new RemoteError('workspace/session-delete-timeout', message, details, options)
    case 'SessionAlreadyOwnedError':
      return new RemoteError('workspace/session-delete-busy', message, details, options)
    case 'WorkspaceSessionDeleteFailedError': {
      const remainingSessionIds = Array.isArray(error.remainingSessionIds)
        ? [...error.remainingSessionIds]
        : []
      return new RemoteError(
        'workspace/session-delete-failed',
        message,
        { sessionId, remainingSessionIds },
        options,
      )
    }
    default:
      return new RemoteError('workspace/session-delete-failed', message, details, options)
  }
}

export default SessionDeleteController
