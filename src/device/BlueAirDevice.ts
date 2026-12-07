import EventEmitter from 'events';
import { BlueAirDeviceSensorData, BlueAirDeviceState, BlueAirDeviceStatus, FullBlueAirDeviceState } from '../api/BlueAirAwsApi';
import { BlueAirDeviceType, getDeviceType } from './BlueAirDeviceType';
import { Mutex } from 'async-mutex';

type AQILevels = {
  AQI_LO: number[];
  AQI_HI: number[];
  CONC_LO: number[];
  CONC_HI: number[];
};

// https://forum.airnowtech.org/t/the-aqi-equation-2024-valid-beginning-may-6th-2024
const AQI: { [key: string]: AQILevels } = {
  PM2_5: {
    AQI_LO: [0, 51, 101, 151, 201, 301],
    AQI_HI: [50, 100, 150, 200, 300, 500],
    CONC_LO: [0.0, 9.1, 35.5, 55.5, 125.5, 225.5],
    CONC_HI: [9.0, 35.4, 55.4, 125.4, 225.4, 325.4],
  },
  PM10: {
    AQI_LO: [0, 51, 101, 151, 201, 301],
    AQI_HI: [50, 100, 150, 200, 300, 500],
    CONC_LO: [0, 55, 155, 255, 355, 425],
    CONC_HI: [54, 154, 254, 354, 424, 604],
  },
  VOC: {
    AQI_LO: [0, 51, 101, 151, 201, 301],
    AQI_HI: [50, 100, 150, 200, 300, 500],
    CONC_LO: [0, 221, 661, 1431, 2201, 3301],
    CONC_HI: [220, 660, 1430, 2200, 3300, 5500],
  },
};

type BlueAirSensorDataWithAqi = BlueAirDeviceSensorData & { aqi?: number };

type PendingChanges = {
  state: Partial<BlueAirDeviceState>;
  sensorData: Partial<BlueAirSensorDataWithAqi>;
};

interface BlueAirDeviceEvents {
  stateUpdated: (changedStates: Partial<FullBlueAirDeviceState>) => void;
  update: (newState: BlueAirDeviceStatus) => void;
  setState: (data: { id: string; name: string; attribute: string; value: number | boolean; requestId: number }) => void;
  setStateDone: (requestId: number, success: boolean) => void;
}

