/**
 * 运营后台 · 自定义 OAuth 登录配置。
 *
 * 维护登录/注册页上的第三方登录按钮（GET/POST/PUT/DELETE
 * /api/custom-oauth-provider，RootAuth）。接口要求 root，路由复用
 * requireRootRole；client_secret 只写不读，列表与编辑态均不回显。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import {
  Button,
  Empty,
  PageHeader,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '@/ui'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { ConfirmDialog, ErrorBlock, PageSkeleton } from '@/features/admin/components'
import { adminErrorMessage } from '@/features/admin/errors'
import { OAuthProviderDrawer } from '@/features/admin/OAuthProviderDrawer'
import {
  adminOAuthProvidersQuery,
  deleteAdminOAuthProvider,
  setAdminOAuthProviderEnabled,
  type AdminOAuthProvider,
} from '@/features/admin/oauth-providers-api'
import { OAuthProviderMark } from '@/features/auth/oauth-provider-icon'

export const Route = createFileRoute('/console/ops/oauth-providers')({
  beforeLoad: requireRootRole,
  component: OAuthProvidersPage,
})

const page = copy.pages.adminOAuth

export function OAuthProvidersPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const providers = useQuery(adminOAuthProvidersQuery())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<AdminOAuthProvider | null>(null)
  const [pendingToggleId, setPendingToggleId] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AdminOAuthProvider | null>(null)

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      setAdminOAuthProviderEnabled(id, enabled),
    onSuccess: async (_, variables) => {
      setPendingToggleId(null)
      toast.show({
        title: variables.enabled ? page.toast.enabled : page.toast.disabled,
        tone: 'success',
      })
      await queryClient.invalidateQueries({
        queryKey: adminOAuthProvidersQuery().queryKey,
      })
    },
    onError: (error) => {
      setPendingToggleId(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const remove = useMutation({
    mutationFn: (id: number) => deleteAdminOAuthProvider(id),
    onSuccess: async () => {
      toast.show({ title: page.toast.deleted, tone: 'success' })
      setDeleteTarget(null)
      await queryClient.invalidateQueries({
        queryKey: adminOAuthProvidersQuery().queryKey,
      })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const rows = providers.data ?? []

  function openCreate() {
    setEditing(null)
    setDrawerOpen(true)
  }

  function openEdit(provider: AdminOAuthProvider) {
    setEditing(provider)
    setDrawerOpen(true)
  }

  function closeDrawer() {
    setDrawerOpen(false)
    setEditing(null)
  }

  function handleToggle(provider: AdminOAuthProvider, enabled: boolean) {
    if (toggle.isPending) return
    setPendingToggleId(provider.id)
    toggle.mutate({ id: provider.id, enabled })
  }

  const deleteName = deleteTarget
    ? deleteTarget.name || deleteTarget.slug || page.fallback(deleteTarget.id)
    : ''

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={<Button onClick={openCreate}>{page.newProvider}</Button>}
      />

      <div className="mt-6">
        {providers.isPending ? (
          <PageSkeleton rows={5} />
        ) : providers.isError ? (
          <ErrorBlock error={providers.error} onRetry={() => void providers.refetch()} />
        ) : rows.length === 0 ? (
          <Empty
            title={page.emptyTitle}
            reason={page.emptyReason}
            next={page.emptyNext}
            action={<Button onClick={openCreate}>{page.newProvider}</Button>}
          />
        ) : (
          <Table minWidth={980}>
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{page.columns.provider}</TableHeaderCell>
                <TableHeaderCell>{page.columns.slug}</TableHeaderCell>
                <TableHeaderCell>{page.columns.clientId}</TableHeaderCell>
                <TableHeaderCell>{page.columns.endpoint}</TableHeaderCell>
                <TableHeaderCell>{page.columns.status}</TableHeaderCell>
                <TableHeaderCell>{page.columns.actions}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((provider) => {
                const name =
                  provider.name || provider.slug || page.fallback(provider.id)
                return (
                  <TableRow key={provider.id} interactive={false}>
                    <TableCell>
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-line bg-surface/70">
                          <OAuthProviderMark icon={provider.icon} name={name} />
                        </span>
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">{name}</div>
                          {provider.icon ? (
                            <div className="truncate text-caption text-ink-3">
                              {provider.icon}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <code className="font-mono text-meta text-ink-2">
                        {provider.slug || copy.pages.adminCommon.none}
                      </code>
                    </TableCell>
                    <TableCell>
                      <code
                        className="block max-w-[180px] truncate font-mono text-meta text-ink-2"
                        title={provider.client_id}
                      >
                        {provider.client_id || copy.pages.adminCommon.none}
                      </code>
                    </TableCell>
                    <TableCell>
                      <span
                        className="block max-w-[260px] truncate font-mono text-meta text-ink-2"
                        title={provider.authorization_endpoint}
                      >
                        {provider.authorization_endpoint || copy.pages.adminCommon.none}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={provider.enabled}
                        loading={pendingToggleId === provider.id}
                        aria-label={page.status.toggleLabel(name)}
                        onCheckedChange={(next) => handleToggle(provider, next)}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={page.actions.editLabel(name)}
                          onClick={() => openEdit(provider)}
                        >
                          {page.actions.edit}
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          aria-label={page.actions.deleteLabel(name)}
                          onClick={() => setDeleteTarget(provider)}
                        >
                          {page.actions.delete}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </div>

      <OAuthProviderDrawer
        open={drawerOpen}
        provider={editing}
        onClose={closeDrawer}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget ? page.delete.title(deleteName) : ''}
        description={page.delete.description}
        confirmLabel={page.delete.confirm}
        cancelLabel={copy.pages.adminCommon.cancel}
        loading={remove.isPending}
        onConfirm={() => {
          if (deleteTarget) remove.mutate(deleteTarget.id)
        }}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />
    </>
  )
}
