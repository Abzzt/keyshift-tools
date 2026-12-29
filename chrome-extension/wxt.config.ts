import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifest: {
    name: 'YT Transpose',
    description: 'Shift YouTube audio up or down by semitones in real time, without changing the speed.',
    permissions: ['storage'],
    action: { default_title: 'YT Transpose' },
    web_accessible_resources: [
      {
        // The pitch-shifter AudioWorklet (WASM) is loaded by the content script
        // from the extension origin, because YouTube's CSP blocks blob: modules.
        resources: ['stretch-worklet.js'],
        matches: ['*://*.youtube.com/*'],
      },
    ],
  },
  webExt: {
    startUrls: ['https://www.youtube.com/'],
  },
});
