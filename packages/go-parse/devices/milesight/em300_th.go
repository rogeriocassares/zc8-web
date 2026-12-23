package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// EM300-TH, em-series/em300-th/em300-th-decoder.js: battery, temperature, humidity (em300.go).
var specEM300TH = em300Spec(nil)

func decodeEM300TH(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	e := newEmit("em300", deviceID, provider, ts)
	for _, t := range entries {
		em300Env(e, t)
	}
	return e.out
}

// DecodeEM300TH decodes EM300-TH binary payloads from LoRaWAN uplinks.
func DecodeEM300TH(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeEM300TH(parseSpec(payload, specEM300TH), deviceID, provider, ts)
}
