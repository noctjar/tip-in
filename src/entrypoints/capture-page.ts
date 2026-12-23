import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { capturePage } from '@/lib/capture-page';

// The worker reads the return value from scripting.executeScript.
export default defineUnlistedScript(() => capturePage());
