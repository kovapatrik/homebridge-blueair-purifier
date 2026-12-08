import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hap from '@homebridge/hap-nodejs';
import { AirPurifierAccessory } from '../dist/accessory/AirPurifierAccessory.js';
import { BlueAirDevice } from '../dist/device/BlueAirDevice.js';
import { BlueAirDeviceType, getDeviceType, getMaxFanSpeed, getMaxMoodBrightness } from '../dist/device/BlueAirDeviceType.js';
import { getModeStrategy, PRESET_VALUE } from '../dist/device/ModeStrategy.js';

const PRO = BlueAirDeviceType.COMBO_2IN1_PRO;
const PRO_PURIFY = 0;
const PRO_HUMIDIFY = 5;

const flush = () => new Promise((resolve) => setImmediate(resolve));

function testLog() {
  const warnings = [];
  const errors = [];
  return {
    warnings,
    errors,
    debug() {},
    info() {},
    warn: (message) => warnings.push(message),
    error: (...args) => errors.push(args.join(' ')),
  };
}

// A real BlueAirDevice whose cloud writes are recorded and answered at once.
function fakeDevice(state, { sensorData = {}, declaredSensors, failing = [] } = {}) {
  const device = new BlueAirDevice({ id: 'id', name: 'Test purifier', sku: 'x', state: { ...state }, sensorData, declaredSensors });
  const writes = [];
  device.on('setState', ({ attribute, value, requestId }) => {
    writes.push([attribute, value]);
    device.emit('setStateDone', requestId, !failing.includes(attribute));
  });
  return { device, writes };
}

function fixture(state, type = BlueAirDeviceType.BLUE_SIGNATURE, options = {}) {
  const { device, writes } = fakeDevice(state, options);
  const adapter = Object.create(AirPurifierAccessory.prototype);
  adapter.modeStrategy = getModeStrategy(type);
  adapter.maxFanSpeed = getMaxFanSpeed(type);
  adapter.maxMoodBrightness = getMaxMoodBrightness(type);
  adapter.lastMoodBrightness = adapter.maxMoodBrightness;
  adapter.pendingSliderWrites = new Map();
  adapter.platform = { log: testLog(), Characteristic: hap.Characteristic };
  adapter.device = device;
  return { adapter, writes, log: adapter.platform.log };
}

const { TargetAirPurifierState, Active, ContactSensorState, CurrentHumidifierDehumidifierState } = hap.Characteristic;

test('Signature explicit Manual uses preset 1 and Auto uses preset 2', async () => {
  const { adapter, writes } = fixture({ apsubmode: 2 });
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.MANUAL);
  assert.equal(adapter.getTargetAirPurifierState(), TargetAirPurifierState.MANUAL);
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.AUTO);
  assert.equal(adapter.getTargetAirPurifierState(), TargetAirPurifierState.AUTO);
  assert.deepEqual(writes, [
    ['apsubmode', 1],
    ['apsubmode', 2],
  ]);
});

for (const preset of [2, 3, 4]) {
  test(`Signature speed change exits preset ${preset} using Manual preset 1`, async () => {
    const { adapter, writes } = fixture({ standby: false, apsubmode: preset, fanspeed: 11 });
    await adapter.setRotationSpeed(33);
    assert.deepEqual(writes, [
      ['apsubmode', 1],
      ['fanspeed', 33],
    ]);
  });
}

test('Manual speed adjustment avoids redundant preset write', async () => {
  const { adapter, writes } = fixture({ standby: false, apsubmode: 1, fanspeed: 11 });
  await adapter.setRotationSpeed(33);
  assert.deepEqual(writes, [['fanspeed', 33]]);
});

test('standby speed change wakes before changing mode and speed', async () => {
  const { adapter, writes } = fixture({ standby: true, apsubmode: 2, fanspeed: 11 });
  await adapter.setRotationSpeed(33);
  assert.deepEqual(writes, [
    ['standby', false],
    ['apsubmode', 1],
    ['fanspeed', 33],
  ]);
});

test('zero speed does not wake device or switch preset', async () => {
  const { adapter, writes } = fixture({ standby: true, apsubmode: 2, fanspeed: 11 });
  await adapter.setRotationSpeed(0);
  assert.deepEqual(writes, [['fanspeed', 0]]);
});

