// Web only: Inter is loaded as WOFF2 via Google Fonts (<link> in public/index.html with display=swap),
// so web does not bundle 1.34 MB of uncompressed TTF files or block first paint behind the splash screen.
export function useLoadFonts() {
  return { fontsLoaded: true, fontError: null as Error | null };
}
