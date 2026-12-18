/**
 * 运营后台 · 自定义 OAuth 提供方新建/编辑抽屉。
 *
 * 表单状态与校验在 oauth-provider-form.ts；这里只负责布局、Discovery 回填、
 * 密钥留空语义与提交后的刷新/toast。已保存的 client_secret 不会回显。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { copy } from '@/copy'
import { OAuthProviderMark } from '@/features/auth/oauth-provider-icon'
import {
  Button,
  CopyButton,
  Drawer,
  PasswordInput,
  SaveBar,
  Switch,
  useToast,
} from '@/ui'

import { Field, Select, TextArea, TextInput } from './components'
import { adminErrorMessage } from './errors'
import {
  buildDiscoveryInput,
  emptyOAuthProviderForm,
  oauthProviderToForm,
  validateOAuthProviderForm,
  type OAuthProviderForm,
  type OAuthProviderFormErrors,
} from './oauth-provider-form'
import {
  adminOAuthProvidersQuery,
  createAdminOAuthProvider,
  discoverAdminOAuthProvider,
  updateAdminOAuthProvider,
  type AdminOAuthProvider,
  type AdminOAuthProviderInput,
} from './oauth-providers-api'

const page = copy.pages.adminOAuth
const fields = page.form.fields
const discoveryCopy = page.form.discovery

const AUTH_STYLE_OPTIONS = [
  { value: '0', label: fields.authStyleOptions.auto },
  { value: '1', label: fields.authStyleOptions.params },
  { value: '2', label: fields.authStyleOptions.header },
]

const PREFERRED_DISCOVERY_SCOPES = ['openid', 'profile', 'email']

export interface OAuthProviderDrawerProps {
  open: boolean
  /** null creates a new provider; an existing record switches the form to edit. */
  provider: AdminOAuthProvider | null
  onClose: () => void
}

