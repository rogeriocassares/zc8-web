package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS202 PIR & light sensor, ws-series/ws202/ws202-decoder.js: 03 00 pir (0 normal, 1 trigger), 04 00 daylight
// (0 dim, 1 bright).
var specWS202 = spec{{0x01, 0x75}: 1, {0x03, 0x00}: 1, {0x04, 0x00}: 1}

func decodeWS202(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws202", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x01, 0x75}:
			e.f(st.BatteryLevel, float64(t.Data[0]))
		case [2]byte{0x03, 0x00}:
			e.b(st.PIRStatus, t.Data[0] == 1)
		case [2]byte{0x04, 0x00}:
			e.b(st.Daylight, t.Data[0] == 1)
		}
	}
	return e.out
}

// DecodeWS202 decodes WS202 binary payloads from LoRaWAN uplinks.
func DecodeWS202(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS202(parseSpec(payload, specWS202), deviceID, provider, ts)
}
