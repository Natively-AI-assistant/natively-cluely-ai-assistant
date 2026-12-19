// A build from the public repository alone (no premium/ submodule; see
// scripts/build-electron.js, which sets NATIVELY_CORE_ONLY_BUILD at bundle
// time). No Pro feature can be activated in it, whatever licence or plan is
// entered, because the code that serves them is not there. So a refusal there
// points to the official build instead of to a licence, a trial or a plan.
// Unbundled (tests under plain Node) the variable is unset: a normal build.
// No platform branches: the same on macOS and Windows.

export const UNOFFICIAL_BUILD_MESSAGE = "This is an unofficial build, so Pro features can't be activated in it. To use them, download the official build at heynatively.com.";

export function isCoreOnlyBuild(): boolean {
    return process.env.NATIVELY_CORE_ONLY_BUILD === '1';
}
