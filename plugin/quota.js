// Pure helpers shared by the panel (browser bundle) and the service. No Node
// imports allowed here.

export function formatUsd(value) {
  if (!Number.isFinite(value)) return "$0.00"
  if (value !== 0 && Math.abs(value) < 0.01) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

// Maps RouterPlus /v1/usage totals onto OpenChamber's quota windows.
export function usageWindows(usage) {
  if (!usage) return null
  const { balanceUsd, creditedUsd, spentUsd } = usage
  if (balanceUsd === null && creditedUsd === null && spentUsd === null) return null
  const windows = {}
  if (spentUsd !== null) {
    const hasCredited = creditedUsd !== null && creditedUsd > 0
    windows.Spent = {
      usedPercent: hasCredited ? Math.min(100, Math.max(0, (spentUsd / creditedUsd) * 100)) : null,
      valueLabel: hasCredited
        ? `${formatUsd(spentUsd)} of ${formatUsd(creditedUsd)}`
        : formatUsd(spentUsd),
      value: { kind: "spend", spent: spentUsd, limit: hasCredited ? creditedUsd : null },
    }
  }
  if (balanceUsd !== null) {
    windows.Balance = { usedPercent: null, valueLabel: formatUsd(balanceUsd) }
  }
  return Object.keys(windows).length > 0 ? windows : null
}
