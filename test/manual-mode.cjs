// Run after building: node --test test/manual-mode.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AirPurifierAccessory } = require('../dist/accessory/AirPurifierAccessory');
const { getModeStrategy } = require('../dist/device/ModeStrategy');
const { BlueAirDeviceType, getDeviceType, getMaxFanSpeed, getMaxMoodBrightness } = require('../dist/device/BlueAirDeviceType');

function fixture(state, type = BlueAirDeviceType.BLUE_SIGNATURE) {
  const adapter = Object.create(AirPurifierAccessory.prototype);
  const writes = [];
  adapter.modeStrategy = getModeStrategy(type);
  adapter.maxFanSpeed = getMaxFanSpeed(type);
  adapter.maxMoodBrightness = getMaxMoodBrightness(type);
  adapter.lastMoodBrightness = adapter.maxMoodBrightness;
  adapter.platform = { log: { debug() {} }, Characteristic: { TargetAirPurifierState: { AUTO: 1, MANUAL: 0 } } };
  adapter.device = {
    name: 'Test purifier', state: { ...state },
    // Mirrors BlueAirDevice.setState: unchanged values are skipped unless forced.
    async setState(attribute, value, force = false) {
      assert.ok(attribute in this.state);
      if (this.state[attribute] === value && !force) {
        return;
      }
      writes.push([attribute, value]);
      this.state[attribute] = value;
    },
  };
  return { adapter, writes };
}

test('Signature explicit Manual uses preset 1 and Auto uses preset 2', async () => {
  const { adapter, writes } = fixture({ apsubmode: 2 });
  await adapter.setTargetAirPurifierState(0);
  assert.equal(adapter.getTargetAirPurifierState(), 0);
  await adapter.setTargetAirPurifierState(1);
  assert.equal(adapter.getTargetAirPurifierState(), 1);
  assert.deepEqual(writes, [['apsubmode', 1], ['apsubmode', 2]]);
});

for (const preset of [2, 3, 4]) {
  test(`Signature speed change exits preset ${preset} using Manual preset 1`, async () => {
    const { adapter, writes } = fixture({ standby: false, apsubmode: preset, fanspeed: 11 });
    await adapter.setRotationSpeed(33);
    assert.deepEqual(writes, [['apsubmode', 1], ['fanspeed', 33]]);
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
  assert.deepEqual(writes, [['standby', false], ['apsubmode', 1], ['fanspeed', 33]]);
});

test('zero speed does not wake device or switch preset', async () => {
  const { adapter, writes } = fixture({ standby: true, apsubmode: 2, fanspeed: 11 });
  await adapter.setRotationSpeed(0);
  assert.deepEqual(writes, [['fanspeed', 0]]);
});

test('Blue Pure keeps the boolean automode command', async () => {
  const { adapter, writes } = fixture({ standby: false, automode: true, fanspeed: 11 }, BlueAirDeviceType.BLUE_PURE);
  await adapter.setRotationSpeed(33);
  assert.deepEqual(writes, [['automode', false], ['fanspeed', 33]]);
});

test('device without a mode attribute can still change speed', async () => {
  const { adapter, writes } = fixture({ standby: false, fanspeed: 11 }, BlueAirDeviceType.UNKNOWN);
  await adapter.setRotationSpeed(33);
  assert.deepEqual(writes, [['fanspeed', 33]]);
});

test('2-in-1 and 2-in-1 Pro are detected as separate device types', () => {
  assert.equal(getDeviceType('111811'), BlueAirDeviceType.COMBO_2IN1);
  assert.equal(getDeviceType('113825'), BlueAirDeviceType.COMBO_2IN1_PRO);
  assert.equal(getDeviceType('999999', { mode: 2, hummode: true }), BlueAirDeviceType.COMBO_2IN1);
  assert.equal(getDeviceType('999999', { mainmode: 5, humsubmode: 3 }), BlueAirDeviceType.COMBO_2IN1_PRO);
  assert.equal(getDeviceType('999999', { automode: true }), BlueAirDeviceType.UNKNOWN);
});

// 2-in-1 Pro mapping from the issue #52 tester's log: mainmode 0 = humidification off,
// humsubmode 1 = fan, 2 = auto, 3 = night, 5 = skin, nlbrightness 0-3.
const PRO = BlueAirDeviceType.COMBO_2IN1_PRO;

test('2-in-1 Pro speed change leaves a humidifying preset and scales to 0-91', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: 5, humsubmode: 3, fanspeed: 50 }, PRO);
  assert.equal(adapter.getNightMode(), true);
  assert.equal(adapter.getRotationSpeed(), 55);
  await adapter.setRotationSpeed(100);
  assert.deepEqual(writes, [['humsubmode', 1], ['fanspeed', 91]]);
  assert.equal(adapter.getNightMode(), false);
});

test('2-in-1 Pro speed change in purify-only mode writes only the fan speed', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: 0, humsubmode: 2, fanspeed: 11 }, PRO);
  assert.equal(adapter.getTargetAirPurifierState(), 0);
  await adapter.setRotationSpeed(70);
  assert.deepEqual(writes, [['fanspeed', 64]]);
});

