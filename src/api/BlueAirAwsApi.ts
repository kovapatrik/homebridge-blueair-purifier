import { Logger } from 'homebridge';
import { Region } from '../platformUtils.js';
import GigyaApi from './GigyaApi.js';
import {
  BLUEAIR_API_TIMEOUT,
  BLUEAIR_RATE_LIMIT_STATUSES,
  BLUEAIR_RETRY_BASE_MS,
  BLUEAIR_RETRY_MAX_MS,
  BlueAirDeviceStatusResponse,
  BlueAirTelemetryResponse,
  LOGIN_EXPIRATION,
  getAwsConfig,
} from './Consts.js';
import { Mutex } from 'async-mutex';

type BlueAirDeviceDiscovery = {
  mac: string;
  'mcu-firmware': string;
  name: string;
  type: string;
  'user-type': string;
  uuid: string;
  'wifi-firmware': string;
};

type BlueAirDevicesResponse = {
  devices?: BlueAirDeviceDiscovery[];
};

type BlueAirLoginResponse = {
  access_token?: string;
  id_token?: string;
};

export type FullBlueAirDeviceState = BlueAirDeviceState & BlueAirDeviceSensorData;

export type BlueAirDeviceState = {
  cfv?: string;
  germshield?: boolean;
  gsnm?: boolean;
  standby?: boolean;
  fanspeed?: number;
  childlock?: boolean;
  nightmode?: boolean;
  mfv?: string;
  automode?: boolean;
  apsubmode?: number;
  ofv?: string;
  brightness?: number;
  safetyswitch?: boolean;
  filterusage?: number;
  disinfection?: boolean;
  disinftime?: number;
  // 2-in-1 Purify + Humidify combos
  mode?: number;
  hummode?: boolean;
  autorh?: number;
  nlbrightness?: number;
  wlevel?: number;
  wshortage?: boolean;
  [key: string]: string | number | boolean | undefined;
};

export type BlueAirDeviceSensorData = {
  fanspeed?: number;
  hcho?: number;
  humidity?: number;
  pm1?: number;
  pm10?: number;
  pm2_5?: number;
  temperature?: number;
  voc?: number;
  [key: string]: string | number | boolean | undefined;
};

export type BlueAirDeviceStatus = {
  id: string;
  name: string;
  sku: string;
  state: BlueAirDeviceState;
  sensorData: BlueAirDeviceSensorData;
  declaredSensors?: string[];
};

type BlueAirSetStateBody = {
  n: string;
  v?: number;
  vb?: boolean;
};

export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitError';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeBackoffMs(attempt: number): number {
  const exponential = BLUEAIR_RETRY_BASE_MS * 2 ** attempt;
  const jitter = Math.floor(Math.random() * BLUEAIR_RETRY_BASE_MS);
  return Math.min(exponential + jitter, BLUEAIR_RETRY_MAX_MS);
}

export const BlueAirDeviceSensorDataMap: Record<string, keyof BlueAirDeviceSensorData> = {
  fsp0: 'fanspeed',
  hcho: 'hcho',
  h: 'humidity',
  pm1: 'pm1',
  pm10: 'pm10',
  pm2_5: 'pm2_5',
  t: 'temperature',
  tVOC: 'voc',
};

export default class BlueAirAwsApi {
  private readonly gigyaApi: GigyaApi;

  private last_login: number;

  private mutex: Mutex;

  private accessToken: string;
  private idToken: string;
  private userId: string;
  private blueAirApiUrl: string;

  constructor(
    username: string,
    password: string,
    region: Region,
    private readonly logger: Logger,
    cloudRegion: Region = region,
  ) {
    const config = getAwsConfig(cloudRegion);
    this.blueAirApiUrl = `https://${config.restApiId}.execute-api.${config.awsRegion}.amazonaws.com/prod/c`;

    this.mutex = new Mutex();

    this.logger.debug(`Creating BlueAir API instance for auth region: ${region}, cloud region: ${cloudRegion}`);

    this.gigyaApi = new GigyaApi(username, password, region, logger);

    this.last_login = 0;
    this.accessToken = '';
    this.idToken = '';
    this.userId = '';
  }

  async login(): Promise<void> {
    this.logger.debug('Logging in...');

    const { token, secret } = await this.gigyaApi.getGigyaSession();
    const { jwt } = await this.gigyaApi.getGigyaJWT(token, secret);
    const { accessToken, idToken, userId } = await this.getAwsAccessToken(jwt);

    this.last_login = Date.now();
    this.accessToken = accessToken;
    this.idToken = idToken;
    this.userId = userId;

    this.logger.debug('Logged in');
  }

  async checkTokenExpiration(): Promise<void> {
    if (LOGIN_EXPIRATION < Date.now() - this.last_login) {
      this.logger.debug('Token expired, logging in again');
      return await this.login();
    }
    return;
  }

