import { BlueAirDeviceState } from '../api/BlueAirAwsApi';
import { BlueAirDeviceType } from './BlueAirDeviceType';

export type StateWrite = {
  attribute: string;
  value: number | boolean;
  // Write even when the cached state already holds the value, because an earlier write in the same
  // batch may have changed it on the device.
  force?: boolean;
};

export interface Preset {
  // State fields the device must report for this preset to be offered.
  requires: string[];
  isOn(state: BlueAirDeviceState): boolean;
  // Ordered writes that switch the preset on or off.
  set(on: boolean, state: BlueAirDeviceState): StateWrite[];
}

export interface ModeStrategy {
  // Switching auto off selects manual fan mode.
  auto: Preset;
  night?: Preset;
  dermaSense?: Preset;
  humidifier?: Preset;
}

export function isSupported(preset: Preset | undefined, state: BlueAirDeviceState): preset is Preset {
  return preset !== undefined && preset.requires.every((attribute) => attribute in state);
}

const flag = (attribute: string): Preset => ({
  requires: [attribute],
  isOn: (state) => state[attribute] === true,
  set: (on) => [{ attribute, value: on }],
});

// A preset that is one value of a mode field. Switching it off falls back to `manual` only when it is active.
const modeValue = (attribute: string, value: number, manual: number): Preset => ({
  requires: [attribute],
  isOn: (state) => state[attribute] === value,
  set: (on, state) => {
    if (on) {
      return [{ attribute, value }];
    }
    return state[attribute] === value ? [{ attribute, value: manual }] : [];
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
    requires: ['apsubmode'],
    isOn: (state) => state.apsubmode === 2,
    set: (on) => [{ attribute: 'apsubmode', value: on ? 2 : 1 }],
  },
  night: flag('nightmode'),
};

// Preset values shared by the 2-in-1 `mode` field and the 2-in-1 Pro `humsubmode` field.
export const COMBO_MODE = {
  MANUAL: 1,
  AUTO: 2,
  NIGHT: 3,
  ECO: 4,
  DERMASENSE: 5,
} as const;

// 2-in-1 Purify + Humidify (DH3i): presets on `mode`, humidification on `hummode`.
// https://github.com/dahlb/blueair_api device_aws.py (combo_mode).
const combo2in1Strategy: ModeStrategy = {
  auto: {
    requires: ['mode'],
    isOn: (state) => state.mode === COMBO_MODE.AUTO,
    set: (on) => [{ attribute: 'mode', value: on ? COMBO_MODE.AUTO : COMBO_MODE.MANUAL }],
  },
  night: modeValue('mode', COMBO_MODE.NIGHT, COMBO_MODE.MANUAL),
  dermaSense: modeValue('mode', COMBO_MODE.DERMASENSE, COMBO_MODE.MANUAL),
  humidifier: flag('hummode'),
};

// 2-in-1 Pro: `mainmode` 0 turns humidification off, leaving purify-only fan mode.
// While humidifying, `humsubmode` holds the preset. Mapping from a tester's debug log (issue #52).
// The non-zero `mainmode` value is from blueair_api's 2-in-1 Pro fixture (tests/device_info/two_in_one.json).
const PRO_MAINMODE_PURIFY = 0;
const PRO_MAINMODE_HUMIDIFY = 5;

const isProHumidifying = (state: BlueAirDeviceState) => state.mainmode !== undefined && state.mainmode !== PRO_MAINMODE_PURIFY;

// Humidification must be on for every Pro preset except fan mode.
const proPreset = (value: number): Preset => ({
  requires: ['mainmode', 'humsubmode'],
  isOn: (state) => isProHumidifying(state) && state.humsubmode === value,
  set: (on, state) => {
    if (on) {
      if (isProHumidifying(state)) {
        return [{ attribute: 'humsubmode', value }];
      }
      return [
        { attribute: 'mainmode', value: PRO_MAINMODE_HUMIDIFY },
        { attribute: 'humsubmode', value, force: true },
      ];
    }
    return isProHumidifying(state) && state.humsubmode === value ? [{ attribute: 'humsubmode', value: COMBO_MODE.MANUAL }] : [];
  },
});

const proAuto = proPreset(COMBO_MODE.AUTO);

const combo2in1ProStrategy: ModeStrategy = {
  auto: {
    ...proAuto,
    // Manual fan speed only applies in fan mode, so leave any humidifying preset, not just auto.
    set: (on, state) => {
      if (on) {
        return proAuto.set(true, state);
      }
      return isProHumidifying(state) ? [{ attribute: 'humsubmode', value: COMBO_MODE.MANUAL }] : [];
    },
  },
  night: proPreset(COMBO_MODE.NIGHT),
  dermaSense: proPreset(COMBO_MODE.DERMASENSE),
  humidifier: {
    requires: ['mainmode'],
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