test('Blue Pure keeps the boolean automode command', async () => {
  const { adapter, writes } = fixture({ standby: false, automode: true, fanspeed: 11 }, BlueAirDeviceType.BLUE_PURE);
  await adapter.setRotationSpeed(33);
  assert.deepEqual(writes, [
    ['automode', false],
    ['fanspeed', 33],
  ]);
});

test('device without a mode attribute can still change speed', async () => {
  const { adapter, writes } = fixture({ standby: false, fanspeed: 11 }, BlueAirDeviceType.UNKNOWN);
  await adapter.setRotationSpeed(33);
  assert.deepEqual(writes, [['fanspeed', 33]]);
});

test('device without a mode attribute ignores a request for Auto', async () => {
  const { adapter, writes } = fixture({ standby: false, fanspeed: 11 }, BlueAirDeviceType.UNKNOWN);
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.AUTO);
  assert.deepEqual(writes, []);
});

test('2-in-1 and 2-in-1 Pro are detected as separate device types', () => {
  assert.equal(getDeviceType('111811'), BlueAirDeviceType.COMBO_2IN1);
  assert.equal(getDeviceType('113825'), BlueAirDeviceType.COMBO_2IN1_PRO);
  assert.equal(getDeviceType('999999', { mode: 2, hummode: true }), BlueAirDeviceType.COMBO_2IN1);
  assert.equal(getDeviceType('999999', { mainmode: 5, humsubmode: 3 }), BlueAirDeviceType.COMBO_2IN1_PRO);
  assert.equal(getDeviceType('999999', { automode: true }), BlueAirDeviceType.UNKNOWN);
});

test('2-in-1 Pro speed change leaves a humidifying preset and scales to 0-91', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: PRO_HUMIDIFY, humsubmode: PRESET_VALUE.NIGHT, fanspeed: 50 }, PRO);
  assert.equal(adapter.getNightMode(), true);
  assert.equal(adapter.getRotationSpeed(), 55);
  await adapter.setRotationSpeed(100);
  assert.deepEqual(writes, [
    ['humsubmode', PRESET_VALUE.MANUAL],
    ['fanspeed', 91],
  ]);
  assert.equal(adapter.getNightMode(), false);
});

test('2-in-1 Pro speed change in purify-only mode writes only the fan speed', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: PRO_PURIFY, humsubmode: PRESET_VALUE.AUTO, fanspeed: 11 }, PRO);
  assert.equal(adapter.getTargetAirPurifierState(), TargetAirPurifierState.MANUAL);
  await adapter.setRotationSpeed(70);
  assert.deepEqual(writes, [['fanspeed', 64]]);
});

test('2-in-1 Pro Auto turns humidification on and rewrites an unchanged preset', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: PRO_PURIFY, humsubmode: PRESET_VALUE.AUTO }, PRO);
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.AUTO);
  assert.equal(adapter.getTargetAirPurifierState(), TargetAirPurifierState.AUTO);
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.MANUAL);
  assert.deepEqual(writes, [
    ['mainmode', PRO_HUMIDIFY],
    ['humsubmode', PRESET_VALUE.AUTO],
    ['humsubmode', PRESET_VALUE.MANUAL],
  ]);
});

test('2-in-1 Pro preset change stops when turning humidification on fails', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: PRO_PURIFY, humsubmode: PRESET_VALUE.MANUAL }, PRO, {
    failing: ['mainmode'],
  });
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.AUTO);
  assert.deepEqual(writes, [['mainmode', PRO_HUMIDIFY]]);
  assert.equal(adapter.device.state.mainmode, PRO_PURIFY);
});

test('2-in-1 Pro night mode and DermaSense switch humsubmode', async () => {
  const { adapter, writes } = fixture({ standby: true, mainmode: PRO_HUMIDIFY, humsubmode: PRESET_VALUE.MANUAL }, PRO);
  await adapter.setNightMode(true);
  await adapter.setDermaSense(true);
  assert.equal(adapter.getNightMode(), false);
  assert.equal(adapter.getDermaSense(), true);
  await adapter.setNightMode(false);
  await adapter.setDermaSense(false);
  assert.deepEqual(writes, [
    ['standby', false],
    ['humsubmode', PRESET_VALUE.NIGHT],
    ['humsubmode', PRESET_VALUE.DERMASENSE],
    ['humsubmode', PRESET_VALUE.MANUAL],
  ]);
});

