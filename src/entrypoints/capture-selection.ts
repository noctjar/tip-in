import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';
import { captureSelection } from '@/lib/capture';

// The worker reads the return value from scripting.executeScript.
export default defineUnlistedScript(() => captureSelection());
