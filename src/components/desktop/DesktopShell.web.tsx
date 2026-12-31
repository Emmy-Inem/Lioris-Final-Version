import { lazyWeb } from '../lazyWeb';
import type { DesktopShell as DesktopShellImpl } from './DesktopShell';

// Web only: loads the real implementation in its own chunk (see lazyWeb.tsx). Keep the exports identical to the
// ones of ./DesktopShell.tsx.
export const DesktopShell = lazyWeb<typeof DesktopShellImpl>(
  () => import('./DesktopShell.tsx').then((m) => m.DesktopShell),
  { screen: true },
);
