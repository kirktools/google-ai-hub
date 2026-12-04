import { syncAgyUsage } from '../agy-usage.mjs';

void syncAgyUsage({ reason: 'hook', force: false }).catch(() => {});
