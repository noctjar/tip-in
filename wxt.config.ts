import preact from '@preact/preset-vite';
import { defineConfig } from 'wxt';

// Public half of a throwaway key. It pins the development extension id, so the
// OAuth redirect address stays the same on every machine. It is not a secret.
const DEV_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAjOuRAgFznsiCngtv5SjBLtxfAV8+gyz53h8U4zdUVUl0M1D23/Qv4isXj/dowdydbBtddcwihHxATgMUCzj3GLygp506VBU7lrOxdNpFOTXqM9eysFHikn78JAzdvekn5SHpUE3VuwGUG850lJxnq9UBfmYgRlvVowxER2TsMKNTcfdnHPyJIUHVhfmeF2KPJspAUZ94tOH8+CGrxrrdtszdo7+b0smbM7HdBtEnRHJDPJjV9Yoh54iMiz2AU0IJCNlggifTpTOR5KzI0jiul6If9rlqMFD/Uym2nmB0yqhhMR58oALERBddqPIx1MVGcqJcHgPzwRa5zqKnShvu/wIDAQAB';

export default defineConfig({
  srcDir: 'src',
  ...(process.env.E2E === '1' && { outDir: '.output/e2e' }),
  // Its id differs, so it must not replace the copy that is loaded for testing.
  ...(process.env.STORE_BUILD === '1' && { outDir: '.output/store' }),
  imports: false,
  vite: () => ({ plugins: [preact()] }),
  manifest: ({ command }) => ({
    name: 'Tip-In for Leafen',
    description: 'Save text, images and pages to your own Leafen workspace.',
    minimum_chrome_version: '120',
    // The Chrome Web Store assigns its own id and refuses a package with a key.
    ...(process.env.STORE_BUILD !== '1' && { key: DEV_KEY }),
    permissions: ['activeTab', 'alarms', 'contextMenus', 'identity', 'scripting', 'storage'],
    // Nothing is granted at install. Connecting asks for the one server host.
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    // Headless Chrome cannot press the permission prompt or a menu item.
    ...(process.env.E2E === '1' && { host_permissions: ['<all_urls>'] }),
    action: { default_title: 'Open Tip-In' },
    commands: {
      'save-selection': {
        suggested_key: { default: 'Alt+S' },
        description: 'Save the selected text to Leafen, or the whole page when nothing is selected',
      },
    },
    ...(command === 'build' && {
      content_security_policy: {
        extension_pages:
          "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src https: http:; base-uri 'none'; form-action 'none'",
      },
    }),
  }),
});