  async getDevices(): Promise<BlueAirDeviceDiscovery[]> {
    await this.checkTokenExpiration();

    this.logger.debug('Getting devices...');

    const response = await this.apiCall<BlueAirDevicesResponse>('/registered-devices', undefined, 'GET');

    if (!response.devices) {
      throw new Error('getDevices error: no devices in response');
    }

    return response.devices;
  }

  async getDeviceStatus(accountUuid: string, uuids: string[]): Promise<BlueAirDeviceStatus[]> {
    await this.checkTokenExpiration();

    const body = {
      deviceconfigquery: uuids.map((uuid) => ({ id: uuid, r: { r: ['sensors'] } })),
      includestates: true,
      eventsubscription: {
        include: uuids.map((uuid) => ({ filter: { o: `= ${uuid}` } })),
      },
    };
    const userId = this.userId || accountUuid;
    const data = await this.apiCall<BlueAirDeviceStatusResponse>(`/${userId}/r/initial`, body);

    if (!data.deviceInfo) {
      throw new Error('getDeviceStatus error: no deviceInfo in response');
    }

    const deviceStatuses: BlueAirDeviceStatus[] = data.deviceInfo.map((device) => {
      return {
        id: device.id,
        name: device.configuration.di.name,
        sku: device.configuration.di.sku,
        declaredSensors: this.getAvailableSensorNames(device).map((name) => String(BlueAirDeviceSensorDataMap[name])),
        sensorData: device.sensordata.reduce((acc, sensor) => {
          const key = BlueAirDeviceSensorDataMap[sensor.n];
          if (key) {
            acc[key] = sensor.v;
          }
          return acc;
        }, {} as BlueAirDeviceSensorData),
        state: device.states.reduce((acc, state) => {
          if (state.v !== undefined) {
            acc[state.n] = state.v;
          } else if (state.vb !== undefined) {
            acc[state.n] = state.vb;
          } else {
            this.logger.warn(`getDeviceStatus: unknown state ${JSON.stringify(state)}`);
          }
          return acc;
        }, {} as BlueAirDeviceState),
      };
    });

    // For devices that report no air-quality data (e.g. Blue 40/SP4i), fetch from
    // the historical telemetry endpoint which aggregates 5-minute sensor readings.
    // Check for the AQI inputs specifically, not just any sensor data — a device may
    // return non-AQ sensors (fanspeed/temperature/humidity) while still lacking PM/VOC.
    const aqiSensors: (keyof BlueAirDeviceSensorData)[] = ['pm2_5', 'pm10', 'voc'];
    for (const status of deviceStatuses) {
      if (!aqiSensors.some((key) => key in status.sensorData)) {
        const deviceInfo = data.deviceInfo.find((d) => d.id === status.id);
        const availableSensors = this.getAvailableSensorNames(deviceInfo);
        if (availableSensors.length > 0) {
          try {
            const telemetry = await this.getDeviceTelemetry(accountUuid, status.id, availableSensors);
            Object.assign(status.sensorData, telemetry);
            this.logger.debug(`[${status.name}] Sensor data from telemetry: ${JSON.stringify(telemetry)}`);
          } catch (error) {
            if (error instanceof RateLimitError) {
              // Surface it so the platform backs off instead of counting this poll as a success.
              throw error;
            }
            this.logger.debug(`[${status.name}] Telemetry fallback failed: ${(error as Error).message}`);
          }
        }
      }
    }

    return deviceStatuses;
  }

  private getAvailableSensorNames(deviceInfo?: BlueAirDeviceStatusResponse['deviceInfo'][0]): string[] {
    if (!deviceInfo?.configuration?.ds) {
      return [];
    }
    const knownSensors = new Set(Object.keys(BlueAirDeviceSensorDataMap));
    const available = new Set<string>();
    for (const [key, entry] of Object.entries(deviceInfo.configuration.ds)) {
      if (knownSensors.has(key)) {
        available.add(key);
      }
      if (entry.sn) {
        for (const s of entry.sn) {
          if (knownSensors.has(s)) {
            available.add(s);
          }
        }
      }
    }
    return Array.from(available);
  }

  async getDeviceTelemetry(accountUuid: string, uuid: string, sensorNames: string[]): Promise<BlueAirDeviceSensorData> {
    const now = Math.floor(Date.now() / 1000);
    const oneHourAgo = now - 3600;

    const params = new URLSearchParams();
    params.append('did', uuid);
    params.append('from', oneHourAgo.toString());
    params.append('to', now.toString());
    for (const sensor of sensorNames) {
      params.append('s', sensor);
    }

    const data = await this.apiCall<BlueAirTelemetryResponse>(
      `/${accountUuid}/r/telemetry/5m/historical?${params.toString()}`,
      undefined,
      'GET',
    );

    if (!Array.isArray(data) || data.length === 0) {
      return {};
    }

    const entry = data.find((e) => e.did === uuid) ?? data[0];
    if (!entry.datapoints || entry.datapoints.length === 0) {
      return {};
    }

    const latestDatapoint = entry.datapoints[entry.datapoints.length - 1];
    const sensorData: BlueAirDeviceSensorData = {};

    // First element is the timestamp, sensor values start at index 1
    for (let i = 0; i < entry.sensors.length; i++) {
      const rawValue = latestDatapoint[i + 1];
      if (rawValue === null || rawValue === undefined || rawValue === '') {
        continue;
      }
      const value = parseFloat(rawValue);
      if (isNaN(value)) {
        continue;
      }
      const key = BlueAirDeviceSensorDataMap[entry.sensors[i]];
      if (key) {
        sensorData[key] = value;
      }
    }

    return sensorData;
  }

