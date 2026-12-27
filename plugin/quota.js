// Pure helpers shared by the panel (browser bundle) and the service. No Node
// imports allowed here.

export function formatUsd(value) {
  if (!Number.isFinite(value)) return "$0.00"
  if (value !== 0 && Math.abs(value) < 0.01) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

// Maps RouterPlus /v1/usage totals onto OpenChamber's quota windows.
// Credit rows appear when the account has credit activity; a Pass-only account
// (balance, credited, spent all zero) shows the Pass draw observed in the last
// 20 attempts instead of three meaningless $0.00 rows.
export function usageWindows(usage) {
  if (!usage) return null
  const { balanceUsd, creditedUsd, spentUsd } = usage
  const passRecentUsd = Number.isFinite(usage.passRecentUsd) ? usage.passRecentUsd : 0
  const passAttempts = Number.isFinite(usage.passAttempts) ? usage.passAttempts : 0
  if (balanceUsd === null && creditedUsd === null && spentUsd === null && passAttempts === 0) {
    return null
  }
  const hasCreditActivity =
    (creditedUsd !== null && creditedUsd > 0) ||
    (spentUsd !== null && spentUsd > 0) ||
    (balanceUsd !== null && balanceUsd > 0)
  const windows = {}
  if (hasCreditActivity || passAttempts === 0) {
    if (spentUsd !== null) {
      const hasCredited = creditedUsd !== null && creditedUsd > 0
      windows.Spent = {
        usedPercent: hasCredited
          ? Math.min(100, Math.max(0, (spentUsd / creditedUsd) * 100))
          : null,
        valueLabel: hasCredited
          ? `${formatUsd(spentUsd)} of ${formatUsd(creditedUsd)}`
          : formatUsd(spentUsd),
        value: { kind: "spend", spent: spentUsd, limit: hasCredited ? creditedUsd : null },
      }
    }
    if (balanceUsd !== null) {
      windows.Balance = { usedPercent: null, valueLabel: formatUsd(balanceUsd) }
    }
  }
  if (passAttempts > 0) {
    windows["Pass (last 20)"] = {
      usedPercent: null,
      valueLabel: `${formatUsd(passRecentUsd)} drawn`,
      value: { kind: "spend", spent: passRecentUsd, limit: null },
    }
  }
  return Object.keys(windows).length > 0 ? windows : null
}
