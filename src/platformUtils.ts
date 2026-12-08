function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Fills undefined properties of target with values from defaults, recursing into nested plain objects.
 * Mutates and returns target. Default values are cloned so configs never share nested objects.
 */
export function defaultsDeep<T extends object>(target: object, defaults: T): T {
  const result = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(defaults)) {
    if (result[key] === undefined) {
      result[key] = structuredClone(value);
    } else if (isPlainObject(result[key]) && isPlainObject(value)) {
      defaultsDeep(result[key], value);
    }
  }
  return target as T;
}

export type Config = {
  name: string;
  username: string;
  password: string;
  region: Region;
  cloudRegion?: Region;
  accountUuid: string;
  verboseLogging: boolean;
  uiDebug: boolean;
  pollingInterval: number;
  devices: DeviceConfig[];
};

export type DeviceConfig = {
  id: string;
  name: string;
  model: string;
  serialNumber: string;
  filterChangeLevel: number;
  led: boolean;
  airQualitySensor: boolean;
  co2Sensor: boolean;
  temperatureSensor: boolean;
  humiditySensor: boolean;
  germShield: boolean;
  nightMode: boolean;
  humidifier: boolean;
  dermaSense: boolean;
  moodLight: boolean;
  waterTankSensor: boolean;
};

export enum Region {
  EU = 'Default (all other regions)',
  AU = 'Australia',
  CN = 'China',
  RU = 'Russia',
  US = 'USA',
}

export const defaultConfig: Config = {
  name: 'BlueAir Platform',
  uiDebug: false,
  verboseLogging: false,
  username: '',
  password: '',
  accountUuid: '',
  region: Region.EU,
  pollingInterval: 15000,
  devices: [],
};

export const defaultDeviceConfig: DeviceConfig = {
  id: '',
  name: '',
  model: '',
  serialNumber: '',
  filterChangeLevel: 90,
  led: false,
  airQualitySensor: false,
  co2Sensor: false,
  temperatureSensor: false,
  humiditySensor: false,
  germShield: false,
  nightMode: false,
  humidifier: false,
  dermaSense: false,
  moodLight: false,
  waterTankSensor: false,
};
