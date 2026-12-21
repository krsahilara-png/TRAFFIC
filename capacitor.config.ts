import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.urbanflow.bhopal',
  appName: 'UrbanFlow',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
