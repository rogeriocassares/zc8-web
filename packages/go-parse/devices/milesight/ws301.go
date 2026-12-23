package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS301 magnetic contact switch, ws-series/ws301/ws301-decoder.js: 03 00 magnet (0 close, 1 open), 04 00 tamper
// (0 installed, 1 uninstalled).
var specWS301 = spec{{0x01, 0x75}: 1, {0x03, 0x00}: 1, {0x04, 0x00}: 1}

func decodeWS301(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws301", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x01, 0x75}:
			e.f(st.BatteryLevel, float64(t.Data[0]))
		case [2]byte{0x03, 0x00}:
			e.b(st.DoorOpen, t.Data[0] == 1)
		case [2]byte{0x04, 0x00}:
			e.i(st.TamperStatus, int64(t.Data[0]))
		}
	}
	return e.out
}

// DecodeWS301 decodes WS301 binary payloads from LoRaWAN uplinks.
func DecodeWS301(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS301(parseSpec(payload, specWS301), deviceID, provider, ts)
}
