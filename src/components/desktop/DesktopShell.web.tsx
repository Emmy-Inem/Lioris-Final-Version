// Web only: splits DesktopShell (and DesktopTopBar/DesktopSidebar modals) out of __common so Landing, Login,
// and mobile web viewports never download desktop shell code up front.
import { lazyWeb } from '../lazyWeb';

export const DesktopShell = lazyWeb(
  () => import('./DesktopShell').then((m) => m.DesktopShell),
  { screen: true },
);