const SET_STATE_TIMEOUT_MS = 180 * 1000;

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface BlueAirDevice {
  on<K extends keyof BlueAirDeviceEvents>(event: K, listener: BlueAirDeviceEvents[K]): this;
  emit<K extends keyof BlueAirDeviceEvents>(event: K, ...args: Parameters<BlueAirDeviceEvents[K]>): boolean;
  once<K extends keyof BlueAirDeviceEvents>(event: K, listener: BlueAirDeviceEvents[K]): this;
  off<K extends keyof BlueAirDeviceEvents>(event: K, listener: BlueAirDeviceEvents[K]): this;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class BlueAirDevice extends EventEmitter {
  public state: BlueAirDeviceState;
  public sensorData: BlueAirSensorDataWithAqi;

  public readonly id: string;
  public readonly name: string;
  public readonly sku: string;
  public readonly deviceType: BlueAirDeviceType;
  public readonly declaredSensors: string[];

  private mutex: Mutex;

  private currentChanges: PendingChanges;

  private last_brightness: number;

  private lastRequestId = 0;

  constructor(
    device: BlueAirDeviceStatus,
    private readonly log?: { warn(message: string): void },
  ) {
    super();
    this.declaredSensors = device.declaredSensors ?? [];
    this.id = device.id;
    this.name = device.name;
    this.sku = device.sku;
    this.deviceType = getDeviceType(device.sku, device.state);

    this.state = device.state;
    this.sensorData = {
      ...device.sensorData,
      aqi: undefined,
    };
    this.sensorData.aqi = this.calculateAqi();

    this.mutex = new Mutex();
    this.currentChanges = {
      state: {},
      sensorData: {},
    };

    this.last_brightness = this.state.brightness || 0;

    this.on('update', this.updateState.bind(this));
  }

  private hasChanges(changes: PendingChanges): boolean {
    return Object.keys(changes.state).length > 0 || Object.keys(changes.sensorData).length > 0;
  }

  private async notifyStateUpdate(newState?: Partial<BlueAirDeviceState>, newSensorData?: Partial<BlueAirDeviceSensorData>) {
    this.currentChanges = {
      state: {
        ...this.currentChanges.state,
        ...newState,
      },
      sensorData: {
        ...this.currentChanges.sensorData,
        ...newSensorData,
      },
    };

    // always acquire the mutex to ensure all changes are eventually applied
    const release = await this.mutex.acquire();

    const changesToApply = this.currentChanges;
    this.currentChanges = { state: {}, sensorData: {} };

    // if there is a change, emit update event
    if (this.hasChanges(changesToApply)) {
      this.state = { ...this.state, ...changesToApply.state };
      this.sensorData = { ...this.sensorData, ...changesToApply.sensorData };
      this.emit('stateUpdated', { ...changesToApply.state, ...changesToApply.sensorData });
    }

    release();
  }

  // Resolves false when the cloud write failed or timed out.
  public async setState(attribute: string, value: number | boolean, rewriteIfUnchanged = false): Promise<boolean> {
    if (attribute in this.state === false) {
      throw new Error(`Invalid state: ${attribute}`);
    }

    const release = await this.mutex.acquire();
    let newState: Partial<BlueAirDeviceState>;
    try {
      if (this.state[attribute] === value && !rewriteIfUnchanged) {
        return true;
      }
      if (!(await this.emitAndAwaitDone(attribute, value))) {
        return false;
      }
      newState = { [attribute]: value };
      if (attribute === 'nightmode' && value === true) {
        newState['fanspeed'] = 11;
        newState['brightness'] = 0;
      }
      this.state = { ...this.state, ...newState };
    } finally {
      release();
    }
    await this.notifyStateUpdate(newState);
    return true;
  }

  private emitAndAwaitDone(attribute: string, value: number | boolean): Promise<boolean> {
    const requestId = ++this.lastRequestId;
    return new Promise<boolean>((resolve) => {
      const onDone = (doneId: number, success: boolean) => {
        if (doneId === requestId) {
          finish(success);
        }
      };
      const timeout = setTimeout(() => {
        this.log?.warn(`[${this.name}] Setting ${attribute} = ${value} timed out`);
        finish(false);
      }, SET_STATE_TIMEOUT_MS);
      const finish = (success: boolean) => {
        clearTimeout(timeout);
        this.off('setStateDone', onDone);
        resolve(success);
      };
      this.on('setStateDone', onDone);
      this.emit('setState', { id: this.id, name: this.name, attribute, value, requestId });
    });
  }

  public async setLedOn(value: boolean) {
    if (!value) {
      this.last_brightness = this.state.brightness || 0;
    }
    const brightness = value ? this.last_brightness : 0;
    return this.setState('brightness', brightness);
  }

  private async updateState(newState: BlueAirDeviceStatus) {
    const changedState: Partial<BlueAirDeviceState> = {};
    const changedSensorData: Partial<BlueAirSensorDataWithAqi> = {};

    for (const [k, v] of Object.entries(newState.state)) {
      if (this.state[k] !== v) {
        changedState[k] = v;
      }
    }
    for (const [k, v] of Object.entries(newState.sensorData)) {
      if (this.sensorData[k] !== v) {
        changedSensorData[k] = v;
      }
    }
    if ('pm2_5' in changedSensorData || 'pm10' in changedSensorData || 'voc' in changedSensorData) {
      const incoming = { ...this.sensorData, ...changedSensorData };
      const aqi = this.calculateAqi(incoming);
      if (aqi !== this.sensorData.aqi) {
        changedSensorData.aqi = aqi;
      }
    }
    await this.notifyStateUpdate(changedState, changedSensorData);
  }

  private calculateAqi(sensorData: BlueAirDeviceSensorData = this.sensorData): number | undefined {
    if (sensorData.pm2_5 === undefined && sensorData.pm10 === undefined && sensorData.voc === undefined) {
      return undefined;
    }

    const pm2_5 = Math.round((sensorData.pm2_5 || 0) * 10) / 10;
    const pm10 = sensorData.pm10 || 0;
    const voc = sensorData.voc || 0;

    const aqi_pm2_5 = this.calculateAqiForSensor(pm2_5, 'PM2_5');
    const aqi_pm10 = this.calculateAqiForSensor(pm10, 'PM10');
    const aqi_voc = this.calculateAqiForSensor(voc, 'VOC');

    return Math.max(aqi_pm2_5, aqi_pm10, aqi_voc);
  }

  private calculateAqiForSensor(value: number, sensor: string) {
    const levels = AQI[sensor];
    for (let i = 0; i < levels.AQI_LO.length; i++) {
      if (value >= levels.CONC_LO[i] && value <= levels.CONC_HI[i]) {
        return Math.round(
          ((levels.AQI_HI[i] - levels.AQI_LO[i]) / (levels.CONC_HI[i] - levels.CONC_LO[i])) * (value - levels.CONC_LO[i]) +
            levels.AQI_LO[i],
        );
      }
    }
    return 0;
  }
}