  async setDeviceStatus(uuid: string, state: string, value: number | boolean): Promise<void> {
    await this.checkTokenExpiration();

    // this.logger.debug(`setDeviceStatus: ${uuid} ${state} ${value}`);

    const body: BlueAirSetStateBody = {
      n: state,
    };

    if (typeof value === 'number') {
      body.v = value;
    } else if (typeof value === 'boolean') {
      body.vb = value;
    } else {
      throw new Error(`setDeviceStatus: unknown value type ${typeof value}`);
    }

    // const response = await this.apiCall(`/${uuid}/a/${state}`, body);
    await this.apiCall(`/${uuid}/a/${state}`, body);
    // this.logger.debug(`setDeviceStatus response: ${JSON.stringify(response)}`);
  }

  private async getAwsAccessToken(jwt: string): Promise<{ accessToken: string; idToken: string; userId: string }> {
    this.logger.debug('Getting AWS access token...');

    const response = await this.apiCall<BlueAirLoginResponse>('/login', undefined, 'POST', {
      Authorization: `Bearer ${jwt}`,
      idtoken: jwt,
    });

    if (!response.access_token) {
      throw new Error('AWS access token error: missing access_token');
    }

    const accessToken = response.access_token;
    const tokenPayload = JSON.parse(Buffer.from(accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()) as {
      username?: string;
    };

    this.logger.debug('AWS access token received');
    return {
      accessToken,
      idToken: response.id_token ?? jwt,
      userId: tokenPayload.username ?? '',
    };
  }

  private async apiCall<T = unknown>(url: string, data?: string | object, method = 'POST', headers?: object, retries = 3): Promise<T> {
    const release = await this.mutex.acquire();
    try {
      for (let attempt = 0; ; attempt++) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), BLUEAIR_API_TIMEOUT);
        this.logger.debug(`[AWS] apiCall request: ${method} ${url}`);

        let response: Response;
        try {
          response = await fetch(`${this.blueAirApiUrl}${url}`, {
            method: method,
            headers: {
              Accept: '*/*',
              Connection: 'keep-alive',
              'Accept-Encoding': 'gzip, deflate, br',
              Authorization: `Bearer ${this.accessToken}`,
              idtoken: this.idToken || this.accessToken,
              ...headers,
            },
            body: JSON.stringify(data),
            signal: controller.signal,
          });
        } catch (error) {
          clearTimeout(timeout);
          const err = error as Error;
          const description = err.name === 'AbortError' ? 'API call timed out' : `API call error: ${err.message}`;
          if (attempt >= retries) {
            throw new Error(`${description} (after ${attempt + 1} attempts)`, { cause: error });
          }
          const delayMs = computeBackoffMs(attempt);
          this.logger.debug(`[AWS] ${description} on attempt ${attempt + 1}, retrying in ${delayMs}ms`);
          await sleep(delayMs);
          continue;
        }
        // Parse the body separately from the fetch: a rate-limited or 5xx response may have a
        // non-JSON body, and a parse failure must not be mistaken for a network error (which
        // would be retried, re-introducing the request storm on 229/429).
        let json: unknown;
        try {
          const text = await response.text();
          try {
            json = text ? JSON.parse(text) : undefined;
          } catch {
            json = text;
          }
        } catch {
          json = undefined;
        } finally {
          clearTimeout(timeout);
        }

        this.logger.debug(`[AWS] apiCall response: ${response.status} ${response.statusText}`);

        if (response.status === 200) {
          return json as T;
        }

        const message = `API call error with status ${response.status}: ${response.statusText}`;

        if (BLUEAIR_RATE_LIMIT_STATUSES.has(response.status)) {
          // Retrying a rate-limit response immediately is what got us throttled in the
          // first place — and since BlueAir's throttle is account-scoped, every extra
          // request extends the pain for the user's own mobile app as well. Fail fast;
          // let the platform-level backoff decide when to try again.
          throw new RateLimitError(message);
        }

        if (response.status >= 500) {
          if (attempt >= retries) {
            throw new Error(`${message} (after ${attempt + 1} attempts)`);
          }
          const delayMs = computeBackoffMs(attempt);
          this.logger.debug(`[AWS] server error (status ${response.status}) on attempt ${attempt + 1}, retrying in ${delayMs}ms`);
          await sleep(delayMs);
          continue;
        }

        // Non-retryable client error (e.g. 400, 401, 403, 404).
        throw new Error(message);
      }
    } finally {
      release();
    }
  }
}
