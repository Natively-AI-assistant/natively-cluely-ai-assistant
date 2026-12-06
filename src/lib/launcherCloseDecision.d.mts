export function decideLauncherClose(input: {
  platform: string;
  isDev: boolean;
  quitting: boolean;
  hasTray: boolean;
  isUndetectable: boolean;
  quitOnCloseInUndetectableMode?: boolean;
  canRestoreWithShortcut?: boolean;
}): 'close' | 'hide' | 'quit';
