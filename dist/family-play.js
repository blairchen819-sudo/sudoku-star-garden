import config from './family-config.js';
import { configurePrivateApi } from './client.js';
configurePrivateApi(config);
await import('./public-game-login.js');