export function OAuthProviderDrawer(props: OAuthProviderDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const provider = props.provider
  const initialForm = useMemo(
    () => (provider ? oauthProviderToForm(provider) : emptyOAuthProviderForm),
    [provider],
  )
  const [form, setForm] = useState<OAuthProviderForm>(initialForm)
  const [errors, setErrors] = useState<OAuthProviderFormErrors>({})

  useEffect(() => {
    if (!props.open) return
    setForm(initialForm)
    setErrors({})
  }, [props.open, initialForm])

  const save = useMutation({
    mutationFn: async (input: AdminOAuthProviderInput) => {
      if (provider) {
        await updateAdminOAuthProvider(provider.id, input)
        return
      }
      await createAdminOAuthProvider(input)
    },
    onSuccess: async () => {
      toast.show({
        title: provider ? page.toast.updated : page.toast.created,
        tone: 'success',
      })
      await queryClient.invalidateQueries({
        queryKey: adminOAuthProvidersQuery().queryKey,
      })
      props.onClose()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const discover = useMutation({
    mutationFn: discoverAdminOAuthProvider,
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const dirty = provider ? JSON.stringify(form) !== JSON.stringify(initialForm) : true
  const displayName = provider
    ? provider.name || provider.slug || page.fallback(provider.id)
    : page.form.createTitle
  const callbackSlug = form.slug.trim() || '{slug}'
  const callbackUrl =
    typeof window === 'undefined'
      ? `/oauth/${callbackSlug}`
      : `${window.location.origin}/oauth/${callbackSlug}`

  function update<K extends keyof OAuthProviderForm>(
    key: K,
    value: OAuthProviderForm[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function handleSave() {
    if (save.isPending) return
    const result = validateOAuthProviderForm(form, provider ? 'edit' : 'create')
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    save.mutate(result.input)
  }

  async function handleDiscover() {
    if (discover.isPending || save.isPending) return
    const value = form.well_known.trim()
    if (!value) {
      setErrors((current) => ({ ...current, well_known: discoveryCopy.required }))
      return
    }
    const payload = buildDiscoveryInput(value)
    if (!payload) {
      setErrors((current) => ({ ...current, well_known: discoveryCopy.invalidUrl }))
      return
    }
    setErrors((current) => {
      if (!('well_known' in current)) return current
      const next = { ...current }
      delete next.well_known
      return next
    })

    let result
    try {
      result = await discover.mutateAsync(payload)
    } catch {
      // The mutation's onError already showed the translated reason.
      return
    }
    const doc = result.discovery
    const updates: Partial<OAuthProviderForm> = {}
    if (result.well_known_url) updates.well_known = result.well_known_url
    if (doc.authorization_endpoint) updates.authorization_endpoint = doc.authorization_endpoint
    if (doc.token_endpoint) updates.token_endpoint = doc.token_endpoint
    if (doc.userinfo_endpoint) updates.user_info_endpoint = doc.userinfo_endpoint
    const supportedScopes = doc.scopes_supported ?? []
    const preferredScopes = PREFERRED_DISCOVERY_SCOPES.filter((scope) =>
      supportedScopes.includes(scope),
    ).join(' ')
    const endpointsFound = [
      doc.authorization_endpoint,
      doc.token_endpoint,
      doc.userinfo_endpoint,
    ].some(Boolean)
    if (!endpointsFound && !preferredScopes) {
      toast.show({ title: discoveryCopy.empty, tone: 'error' })
      return
    }

    setForm((current) => {
      const next = { ...current, ...updates }
      if (!current.scopes.trim() && preferredScopes) next.scopes = preferredScopes
      return next
    })
    setErrors((current) => {
      const next = { ...current }
      for (const key of Object.keys(updates) as (keyof OAuthProviderForm)[]) {
        delete next[key]
      }
      return next
    })
    toast.show({ title: page.toast.discovered, tone: 'success' })
  }

  const secretHint = provider ? fields.clientSecretEditHint : fields.clientSecretCreateHint

  return (
    <Drawer
      open={props.open}
      onOpenChange={(next) => {
        if (!next && !save.isPending) props.onClose()
      }}
      title={provider ? page.form.editTitle(displayName) : page.form.createTitle}
      description={page.form.lead}
      width="xl"
      footer={
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={handleSave}
          onCancel={props.onClose}
          saveLabel={page.form.submit}
          savingLabel={page.form.submitting}
        />
      }
    >
      <div className="space-y-7">
        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.basic}</h4>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field
              label={fields.name}
              htmlFor="oauth-provider-name"
              error={errors.name}
            >
              <TextInput
                id="oauth-provider-name"
                value={form.name}
                invalid={Boolean(errors.name)}
                placeholder={fields.namePlaceholder}
                onChange={(event) => update('name', event.target.value)}
              />
            </Field>
            <Field
              label={fields.slug}
              htmlFor="oauth-provider-slug"
              hint={fields.slugHint}
              error={errors.slug}
            >
              <TextInput
                id="oauth-provider-slug"
                value={form.slug}
                invalid={Boolean(errors.slug)}
                placeholder={fields.slugPlaceholder}
                mono
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => update('slug', event.target.value)}
              />
            </Field>
            <Field
              label={fields.icon}
              htmlFor="oauth-provider-icon"
              hint={fields.iconHint}
              error={errors.icon}
              className="sm:col-span-2"
            >
              <div className="flex items-center gap-2">
                <TextInput
                  id="oauth-provider-icon"
                  value={form.icon}
                  invalid={Boolean(errors.icon)}
                  placeholder={fields.iconPlaceholder}
                  mono
                  onChange={(event) => update('icon', event.target.value)}
                />
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-md border border-line bg-surface/70">
                  <OAuthProviderMark
                    icon={form.icon}
                    name={form.name || form.slug || '?'}
                  />
                </span>
              </div>
            </Field>
          </div>
          <div className="mt-4 rounded-md border border-line bg-surface/70 px-4 py-3">
            <p className="text-meta font-medium text-ink">{fields.callbackLabel}</p>
            <div className="mt-1 flex items-center justify-between gap-2">
              <code className="min-w-0 break-all font-mono text-meta text-ink-2">
                {callbackUrl}
              </code>
              <CopyButton text={callbackUrl} variant="icon" />
            </div>
            <p className="mt-1 text-meta leading-5 text-ink-3">{fields.callbackHint}</p>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.credentials}</h4>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field
              label={fields.clientId}
              htmlFor="oauth-provider-client-id"
              error={errors.client_id}
            >
              <TextInput
                id="oauth-provider-client-id"
                value={form.client_id}
                invalid={Boolean(errors.client_id)}
                placeholder={fields.clientIdPlaceholder}
                autoComplete="off"
                onChange={(event) => update('client_id', event.target.value)}
              />
            </Field>
            <Field
              label={fields.clientSecret}
              htmlFor="oauth-provider-client-secret"
              hint={secretHint}
              error={errors.client_secret}
            >
              <PasswordInput
                id="oauth-provider-client-secret"
                value={form.client_secret}
                invalid={Boolean(errors.client_secret)}
                placeholder={fields.clientSecretPlaceholder}
                autoComplete="new-password"
                onChange={(event) => update('client_secret', event.target.value)}
              />
            </Field>
            <Field
              label={fields.authStyle}
              htmlFor="oauth-provider-auth-style"
              hint={fields.authStyleHint}
              error={errors.auth_style}
              className="sm:col-span-2"
            >
              <Select
                id="oauth-provider-auth-style"
                value={form.auth_style}
                aria-invalid={Boolean(errors.auth_style) || undefined}
                onChange={(event) => update('auth_style', event.target.value)}
              >
                {AUTH_STYLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.endpoints}</h4>
          <div className="mt-3 grid gap-4">
            <Field
              label={fields.wellKnown}
              htmlFor="oauth-provider-well-known"
              hint={fields.wellKnownHint}
              error={errors.well_known}
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <TextInput
                  id="oauth-provider-well-known"
                  value={form.well_known}
                  invalid={Boolean(errors.well_known)}
                  placeholder={fields.wellKnownPlaceholder}
                  onChange={(event) => update('well_known', event.target.value)}
                />
                <Button
                  variant="secondary"
                  className="h-12 shrink-0 px-4"
                  loading={discover.isPending}
                  disabled={save.isPending}
                  onClick={() => void handleDiscover()}
                >
                  {discover.isPending ? discoveryCopy.discovering : discoveryCopy.button}
                </Button>
              </div>
            </Field>
            <Field
              label={fields.authorizationEndpoint}
              htmlFor="oauth-provider-authorization-endpoint"
              error={errors.authorization_endpoint}
            >
              <TextInput
                id="oauth-provider-authorization-endpoint"
                value={form.authorization_endpoint}
                invalid={Boolean(errors.authorization_endpoint)}
                placeholder={fields.authorizationEndpointPlaceholder}
                onChange={(event) =>
                  update('authorization_endpoint', event.target.value)
                }
              />
            </Field>
            <Field
              label={fields.tokenEndpoint}
              htmlFor="oauth-provider-token-endpoint"
              error={errors.token_endpoint}
            >
              <TextInput
                id="oauth-provider-token-endpoint"
                value={form.token_endpoint}
                invalid={Boolean(errors.token_endpoint)}
                placeholder={fields.tokenEndpointPlaceholder}
                onChange={(event) => update('token_endpoint', event.target.value)}
              />
            </Field>
            <Field
              label={fields.userInfoEndpoint}
              htmlFor="oauth-provider-user-info-endpoint"
              error={errors.user_info_endpoint}
            >
              <TextInput
                id="oauth-provider-user-info-endpoint"
                value={form.user_info_endpoint}
                invalid={Boolean(errors.user_info_endpoint)}
                placeholder={fields.userInfoEndpointPlaceholder}
                onChange={(event) =>
                  update('user_info_endpoint', event.target.value)
                }
              />
            </Field>
            <Field
              label={fields.scopes}
              htmlFor="oauth-provider-scopes"
              hint={fields.scopesHint}
              error={errors.scopes}
            >
              <TextInput
                id="oauth-provider-scopes"
                value={form.scopes}
                invalid={Boolean(errors.scopes)}
                placeholder={fields.scopesPlaceholder}
                onChange={(event) => update('scopes', event.target.value)}
              />
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.mapping}</h4>
          <p className="mt-1 text-meta leading-5 text-ink-3">{fields.mappingHint}</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field
              label={fields.userIdField}
              htmlFor="oauth-provider-user-id-field"
              error={errors.user_id_field}
            >
              <TextInput
                id="oauth-provider-user-id-field"
                value={form.user_id_field}
                invalid={Boolean(errors.user_id_field)}
                placeholder={fields.userIdFieldPlaceholder}
                mono
                onChange={(event) => update('user_id_field', event.target.value)}
              />
            </Field>
            <Field
              label={fields.usernameField}
              htmlFor="oauth-provider-username-field"
              error={errors.username_field}
            >
              <TextInput
                id="oauth-provider-username-field"
                value={form.username_field}
                invalid={Boolean(errors.username_field)}
                placeholder={fields.usernameFieldPlaceholder}
                mono
                onChange={(event) => update('username_field', event.target.value)}
              />
            </Field>
            <Field
              label={fields.displayNameField}
              htmlFor="oauth-provider-display-name-field"
              error={errors.display_name_field}
            >
              <TextInput
                id="oauth-provider-display-name-field"
                value={form.display_name_field}
                invalid={Boolean(errors.display_name_field)}
                placeholder={fields.displayNameFieldPlaceholder}
                mono
                onChange={(event) =>
                  update('display_name_field', event.target.value)
                }
              />
            </Field>
            <Field
              label={fields.emailField}
              htmlFor="oauth-provider-email-field"
              error={errors.email_field}
            >
              <TextInput
                id="oauth-provider-email-field"
                value={form.email_field}
                invalid={Boolean(errors.email_field)}
                placeholder={fields.emailFieldPlaceholder}
                mono
                onChange={(event) => update('email_field', event.target.value)}
              />
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.advanced}</h4>
          <div className="mt-3 grid gap-4">
            <Field
              label={fields.accessPolicy}
              htmlFor="oauth-provider-access-policy"
              hint={fields.accessPolicyHint}
              error={errors.access_policy}
            >
              <TextArea
                id="oauth-provider-access-policy"
                rows={5}
                value={form.access_policy}
                invalid={Boolean(errors.access_policy)}
                className="font-mono text-meta"
                spellCheck={false}
                onChange={(event) => update('access_policy', event.target.value)}
              />
            </Field>
            <Field
              label={fields.accessDeniedMessage}
              htmlFor="oauth-provider-access-denied-message"
              hint={fields.accessDeniedMessageHint}
              error={errors.access_denied_message}
            >
              <TextInput
                id="oauth-provider-access-denied-message"
                value={form.access_denied_message}
                invalid={Boolean(errors.access_denied_message)}
                onChange={(event) =>
                  update('access_denied_message', event.target.value)
                }
              />
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.status}</h4>
          <div className="mt-3">
            <Switch
              checked={form.enabled}
              onCheckedChange={(next) => update('enabled', next)}
              label={fields.enabled}
              description={fields.enabledHint}
            />
          </div>
        </div>
      </div>
    </Drawer>
  )
}
