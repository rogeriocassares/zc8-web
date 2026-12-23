package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// EM300-MCS (magnetic contact), em-series/em300-mcs/em300-mcs-decoder.js: em300.go's channels + 06 00 magnet
// (0 close, 1 open).
var specEM300MCS = em300Spec(spec{{0x06, 0x00}: 1})

func decodeEM300MCS(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	e := newEmit("em300", deviceID, provider, ts)
	for _, t := range entries {
		if !em300Env(e, t) && t.Channel == 0x06 && t.Type == 0x00 {
			e.b(record.ST.DoorOpen, t.Data[0] == 1)
		}
	}
	return e.out
}

// DecodeEM300MCS decodes EM300-MCS binary payloads from LoRaWAN uplinks.
func DecodeEM300MCS(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeEM300MCS(parseSpec(payload, specEM300MCS), deviceID, provider, ts)
}