test('2-in-1 Pro Auto turns humidification on and forces the preset write', async () => {
  // Cached humsubmode is already 2, but turning humidification on may reset it on the device.
  const { adapter, writes } = fixture({ standby: false, mainmode: 0, humsubmode: 2 }, PRO);
  await adapter.setTargetAirPurifierState(1);
  assert.equal(adapter.getTargetAirPurifierState(), 1);
  await adapter.setTargetAirPurifierState(0);
  assert.deepEqual(writes, [['mainmode', 5], ['humsubmode', 2], ['humsubmode', 1]]);
});

test('2-in-1 Pro night mode and DermaSense switch humsubmode', async () => {
  const { adapter, writes } = fixture({ standby: true, mainmode: 5, humsubmode: 1 }, PRO);
  await adapter.setNightMode(true);
  await adapter.setDermaSense(true);
  assert.equal(adapter.getNightMode(), false);
  assert.equal(adapter.getDermaSense(), true);
  await adapter.setDermaSense(false);
  assert.deepEqual(writes, [['standby', false], ['humsubmode', 3], ['humsubmode', 5], ['humsubmode', 1]]);
});

test('2-in-1 Pro humidifier switch toggles mainmode', async () => {
  const { adapter, writes } = fixture({ standby: false, mainmode: 5, humsubmode: 2 }, PRO);
  adapter.platform.Characteristic.Active = { ACTIVE: 1, INACTIVE: 0 };
  assert.equal(adapter.getHumidifierActive(), 1);
  await adapter.setHumidifierActive(0);
  assert.equal(adapter.getHumidifierActive(), 0);
  assert.equal(adapter.getTargetAirPurifierState(), 0);
  await adapter.setHumidifierActive(1);
  assert.deepEqual(writes, [['mainmode', 0], ['mainmode', 5]]);
});

test('2-in-1 Pro mood light maps HomeKit brightness to three steps', async () => {
  const { adapter, writes } = fixture({ nlbrightness: 0 }, PRO);
  await adapter.setMoodLightBrightness(100);
  assert.equal(adapter.getMoodLightBrightness(), 100);
  await adapter.setMoodLightBrightness(5);
  assert.equal(adapter.getMoodLightBrightness(), 33);
  await adapter.setMoodLightOn(false);
  await adapter.setMoodLightOn(true);
  assert.deepEqual(writes, [['nlbrightness', 3], ['nlbrightness', 1], ['nlbrightness', 0], ['nlbrightness', 1]]);
});

test('water tank sensor opens when the tank is empty', () => {
  const { adapter } = fixture({ wlevel: 0 }, PRO);
  adapter.platform.Characteristic.ContactSensorState = { CONTACT_DETECTED: 0, CONTACT_NOT_DETECTED: 1 };
  assert.equal(adapter.getWaterTankState(), 1);
  adapter.device.state.wlevel = 25;
  assert.equal(adapter.getWaterTankState(), 0);
});

test('combo Auto/Manual uses the mode field', async () => {
  const { adapter, writes } = fixture({ standby: false, mode: 1, fanspeed: 37 }, BlueAirDeviceType.COMBO_2IN1);
  await adapter.setTargetAirPurifierState(1);
  assert.equal(adapter.getTargetAirPurifierState(), 1);
  await adapter.setTargetAirPurifierState(0);
  assert.equal(adapter.getTargetAirPurifierState(), 0);
  assert.deepEqual(writes, [['mode', 2], ['mode', 1]]);
});

test('combo speed change leaves auto and scales to the 0-91 range', async () => {
  const { adapter, writes } = fixture({ standby: false, mode: 2, fanspeed: 37 }, BlueAirDeviceType.COMBO_2IN1);
  await adapter.setRotationSpeed(100);
  assert.deepEqual(writes, [['mode', 1], ['fanspeed', 91]]);
  assert.equal(adapter.getRotationSpeed(), 100);
});

test('combo night mode and DermaSense switch the mode field', async () => {
  const { adapter, writes } = fixture({ standby: true, mode: 2 }, BlueAirDeviceType.COMBO_2IN1);
  await adapter.setNightMode(true);
  assert.equal(adapter.getNightMode(), true);
  await adapter.setDermaSense(true);
  assert.equal(adapter.getNightMode(), false);
  assert.equal(adapter.getDermaSense(), true);
  await adapter.setNightMode(false); // not in night mode: no write
  await adapter.setDermaSense(false);
  assert.deepEqual(writes, [['standby', false], ['mode', 3], ['mode', 5], ['mode', 1]]);
});

test('AQI is calculated from the incoming readings, not the previous poll', async () => {
  const { BlueAirDevice } = require('../dist/device/BlueAirDevice');
  const device = new BlueAirDevice({ id: 'x', name: 'x', sku: '113825', state: {}, sensorData: { pm2_5: 0 } });
  assert.equal(device.sensorData.aqi, 0);
  await device.updateState({ id: 'x', name: 'x', sku: '113825', state: {}, sensorData: { pm2_5: 55.5 } });
  assert.equal(device.sensorData.aqi, 151);
});
