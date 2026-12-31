/** Electron's documented limit for shell.openExternal on Windows; macOS names none. */
const WINDOWS_MAX_LINK = 2081;

/** Whether the system will not open a link of this length (a filled-in email can be longer). */
export function tooLongToOpen(url: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && url.length > WINDOWS_MAX_LINK;
}
