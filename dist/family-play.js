import config from './family-config.js';
import { configurePrivateApi } from './client.js';
const entry = new URL(location.href);
if (/^\?shell=[0-9a-f]{64}$/.test(entry.search)) {
  entry.search = '';
  history.replaceState(history.state, '', entry.href);
}
configurePrivateApi(config);
await import('./public-game-login.js');
