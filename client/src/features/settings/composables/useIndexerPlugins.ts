import { computed, onScopeDispose, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type {
  IndexerAdapterDescriptor,
  IndexerItem,
  IndexerPluginFailure,
  PluginInspection,
  PluginInstallResult,
  PluginUpdateReview,
  PluginUpdateStatus,
} from '@bookorbit/types'

import { isBuiltInAdapter } from './useIndexerDraft'

/** A plugin row: one that failed to load, one installed but never filled in, or a working source. */
export type PluginRow =
  | { kind: 'broken'; key: string; failure: IndexerPluginFailure }
  | { kind: 'pending'; key: string; adapter: IndexerAdapterDescriptor }
  | { kind: 'source'; key: string; indexer: IndexerItem }

export interface IndexerPluginsOptions {
  indexers: Ref<IndexerItem[]>
  adapters: Ref<IndexerAdapterDescriptor[]>
  pluginFailures: Ref<IndexerPluginFailure[]>
  pluginUpdates: Ref<PluginUpdateStatus[]>
  adapterFor: (type: string) => IndexerAdapterDescriptor | undefined
  inspectPlugin: (file: File) => Promise<{ inspection: PluginInspection | null; error?: string | null }>
  installPlugin: (file: File) => Promise<{ inspection: PluginInstallResult | null; error?: string | null }>
  removePlugin: (type: string) => Promise<boolean>
  fetchPluginUpdates: (refresh?: boolean) => Promise<boolean>
  inspectPluginUpdate: (type: string) => Promise<{ inspection: PluginUpdateReview | null; error: string | null }>
  installPluginUpdate: (type: string, sha256: string) => Promise<{ status: PluginUpdateStatus | null; error: string | null }>
  checkSinglePluginUpdate: (type: string) => Promise<{ status: PluginUpdateStatus | null; error: string | null }>
  installLatestPluginUpdate: (type: string) => Promise<{ status: PluginUpdateStatus | null; error: string | null }>
  setPluginAutomaticUpdate: (type: string, enabled: boolean) => Promise<{ status: PluginUpdateStatus | null; error: string | null }>
  fetchIndexers: (options?: { silent?: boolean; withAdapters?: boolean }) => Promise<void>
  /** The type currently open in the editor, so removing its plugin closes the form behind it. */
  editingType: Ref<string | null>
  cancelEdit: () => void
  /** A first install continues straight into the indexer the plugin exists to enable. */
  startCreateFor: (type: string) => void
}

/**
 * Installing, updating and removing indexer plugins, and the one list the page reads.
 *
 * A plugin and the indexer using it are two records here but one thing to the person reading the
 * page, so they are folded into a single list rather than sitting in separate sections. Everything
 * that changes what is installed also refetches, because the adapter set is what the form is
 * shaped by.
 */
export function useIndexerPlugins(options: IndexerPluginsOptions) {
  const { t } = useI18n()
  const {
    indexers,
    adapters,
    pluginFailures,
    pluginUpdates,
    adapterFor,
    inspectPlugin,
    installPlugin,
    removePlugin,
    fetchIndexers,
    fetchPluginUpdates,
    inspectPluginUpdate,
    installPluginUpdate,
    checkSinglePluginUpdate,
    installLatestPluginUpdate,
    setPluginAutomaticUpdate,
  } = options
  const { editingType, cancelEdit, startCreateFor } = options

  const pluginInput = ref<HTMLInputElement | null>(null)
  const pluginFile = ref<File | null>(null)
  const pluginReview = ref<PluginInspection | PluginUpdateReview | null>(null)
  const remoteReview = ref<PluginUpdateReview | null>(null)
  const pluginError = ref<string | null>(null)
  const pluginBusy = ref(false)
  /**
   * A plugin is normally loaded into the running server the moment it is written, so this stays off.
   * It is set only when the server reports the file landed but would not load there, which is the one
   * case a restart can still fix.
   */
  const pluginRestartPending = ref(false)
  /** Which plugin that was, so the notice can be retired once the restart has actually loaded it. */
  let restartPendingType: string | null = null
  const removingPlugin = ref<string | null>(null)
  const checkingPluginUpdates = ref(false)
  /** The plugin whose Update entry opened the picker, so the file can be held to that type. */
  const updatingPlugin = ref<string | null>(null)
  /**
   * The plugin a removal has been asked about. A type and label are enough even when a previous
   * removal already deleted its file and left configured sources behind.
   */
  const pluginPendingRemoval = ref<{ type: string; label: string } | null>(null)

  /**
   * How many configured indexers each plugin actually backs. An installed plugin that nothing uses
   * searches nothing, and that is invisible otherwise: the row looks identical either way.
   */
  const indexerCountByType = computed(() => {
    const counts = new Map<string, number>()
    for (const indexer of indexers.value) counts.set(indexer.adapterType, (counts.get(indexer.adapterType) ?? 0) + 1)
    return counts
  })

  /**
   * One list rather than two.
   *
   * A plugin and the indexer using it are two records here but one thing to the person reading the
   * page: they carry the same name, and a plugin listed apart from the indexers reads as sitting in
   * the wrong list. So an installed plugin nothing uses appears in this list as the row it is on the
   * way to becoming, and finishing it is a step on that row rather than a different section.
   *
   * Only a plugin does this. Built-ins are always offerable, so an unconfigured adapter is not an
   * object anyone owns and would be a permanent row for a thing that does not exist.
   */
  const pluginRows = computed<PluginRow[]>(() => {
    const configured = new Set<string>()
    const rows: PluginRow[] = []

    // Failures first: a plugin that did not load is the one thing here somebody has to act on.
    for (const failure of pluginFailures.value) rows.push({ kind: 'broken', key: `broken-${failure.directory}`, failure })

    for (const indexer of indexers.value) {
      if (isBuiltInAdapter(indexer.adapterType)) continue
      configured.add(indexer.adapterType)
      rows.push({ kind: 'source', key: `source-${indexer.id}`, indexer })
    }

    for (const adapter of adapters.value) {
      if (adapter.builtIn || configured.has(adapter.type)) continue
      rows.push({ kind: 'pending', key: `pending-${adapter.type}`, adapter })
    }

    return rows
  })

  const builtInRows = computed(() => indexers.value.filter((indexer) => isBuiltInAdapter(indexer.adapterType)))

  /**
   * Nothing at all, which is what a fresh install looks like and the only state that gets its own
   * panel. A plugin that failed to load counts as something: it is the one row somebody has to act
   * on, and burying it under "no sources yet" would say the opposite.
   */
  const nothingConfigured = computed(() => pluginRows.value.length === 0 && builtInRows.value.length === 0)

  /** Every non-built-in source belongs to a plugin, including one whose plugin file is already gone. */
  const editingPluginType = computed(() => {
    const type = editingType.value
    return type && !isBuiltInAdapter(type) ? type : null
  })

  /** The loaded plugin behind the source being edited, if its file is still available. */
  const editingPlugin = computed(() => {
    if (editingPluginType.value === null) return undefined
    return adapters.value.find((adapter) => adapter.type === editingPluginType.value && !adapter.builtIn)
  })

  /** Removing the plugin also deletes every source built on it, not only the one being looked at. */
  const pluginUseCount = computed(() => indexerCountByType.value.get(editingPluginType.value ?? '') ?? 0)

  const pluginUsage = computed(() =>
    pluginUseCount.value > 0
      ? t('settings.system.requests.indexers.plugins.usedBy', { count: pluginUseCount.value })
      : t('settings.system.requests.indexers.plugins.unused'),
  )

  const pendingRemovalUsage = computed(() => indexerCountByType.value.get(pluginPendingRemoval.value?.type ?? '') ?? 0)

  const updateStatusByType = computed(() => new Map(pluginUpdates.value.map((status) => [status.type, status])))

  function updateStatusFor(type: string): PluginUpdateStatus | undefined {
    return updateStatusByType.value.get(type)
  }

  function askRemovePlugin(plugin: IndexerAdapterDescriptor) {
    pluginPendingRemoval.value = { type: plugin.type, label: plugin.label }
  }

  function askRemovePluginType(type: string, label: string) {
    pluginPendingRemoval.value = { type, label }
  }

  function cancelRemovePlugin() {
    pluginPendingRemoval.value = null
  }

  function confirmRemovePlugin() {
    const plugin = pluginPendingRemoval.value
    if (plugin === null) return
    pluginPendingRemoval.value = null
    void removeInstalledPlugin(plugin.type)
  }

  /** The row hands back its adapter type; the descriptor is what the picker and the question need. */
  function handleRowPluginUpdate(type: string) {
    const adapter = adapterFor(type)
    if (adapter) startPluginUpdate(adapter)
  }

  function handleRowPluginRemove(type: string) {
    const adapter = adapterFor(type)
    const source = indexers.value.find((indexer) => indexer.adapterType === type)
    if (adapter) askRemovePlugin(adapter)
    else askRemovePluginType(type, source?.name ?? type)
  }

  async function checkPluginUpdates() {
    checkingPluginUpdates.value = true
    try {
      const ok = await fetchPluginUpdates(true)
      if (!ok) toast.error(t('settings.system.requests.indexers.plugins.updateCheckFailed'))
      else toast.success(t('settings.system.requests.indexers.plugins.updateCheckComplete'))
    } finally {
      checkingPluginUpdates.value = false
    }
  }

  async function reviewPublishedUpdate(type: string) {
    pluginBusy.value = true
    try {
      const { inspection, error } = await inspectPluginUpdate(type)
      if (!inspection) {
        toast.error(error ?? t('settings.system.requests.indexers.plugins.updateInspectFailed'))
        return
      }
      remoteReview.value = inspection
      pluginReview.value = inspection
    } finally {
      pluginBusy.value = false
    }
  }

  function rememberPluginUpdate(status: PluginUpdateStatus) {
    const index = pluginUpdates.value.findIndex((entry) => entry.type === status.type)
    if (index === -1) pluginUpdates.value.push(status)
    else pluginUpdates.value[index] = status
  }

  function pluginLabelFor(type: string): string {
    return adapterFor(type)?.label ?? type
  }

  async function setAutomaticUpdate(type: string, enabled: boolean) {
    pluginBusy.value = true
    try {
      const { status, error } = await setPluginAutomaticUpdate(type, enabled)
      if (!status) {
        toast.error(error ?? t('settings.system.requests.indexers.plugins.autoUpdateFailed'))
        return
      }
      rememberPluginUpdate(status)
      if (enabled && status.state === 'current') await fetchIndexers({ silent: true, withAdapters: true })
    } finally {
      pluginBusy.value = false
    }
  }

  function reportPluginCheck(type: string, status: PluginUpdateStatus) {
    const label = pluginLabelFor(type)
    if (status.state === 'failed') {
      toast.error(status.error ?? t('settings.system.requests.indexers.plugins.updateCheckFailed'))
    } else if (status.state === 'available') {
      toast.success(t('settings.system.requests.indexers.plugins.checkedAvailable', { label, version: status.latestVersion ?? '' }))
    } else if (status.state === 'custom') {
      toast.success(t('settings.system.requests.indexers.plugins.checkedCustom', { label }))
    } else {
      toast.success(t('settings.system.requests.indexers.plugins.checkedCurrent', { label }))
    }
  }

  async function checkOnePluginUpdate(type: string) {
    pluginBusy.value = true
    try {
      const { status, error } = await checkSinglePluginUpdate(type)
      if (!status) {
        toast.error(error ?? t('settings.system.requests.indexers.plugins.updateCheckFailed'))
        return
      }
      rememberPluginUpdate(status)
      reportPluginCheck(type, status)
    } finally {
      pluginBusy.value = false
    }
  }

  /** Checks, then installs what the publisher's signature vouches for, with no review step in between. */
  async function installLatestUpdate(type: string) {
    const versionBefore = adapterFor(type)?.version
    pluginBusy.value = true
    try {
      const { status, error } = await installLatestPluginUpdate(type)
      if (!status) {
        toast.error(error ?? t('settings.system.requests.indexers.plugins.installFailed'))
        return
      }
      rememberPluginUpdate(status)
      if (status.state === 'current' && status.currentVersion && status.currentVersion !== versionBefore) {
        toast.success(t('settings.system.requests.indexers.plugins.updated', { label: pluginLabelFor(type), version: status.currentVersion }))
        await Promise.all([fetchIndexers({ silent: true, withAdapters: true }), fetchPluginUpdates(false)])
        return
      }
      reportPluginCheck(type, status)
    } finally {
      pluginBusy.value = false
    }
  }

  function startPluginInstall() {
    updatingPlugin.value = null
    pluginInput.value?.click()
  }

  /**
   * The same picker, aimed at one plugin. Updating is installing the file again, so it goes through
   * the same inspection and the same review; what the row adds is which plugin the operator meant.
   */
  function startPluginUpdate(plugin: IndexerAdapterDescriptor) {
    updatingPlugin.value = plugin.type
    pluginInput.value?.click()
  }

  async function handlePluginChosen(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0] ?? null
    // Cleared so choosing the same file twice still fires a change event.
    input.value = ''
    if (!file) return

    pluginFile.value = file
    pluginError.value = null
    pluginBusy.value = true
    try {
      const { inspection, error } = await inspectPlugin(file)
      if (!inspection) {
        pluginError.value = error ?? t('settings.system.requests.indexers.plugins.inspectFailed')
        toast.error(pluginError.value)
        return
      }
      // A file chosen from one plugin's Update button has to be that plugin. Without this, updating
      // LibriVox from a file that declares itself as something else quietly installs the something
      // else and leaves LibriVox untouched.
      const expected = updatingPlugin.value
      if (expected !== null && inspection.type !== expected) {
        pluginError.value = t('settings.system.requests.indexers.plugins.wrongType', { found: inspection.type, expected })
        toast.error(pluginError.value)
        return
      }

      pluginReview.value = inspection
    } finally {
      pluginBusy.value = false
    }
  }

  function cancelPluginInstall() {
    pluginReview.value = null
    pluginFile.value = null
    pluginError.value = null
    updatingPlugin.value = null
    remoteReview.value = null
  }

  async function confirmPluginInstall() {
    const published = remoteReview.value
    if (published) {
      pluginBusy.value = true
      try {
        const { status, error } = await installPluginUpdate(published.type, published.sha256)
        if (!status) {
          toast.error(error ?? t('settings.system.requests.indexers.plugins.installFailed'))
          return
        }
        toast.success(t('settings.system.requests.indexers.plugins.updated', { label: published.label, version: published.version }))
        cancelPluginInstall()
        await Promise.all([fetchIndexers({ silent: true, withAdapters: true }), fetchPluginUpdates(false)])
      } finally {
        pluginBusy.value = false
      }
      return
    }

    const file = pluginFile.value
    if (!file) return

    pluginBusy.value = true
    try {
      const { inspection, error } = await installPlugin(file)
      if (!inspection) {
        toast.error(error ?? t('settings.system.requests.indexers.plugins.installFailed'))
        return
      }
      const { type, label, active, replaces } = inspection
      toast.success(t('settings.system.requests.indexers.plugins.installed', { label }))
      pluginRestartPending.value = !active
      restartPendingType = active ? null : type
      cancelPluginInstall()
      // Silent, or the populated panel this was started from blanks into a spinner; with adapters,
      // because the plugin is exactly what changed the adapter list.
      await fetchIndexers({ silent: true, withAdapters: true })
      // A first install continues into the indexer it exists to enable. A replacement does not: the
      // indexers using it are already configured and are not waiting on anything.
      if (active && !replaces) startCreateFor(type)
    } finally {
      pluginBusy.value = false
    }
  }

  /**
   * "Restart BookOrbit to use it" is advice the page never took back: the restart happens in a
   * terminal, and coming back to a tab that has been sitting open leaves the notice standing until
   * the whole page is reloaded. Coming back to the tab is exactly the moment to ask again.
   */
  async function recheckPluginRestart() {
    const type = restartPendingType
    if (!pluginRestartPending.value || !type) return

    await fetchIndexers({ silent: true, withAdapters: true })
    if (!adapters.value.some((adapter) => adapter.type === type)) return
    pluginRestartPending.value = false
    restartPendingType = null
  }

  function handleWindowFocus() {
    void recheckPluginRestart()
  }

  window.addEventListener('focus', handleWindowFocus)
  onScopeDispose(() => window.removeEventListener('focus', handleWindowFocus))

  async function removeInstalledPlugin(type: string) {
    removingPlugin.value = type
    try {
      const removed = await removePlugin(type)
      if (!removed) {
        toast.error(t('settings.system.requests.indexers.plugins.removeFailed'))
        return
      }
      toast.success(t('settings.system.requests.indexers.plugins.removed', { type }))
      if (editingType.value === type) cancelEdit()
      await fetchIndexers({ silent: true, withAdapters: true })
    } finally {
      removingPlugin.value = null
    }
  }

  return {
    pluginInput,
    pluginReview,
    pluginError,
    pluginBusy,
    pluginRestartPending,
    checkingPluginUpdates,
    removingPlugin,
    pluginPendingRemoval,
    pluginRows,
    builtInRows,
    nothingConfigured,
    editingPluginType,
    editingPlugin,
    pluginUseCount,
    pluginUsage,
    pendingRemovalUsage,
    updateStatusFor,
    askRemovePlugin,
    askRemovePluginType,
    cancelRemovePlugin,
    confirmRemovePlugin,
    handleRowPluginUpdate,
    handleRowPluginRemove,
    checkPluginUpdates,
    reviewPublishedUpdate,
    checkOnePluginUpdate,
    installLatestUpdate,
    setAutomaticUpdate,
    startPluginInstall,
    startPluginUpdate,
    handlePluginChosen,
    cancelPluginInstall,
    confirmPluginInstall,
    removeInstalledPlugin,
  }
}
