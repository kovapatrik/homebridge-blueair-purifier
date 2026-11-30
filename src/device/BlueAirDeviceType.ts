export enum BlueAirDeviceType {
  BLUE_PURE = 'Blue Pure',
  BLUE_SIGNATURE = 'Blue Signature',
  COMBO_2IN1 = '2-in-1 Purify + Humidify',
  COMBO_2IN1_PRO = '2-in-1 Pro Purify + Humidify',
  UNKNOWN = 'Unknown',
}

const BLUE_PURE_SKUS = [
  '109556',
  '110059',
  '110035',
  '980034',
  '980035',
  '115334',
  '115335',
  '109538',
  '110033',
  '110092',
  '110829',
  '980032',
  '109539',
  '110034',
  '110327',
  '110058',
  '113625',
  '980033',
  '109554',
  '110031',
  '110057',
  '115694',
  '111582',
  '111583',
  '112637',
  '111178',
  '111186',
  '111187',
  '111188',
  '114841',
  '114879',
  '980030',
  '980031',
  '110161',
  '110172',
  '110178',
  '110079',
  '110085',
  '110157',
  '109583',
  '110162',
  '115711',
  '110086',
  '110080',
  '110158',
  '110163',
  '110173',
  '110179',
  '110088',
  '110081',
  '110159',
  '109609',
  '114844',
  '111905',
  '110175',
  '114114',
  '110596',
  '110899',
  '109886',
  '109596',
  '115650',
  '115651',
  '115917',
  '116087',
];

const BLUE_SIGNATURE_SKUS = [
  '112921',
  '113079',
  '113899',
  '113900',
  '113440',
  '112931',
  '112933',
  '113774',
  '113981',
  '113439',
  '112932',
  '112934',
  '113769',
  '113982',
  '112927',
  '112929',
  '112928',
  '112930',
  '112935',
  '112936',
  '113988',
  '113994',
  '113853',
  '113857',
  '113861',
  '113865',
  '114461',
  '114467',
  '114469',
  '114645',
  '113849',
  '113855',
  '113859',
  '113863',
  '114460',
  '114466',
  '114468',
  '114644',
  '114966',
  '114883',
  '115918',
  '114950',
  '114952',
  '114954',
  '114956',
  '114958',
  '114960',
  '114962',
  '114964',
  '114949',
  '114951',
  '114953',
  '114955',
  '114957',
  '114959',
  '114961',
  '114963',
  '115830',
  '115426',
  '115427',
  '115478',
  '115479',
  '116025',
  '116026',
  '116035',
  '116036',
  '116125',
  '116126',
  '116227',
  '116228',
  '116229',
  '116299',
  '116492',
  '116493',
  '116494',
  '116495',
  '116496',
  '116497',
  '980048',
];

// SKU lists match `device_sku_mapping` in the Blueair Android app 5.0.0 (res/raw/sku_configurations.json).
// 2-in-1 Purify + Humidify (DH3i, hw='s_cmb2in1'): presets on `mode`, humidification on `hummode`.
// App groups combo2in1_dh3i, combo2in1_dh3i_us, combo2in1_pcba.
const COMBO_2IN1_SKUS = ['111810', '112663', '112956', '111811', '980044', '116321', '111847', '116543', '980043'];

// Air Purifier + Humidifier 2-in-1 Pro (hw='cmb2in1_ii'): a different schema with no `mode` or
// `hummode`; presets live on `mainmode` / `apsubmode` / `humsubmode`, whose values are not yet mapped.
// App groups cmb2in120, cmb2in120_us, cmb2in120_cn, cmb2in120_pcba.
const COMBO_2IN1_PRO_SKUS = ['113826', '113827', '116491', '113825', '980046', '114614', '113834', '116479', '980045'];

// Highest raw `fanspeed` value per device type. Devices not listed use 0-100.
// Combo devices run on a 0-91 scale (gears 11/37/64/91).
const MAX_FAN_SPEED: Partial<Record<BlueAirDeviceType, number>> = {
  [BlueAirDeviceType.COMBO_2IN1]: 91,
  [BlueAirDeviceType.COMBO_2IN1_PRO]: 91,
};

export function getMaxFanSpeed(deviceType: BlueAirDeviceType): number {
  return MAX_FAN_SPEED[deviceType] ?? 100;
}

// Highest raw `nlbrightness` value per device type. Devices not listed use 0-100.
// The 2-in-1 Pro mood light has three steps (warm, normal, bright) plus off.
const MAX_MOOD_BRIGHTNESS: Partial<Record<BlueAirDeviceType, number>> = {
  [BlueAirDeviceType.COMBO_2IN1_PRO]: 3,
};

export function getMaxMoodBrightness(deviceType: BlueAirDeviceType): number {
  return MAX_MOOD_BRIGHTNESS[deviceType] ?? 100;
}

export function getDeviceType(sku: string, state: Record<string, unknown> = {}): BlueAirDeviceType {
  if (BLUE_PURE_SKUS.includes(sku)) {
    return BlueAirDeviceType.BLUE_PURE;
  }
  if (BLUE_SIGNATURE_SKUS.includes(sku)) {
    return BlueAirDeviceType.BLUE_SIGNATURE;
  }
  if (COMBO_2IN1_SKUS.includes(sku)) {
    return BlueAirDeviceType.COMBO_2IN1;
  }
  if (COMBO_2IN1_PRO_SKUS.includes(sku)) {
    return BlueAirDeviceType.COMBO_2IN1_PRO;
  }
  // Unlisted regional SKUs: recognise combos by the fields their schema exposes.
  if ('hummode' in state && 'mode' in state) {
    return BlueAirDeviceType.COMBO_2IN1;
  }
  if ('humsubmode' in state && 'mainmode' in state) {
    return BlueAirDeviceType.COMBO_2IN1_PRO;
  }
  return BlueAirDeviceType.UNKNOWN;
}
