package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS302 sound level sensor, ws-series/ws302/ws302-decoder.js: 05 5b = weighting byte (frequency A/C/Z, time
// impulse/fast/slow: the device's setting) + the level, its Leq and its max, uint16 LE / 10 dB.
var specWS302 = spec{{0x01, 0x75}: 1, {0x05, 0x5B}: 7}

func decodeWS302(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws302", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x01, 0x75}:
			e.f(st.BatteryLevel, float64(t.Data[0]))
		case [2]byte{0x05, 0x5B}:
			e.f(st.SoundLevel, float64(le16(t.Data[1:3]))/10)
			e.f(st.SoundLevelEq, float64(le16(t.Data[3:5]))/10)
			e.f(st.SoundLevelMax, float64(le16(t.Data[5:7]))/10)
		}
	}
	return e.out
}

// DecodeWS302 decodes WS302 binary payloads from LoRaWAN uplinks.
func DecodeWS302(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS302(parseSpec(payload, specWS302), deviceID, provider, ts)
}
