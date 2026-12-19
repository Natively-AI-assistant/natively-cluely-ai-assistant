// A build without the private premium/ submodule (a clone of the public
// repository) cannot unlock Pro features: their code is not in it. Their
// paywalls point here, to the official build, instead of to plans or a license.
export const OFFICIAL_BUILD_URL = 'https://heynatively.com';

export function openOfficialBuild(surface: string): void {
    void (window as any).electronAPI?.openExternal?.(OFFICIAL_BUILD_URL, { surface });
}
