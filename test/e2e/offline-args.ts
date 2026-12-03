/**
 * Browser flags shared by the e2e tests that set up or unlock a vault.
 *
 * Since M4 every unlock and setup starts real backup runs against the
 * production relays and Brave Sync servers. The test suite must never write
 * there, so these browsers resolve no host name at all: every backup request
 * fails as a network error, which also exercises the failure paths.
 * `navigator.onLine` stays true, so the clock check reports
 * `time-unverifiable` and the runs go ahead and fail at each source, as they
 * would behind a broken network.
 */
export function extensionArgs(extensionDir: string): string[] {
  return [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`, '--host-resolver-rules=MAP * ~NOTFOUND'];
}
