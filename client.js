window.__ModuleLoader__.load({
  id: 'dsh-session-delete-ui',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useSyncExternalStore } = React

    const NS = 'sessionDelete'

    const zh = {
      'menu.deleteSession': '删除会话',
      'confirm.title': '永久删除会话？',
      'confirm.desc': '将永久删除“{title}”及其派生的子代理会话，历史记录无法恢复。',
      'confirm.cancel': '取消',
      'confirm.action': '永久删除',
      'confirm.pending': '正在删除…',
      'error.notFound': '会话不存在或已被删除。',
      'error.origin': '子代理会话只能随其父会话一起删除。',
      'error.unsupported': '当前会话存储不支持永久删除。',
      'error.timeout': '会话仍在停止运行，请稍后重试。',
      'error.busy': '会话正被另一个进程占用，无法删除。',
      'error.failed': '删除失败，会话可能仍然存在，请重试。',
      'error.withMessage': '删除失败：{message}',
    }

    const en = {
      'menu.deleteSession': 'Delete session',
      'confirm.title': 'Permanently delete this session?',
      'confirm.desc': 'This permanently deletes “{title}” and every subagent session it created. The history cannot be recovered.',
      'confirm.cancel': 'Cancel',
      'confirm.action': 'Delete permanently',
      'confirm.pending': 'Deleting…',
      'error.notFound': 'The session does not exist or was already deleted.',
      'error.origin': 'A subagent session can only be deleted together with the session that created it.',
      'error.unsupported': 'The current session store does not support permanent deletion.',
      'error.timeout': 'The session is still stopping. Please try again shortly.',
      'error.busy': 'Another process holds this session, so it cannot be deleted.',
      'error.failed': 'Deletion failed. The session may still exist; please try again.',
      'error.withMessage': 'Deletion failed: {message}',
    }

    /** Client-side descriptor for the Host endpoint this bundle adds to the workspace namespace. */
    const remoteContribution = {
      package: 'dsh-session-delete-ui',
      descriptors: [{
        id: 'dsh-session-delete-ui#workspace/deleteSession',
        service: 'sessionDeleteController',
        namespace: 'workspace',
        method: 'deleteSession',
        description: 'Permanently delete one Session together with its subagent and side-conversation descendants.',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'request',
          wire: 'request',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-session-delete-ui#DeleteSessionRequest',
            create: () => ({}),
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-session-delete-ui#DeleteSessionValue',
          create: () => ({}),
        },
      }],
    }

    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set: (next) => {
          value = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    /** The single pending deletion confirmation, or null. */
    const pending = createStore(null)

    function TrashIcon({ size = 14 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        style: { display: 'block' },
      },
        h('path', { d: 'M2.5 4.5h11' }),
        h('path', { d: 'M6.2 4.5V3.3c0-.4.3-.7.7-.7h2.2c.4 0 .7.3.7.7v1.2' }),
        h('path', { d: 'M4.1 4.5l.6 8.2c0 .4.4.8.8.8h5c.4 0 .8-.4.8-.8l.6-8.2' }),
        h('path', { d: 'M6.7 7v3.6M9.3 7v3.6' }),
      )
    }

    function describeFailure(error, t) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      switch (code) {
        case 'session/not-found': return t('error.notFound')
        case 'workspace/session-delete-origin': return t('error.origin')
        case 'workspace/session-delete-unsupported': return t('error.unsupported')
        case 'workspace/session-delete-timeout': return t('error.timeout')
        case 'workspace/session-delete-busy': return t('error.busy')
        case 'workspace/session-delete-failed': return t('error.failed')
        default: {
          const message = error !== null && typeof error === 'object' && typeof error.message === 'string'
            ? error.message
            : ''
          return message === '' ? t('error.failed') : t('error.withMessage', { message })
        }
      }
    }

    function isMainView(ctx, sessionId) {
      try {
        const info = ctx.sessions.retainInfo(sessionId).getSnapshot()
        return (info?.retainedBy?.mainView ?? 0) > 0
      } catch {
        return false
      }
    }

    /** Resolve once the Workspace follow snapshot no longer lists the deleted Session. */
    function waitUntilWorkspaceDrops(ctx, sessionId, timeoutMs) {
      const dropped = () => {
        const snapshot = ctx.workspaces.list.getSnapshot()
        if (snapshot.phase !== 'ready') return false
        return !snapshot.items.some((item) => item.sessionIds.includes(sessionId))
      }
      if (dropped()) return Promise.resolve(true)
      return new Promise((resolve) => {
        let settled = false
        let unsubscribe = () => {}
        let timer
        const finish = (value) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          unsubscribe()
          resolve(value)
        }
        unsubscribe = ctx.workspaces.list.subscribe(() => { if (dropped()) finish(true) })
        timer = setTimeout(() => { finish(dropped()) }, timeoutMs)
      })
    }

    return {
      inject: ['contextMenus', 'slots', 'locale', 'remote', 'remote:workspace', 'remoteAccess', 'workspaces', 'sessions', 'uiWorkspace'],
      async apply(ctx) {
        await ctx.remote.$mount(remoteContribution)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'session-delete: dictionaries')
        const t = ctx.locale.bind(NS)

        const cancelRequest = () => {
          const current = pending.getSnapshot()
          if (current === null || current.busy) return
          pending.set(null)
        }

        const confirmRequest = async () => {
          const current = pending.getSnapshot()
          if (current === null || current.busy) return
          pending.set({ ...current, busy: true, error: null })
          const wasCurrent = isMainView(ctx, current.sessionId)
          let result
          try {
            result = await ctx.remote.workspace.deleteSession({ sessionId: current.sessionId })
          } catch (reason) {
            result = {
              ok: false,
              error: {
                code: 'gateway/internal',
                message: reason instanceof Error ? reason.message : String(reason),
              },
            }
          }
          if (result !== null && typeof result === 'object' && result.ok === true) {
            pending.set(null)
            if (wasCurrent) {
              try {
                await Promise.allSettled([
                  waitUntilWorkspaceDrops(ctx, current.sessionId, 2000),
                  ctx.sessions.refresh(),
                ])
                ctx.uiWorkspace.startSession()
              } catch (reason) {
                console.warn('session-delete: leaving the deleted Session failed:', reason)
              }
            } else {
              void ctx.sessions.refresh().catch((reason) => {
                console.warn('session-delete: refreshing the Session list failed:', reason)
              })
            }
            return
          }
          const failure = result !== null && typeof result === 'object' && result.error !== undefined
            ? result.error
            : { code: 'gateway/internal', message: 'unknown failure' }
          pending.set({ ...current, busy: false, error: describeFailure(failure, t) })
        }

        const requestDelete = (sessionId, title) => {
          pending.set({ sessionId, title: title || sessionId, busy: false, error: null })
        }

        ctx.effect(() => ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon', key: 'sessionDelete.trash',
        }, TrashIcon)), 'session-delete: trash icon')

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session.delete',
          target: 'session',
          order: 700,
          observe: ({ sessionId }) => [
            ctx.locale,
            ctx.remoteAccess.source('session', sessionId, 'workspace/deleteSession'),
          ],
          resolve: ({ sessionId, displayTitle }) => {
            const allowed = ctx.remoteAccess.source('session', sessionId, 'workspace/deleteSession').getSnapshot()
            if (!allowed) return []
            return [{
              id: 'delete',
              label: t('menu.deleteSession'),
              icon: { key: 'sessionDelete.trash' },
              danger: true,
              separatorBefore: true,
              afterContent: true,
              run: () => { requestDelete(sessionId, displayTitle) },
            }]
          },
        }), 'session-delete: session menu action')

        function DeleteConfirmDialog({ t: translate }) {
          const request = useSyncExternalStore(pending.subscribe, pending.getSnapshot)
          const cancelRef = useRef(null)
          const open = request !== null

          useEffect(() => {
            if (!open) return undefined
            const onKeyDown = (event) => {
              if (event.key !== 'Escape') return
              const current = pending.getSnapshot()
              if (current === null || current.busy) return
              event.preventDefault()
              event.stopPropagation()
              pending.set(null)
            }
            document.addEventListener('keydown', onKeyDown, true)
            const timer = setTimeout(() => { cancelRef.current?.focus() }, 0)
            return () => {
              document.removeEventListener('keydown', onKeyDown, true)
              clearTimeout(timer)
            }
          }, [open])

          const onBackdrop = useCallback((event) => {
            if (event.target !== event.currentTarget) return
            cancelRequest()
          }, [])

          if (request === null) return null

          return h('div', {
            style: {
              position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center',
              justifyContent: 'center', padding: '24px',
            },
            onMouseDown: onBackdrop,
          },
            h('div', {
              style: {
                position: 'absolute', inset: 0, background: 'var(--dsw-alias-bg-mask-1)',
              },
              'aria-hidden': 'true',
            }),
            h('div', {
              role: 'dialog',
              'aria-modal': 'true',
              'aria-labelledby': 'session-delete-title',
              'aria-describedby': 'session-delete-desc',
              style: {
                position: 'relative', zIndex: 1, boxSizing: 'border-box', display: 'flex',
                flexDirection: 'column', gap: '20px', width: 'min(400px, 100%)',
                padding: '22px 0 24px', borderRadius: 'var(--dsw-radius-panel)',
                background: 'var(--dsw-alias-bg-layer-2)', boxShadow: 'var(--dsw-elevation-prominent)',
                color: 'var(--dsw-alias-label-primary)',
              },
            },
              h('div', { style: { padding: '0 24px' } },
                h('h2', {
                  id: 'session-delete-title',
                  style: {
                    margin: 0, fontSize: '16px', lineHeight: '24px', fontWeight: 500,
                    color: 'var(--dsw-alias-label-primary)',
                  },
                }, translate('confirm.title')),
              ),
              h('p', {
                id: 'session-delete-desc',
                style: {
                  margin: 0, padding: '0 24px', fontSize: '14px', lineHeight: '22px',
                  color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-word',
                },
              }, translate('confirm.desc', { title: request.title })),
              request.error !== null && h('div', {
                role: 'alert',
                style: {
                  margin: '0 24px', padding: '8px 12px', borderRadius: 'var(--dsw-radius-md)',
                  background: 'var(--dsw-alias-state-error-bg, rgba(220, 38, 38, 0.08))',
                  color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', lineHeight: '20px',
                  wordBreak: 'break-word',
                },
              }, request.error),
              h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '0 24px' } },
                h('button', {
                  ref: cancelRef,
                  type: 'button',
                  disabled: request.busy,
                  onClick: cancelRequest,
                  style: {
                    boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center',
                    justifyContent: 'center', height: '36px', padding: '0 14px', border: 'none',
                    borderRadius: 'var(--dsw-radius-md)', fontSize: '14px', lineHeight: '22px',
                    cursor: request.busy ? 'not-allowed' : 'pointer', opacity: request.busy ? 0.4 : 1,
                    color: 'var(--dsw-alias-label-primary)', background: 'transparent',
                    boxShadow: 'inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3)',
                  },
                }, translate('confirm.cancel')),
                h('button', {
                  type: 'button',
                  disabled: request.busy,
                  onClick: () => { void confirmRequest() },
                  style: {
                    boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center',
                    justifyContent: 'center', height: '36px', padding: '0 14px', border: 'none',
                    borderRadius: 'var(--dsw-radius-md)', fontSize: '14px', lineHeight: '22px',
                    cursor: request.busy ? 'not-allowed' : 'pointer', opacity: request.busy ? 0.4 : 1,
                    color: 'var(--dsw-alias-state-error-primary)', background: 'transparent',
                    boxShadow: 'inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3)',
                  },
                }, request.busy ? translate('confirm.pending') : translate('confirm.action')),
              ),
            ),
          )
        }

        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-delete.confirm', locale: NS,
        }, DeleteConfirmDialog)), 'session-delete: confirmation dialog')
      },
    }
  },
})
