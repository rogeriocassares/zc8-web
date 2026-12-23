package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// The EM400 family (TLD laser, UDL / MUD ultrasonic: em-series/em400-tld|udl|mud/*-decoder.js read them alike):
// 01 75 battery, 03 67 temperature, 04 82 distance (uint16 mm), 05 00 position (0 normal, 1 tilt), 83 67 / 84 82 the
// same in a threshold alarm (+ alarm byte).
var specEM400 = spec{{0x01, 0x75}: 1, {0x03, 0x67}: 2, {0x04, 0x82}: 2, {0x05, 0x00}: 1, {0x83, 0x67}: 3, {0x84, 0x82}: 3}

func decodeEM400(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("em400", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x01, 0x75}:
			e.f(st.BatteryLevel, float64(t.Data[0]))
		case [2]byte{0x03, 0x67}, [2]byte{0x83, 0x67}:
			e.f(st.AirTemp, float64(int16(le16(t.Data)))/10)
		case [2]byte{0x04, 0x82}, [2]byte{0x84, 0x82}:
			e.f(st.Distance, float64(le16(t.Data)))
		case [2]byte{0x05, 0x00}:
			e.i(st.DevicePosition, int64(t.Data[0]))
		}
	}
	return e.out
}

// DecodeEM400 decodes EM400-TLD / -UDL / -MUD binary payloads from LoRaWAN uplinks (one wire format).
func DecodeEM400(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeEM400(parseSpec(payload, specEM400), deviceID, provider, ts)
}
