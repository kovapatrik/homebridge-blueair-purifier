import { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import { BlueAirPlatform } from '../platform.js';
import { BlueAirDevice } from '../device/BlueAirDevice.js';
import { ModeStrategy, Preset, StateWrite, getModeStrategy, isSupported } from '../device/ModeStrategy.js';
import { getMaxFanSpeed, getMaxMoodBrightness } from '../device/BlueAirDeviceType.js';
import { DeviceConfig } from '../platformUtils.js';
import { FullBlueAirDeviceState } from '../api/BlueAirAwsApi.js';

const SLIDER_DEBOUNCE_MS = 500;

function moodLevelFromPercent(percent: number, maxLevel: number): number {
  return percent > 0 ? Math.max(1, Math.round((percent / 100) * maxLevel)) : 0;
}

export class AirPurifierAccessory {
  private pendingSliderWrites = new Map<string, NodeJS.Timeout>();
  private service: Service;
  private filterMaintenanceService?: Service;
  private ledService?: Service;
  private airQualityService?: Service;
  private temperatureService?: Service;
  private germShieldService?: Service;
  private nightModeService?: Service;
  private humidityService?: Service;
  private humidifierService?: Service;
  private dermaSenseService?: Service;
  private moodLightService?: Service;
  private waterTankService?: Service;
  private modeStrategy: ModeStrategy;
  private maxFanSpeed: number;
  private maxMoodBrightness: number;
  private lastMoodBrightness: number;

  constructor(
    protected readonly platform: BlueAirPlatform,
    protected readonly accessory: PlatformAccessory,
    protected readonly device: BlueAirDevice,
    protected readonly configDev: DeviceConfig,
  ) {
    this.modeStrategy = getModeStrategy(this.device.deviceType);
    this.maxFanSpeed = getMaxFanSpeed(this.device.deviceType);
    this.maxMoodBrightness = getMaxMoodBrightness(this.device.deviceType);
    this.lastMoodBrightness = this.device.state.nlbrightness || this.maxMoodBrightness;

    this.accessory
      .getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'BlueAir')
      .setCharacteristic(this.platform.Characteristic.Model, this.configDev.model || 'BlueAir Purifier')
      .setCharacteristic(this.platform.Characteristic.SerialNumber, this.configDev.serialNumber || 'BlueAir Device');

    this.service =
      this.accessory.getService(this.platform.Service.AirPurifier) || this.accessory.addService(this.platform.Service.AirPurifier);

    this.service.setCharacteristic(this.platform.Characteristic.Name, this.configDev.name);
    this.service.getCharacteristic(this.platform.Characteristic.Active).onGet(this.getActive.bind(this)).onSet(this.setActive.bind(this));

    this.service.getCharacteristic(this.platform.Characteristic.CurrentAirPurifierState).onGet(this.getCurrentAirPurifierState.bind(this));

    this.service
      .getCharacteristic(this.platform.Characteristic.TargetAirPurifierState)
      .onGet(this.getTargetAirPurifierState.bind(this))
      .onSet(this.setTargetAirPurifierState.bind(this));

    const { AUTO, MANUAL } = this.platform.Characteristic.TargetAirPurifierState;
    if (isSupported(this.modeStrategy.auto, this.device.state)) {
      this.service.getCharacteristic(this.platform.Characteristic.TargetAirPurifierState).setProps({ validValues: [MANUAL, AUTO] });
    } else {
      this.platform.log.info(`[${this.device.name}] Auto mode is not supported for this device yet, only Manual is available.`);
      this.service.getCharacteristic(this.platform.Characteristic.TargetAirPurifierState).setProps({ validValues: [MANUAL] });
    }

    this.service
      .getCharacteristic(this.platform.Characteristic.LockPhysicalControls)
      .onGet(this.getLockPhysicalControls.bind(this))
      .onSet(this.setLockPhysicalControls.bind(this));

    this.service
      .getCharacteristic(this.platform.Characteristic.RotationSpeed)
      .onGet(this.getRotationSpeed.bind(this))
      .onSet((value) =>
        this.debounceSlider(
          'RotationSpeed',
          () => this.setRotationSpeed(value),
          () => this.service.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getRotationSpeed()),
        ),
      );

    this.filterMaintenanceService =
      this.accessory.getService(this.platform.Service.FilterMaintenance) ||
      this.accessory.addService(this.platform.Service.FilterMaintenance);

    this.filterMaintenanceService
      .getCharacteristic(this.platform.Characteristic.FilterChangeIndication)
      .onGet(this.getFilterChangeIndication.bind(this));

    this.filterMaintenanceService.getCharacteristic(this.platform.Characteristic.FilterLifeLevel).onGet(this.getFilterLifeLevel.bind(this));

    this.ledService = this.accessory.getServiceById(this.platform.Service.Lightbulb, 'Led');
    if (this.configDev.led) {
      this.ledService ??= this.accessory.addService(this.platform.Service.Lightbulb, `${this.device.name} Led`, 'Led');
      this.ledService.setCharacteristic(this.platform.Characteristic.Name, `${this.device.name} Led`);
      this.ledService.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} Led`);
      this.ledService.getCharacteristic(this.platform.Characteristic.On).onGet(this.getLedOn.bind(this)).onSet(this.setLedOn.bind(this));
      this.ledService
        .getCharacteristic(this.platform.Characteristic.Brightness)
        .onGet(this.getLedBrightness.bind(this))
        .onSet((value) =>
          this.debounceSlider(
            'LedBrightness',
            () => this.setLedBrightness(value),
            () => this.ledService?.updateCharacteristic(this.platform.Characteristic.Brightness, this.getLedBrightness()),
          ),
        );
    } else if (this.ledService) {
      this.accessory.removeService(this.ledService);
    }

    this.airQualityService = this.accessory.getServiceById(this.platform.Service.AirQualitySensor, 'AirQuality');
    if (this.configDev.airQualitySensor) {
      this.airQualityService ??= this.accessory.addService(
        this.platform.Service.AirQualitySensor,
        `${this.device.name} Air Quality`,
        'AirQuality',
      );
      this.airQualityService.getCharacteristic(this.platform.Characteristic.AirQuality).onGet(this.getAirQuality.bind(this));
      this.airQualityService.getCharacteristic(this.platform.Characteristic.PM2_5Density).onGet(this.getPM2_5Density.bind(this));
      this.airQualityService.getCharacteristic(this.platform.Characteristic.PM10Density).onGet(this.getPM10Density.bind(this));
      this.airQualityService.getCharacteristic(this.platform.Characteristic.VOCDensity).onGet(this.getVOCDensity.bind(this));
    } else if (this.airQualityService) {
      this.accessory.removeService(this.airQualityService);
    }

    this.temperatureService = this.accessory.getServiceById(this.platform.Service.TemperatureSensor, 'Temperature');
    if (this.configDev.temperatureSensor) {
      this.temperatureService ??= this.accessory.addService(
        this.platform.Service.TemperatureSensor,
        `${this.device.name} Temperature`,
        'Temperature',
      );
      this.temperatureService
        .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
        .onGet(this.getCurrentTemperature.bind(this));
    } else if (this.temperatureService) {
      this.accessory.removeService(this.temperatureService);
    }

    const isOptionAvailable = (option: string, enabled: boolean, available: boolean) => {
      if (enabled && !available) {
        this.platform.log.warn(`[${this.device.name}] "${option}" is not supported for this device, ignoring.`);
        return false;
      }
      return enabled;
    };

    const hasHumidity = 'humidity' in this.device.sensorData || this.device.declaredSensors.includes('humidity');
    this.humidityService = this.accessory.getServiceById(this.platform.Service.HumiditySensor, 'Humidity');
    if (isOptionAvailable('humiditySensor', this.configDev.humiditySensor, hasHumidity)) {
      this.humidityService ??= this.accessory.addService(this.platform.Service.HumiditySensor, `${this.device.name} Humidity`, 'Humidity');
      this.humidityService
        .getCharacteristic(this.platform.Characteristic.CurrentRelativeHumidity)
        .onGet(this.getCurrentRelativeHumidity.bind(this));
    } else if (this.humidityService) {
      this.accessory.removeService(this.humidityService);
    }

    this.germShieldService = this.accessory.getServiceById(this.platform.Service.Switch, 'GermShield');
    if (isOptionAvailable('germShield', this.configDev.germShield, this.hasState('germshield'))) {
      this.germShieldService ??= this.accessory.addService(this.platform.Service.Switch, `${this.device.name} Germ Shield`, 'GermShield');
      this.germShieldService.setCharacteristic(this.platform.Characteristic.Name, `${this.device.name} Germ Shield`);
      this.germShieldService.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} Germ Shield`);
      this.germShieldService
        .getCharacteristic(this.platform.Characteristic.On)
        .onGet(this.getGermShield.bind(this))
        .onSet(this.setGermShield.bind(this));
    } else if (this.germShieldService) {
      this.accessory.removeService(this.germShieldService);
    }

    this.nightModeService = this.accessory.getServiceById(this.platform.Service.Switch, 'NightMode');
    if (isOptionAvailable('nightMode', this.configDev.nightMode, isSupported(this.modeStrategy.night, this.device.state))) {
      this.nightModeService ??= this.accessory.addService(this.platform.Service.Switch, `${this.device.name} Night Mode`, 'NightMode');
      this.nightModeService.setCharacteristic(this.platform.Characteristic.Name, `${this.device.name} Night Mode`);
      this.nightModeService.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} Night Mode`);
      this.nightModeService
        .getCharacteristic(this.platform.Characteristic.On)
        .onGet(this.getNightMode.bind(this))
        .onSet(this.setNightMode.bind(this));
    } else if (this.nightModeService) {
      this.accessory.removeService(this.nightModeService);
    }

    this.humidifierService = this.accessory.getServiceById(this.platform.Service.HumidifierDehumidifier, 'Humidifier');
    if (isOptionAvailable('humidifier', this.configDev.humidifier, isSupported(this.modeStrategy.humidifier, this.device.state))) {
      this.humidifierService ??= this.accessory.addService(
        this.platform.Service.HumidifierDehumidifier,
        `${this.device.name} Humidifier`,
        'Humidifier',
      );
      this.humidifierService.setCharacteristic(this.platform.Characteristic.Name, `${this.device.name} Humidifier`);
      this.humidifierService.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} Humidifier`);
      this.humidifierService
        .getCharacteristic(this.platform.Characteristic.Active)
        .onGet(this.getHumidifierActive.bind(this))
        .onSet(this.setHumidifierActive.bind(this));
      this.humidifierService
        .getCharacteristic(this.platform.Characteristic.CurrentHumidifierDehumidifierState)
        .onGet(this.getCurrentHumidifierState.bind(this));
      this.humidifierService
        .getCharacteristic(this.platform.Characteristic.TargetHumidifierDehumidifierState)
        .setProps({ validValues: [this.platform.Characteristic.TargetHumidifierDehumidifierState.HUMIDIFIER] })
        .onGet(() => this.platform.Characteristic.TargetHumidifierDehumidifierState.HUMIDIFIER);
      this.humidifierService
        .getCharacteristic(this.platform.Characteristic.CurrentRelativeHumidity)
        .onGet(this.getCurrentRelativeHumidity.bind(this));
      this.humidifierService
        .getCharacteristic(this.platform.Characteristic.RelativeHumidityHumidifierThreshold)
        .onGet(this.getHumidityThreshold.bind(this))
        .onSet(this.setHumidityThreshold.bind(this));
      if (this.device.state.wlevel !== undefined) {
        this.humidifierService.getCharacteristic(this.platform.Characteristic.WaterLevel).onGet(this.getWaterLevel.bind(this));
      }
    } else if (this.humidifierService) {
      this.accessory.removeService(this.humidifierService);
    }

    this.dermaSenseService = this.accessory.getServiceById(this.platform.Service.Switch, 'DermaSense');
    if (isOptionAvailable('dermaSense', this.configDev.dermaSense, isSupported(this.modeStrategy.dermaSense, this.device.state))) {
      this.dermaSenseService ??= this.accessory.addService(this.platform.Service.Switch, `${this.device.name} DermaSense`, 'DermaSense');
      this.dermaSenseService.setCharacteristic(this.platform.Characteristic.Name, `${this.device.name} DermaSense`);
      this.dermaSenseService.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} DermaSense`);
      this.dermaSenseService
        .getCharacteristic(this.platform.Characteristic.On)
        .onGet(this.getDermaSense.bind(this))
        .onSet(this.setDermaSense.bind(this));
    } else if (this.dermaSenseService) {
      this.accessory.removeService(this.dermaSenseService);
    }

    this.moodLightService = this.accessory.getServiceById(this.platform.Service.Lightbulb, 'MoodLight');
    if (isOptionAvailable('moodLight', this.configDev.moodLight, this.hasState('nlbrightness'))) {
      this.moodLightService ??= this.accessory.addService(this.platform.Service.Lightbulb, `${this.device.name} Mood Light`, 'MoodLight');
      this.moodLightService.setCharacteristic(this.platform.Characteristic.Name, `${this.device.name} Mood Light`);
      this.moodLightService.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} Mood Light`);
      this.moodLightService
        .getCharacteristic(this.platform.Characteristic.On)
        .onGet(this.getMoodLightOn.bind(this))
        .onSet(this.setMoodLightOn.bind(this));
      this.moodLightService
        .getCharacteristic(this.platform.Characteristic.Brightness)
        .onGet(this.getMoodLightBrightness.bind(this))
        .onSet((value) =>
          this.debounceSlider(
            'MoodLightBrightness',
            () => this.setMoodLightBrightness(value),
            () => this.moodLightService?.updateCharacteristic(this.platform.Characteristic.Brightness, this.getMoodLightBrightness()),
          ),
        );
    } else if (this.moodLightService) {
      this.accessory.removeService(this.moodLightService);
    }

    this.waterTankService = this.accessory.getServiceById(this.platform.Service.ContactSensor, 'WaterTank');
    const hasWaterLevel = this.hasState('wlevel') || this.hasState('wshortage');
    if (isOptionAvailable('waterTankSensor', this.configDev.waterTankSensor, hasWaterLevel)) {
      this.waterTankService ??= this.accessory.addService(
        this.platform.Service.ContactSensor,
        `${this.device.name} Water Tank`,
        'WaterTank',
      );
      this.waterTankService.setCharacteristic(this.platform.Characteristic.Name, `${this.device.name} Water Tank`);
      // ConfiguredName is not an optional characteristic of ContactSensor in HAP.
      if (!this.waterTankService.testCharacteristic(this.platform.Characteristic.ConfiguredName)) {
        this.waterTankService.addOptionalCharacteristic(this.platform.Characteristic.ConfiguredName);
      }
      this.waterTankService.setCharacteristic(this.platform.Characteristic.ConfiguredName, `${this.device.name} Water Tank`);
      this.waterTankService.getCharacteristic(this.platform.Characteristic.ContactSensorState).onGet(this.getWaterTankState.bind(this));
    } else if (this.waterTankService) {
      this.accessory.removeService(this.waterTankService);
    }

    this.device.on('stateUpdated', this.updateCharacteristics.bind(this));
  }

  updateCharacteristics(changedStates: Partial<FullBlueAirDeviceState>) {
    for (const [k, v] of Object.entries(changedStates)) {
      this.platform.log.debug(`[${this.device.name}] ${k} changed to ${v}}`);
      let updateState = false;
      let updateAirQuality = false;
      let updateHumidifier = false;
      switch (k) {
        case 'standby':
          updateState = true;
          updateHumidifier = true;
          break;
        case 'automode':
        case 'apsubmode':
        case 'nightmode':
        case 'mode':
        case 'humsubmode':
          this.updateModes();
          break;
        case 'mainmode':
        case 'hummode':
          this.updateModes();
          updateHumidifier = true;
          break;
        case 'humidity':
          this.humidityService?.updateCharacteristic(
            this.platform.Characteristic.CurrentRelativeHumidity,
            this.getCurrentRelativeHumidity(),
          );
          updateHumidifier = true;
          break;
        case 'autorh':
          updateHumidifier = true;
          break;
        case 'wlevel':
        case 'wshortage':
          this.waterTankService?.updateCharacteristic(this.platform.Characteristic.ContactSensorState, this.getWaterTankState());
          updateHumidifier = true;
          break;
        case 'nlbrightness':
          this.moodLightService?.updateCharacteristic(this.platform.Characteristic.On, this.getMoodLightOn());
          this.moodLightService?.updateCharacteristic(this.platform.Characteristic.Brightness, this.getMoodLightBrightness());
          break;
        case 'childlock':
          this.service.updateCharacteristic(this.platform.Characteristic.LockPhysicalControls, this.getLockPhysicalControls());
          break;
        case 'fanspeed':
          this.service.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getRotationSpeed());
          this.service.updateCharacteristic(this.platform.Characteristic.Active, this.getActive());
          this.service.updateCharacteristic(this.platform.Characteristic.CurrentAirPurifierState, this.getCurrentAirPurifierState());
          break;
        case 'filterusage':
          this.service.updateCharacteristic(this.platform.Characteristic.FilterChangeIndication, this.getFilterChangeIndication());
          this.service.updateCharacteristic(this.platform.Characteristic.FilterLifeLevel, this.getFilterLifeLevel());
          break;
        case 'temperature':
          this.service.updateCharacteristic(this.platform.Characteristic.CurrentTemperature, this.getCurrentTemperature());
          break;
        case 'brightness':
          this.ledService?.updateCharacteristic(this.platform.Characteristic.On, this.getLedOn());
          this.ledService?.updateCharacteristic(this.platform.Characteristic.Brightness, this.getLedBrightness());
          break;
        case 'pm2_5':
          this.airQualityService?.updateCharacteristic(this.platform.Characteristic.PM2_5Density, this.getPM2_5Density());
          updateAirQuality = true;
          break;
        case 'pm10':
          this.airQualityService?.updateCharacteristic(this.platform.Characteristic.PM10Density, this.getPM10Density());
          updateAirQuality = true;
          break;
        case 'voc':
          this.airQualityService?.updateCharacteristic(this.platform.Characteristic.VOCDensity, this.getVOCDensity());
          updateAirQuality = true;
          break;
        case 'germshield':
          this.germShieldService?.updateCharacteristic(this.platform.Characteristic.On, this.getGermShield());
          break;
      }

      if (updateState) {
        this.service.updateCharacteristic(this.platform.Characteristic.Active, this.getActive());
        this.service.updateCharacteristic(this.platform.Characteristic.CurrentAirPurifierState, this.getCurrentAirPurifierState());
        this.service.updateCharacteristic(this.platform.Characteristic.TargetAirPurifierState, this.getTargetAirPurifierState());
        this.service.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getRotationSpeed());
        this.ledService?.updateCharacteristic(this.platform.Characteristic.On, this.getLedOn());
        this.germShieldService?.updateCharacteristic(this.platform.Characteristic.On, this.getGermShield());
        this.updateModes();
      }

      if (updateHumidifier && this.humidifierService) {
        this.humidifierService.updateCharacteristic(this.platform.Characteristic.Active, this.getHumidifierActive());
        this.humidifierService.updateCharacteristic(
          this.platform.Characteristic.CurrentHumidifierDehumidifierState,
          this.getCurrentHumidifierState(),
        );
        this.humidifierService.updateCharacteristic(
          this.platform.Characteristic.CurrentRelativeHumidity,
          this.getCurrentRelativeHumidity(),
        );
        this.humidifierService.updateCharacteristic(
          this.platform.Characteristic.RelativeHumidityHumidifierThreshold,
          this.getHumidityThreshold(),
        );
        if (this.device.state.wlevel !== undefined) {
          this.humidifierService.updateCharacteristic(this.platform.Characteristic.WaterLevel, this.getWaterLevel());
        }
      }

      if (updateAirQuality) {
        this.airQualityService?.updateCharacteristic(this.platform.Characteristic.AirQuality, this.getAirQuality());
      }
    }
  }

  // HomeKit sends a write for every slider step.
  // HomeKit is told the write succeeded right away, so `sync` pushes the device state back afterwards:
  // after a failed write it moves the slider back to the value the device really has.
  private debounceSlider(key: string, write: () => Promise<unknown>, sync: () => void) {
    this.cancelSlider(key);
    this.pendingSliderWrites.set(
      key,
      setTimeout(() => {
        this.pendingSliderWrites.delete(key);
        write()
          .catch((error) => this.platform.log.error(`[${this.device.name}] Failed to set ${key}:`, error))
          .finally(sync);
      }, SLIDER_DEBOUNCE_MS),
    );
  }

  private cancelSlider(key: string) {
    clearTimeout(this.pendingSliderWrites.get(key));
    this.pendingSliderWrites.delete(key);
  }

  private updateModes() {
    this.service.updateCharacteristic(this.platform.Characteristic.TargetAirPurifierState, this.getTargetAirPurifierState());
    this.service.updateCharacteristic(this.platform.Characteristic.CurrentAirPurifierState, this.getCurrentAirPurifierState());
    this.ledService?.updateCharacteristic(this.platform.Characteristic.On, this.getLedOn());
    this.nightModeService?.updateCharacteristic(this.platform.Characteristic.On, this.getNightMode());
    this.dermaSenseService?.updateCharacteristic(this.platform.Characteristic.On, this.getDermaSense());
  }

  private hasState(attribute: string): boolean {
    return attribute in this.device.state;
  }

  // Stops at the first failed write so the device is not left with half of a preset change.
  private async applyWrites(writes: StateWrite[]): Promise<boolean> {
    for (const { attribute, value, rewriteIfUnchanged } of writes) {
      if (!(await this.device.setState(attribute, value, rewriteIfUnchanged))) {
        return false;
      }
    }
    return true;
  }

  private isPresetOn(preset?: Preset): boolean {
    return preset !== undefined && preset.isOn(this.device.state);
  }

  private async setPreset(preset: Preset | undefined, on: boolean) {
    if (!preset) {
      return;
    }
    if (on && this.device.state.standby === true && !(await this.device.setState('standby', false))) {
      return;
    }
    await this.applyWrites(preset.set(on, this.device.state));
  }

  getActive(): CharacteristicValue {
    return this.device.state.standby === false ? this.platform.Characteristic.Active.ACTIVE : this.platform.Characteristic.Active.INACTIVE;
  }

  async setActive(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting active to ${value}`);
    if (value === this.platform.Characteristic.Active.INACTIVE) {
      this.cancelSlider('RotationSpeed');
    }
    await this.device.setState('standby', value === this.platform.Characteristic.Active.INACTIVE);
  }

  getCurrentAirPurifierState(): CharacteristicValue {
    if (this.device.state.standby === false) {
      return this.isPresetOn(this.modeStrategy.auto) && this.device.state.fanspeed === 0
        ? this.platform.Characteristic.CurrentAirPurifierState.IDLE
        : this.platform.Characteristic.CurrentAirPurifierState.PURIFYING_AIR;
    }

    return this.platform.Characteristic.CurrentAirPurifierState.INACTIVE;
  }

  getTargetAirPurifierState(): CharacteristicValue {
    return this.isPresetOn(this.modeStrategy.auto)
      ? this.platform.Characteristic.TargetAirPurifierState.AUTO
      : this.platform.Characteristic.TargetAirPurifierState.MANUAL;
  }

  async setTargetAirPurifierState(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting target air purifier state to ${value}`);
    if (!isSupported(this.modeStrategy.auto, this.device.state)) {
      return;
    }
    const isAuto = value === this.platform.Characteristic.TargetAirPurifierState.AUTO;
    await this.applyWrites(this.modeStrategy.auto.set(isAuto, this.device.state));
  }

  getLockPhysicalControls(): CharacteristicValue {
    return this.device.state.childlock
      ? this.platform.Characteristic.LockPhysicalControls.CONTROL_LOCK_ENABLED
      : this.platform.Characteristic.LockPhysicalControls.CONTROL_LOCK_DISABLED;
  }

  async setLockPhysicalControls(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting lock physical controls to ${value}`);
    await this.device.setState('childlock', value === this.platform.Characteristic.LockPhysicalControls.CONTROL_LOCK_ENABLED);
  }

  getRotationSpeed(): CharacteristicValue {
    if (this.device.state.standby !== false) {
      return 0;
    }
    const fanspeed = this.device.state.fanspeed || 0;
    return Math.min(100, Math.round((fanspeed / this.maxFanSpeed) * 100));
  }

  async setRotationSpeed(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting rotation speed to ${value}`);

    const speed = value as number;
    if (speed > 0 && this.device.state.standby === true && !(await this.device.setState('standby', false))) {
      return;
    }

    if (speed > 0 && isSupported(this.modeStrategy.auto, this.device.state)) {
      if (!(await this.applyWrites(this.modeStrategy.auto.set(false, this.device.state)))) {
        return;
      }
    }

    await this.device.setState('fanspeed', Math.round((speed / 100) * this.maxFanSpeed));
  }

  getFilterChangeIndication(): CharacteristicValue {
    return this.device.state.filterusage !== undefined && this.device.state.filterusage >= this.configDev.filterChangeLevel
      ? this.platform.Characteristic.FilterChangeIndication.CHANGE_FILTER
      : this.platform.Characteristic.FilterChangeIndication.FILTER_OK;
  }

  getFilterLifeLevel(): CharacteristicValue {
    return Math.min(100, Math.max(0, 100 - (this.device.state.filterusage || 0)));
  }

  getCurrentTemperature(): CharacteristicValue {
    return this.device.sensorData.temperature || 0;
  }

  getLedOn(): CharacteristicValue {
    return this.device.state.brightness !== undefined && this.device.state.brightness > 0 && this.device.state.nightmode !== true;
  }

  async setLedOn(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting LED on to ${value}`);
    if (!value) {
      this.cancelSlider('LedBrightness');
    }
    await this.device.setLedOn(value as boolean);
  }

  getLedBrightness(): CharacteristicValue {
    return this.device.state.brightness || 0;
  }

  async setLedBrightness(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting LED brightness to ${value}`);
    await this.device.setState('brightness', value as number);
  }

  getPM2_5Density(): CharacteristicValue {
    return this.device.sensorData.pm2_5 || 0;
  }

  getPM10Density(): CharacteristicValue {
    return this.device.sensorData.pm10 || 0;
  }

  getVOCDensity(): CharacteristicValue {
    return this.device.sensorData.voc || 0;
  }

  getAirQuality(): CharacteristicValue {
    if (this.device.sensorData.aqi === undefined) {
      return this.platform.Characteristic.AirQuality.UNKNOWN;
    }

    if (this.device.sensorData.aqi <= 50) {
      return this.platform.Characteristic.AirQuality.EXCELLENT;
    } else if (this.device.sensorData.aqi <= 100) {
      return this.platform.Characteristic.AirQuality.GOOD;
    } else if (this.device.sensorData.aqi <= 150) {
      return this.platform.Characteristic.AirQuality.FAIR;
    } else if (this.device.sensorData.aqi <= 200) {
      return this.platform.Characteristic.AirQuality.INFERIOR;
    } else {
      return this.platform.Characteristic.AirQuality.POOR;
    }
  }

  getGermShield(): CharacteristicValue {
    return this.device.state.germshield === true;
  }

  async setGermShield(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting germ shield to ${value}`);
    await this.device.setState('germshield', value as boolean);
  }

  getNightMode(): CharacteristicValue {
    return this.isPresetOn(this.modeStrategy.night);
  }

  async setNightMode(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting night mode to ${value}`);
    await this.setPreset(this.modeStrategy.night, value as boolean);
  }

  getDermaSense(): CharacteristicValue {
    return this.isPresetOn(this.modeStrategy.dermaSense);
  }

  async setDermaSense(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting DermaSense to ${value}`);
    await this.setPreset(this.modeStrategy.dermaSense, value as boolean);
  }

  getHumidifierActive(): CharacteristicValue {
    return this.device.state.standby === false && this.isPresetOn(this.modeStrategy.humidifier)
      ? this.platform.Characteristic.Active.ACTIVE
      : this.platform.Characteristic.Active.INACTIVE;
  }

  async setHumidifierActive(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting humidifier active to ${value}`);
    await this.setPreset(this.modeStrategy.humidifier, value === this.platform.Characteristic.Active.ACTIVE);
  }

  getCurrentHumidifierState(): CharacteristicValue {
    const states = this.platform.Characteristic.CurrentHumidifierDehumidifierState;
    if (this.getHumidifierActive() !== this.platform.Characteristic.Active.ACTIVE) {
      return states.INACTIVE;
    }
    const { humidity } = this.device.sensorData;
    const { autorh } = this.device.state;
    if (this.isWaterTankEmpty() || (humidity !== undefined && autorh !== undefined && humidity >= autorh)) {
      return states.IDLE;
    }
    return states.HUMIDIFYING;
  }

  getCurrentRelativeHumidity(): CharacteristicValue {
    return Math.min(100, Math.max(0, this.device.sensorData.humidity || 0));
  }

  getHumidityThreshold(): CharacteristicValue {
    return Math.min(100, Math.max(0, this.device.state.autorh || 0));
  }

  async setHumidityThreshold(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting target humidity to ${value}`);
    await this.device.setState('autorh', Math.round(value as number));
  }

  getWaterLevel(): CharacteristicValue {
    return Math.min(100, Math.max(0, this.device.state.wlevel || 0));
  }

  private isWaterTankEmpty(): boolean {
    return this.device.state.wlevel === 0 || this.device.state.wshortage === true;
  }

  getWaterTankState(): CharacteristicValue {
    return this.isWaterTankEmpty()
      ? this.platform.Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
      : this.platform.Characteristic.ContactSensorState.CONTACT_DETECTED;
  }

  getMoodLightOn(): CharacteristicValue {
    return (this.device.state.nlbrightness || 0) > 0;
  }

  async setMoodLightOn(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting mood light on to ${value}`);
    const current = this.device.state.nlbrightness || 0;
    if (!value) {
      this.cancelSlider('MoodLightBrightness');
      if (current > 0) {
        this.lastMoodBrightness = current;
      }
    }
    await this.device.setState('nlbrightness', value ? this.lastMoodBrightness : 0);
  }

  getMoodLightBrightness(): CharacteristicValue {
    return Math.min(100, Math.round(((this.device.state.nlbrightness || 0) / this.maxMoodBrightness) * 100));
  }

  async setMoodLightBrightness(value: CharacteristicValue) {
    this.platform.log.debug(`[${this.device.name}] Setting mood light brightness to ${value}`);
    const percent = value as number;
    const level = moodLevelFromPercent(percent, this.maxMoodBrightness);
    if (level > 0) {
      this.lastMoodBrightness = level;
    }
    await this.device.setState('nlbrightness', level);
  }
}
