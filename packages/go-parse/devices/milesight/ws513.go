package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS513 smart wall socket, ws-series/ws513/ws513-decoder.js (v1/v2 firmware: Wh, mA -- the v3 firmware scales the same
// channels differently and would be its own model): the metering channels, 08 70 socket (0 off, 1 on), 09 67 its
// temperature (0.1 °C; 0xFFFD/0xFFFF = sensor error), 89 67 / 99 67 the same in an alarm.
var specWS513 = withMeter(spec{{0x08, 0x70}: 1, {0x09, 0x67}: 2, {0x89, 0x67}: 3, {0x99, 0x67}: 5})

func decodeWS513(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws513", deviceID, provider, ts)
	for _, t := range entries {
		if meterReading(e, t) {
			continue
		}
		switch {
		case t.Channel == 0x08 && t.Type == 0x70:
			e.b(st.SwitchStatus, t.Data[0]&1 == 1)
		case (t.Channel == 0x09 || t.Channel == 0x89 || t.Channel == 0x99) && t.Type == 0x67:
			if v, ok := temp16(t.Data); ok {
				e.f(st.InternalTemp, v)
			}
		}
	}
	return e.out
}

// DecodeWS513 decodes WS513 binary payloads from LoRaWAN uplinks.
func DecodeWS513(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS513(parseSpec(payload, specWS513), deviceID, provider, ts)
}
