package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS558 smart light controller (8 lines + one meter for them all), ws-series/ws558/ws558-decoder.js: voltage /10 V,
// active power W, power factor %, power consumption Wh, total current mA, line states as bits of 08 31's second byte.
var specWS558 = withMeter(spec{
	{0x08, 0x31}: 2,
	{0xFF, 0x26}: 1, // power consumption enabled (a setting)
})

func decodeWS558(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws558", deviceID, provider, ts)
	for _, t := range entries {
		if meterReading(e, t) {
			continue
		}
		if t.Channel == 0x08 && t.Type == 0x31 {
			for line := 0; line < 8; line++ {
				e.b(st.SwitchStatus, t.Data[1]>>line&1 == 1)
				e.indexed(line + 1)
			}
		}
	}
	return e.out
}

// DecodeWS558 decodes WS558 binary payloads from LoRaWAN uplinks.
func DecodeWS558(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS558(parseSpec(payload, specWS558), deviceID, provider, ts)
}
