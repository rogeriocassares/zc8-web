package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS156 smart scene panel, ws-series/ws156/ws156-decoder.js: ff 34 = button id, its mode (a setting), its event
// (0 short, 1 double, 2 long). Written as press_type with the WS101's codes (1 single, 2 long, 3 double), DeviceIndex =
// the button.
var specWS156 = spec{{0x01, 0x75}: 1, {0xFF, 0x34}: 3}

var ws156Press = map[byte]int64{0: 1, 1: 3, 2: 2}

func decodeWS156(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws156", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x01, 0x75}:
			e.f(st.BatteryLevel, float64(t.Data[0]))
		case [2]byte{0xFF, 0x34}:
			if p, ok := ws156Press[t.Data[2]]; ok {
				e.i(st.PressType, p)
				e.indexed(int(t.Data[0]))
			}
		}
	}
	return e.out
}

// DecodeWS156 decodes WS156 binary payloads from LoRaWAN uplinks.
func DecodeWS156(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS156(parseSpec(payload, specWS156), deviceID, provider, ts)
}
