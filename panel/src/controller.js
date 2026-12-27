import { formatUsd } from "../../plugin/quota.js"

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export function createPanelController({ call, onChange = () => {} }) {
  let state = {
    loading: true,
    error: null,
    notice: null,
    busy: null,
    data: null,
    filter: "",
    showHidden: false,
    keyFormOpen: false,
    testResult: null,
  }

  const snapshot = () => state
  const emit = () => onChange(snapshot())
  const setState = (patch) => {
    state = { ...state, ...patch }
    emit()
  }

  async function refresh() {
    try {
      const data = await call("/state")
      setState({ loading: false, error: null, data })
    } catch (error) {
      setState({ loading: false, error: messageOf(error) })
    }
  }

  function setFilter(filter) {
    setState({ filter: String(filter ?? "") })
  }

  function setShowHidden(showHidden) {
    setState({ showHidden: Boolean(showHidden) })
  }

  function setKeyFormOpen(keyFormOpen) {
    setState({ keyFormOpen: Boolean(keyFormOpen) })
  }

  function clearMessages() {
    setState({ error: null, notice: null })
  }

  function visibleModels() {
    const models = state.data?.models ?? []
    const query = state.filter.trim().toLowerCase()
    return models.filter((model) => {
      if (!state.showHidden && model.hidden) return false
      if (!query) return true
      return `${model.id} ${model.name}`.toLowerCase().includes(query)
    })
  }

  async function saveKey(key) {
    if (typeof key !== "string" || !key.trim()) {
      setState({ error: "Paste a RouterPlus API key first", notice: null })
      return false
    }
    setState({ busy: "key", error: null, notice: null })
    try {
      const result = await call("/key", {
        method: "POST",
        body: JSON.stringify({ key }),
      })
      const balance = result.usage?.balanceUsd
      setState({
        busy: null,
        data: result.state ?? state.data,
        keyFormOpen: false,
        notice:
          balance === null || balance === undefined
            ? "Key verified and saved"
            : `Key verified and saved · balance ${formatUsd(balance)}`,
      })
      return true
    } catch (error) {
      setState({ busy: null, error: messageOf(error) })
      return false
    }
  }

  async function clearKey() {
    setState({ busy: "key", error: null, notice: null })
    try {
      const result = await call("/key", { method: "DELETE" })
      setState({
        busy: null,
        data: result.state ?? state.data,
        testResult: null,
        keyFormOpen: false,
        notice: "Key removed",
      })
      return true
    } catch (error) {
      setState({ busy: null, error: messageOf(error) })
      return false
    }
  }

  async function verifyKey() {
    setState({ busy: "verify", error: null, notice: null })
    try {
      const result = await call("/verify", { method: "POST" })
      if (result.state) setState({ data: result.state })
      if (result.ok) {
        setState({
          busy: null,
          notice: `Key verified · balance ${formatUsd(result.usage?.balanceUsd)}`,
        })
        return true
      }
      const tag = result.errorType ? ` (${result.errorType})` : ""
      setState({ busy: null, error: `Key check failed${tag}: ${result.error}` })
      return false
    } catch (error) {
      setState({ busy: null, error: messageOf(error) })
      return false
    }
  }

  async function refreshCatalog() {
    setState({ busy: "catalog", error: null, notice: null })
    try {
      const result = await call("/catalog/refresh", { method: "POST" })
      const data = result.state ?? state.data
      setState({
        busy: null,
        data,
        notice: `Catalog refreshed · ${data?.catalog?.count ?? 0} chat models`,
      })
      return true
    } catch (error) {
      setState({ busy: null, error: messageOf(error) })
      return false
    }
  }

  async function toggleHidden(modelId, hidden) {
    setState({ busy: `hidden:${modelId}`, error: null, notice: null })
    try {
      const result = await call("/models/hidden", {
        method: "PUT",
        body: JSON.stringify({ modelId, hidden: Boolean(hidden) }),
      })
      setState({
        busy: null,
        data: result.state ?? state.data,
        notice: `${hidden ? "Hidden" : "Shown"} ${modelId}`,
      })
      return true
    } catch (error) {
      setState({ busy: null, error: messageOf(error) })
      return false
    }
  }

  async function setModelScope(mode) {
    const next = mode === "all" ? "all" : "pass"
    setState({ busy: "scope", error: null, notice: null })
    try {
      const result = await call("/models/scope", {
        method: "PUT",
        body: JSON.stringify({ mode: next }),
      })
      const data = result.state ?? state.data
      setState({
        busy: null,
        data,
        notice:
          next === "all"
            ? `Picker now shows all ${data?.catalog?.registeredCount ?? data?.models?.length ?? 0} chat models`
            : "Picker limited to the RouterPlus Pass model",
      })
      return true
    } catch (error) {
      setState({ busy: null, error: messageOf(error) })
      return false
    }
  }

  async function runTest(model) {
    setState({ busy: "test", error: null, notice: null, testResult: null })
    try {
      const result = await call("/test", {
        method: "POST",
        body: JSON.stringify(model ? { model } : {}),
      })
      setState({ busy: null, testResult: result })
      return result
    } catch (error) {
      setState({ busy: null, error: messageOf(error) })
      return null
    }
  }

  return {
    snapshot,
    refresh,
    setFilter,
    setShowHidden,
    setKeyFormOpen,
    clearMessages,
    visibleModels,
    saveKey,
    clearKey,
    verifyKey,
    refreshCatalog,
    toggleHidden,
    setModelScope,
    runTest,
  }
}
