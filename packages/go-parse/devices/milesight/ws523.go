package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS523 portable smart socket, ws-series/ws523/ws523-decoder.js: the metering channels, 08 70 socket (bit 0: on),
// ff 3f power outage (0xFF = the socket lost its mains).
var specWS523 = withMeter(spec{{0x08, 0x70}: 1, {0xFF, 0x3F}: 1})

func decodeWS523(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws523", deviceID, provider, ts)
	for _, t := range entries {
		if meterReading(e, t) {
			continue
		}
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x08, 0x70}:
			e.b(st.SwitchStatus, t.Data[0]&1 == 1)
		case [2]byte{0xFF, 0x3F}:
			e.b(st.PowerOutage, t.Data[0] == 0xFF)
		}
	}
	return e.out
}

// DecodeWS523 decodes WS523 binary payloads from LoRaWAN uplinks.
func DecodeWS523(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS523(parseSpec(payload, specWS523), deviceID, provider, ts)
}