test('2-in-1 Pro humidifier switch toggles mainmode', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: PRO_HUMIDIFY, humsubmode: PRESET_VALUE.AUTO }, PRO);
  assert.equal(adapter.getHumidifierActive(), Active.ACTIVE);
  await adapter.setHumidifierActive(Active.INACTIVE);
  assert.equal(adapter.getHumidifierActive(), Active.INACTIVE);
  assert.equal(adapter.getTargetAirPurifierState(), TargetAirPurifierState.MANUAL);
  await adapter.setHumidifierActive(Active.ACTIVE);
  assert.deepEqual(writes, [
    ['mainmode', PRO_PURIFY],
    ['mainmode', PRO_HUMIDIFY],
  ]);
});

test('2-in-1 Pro mood light maps HomeKit brightness to three steps', async () => {
  const { adapter, writes } = fixture({ nlbrightness: 0 }, PRO);
  await adapter.setMoodLightBrightness(100);
  assert.equal(adapter.getMoodLightBrightness(), 100);
  await adapter.setMoodLightBrightness(5);
  assert.equal(adapter.getMoodLightBrightness(), 33);
  await adapter.setMoodLightOn(false);
  await adapter.setMoodLightOn(true);
  assert.deepEqual(writes, [
    ['nlbrightness', 3],
    ['nlbrightness', 1],
    ['nlbrightness', 0],
    ['nlbrightness', 1],
  ]);
});

test('mood light brightness 0 turns the light off and keeps the last level', async () => {
  const { adapter, writes } = fixture({ nlbrightness: 2 }, PRO);
  adapter.lastMoodBrightness = 2;
  await adapter.setMoodLightBrightness(0);
  assert.equal(adapter.lastMoodBrightness, 2);
  assert.deepEqual(writes, [['nlbrightness', 0]]);
});

test('mood light brightness above the device range is capped at 100%', () => {
  const { adapter } = fixture({ nlbrightness: 4 }, PRO);
  assert.equal(adapter.getMoodLightBrightness(), 100);
});

test('water tank sensor opens when the tank is empty', () => {
  const { adapter } = fixture({ wlevel: 0 }, PRO);
  assert.equal(adapter.getWaterTankState(), ContactSensorState.CONTACT_NOT_DETECTED);
  adapter.device.state.wlevel = 25;
  assert.equal(adapter.getWaterTankState(), ContactSensorState.CONTACT_DETECTED);
});

test('water tank sensor also reads a water shortage flag', () => {
  const { adapter } = fixture({ wshortage: true }, BlueAirDeviceType.COMBO_2IN1);
  assert.equal(adapter.getWaterTankState(), ContactSensorState.CONTACT_NOT_DETECTED);
});

test('humidifier is idle when the tank is empty or the target humidity is reached', () => {
  const state = { standby: false, mainmode: PRO_HUMIDIFY, humsubmode: PRESET_VALUE.AUTO, autorh: 60, wlevel: 50 };
  const { adapter } = fixture(state, PRO, { sensorData: { humidity: 40 } });
  assert.equal(adapter.getCurrentHumidifierState(), CurrentHumidifierDehumidifierState.HUMIDIFYING);
  adapter.device.sensorData.humidity = 60;
  assert.equal(adapter.getCurrentHumidifierState(), CurrentHumidifierDehumidifierState.IDLE);
  adapter.device.sensorData.humidity = 40;
  adapter.device.state.wlevel = 0;
  assert.equal(adapter.getCurrentHumidifierState(), CurrentHumidifierDehumidifierState.IDLE);
});

test('combo Auto/Manual uses the mode field', async () => {
  const { adapter, writes } = fixture({ standby: false, mode: 1, fanspeed: 37 }, BlueAirDeviceType.COMBO_2IN1);
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.AUTO);
  assert.equal(adapter.getTargetAirPurifierState(), TargetAirPurifierState.AUTO);
  await adapter.setTargetAirPurifierState(TargetAirPurifierState.MANUAL);
  assert.equal(adapter.getTargetAirPurifierState(), TargetAirPurifierState.MANUAL);
  assert.deepEqual(writes, [
    ['mode', 2],
    ['mode', 1],
  ]);
});

