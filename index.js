// -----------------------------------------------------------------------------
// Entry point: SDK wiring only. Every handler is registered by App.register()
// BEFORE connect(); the integration itself lives in src/app.js.
//
// Environment variables provided by the Gladys supervisor, read by the SDK:
// GLADYS_HOST_API_URL, GLADYS_INTEGRATION_TOKEN, GLADYS_INTEGRATION_SELECTOR.
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { App } from './src/app.js';

const gladys = new GladysIntegration();

logger.info('Starting the UK Transport integration...');
new App({ gladys })
  .register()
  .start()
  .catch((err) => {
    logger.error('Initial connection failed', err);
    process.exit(1);
  });
