import './loadEnv';
import { main } from './refreshLeague.js';

main().catch((error) => {
  console.error('[refresh:league] failed', error);
  process.exit(1);
});
