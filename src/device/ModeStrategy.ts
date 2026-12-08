import { BlueAirDeviceState } from '../api/BlueAirAwsApi.js';
import { BlueAirDeviceType } from './BlueAirDeviceType.js';

export type StateWrite = {
  attribute: string;
  value: number | boolean;
  rewriteIfUnchanged?: boolean;
};

export interface Preset {
  requiredStateFields: string[];
  isOn(state: BlueAirDeviceState): boolean;
  set(on: boolean, state: BlueAirDeviceState): StateWrite[];
}

export interface ModeStrategy {
  auto: Preset;
  night?: Preset;
  dermaSense?: Preset;
  humidifier?: Preset;
}

export function isSupported(preset: Preset | undefined, state: BlueAirDeviceState): preset is Preset {
  return preset !== undefined && preset.requiredStateFields.every((attribute) => attribute in state);
}

const flag = (attribute: string): Preset => ({
  requiredStateFields: [attribute],
  isOn: (state) => state[attribute] === true,
  set: (on) => [{ attribute, value: on }],
});

const modeValue = (attribute: string, value: number, fallbackValue: number): Preset => ({
  requiredStateFields: [attribute],
  isOn: (state) => state[attribute] === value,
  set: (on, state) => {
    if (on) {
      return [{ attribute, value }];
    }
    return state[attribute] === value ? [{ attribute, value: fallbackValue }] : [];
  },
});

const defaultStrategy: ModeStrategy = {
  auto: flag('automode'),
  night: flag('nightmode'),
};

// Blue Signature devices don't expose `automode` at all; preset switching is
// done exclusively through `apsubmode` (1=manual_fan, 2=auto, 3=night, 4=eco).
// https://github.com/dahlb/ha_blueair issues #348/#261 (Signature owners' debug logs).
const blueSignatureStrategy: ModeStrategy = {
  auto: {
    requiredStateFields: ['apsubmode'],
    isOn: (state) => state.apsubmode === 2,
    set: (on) => [{ attribute: 'apsubmode', value: on ? 2 : 1 }],
  },
  night: flag('nightmode'),
};

export const PRESET_VALUE = {
  MANUAL: 1,
  AUTO: 2,
  NIGHT: 3,
  ECO: 4,
  DERMASENSE: 5,
} as const;

const combo2in1Strategy: ModeStrategy = {
  auto: {
    requiredStateFields: ['mode'],
    isOn: (state) => state.mode === PRESET_VALUE.AUTO,
    set: (on) => [{ attribute: 'mode', value: on ? PRESET_VALUE.AUTO : PRESET_VALUE.MANUAL }],
  },
  night: modeValue('mode', PRESET_VALUE.NIGHT, PRESET_VALUE.MANUAL),
  dermaSense: modeValue('mode', PRESET_VALUE.DERMASENSE, PRESET_VALUE.MANUAL),
  humidifier: flag('hummode'),
};

// 2-in-1 Pro: `mainmode` 0 turns humidification off, leaving purify-only fan mode.
// While humidifying, `humsubmode` holds the preset.
// The non-zero `mainmode` value is from blueair_api's 2-in-1 Pro fixture and was confirmed on a 2-in-1 Pro (SKU 113825).
const PRO_MAINMODE_PURIFY = 0;
const PRO_MAINMODE_HUMIDIFY = 5;

const isProHumidifying = (state: BlueAirDeviceState) => state.mainmode !== undefined && state.mainmode !== PRO_MAINMODE_PURIFY;

const proPreset = (value: number): Preset => ({
  requiredStateFields: ['mainmode', 'humsubmode'],
  isOn: (state) => isProHumidifying(state) && state.humsubmode === value,
  set: (on, state) => {
    if (on) {
      if (isProHumidifying(state)) {
        return [{ attribute: 'humsubmode', value }];
      }
      return [
        { attribute: 'mainmode', value: PRO_MAINMODE_HUMIDIFY },
        { attribute: 'humsubmode', value, rewriteIfUnchanged: true },
      ];
    }
    return isProHumidifying(state) && state.humsubmode === value ? [{ attribute: 'humsubmode', value: PRESET_VALUE.MANUAL }] : [];
  },
});

const proAuto = proPreset(PRESET_VALUE.AUTO);

const leaveHumidifyingPreset = (state: BlueAirDeviceState): StateWrite[] =>
  isProHumidifying(state) ? [{ attribute: 'humsubmode', value: PRESET_VALUE.MANUAL }] : [];

const combo2in1ProStrategy: ModeStrategy = {
  auto: {
    ...proAuto,
    set: (on, state) => (on ? proAuto.set(true, state) : leaveHumidifyingPreset(state)),
  },
  night: proPreset(PRESET_VALUE.NIGHT),
  dermaSense: proPreset(PRESET_VALUE.DERMASENSE),
  humidifier: {
    requiredStateFields: ['mainmode'],
    isOn: isProHumidifying,
    set: (on) => [{ attribute: 'mainmode', value: on ? PRO_MAINMODE_HUMIDIFY : PRO_MAINMODE_PURIFY }],
  },
};

const MODE_STRATEGIES: Partial<Record<BlueAirDeviceType, ModeStrategy>> = {
  [BlueAirDeviceType.BLUE_SIGNATURE]: blueSignatureStrategy,
  [BlueAirDeviceType.COMBO_2IN1]: combo2in1Strategy,
  [BlueAirDeviceType.COMBO_2IN1_PRO]: combo2in1ProStrategy,
};

export function getModeStrategy(deviceType: BlueAirDeviceType): ModeStrategy {
  return MODE_STRATEGIES[deviceType] ?? defaultStrategy;
}
