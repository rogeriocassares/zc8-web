package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// EM320-TILT, em-series/em320-tilt/em320-tilt-decoder.js: 03 d4 = three int16 LE, each (value >> 1) / 100 degrees (bit 0
// is that axis' threshold flag).
var specEM320Tilt = spec{{0x01, 0x75}: 1, {0x03, 0xD4}: 6}

func decodeEM320Tilt(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit(dmEM320, deviceID, provider, ts)
	angle := func(d []byte) float64 { return float64(int16(le16(d))>>1) / 100 }
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x01, 0x75}:
			e.f(st.BatteryLevel, float64(t.Data[0]))
		case [2]byte{0x03, 0xD4}:
			e.f(st.TiltX, angle(t.Data[0:2]))
			e.f(st.TiltY, angle(t.Data[2:4]))
			e.f(st.TiltZ, angle(t.Data[4:6]))
		}
	}
	return e.out
}

// DecodeEM320Tilt decodes EM320-TILT binary payloads from LoRaWAN uplinks.
func DecodeEM320Tilt(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeEM320Tilt(parseSpec(payload, specEM320Tilt), deviceID, provider, ts)
}
