// Where people download the Windows apps. The installers are published on GitHub's Releases page by
// .github/workflows/app-release.yml (app-v… releases) and lite-release.yml (lite-v…). Bump the version here,
// in package.json and on the website pages (src/console/public/windows.html, lite.html) together.
export const APP_VERSION = '0.5.2';
/** The full Windows app's installer itself. */
export const WINDOWS_APP_URL = `https://github.com/debi910/stockwell/releases/download/app-v${APP_VERSION}/Stockwell-Setup.exe`;
