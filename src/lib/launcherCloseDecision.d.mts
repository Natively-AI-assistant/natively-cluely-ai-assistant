export function decideLauncherClose(input: {
  platform: string;
  isDev: boolean;
  quitting: boolean;
  hasTray: boolean;
  isUndetectable: boolean;
  quitOnCloseInUndetectableMode?: boolean;
}): 'close' | 'hide' | 'quit';