test('combo speed change leaves auto and scales to the 0-91 range', async () => {
  const { adapter, writes } = fixture({ standby: false, mode: 2, fanspeed: 37 }, BlueAirDeviceType.COMBO_2IN1);
  await adapter.setRotationSpeed(100);
  assert.deepEqual(writes, [
    ['mode', 1],
    ['fanspeed', 91],
  ]);
  assert.equal(adapter.getRotationSpeed(), 100);
});

test('combo night mode and DermaSense switch the mode field', async () => {
  const { adapter, writes } = fixture({ standby: true, mode: 2 }, BlueAirDeviceType.COMBO_2IN1);
  await adapter.setNightMode(true);
  assert.equal(adapter.getNightMode(), true);
  await adapter.setDermaSense(true);
  assert.equal(adapter.getNightMode(), false);
  assert.equal(adapter.getDermaSense(), true);
  await adapter.setNightMode(false);
  await adapter.setDermaSense(false);
  assert.deepEqual(writes, [
    ['standby', false],
    ['mode', 3],
    ['mode', 5],
    ['mode', 1],
  ]);
});

test('AQI is calculated from the incoming readings, not the previous poll', async () => {
  const { device } = fakeDevice({}, { sensorData: { pm2_5: 0 } });
  assert.equal(device.sensorData.aqi, 0);
  await device.updateState({ id: 'id', name: 'x', sku: 'x', state: {}, sensorData: { pm2_5: 55.5 } });
  assert.equal(device.sensorData.aqi, 151);
});

test('AQI is not re-sent when new readings give the same value', async () => {
  const { device } = fakeDevice({}, { sensorData: { pm2_5: 1 } });
  const updates = [];
  device.on('stateUpdated', (changes) => updates.push(changes));
  await device.updateState({ id: 'id', name: 'x', sku: 'x', state: {}, sensorData: { pm2_5: 1.1 } });
  assert.deepEqual(updates, [{ pm2_5: 1.1 }]);
});

test('setState resolves when the write result arrives synchronously', async () => {
  const { device } = fakeDevice({ brightness: 0 });
  const pending = device.setState('brightness', 50);
  const result = await Promise.race([
    pending.then(() => 'resolved'),
    flush()
      .then(flush)
      .then(() => 'hung'),
  ]);
  assert.equal(result, 'resolved');
  assert.equal(device.state.brightness, 50);
});

test('setState keeps the old state when the cloud write fails', async () => {
  const { device } = fakeDevice({ brightness: 0 }, { failing: ['brightness'] });
  assert.equal(await device.setState('brightness', 50), false);
  assert.equal(device.state.brightness, 0);
});

test('setState skips a write that an earlier queued write already made', async () => {
  const { device, writes } = fakeDevice({ brightness: 0 });
  await Promise.all([device.setState('brightness', 50), device.setState('brightness', 50)]);
  assert.deepEqual(writes, [['brightness', 50]]);
});

test('setState ignores results for other requests and gives up after the timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const log = testLog();
  const device = new BlueAirDevice({ id: 'id', name: 'Test purifier', sku: 'x', state: { brightness: 0 }, sensorData: {} }, log);
  device.on('setState', ({ requestId }) => device.emit('setStateDone', requestId + 1, true));
  const pending = device.setState('brightness', 50);
  await flush();
  t.mock.timers.tick(180 * 1000);
  assert.equal(await pending, false);
  assert.equal(device.state.brightness, 0);
  assert.equal(log.warnings.length, 1);
});

test('slider writes only send the last value', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { adapter, writes, log } = fixture({ nlbrightness: 0, fanspeed: 0, standby: false }, PRO);
  for (const percent of [10, 40, 70, 100]) {
    adapter.debounceSlider(
      'MoodLightBrightness',
      () => adapter.setMoodLightBrightness(percent),
      () => {},
    );
  }
  adapter.debounceSlider(
    'RotationSpeed',
    () => adapter.setRotationSpeed(100),
    () => {},
  );
  t.mock.timers.tick(500);
  await flush();
  assert.deepEqual(writes, [
    ['nlbrightness', 3],
    ['fanspeed', 91],
  ]);
  assert.deepEqual(log.errors, []);
});

