package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// EM410-RDL radar distance / level sensor, em-series/em410-rdl/em410-rdl-decoder.js: 03 67 temperature, 04 82
// distance (int16 mm), 05 00 position (0 normal, 1 tilt), 06 c7 radar signal rssi (int16 /100), 84 82 / 94 82 the
// distance in an alarm (+ alarm, + mutation), b4 82 a distance exception (0xFFFD no target, 0xFFFF sensor error: no
// reading), 20 ce one stored history point (11 bytes, skipped).
var specEM410RDL = spec{
	{0x01, 0x75}: 1, {0x03, 0x67}: 2, {0x04, 0x82}: 2, {0x05, 0x00}: 1, {0x06, 0xC7}: 2,
	{0x84, 0x82}: 3, {0x94, 0x82}: 5, {0xB4, 0x82}: 3, {0x20, 0xCE}: 11,
}

func decodeEM410RDL(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("em410", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x01, 0x75}:
			e.f(st.BatteryLevel, float64(t.Data[0]))
		case [2]byte{0x03, 0x67}:
			e.f(st.AirTemp, float64(int16(le16(t.Data)))/10)
		case [2]byte{0x04, 0x82}, [2]byte{0x84, 0x82}, [2]byte{0x94, 0x82}:
			e.f(st.Distance, float64(int16(le16(t.Data))))
		case [2]byte{0xB4, 0x82}:
			if u := le16(t.Data); u != 0xFFFD && u != 0xFFFF {
				e.f(st.Distance, float64(int16(u)))
			}
		case [2]byte{0x05, 0x00}:
			e.i(st.DevicePosition, int64(t.Data[0]))
		case [2]byte{0x06, 0xC7}:
			e.f(st.RadarRSSI, float64(int16(le16(t.Data)))/100)
		}
	}
	return e.out
}

// DecodeEM410RDL decodes EM410-RDL binary payloads from LoRaWAN uplinks.
func DecodeEM410RDL(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeEM410RDL(parseSpec(payload, specEM410RDL), deviceID, provider, ts)
}
