// Tests navigateur (Playwright) : `npm run test:e2e`.
//
// Variables d'environnement utiles en local :
// - E2E_PORT : port du serveur de test (3100 par défaut) ;
// - PW_CHANNEL=chrome : utilise Google Chrome installé sur le poste au lieu du Chromium de
//   Playwright (pratique si `npx playwright install chromium` n'a pas été lancé).
// En CI, le workflow installe le Chromium de Playwright et PW_CHANNEL reste vide.
import { defineConfig, devices } from '@playwright/test';

const ci = Boolean(process.env.CI);
const port = Number(process.env.E2E_PORT) || 3100;
const baseURL = `http://127.0.0.1:${port}`;
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.js',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: ci ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    locale: 'fr-FR',
    trace: 'retain-on-failure',
    // Un bouton absent fait échouer vite le test au lieu d'attendre la fin du délai global.
    actionTimeout: 10_000,
    ...(channel ? { channel } : {}),
  },
  projects: [
    { name: 'Desktop Chrome', use: { ...devices['Desktop Chrome'] } },
    // Téléphone : Chromium, écran étroit, tactile.
    { name: 'Pixel 7', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'node e2e/server.js',
    url: `${baseURL}/health`,
    env: { PORT: String(port) },
    reuseExistingServer: !ci,
    timeout: 30_000,
  },
});