test('a failed slider write is logged and HomeKit is resynced', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { adapter, log } = fixture({ nlbrightness: 0 }, PRO);
  let synced = 0;
  adapter.debounceSlider(
    'MoodLightBrightness',
    () => Promise.reject(new Error('boom')),
    () => synced++,
  );
  t.mock.timers.tick(500);
  await flush();
  assert.equal(log.errors.length, 1);
  assert.equal(synced, 1);
});

test('switching off cancels a pending slider write', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { adapter, writes } = fixture({ nlbrightness: 2 }, PRO);
  adapter.debounceSlider(
    'MoodLightBrightness',
    () => adapter.setMoodLightBrightness(100),
    () => {},
  );
  await adapter.setMoodLightOn(false);
  t.mock.timers.tick(500);
  await flush();
  assert.deepEqual(writes, [['nlbrightness', 0]]);
});

// Builds the accessory through its constructor against real HAP services.
function buildAccessory(state, config, { sensorData = {}, declaredSensors, accessory } = {}) {
  const { device } = fakeDevice(state, { sensorData, declaredSensors });
  const log = testLog();
  const platform = { Service: hap.Service, Characteristic: hap.Characteristic, log };
  accessory ??= new hap.Accessory('Test', hap.uuid.generate(`test-${Math.random()}`));
  const configDev = { name: 'Test', filterChangeLevel: 90, ...config };
  new AirPurifierAccessory(platform, accessory, device, configDev);
  const subtypes = accessory.services.map((service) => service.subtype).filter(Boolean);
  return { accessory, log, subtypes };
}

const ALL_OPTIONS = {
  humiditySensor: true,
  germShield: true,
  nightMode: true,
  humidifier: true,
  dermaSense: true,
  moodLight: true,
  waterTankSensor: true,
};

test('2-in-1 Pro gets every service it reports fields for', () => {
  const state = { standby: false, mainmode: PRO_HUMIDIFY, humsubmode: PRESET_VALUE.AUTO, nlbrightness: 0, wlevel: 50, autorh: 50 };
  const { accessory, log, subtypes } = buildAccessory(state, ALL_OPTIONS, { declaredSensors: ['humidity'] });
  assert.deepEqual(subtypes.sort(), ['DermaSense', 'Humidifier', 'Humidity', 'MoodLight', 'NightMode', 'WaterTank']);
  assert.deepEqual(log.warnings, ['[Test purifier] "germShield" is not supported for this device, ignoring.']);
  const waterTank = accessory.getServiceById(hap.Service.ContactSensor, 'WaterTank');
  assert.equal(waterTank.getCharacteristic(hap.Characteristic.ConfiguredName).value, 'Test purifier Water Tank');
  const target = accessory.getService(hap.Service.AirPurifier).getCharacteristic(TargetAirPurifierState);
  assert.deepEqual(target.props.validValues, [TargetAirPurifierState.MANUAL, TargetAirPurifierState.AUTO]);
});

test('options a device does not report are skipped with a warning', () => {
  const { log, subtypes, accessory } = buildAccessory({ standby: false, fanspeed: 11 }, ALL_OPTIONS);
  assert.deepEqual(subtypes, []);
  assert.equal(log.warnings.length, Object.keys(ALL_OPTIONS).length);
  const target = accessory.getService(hap.Service.AirPurifier).getCharacteristic(TargetAirPurifierState);
  assert.deepEqual(target.props.validValues, [TargetAirPurifierState.MANUAL]);
});

test('turning an option off removes its cached service', () => {
  const state = { standby: false, mainmode: PRO_HUMIDIFY, humsubmode: PRESET_VALUE.AUTO, nlbrightness: 0, wlevel: 50 };
  const { accessory } = buildAccessory(state, { moodLight: true, waterTankSensor: true });
  const { subtypes } = buildAccessory(state, { moodLight: false, waterTankSensor: true }, { accessory });
  assert.deepEqual(subtypes, ['WaterTank']);
});
