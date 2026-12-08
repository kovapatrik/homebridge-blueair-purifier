import { readFileSync } from 'node:fs';
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import BlueAirAwsApi from '../dist/api/BlueAirAwsApi.js';
import { defaultConfig, defaultDeviceConfig, defaultsDeep } from '../dist/platformUtils.js';

/*********************************************************************
 * Logger
 * Lightweight log class to mimic the homebridge log capability
 */
class Logger {
  _debug;
  _Reset = '\x1b[0m';
  _Bright = '\x1b[1m';
  _Dim = '\x1b[2m';

  _FgBlack = '\x1b[30m';
  _FgRed = '\x1b[31m';
  _FgGreen = '\x1b[32m';
  _FgYellow = '\x1b[33m';
  _FgBlue = '\x1b[34m';
  _FgMagenta = '\x1b[35m';
  _FgCyan = '\x1b[36m';
  _FgWhite = '\x1b[37m';
  _FgGray = '\x1b[90m';

  constructor(uiDebug = false) {
    this._debug = uiDebug;
  }

  info(str) {
    console.info(this._FgWhite + str + this._Reset);
  }

  warn(str) {
    console.warn(this._FgYellow + str + this._Reset);
  }

  error(str) {
    console.error(this._FgRed + str + this._Reset);
  }

  debug(str) {
    if (this._debug) {
      console.debug(this._FgGray + str + this._Reset);
    }
  }

  setDebugEnabled(enabled = true) {
    this._debug = enabled;
  }
}

/*********************************************************************
 * UIServer
 * Main server-side script called when Custom UI client sends requests
 */
class UiServer extends HomebridgePluginUiServer {
  logger;
  config;
  api;

  constructor() {
    super();
    // Obtain the plugin configuration from homebridge config JSON file.
    const config = JSON.parse(readFileSync(this.homebridgeConfigPath, 'utf8')).platforms.find((obj) => obj.platform === 'blueair-purifier');
    this.logger = new Logger(config?.uiDebug ? config.uiDebug : false);
    this.logger.info('Custom UI created.');

    this.onRequest('/mergeToDefault', async ({ config: uiConfig }) => {
      defaultsDeep(uiConfig, defaultConfig);
      uiConfig.devices.forEach((device) => {
        defaultsDeep(device, defaultDeviceConfig);
      });
      this.config = uiConfig;
      this.logger.setDebugEnabled(uiConfig.uiDebug ? uiConfig.uiDebug : false);
      return uiConfig;
    });

    this.onRequest('/getDefaults', async () => {
      return {
        defaultConfig,
        defaultDeviceConfig,
      };
    });

    this.onRequest('/discover', async ({ username, password, region, cloudRegion }) => {
      try {
        this.api = new BlueAirAwsApi(username, password, region, this.logger, cloudRegion || region);
        await this.api.login();
        const devices = await this.api.getDevices();

        return devices;
      } catch (e) {
        const msg = e instanceof Error ? e.stack : e;
        this.logger.error(`Device discovery failed:\n${msg}`);
        throw new RequestError(`Device discovery failed:\n${msg}`);
      }
    });

    this.onRequest('/getInitialDeviceStates', async ({ accountUuid, uuids }) => {
      try {
        return await this.api.getDeviceStatus(accountUuid, uuids);
      } catch (e) {
        const msg = e instanceof Error ? e.stack : e;
        this.logger.error(`Failed to get initial device states:\n${msg}`);
        throw new RequestError(`Failed to get initial device states:\n${msg}`);
      }
    });

    // inform client-side script that we are ready to receive requests.
    this.ready();
  }
}

new UiServer();
