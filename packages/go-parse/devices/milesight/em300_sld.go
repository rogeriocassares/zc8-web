package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// EM300-SLD (spot leak detection), em-series/em300-sld/em300-sld-decoder.js: em300.go's channels + 05 00 leak
// (0 normal, 1 leak).
var specEM300SLD = em300Spec(spec{{0x05, 0x00}: 1})

func decodeEM300SLD(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	e := newEmit("em300", deviceID, provider, ts)
	for _, t := range entries {
		if !em300Env(e, t) && t.Channel == 0x05 && t.Type == 0x00 {
			e.b(record.ST.WaterLeak, t.Data[0] == 1)
		}
	}
	return e.out
}

// DecodeEM300SLD decodes EM300-SLD binary payloads from LoRaWAN uplinks.
func DecodeEM300SLD(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeEM300SLD(parseSpec(payload, specEM300SLD), deviceID, provider, ts)
}
