import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.sitecrm.chat',
  appName: 'SITE CRM',
  webDir: 'www',
  server: {
    // The backend is plain http on the office network for now. Serving the app itself over http
    // lets it call that backend (an https app may not call an http server).
    // When the backend gets https, remove these two lines.
    androidScheme: 'http',
    cleartext: true,
  },
  plugins: {
    // Keep the app below the phone's status bar (white bar, dark icons, matching the white headers)
    StatusBar: {
      overlaysWebView: false,
      style: 'LIGHT',
      backgroundColor: '#ffffff',
    },
  },
};

export default config;
